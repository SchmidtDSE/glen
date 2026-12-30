import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PortolanCatalog } from '../core/portolan-catalog.js';
import { createCatalogTools } from '../app/catalog-tools.js';
import { readFileSync } from 'node:fs';
import mcpPlugin, {
    resolveServers, workerUrl, HARNESS_MCP_CLIENT, connectWithRetry, retryDelay, QUERY_STAND_IN, SQL_UNAVAILABLE_NOTICE, matchSqlArg, SQL_TOKENS_NOTE,
    NO_FILES_NOTE,
} from '../core/plugins/mcp.js';
import { Scope } from '../app/scope.js';
import { ParamBus } from '../app/params.js';

describe('resolveServers', () => {
    it('reads the single-server shorthand', () => {
        expect(resolveServers({ url: 'https://a/mcp', exclude: ['browse_stac_catalog'], prompt: 'p' })).toEqual([
            { url: 'https://a/mcp', headers: {}, prompt: 'p', include: undefined, exclude: ['browse_stac_catalog'] },
        ]);
    });

    it('falls back to the config mcp_url', () => {
        expect(resolveServers({}, { mcp_url: 'https://c/mcp' })[0].url).toBe('https://c/mcp');
    });

    it('keeps a servers list in order and drops entries without a url', () => {
        const servers = resolveServers({ servers: [{ url: 'https://a/mcp' }, {}, { url: 'https://b/mcp', include: ['fit'] }] });
        expect(servers.map((s) => s.url)).toEqual(['https://a/mcp', 'https://b/mcp']);
        expect(servers[1].include).toEqual(['fit']);
    });

    it('throws without any server', () => {
        expect(() => resolveServers({})).toThrow(/required/);
    });

    it('reads a worker entry in place of a url (#457)', () => {
        const [w, h] = resolveServers({ servers: [
            { worker: 'geo-query-worker.js', worker_config: { discovery: false }, include: ['query'], headers: { A: '1' } },
            { url: 'https://a/mcp' },
        ] });
        expect(w).toEqual({ url: 'worker:geo-query-worker.js', worker: 'geo-query-worker.js', worker_config: { discovery: false },
            headers: {}, prompt: undefined, include: ['query'], exclude: undefined });
        expect(h.url).toBe('https://a/mcp');
        expect(resolveServers({ worker: 'w.js' }, { mcp_url: 'https://c/mcp' })[0].url).toBe('worker:w.js');
    });

    it('carries optional: true and nothing else', () => {
        const [a, b] = resolveServers({ servers: [{ url: 'https://a/mcp', optional: 'yes' }, { url: 'https://b/mcp', optional: true }] });
        expect('optional' in a).toBe(false);
        expect(b.optional).toBe(true);
    });

    it('refuses an entry with both url and worker', () => {
        expect(() => resolveServers({ servers: [{ url: 'https://a/mcp', worker: 'w.js' }] })).toThrow(/not both/);
    });
});

describe('connectWithRetry', () => {
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => vi.restoreAllMocks());

    it('backs off 2 s, then 4 s, at most 8 s', () => {
        expect([0, 1, 2, 3].map(retryDelay)).toEqual([2000, 4000, 8000, 8000]);
    });

    it('stops at the first success', async () => {
        let n = 0;
        const waits = [];
        await connectWithRetry({ connect: async () => { if (++n < 2) throw new Error('down'); } }, { wait: async (ms) => waits.push(ms) });
        expect(n).toBe(2);
        expect(waits).toEqual([2000]);
    });

    it('throws the last error after every attempt fails, and does not retry a refused token', async () => {
        let n = 0;
        const client = { connect: async () => { n++; throw new Error(`fail ${n}`); } };
        await expect(connectWithRetry(client, { attempts: 3, wait: async () => {} })).rejects.toThrow('fail 3');
        n = 0;
        await expect(connectWithRetry(client, { isAuthError: () => true, wait: async () => {} })).rejects.toThrow('fail 1');
    });
});

describe('workerUrl', () => {
    it('resolves the worker file against the page and carries its config', () => {
        const url = workerUrl({ worker: 'plugins/w.js', worker_config: { discovery: false } }, 'https://app.example/demo/index.html');
        expect(url.origin + url.pathname).toBe('https://app.example/demo/plugins/w.js');
        expect(JSON.parse(url.searchParams.get('config'))).toEqual({ discovery: false });
        expect(workerUrl({ worker: 'w.js' }, 'https://app.example/').searchParams.get('config')).toBe('{}');
    });
});

describe('mcp plugin setup', () => {
    const SQL_TOOLS = new Set(['query', 'register_hex_tiles']);
    const tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: SQL_TOOLS.has(name) ? { sql_query: { type: 'string' } } : {} } });
    const listings = {
        'https://a/mcp': ['query', 'browse_stac_catalog', 'get_stac_details', 'get_schema', 'get_collection'],
        'https://b/mcp': ['fit_sdm', 'query'],
        'worker:w.js': ['query', 'get_schema'],
    };
    let clients;
    let warn;
    let refuse;
    let pending;
    let savedToken;

    class FakeClient {
        constructor(url, headers, options = {}) {
            this.url = url;
            this.headers = headers;
            this.options = options;
            clients.push(this);
        }
        async connect() {
            this.attempts = (this.attempts || 0) + 1;
            if (this.options.transport) {
                this.transport = this.options.transport();
                // The worker's file fails to load while the client waits.
                if (failWorkers) this.transport.port.dispatchEvent(new Event('error'));
                if (this.transport.closed) throw new Error('Connection closed');
                return;
            }
            if (refuse.has(this.url) && this.headers.Authorization !== 'Bearer good') {
                throw new Error('Error POSTing to endpoint (HTTP 401): Unauthorized');
            }
            if (!listings[this.url]) throw new Error('unreachable');
            if (pending.has(this.url)) await pending.get(this.url);
        }
        async setHeaders(h) { this.headers = h; }
        async reconnect() { this.reconnected = true; }
        getTools() { return listings[this.url].map(tool); }
        setOnReconnect(fn) { this.onReconnect = fn; }
        async callTool(name, args) { (this.sent ||= []).push([name, args]); return 'ok'; }
        async getPrompt(name) { return `prompt ${name} from ${this.url}`; }
    }

    function context() {
        const prompts = [];
        const tools = {
            registerRemote: vi.fn((list, client, rewriter, { include, exclude } = {}) =>
                list.filter((t) => (!include || include.includes(t.name)) && !(exclude || []).includes(t.name)).length),
            clearRemote: vi.fn(),
            registerLocal: vi.fn(),
        };
        const ready = [];
        return { prompts, tools, ready, ctx: {
            config: {}, catalog: { getAll: () => [] }, tools,
            addPrompt: (t) => t && prompts.push(t), onReady: (fn) => ready.push(fn),
        } };
    }

    // The harness's token helpers, as in glen-harness src/mcp-token.js, for a
    // page on https://app.example.
    const PAGE = 'https://app.example';
    const tokenHelpers = {
        userTokenApplies: (s) => !!s?.url && !s.headers?.Authorization && new URL(s.url, PAGE).origin !== PAGE,
        withUserToken: (h = {}, t) => (t ? { ...h, Authorization: `Bearer ${t}` } : { ...h }),
        isMcpAuthError: (e) => /\(HTTP 40[13]\)/.test(String(e?.message || '')),
        loadMcpToken: () => savedToken,
    };
    // A Worker stand-in, and a transport that records the port it wraps.
    let workers;
    let failWorkers;
    class FakeWorker extends EventTarget {
        constructor(server) { super(); this.server = server; workers.push(this); }
        postMessage() {}
        terminate() { this.terminated = true; }
    }
    class FakeTransport {
        constructor(port) { this.port = port; }
        close() { this.closed = true; }
    }
    const plugin = {
        ...mcpPlugin,
        loadClient: async () => FakeClient,
        loadTokenHelpers: async () => tokenHelpers,
        loadTransport: async () => FakeTransport,
        startWorker: (server) => new FakeWorker(server),
        wait: async (ms) => { waits.push(ms); },
    };
    let waits;

    beforeEach(() => {
        clients = [];
        waits = [];
        workers = [];
        failWorkers = false;
        refuse = new Set();
        pending = new Map();
        savedToken = '';
        warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it('starts connecting in prepare(), before setup, and setup reuses that client and connection', async () => {
        const { ctx, tools } = context();
        const options = { servers: [{ url: 'https://a/mcp' }, { url: 'https://b/mcp', optional: true }] };
        let release;
        pending.set('https://a/mcp', new Promise((r) => { release = r; }));
        plugin.prepare({ config: ctx.config, runtimeConfig: {} }, options);
        await new Promise((r) => setTimeout(r, 0));
        // connecting already, before setup has run
        expect(clients.map((c) => [c.url, c.attempts || 0])).toEqual([['https://a/mcp', 1], ['https://b/mcp', 0]]);
        const done = plugin.setup(ctx, options);
        release();
        await done;
        // one client for the required server, connected once; the optional one connects in setup
        expect(clients.filter((c) => c.url === 'https://a/mcp')).toHaveLength(1);
        expect(clients[0].attempts).toBe(1);
        expect(tools.registerRemote.mock.calls[0][1]).toBe(clients[0]);
    });

    it('makes its own clients when prepare() ran for other servers', async () => {
        const { ctx } = context();
        plugin.prepare({ config: ctx.config, runtimeConfig: {} }, { servers: [{ url: 'https://b/mcp' }] });
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp' }] });
        expect(clients.map((c) => c.url)).toEqual(['https://b/mcp', 'https://a/mcp']);
    });

    it('registers each server with its rank and filters', async () => {
        const { ctx, tools } = context();
        await plugin.setup(ctx, { servers: [
            { url: 'https://a/mcp', exclude: ['browse_stac_catalog'] },
            { url: 'https://b/mcp', include: ['fit_sdm'], headers: { Authorization: 'Bearer t' } },
        ] });
        const calls = tools.registerRemote.mock.calls;
        expect(calls).toHaveLength(2);
        expect(calls[0][3]).toEqual({ rank: 0, include: undefined, exclude: ['browse_stac_catalog'] });
        expect(calls[1][3]).toEqual({ rank: 1, include: ['fit_sdm'], exclude: undefined });
        expect(clients[1].headers).toEqual({ Authorization: 'Bearer t' });
    });

    it('answers the catalog tools locally and never registers a server\'s (#441)', async () => {
        const { ctx, tools } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp' }, { url: 'https://b/mcp' }] });
        expect(tools.registerLocal.mock.calls.map(c => c[0].name)).toEqual(['get_schema', 'get_stac_details']);
        const remote = tools.registerRemote.mock.calls.map(c => c[0].map(t => t.name));
        expect(remote).toEqual([['query'], ['fit_sdm', 'query']]);
        clients[0].onReconnect(listings['https://a/mcp'].map(tool));
        expect(tools.registerRemote.mock.calls.at(-1)[0].map(t => t.name)).toEqual(['query']);
    });

    it('adds the full app\'s filter_by_query, its SQL through the servers\' query tool', async () => {
        const { ctx, tools } = context();
        const query = { inputSchema: { properties: { sql_query: {} } } };
        tools.tools = new Map([['query', query]]);
        tools.execute = vi.fn(async () => ({ success: true, result: '| ids |\n["a","b"]' }));
        ctx.map = { setFilter: vi.fn(() => ({ success: true, layer: 'roads' })) };
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        const fbq = tools.registerLocal.mock.calls.map(c => c[0]).find(t => t.name === 'filter_by_query');
        const out = JSON.parse(await fbq.execute({ layer_id: 'roads', sql: 'SELECT id FROM t', id_property: 'id' }));
        expect(out).toMatchObject({ success: true, idCount: 2 });
        expect(tools.execute.mock.calls[0][1].sql_query).toContain('FROM (SELECT id FROM t) _filter_subquery');
        expect(ctx.map.setFilter).toHaveBeenCalledWith('roads', ['in', ['get', 'id'], ['literal', ['a', 'b']]]);
    });

    it('fills the page\'s tokens into a server tool\'s SQL in an app with controls or a report, and says so once (SchmidtDSE/glen#668)', async () => {
        const { ctx, tools } = context();
        ctx.config = { plugins: ['core/plugins/controls.js'] };
        ctx.scope = new Scope({ params: new ParamBus([{ id: 'year', token: 'YEAR', options: [2020, 2021] }]) });
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        const [list, , fill] = tools.registerRemote.mock.calls[0];
        expect(list.find(t => t.name === 'query').description).toBe(`query\n\n${SQL_TOKENS_NOTE}`);
        expect(fill('query', { sql_query: 'SELECT * FROM t WHERE y = {{YEAR}} -- {{NOT_FILLED}}' }))
            .toEqual({ sql_query: 'SELECT * FROM t WHERE y = 2020 -- {{NOT_FILLED}}' });
        // An argument whose name ends in _sql, such as plan_projects' units_sql (SchmidtDSE/glen#697).
        expect(fill('plan_projects', { units_sql: 'SELECT h8 FROM u WHERE y = {{YEAR}}', k: 2 }))
            .toEqual({ units_sql: 'SELECT h8 FROM u WHERE y = 2020', k: 2 });
        const plain = { sql_query: 'SELECT 1' };
        expect(fill('query', plain)).toBe(plain);
        expect(() => fill('query', { sql_query: 'SELECT {{CELLS}}' })).toThrow(/Unbound token \{\{CELLS\}\} in sql_query; bound now: \{\{YEAR\}\}/);
    });

    it('leaves a server tool\'s SQL and description alone in an app with no tokens', async () => {
        const { ctx, tools } = context();
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        const [list, , fill] = tools.registerRemote.mock.calls[0];
        expect(fill).toBeNull();
        expect(list.find(t => t.name === 'query').description).toBe('query');
    });

    it('leaves out the server\'s export tool in an app with "downloads": false, after a reconnect too', async () => {
        const { ctx, tools } = context();
        const names = () => tools.registerRemote.mock.calls.at(-1)[0].map(t => t.name);
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        clients[0].onReconnect([tool('query'), tool('export_results')]);
        expect(names()).toEqual(['query', 'export_results']);
        ctx.config = { downloads: false };
        ctx.addToolNote = vi.fn();
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        expect(ctx.addToolNote).toHaveBeenCalledWith('query', NO_FILES_NOTE);
        clients.at(-1).onReconnect([tool('query'), tool('export_results')]);
        expect(names()).toEqual(['query']);
    });

    it('refuses the agent an export of rows whose STAC says "glen:download": false, unless the app is "private"', async () => {
        const { ctx, tools } = context();
        const parcels = { id: 'parcels', title: 'Parcels', 'glen:download': false, assets: { data: { href: 's3://private-x/parcels.parquet' } } };
        ctx.catalog = { ...ctx.catalog, getAll: () => [{ id: 'parcels', url: 'https://x.org/parcels/collection.json', _rawStac: parcels }] };
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        const call = tools.registerRemote.mock.calls[0][2];
        const rows = { sql: "SELECT * FROM read_parquet('s3://private-x/parcels.parquet') WHERE county = 'Mono'", format: 'csv' };
        expect(() => call('export_results', rows)).toThrow(/records of Parcels, whose terms do not allow downloads.*may be shown in the chat/);
        // shown in the chat, summarised, or other data
        expect(call('query', { sql_query: rows.sql })).toEqual({ sql_query: rows.sql });
        for (const sql of ["SELECT county, count(*) FROM 's3://private-x/parcels.parquet' GROUP BY county", "SELECT * FROM 's3://public-y/roads.parquet'"]) {
            expect(call('export_results', { sql })).toEqual({ sql });
        }
        // the tokens are filled in first
        ctx.config = { plugins: ['core/plugins/controls.js'] };
        ctx.scope = new Scope({ params: new ParamBus([{ id: 'file', token: 'FILE', options: ['parcels'] }]) });
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        expect(() => tools.registerRemote.mock.calls.at(-1)[2]('export_results', { sql: "SELECT * FROM 's3://private-x/{{FILE}}.parquet'" })).toThrow(/Parcels/);
        ctx.config = { downloads: 'private' };
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        expect(tools.registerRemote.mock.calls.at(-1)[2]).toBeNull();
    });

    it('re-registers only the reconnecting server, with the same filters', async () => {
        const { ctx, tools } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp', exclude: ['browse_stac_catalog'] }, { url: 'https://b/mcp' }] });
        clients[1].onReconnect([tool('fit_sdm')]);
        expect(tools.clearRemote).toHaveBeenCalledWith(clients[1]);
        expect(tools.registerRemote.mock.calls.at(-1)[1]).toBe(clients[1]);
        expect(tools.registerRemote.mock.calls.at(-1)[3]).toEqual({ rank: 1, include: undefined, exclude: undefined });
    });

    it('goes on past a server it cannot reach', async () => {
        const { ctx, tools } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://b/mcp' }, { url: 'https://down/mcp' }] });
        expect(tools.registerRemote).toHaveBeenCalledTimes(1);
        expect(tools.registerRemote.mock.calls[0][3].rank).toBe(0);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('https://down/mcp'), 'unreachable');
    });

    it('tries a server three times with a backoff before giving up', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://b/mcp' }, { url: 'https://down/mcp' }] });
        expect(clients[1].attempts).toBe(3);
        expect(waits).toEqual([2000, 4000]);
        expect(clients[0].attempts).toBe(1);
    });

    it('stands in a query tool for an unreachable first server, which its own tools replace on reconnect', async () => {
        const { ctx, tools, ready } = context();
        await plugin.setup(ctx, { url: 'https://down/mcp', exclude: ['fit_sdm'] });
        expect(tools.registerRemote).toHaveBeenCalledTimes(1);
        expect(tools.registerRemote.mock.calls[0][0]).toEqual([QUERY_STAND_IN]);
        expect(tools.registerRemote.mock.calls[0][1]).toBe(clients[0]);
        expect(tools.registerRemote.mock.calls[0][3]).toEqual({ rank: 0, include: undefined, exclude: ['fit_sdm'] });
        // The server comes back: the harness reconnects and calls the hook.
        clients[0].onReconnect([tool('query'), tool('get_schema'), tool('register_hex_tiles')]);
        expect(tools.clearRemote).toHaveBeenCalledWith(clients[0]);
        expect(tools.registerRemote.mock.calls.at(-1)[0].map(t => t.name)).toEqual(['query', 'register_hex_tiles']);
        // The chat says SQL is unavailable, once the chat exists.
        const ui = { addMessage: vi.fn(), enableMcpToken: vi.fn() };
        for (const fn of ready) await fn({ ui });
        expect(ui.addMessage).toHaveBeenCalledWith('system', SQL_UNAVAILABLE_NOTICE);
    });

    it('sends the stand-in\'s SQL under the name the server\'s own query tool uses', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { url: 'https://down/mcp' });
        const client = clients[0];
        const sqlTool = { name: 'query', inputSchema: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] } };
        // The server is back: the call reconnects first, which loads its tools.
        let tools = [];
        client.ensureConnected = vi.fn(async () => { tools = [sqlTool, tool('get_schema')]; });
        client.getTools = () => tools;
        expect(await client.callTool('query', { sql_query: 'SELECT 1' })).toBe('ok');
        expect(client.ensureConnected).toHaveBeenCalled();
        expect(client.sent.at(-1)).toEqual(['query', { sql: 'SELECT 1' }]);
        await client.callTool('get_schema', { dataset_id: 'x' });
        expect(client.sent.at(-1)).toEqual(['get_schema', { dataset_id: 'x' }]);
    });

    it('registers no stand-in when another server answers query', async () => {
        const { ctx, tools } = context();
        tools.tools = new Map([['query', {}]]);
        await plugin.setup(ctx, { servers: [{ url: 'https://down/mcp' }, { url: 'https://b/mcp' }] });
        expect(tools.registerRemote.mock.calls.map(c => c[1])).toEqual([clients[1]]);
    });

    it('posts no notice when every server is reached', async () => {
        const { ctx, ready } = context();
        await plugin.setup(ctx, { url: 'https://b/mcp', headers: { Authorization: 'Bearer app' } });
        expect(ready).toHaveLength(0);
    });

    it('does not wait for an optional server, and adds its tools when it answers', async () => {
        let answer;
        pending.set('https://b/mcp', new Promise((r) => { answer = r; }));
        const { ctx, tools } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp' }, { url: 'https://b/mcp', optional: true, prompt: 'p' }] });
        expect(tools.registerRemote.mock.calls.map(c => c[1])).toEqual([clients[0]]);
        answer();
        await new Promise((r) => setTimeout(r, 0));
        expect(tools.registerRemote.mock.calls.map(c => c[1])).toEqual([clients[0], clients[1]]);
        expect(tools.registerRemote.mock.calls[1][3].rank).toBe(1);
    });

    it('leaves out an optional server that never answers, trying once and posting nothing', async () => {
        const { ctx, tools, ready } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp', headers: { Authorization: 'Bearer app' } }, { url: 'https://down/mcp', optional: true }] });
        await new Promise((r) => setTimeout(r, 0));
        expect(clients[1].attempts).toBe(1);
        expect(tools.registerRemote).toHaveBeenCalledTimes(1);
        expect(ready).toHaveLength(0);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Optional server https://down/mcp'), 'unreachable');
    });

    it('sends a saved visitor token to the first server only (glen#442)', async () => {
        savedToken = 'tok';
        const { ctx, ready } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp' }, { url: 'https://b/mcp' }] });
        expect(clients[0].headers).toEqual({ Authorization: 'Bearer tok' });
        expect(clients[1].headers).toEqual({});
        expect(ready).toHaveLength(1);
    });

    it("offers no token field when the app sets the server's Authorization header", async () => {
        savedToken = 'tok';
        const { ctx, ready } = context();
        await plugin.setup(ctx, { url: 'https://a/mcp', headers: { Authorization: 'Bearer app' } });
        expect(clients[0].headers).toEqual({ Authorization: 'Bearer app' });
        expect(ready).toHaveLength(0);
    });

    it('opens the token field when the server refuses us at start', async () => {
        refuse.add('https://a/mcp');
        const { ctx, ready } = context();
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        // A refused token is not retried.
        expect(clients[0].attempts).toBe(1);
        const ui = { enableMcpToken: vi.fn(), addMessage: vi.fn() };
        for (const fn of ready) await fn({ ui });
        expect(ui.enableMcpToken).toHaveBeenCalledWith(expect.objectContaining({ authFailed: true }));
        // The token field says what is wrong; there is no second notice.
        expect(ui.addMessage).not.toHaveBeenCalled();
        // A token entered later reconnects, and the reconnect hook registers the tools.
        await ui.enableMcpToken.mock.calls[0][0].apply('good');
        expect(clients[0].headers).toEqual({ Authorization: 'Bearer good' });
        expect(clients[0].reconnected).toBe(true);
    });

    it('does not report an unreachable server as a token problem', async () => {
        const { ctx, ready } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://down/mcp' }, { url: 'https://b/mcp' }] });
        const ui = { enableMcpToken: vi.fn(), addMessage: vi.fn() };
        for (const fn of ready) await fn({ ui });
        expect(ui.enableMcpToken.mock.calls[0][0].authFailed).toBe(false);
        expect(ui.addMessage).toHaveBeenCalledWith('system', SQL_UNAVAILABLE_NOTICE);
    });

    it('reconnects the first server with a token saved later', async () => {
        const { ctx, ready } = context();
        await plugin.setup(ctx, { url: 'https://a/mcp', headers: { 'X-A': '1' } });
        const ui = { enableMcpToken: vi.fn() };
        await ready[0]({ ui });
        await ui.enableMcpToken.mock.calls[0][0].apply('new');
        expect(clients[0].headers).toEqual({ 'X-A': '1', Authorization: 'Bearer new' });
        expect(clients[0].reconnected).toBe(true);
    });

    it('connects to a server in a Web Worker like any other (#457)', async () => {
        savedToken = 'tok';
        const { ctx, tools, ready } = context();
        await plugin.setup(ctx, { servers: [
            { worker: 'w.js', worker_config: { discovery: false }, include: ['query'] },
            { url: 'https://b/mcp' },
        ] });
        expect(workers).toHaveLength(1);
        expect(workers[0].server.worker_config).toEqual({ discovery: false });
        expect(clients[0].transport.port).toBe(workers[0]);
        expect(clients[0].headers).toEqual({});
        expect(tools.registerLocal.mock.calls.map(c => c[0].name)).toEqual(['get_schema', 'get_stac_details']);
        expect(tools.registerRemote.mock.calls[0][0].map(t => t.name)).toEqual(['query']);
        expect(tools.registerRemote.mock.calls[0][3]).toEqual({ rank: 0, include: ['query'], exclude: undefined });
        // A worker has no origin to send a visitor's token to.
        expect(ready).toHaveLength(0);
        // A reconnect opens a new transport over the same worker, which answered.
        workers[0].dispatchEvent(new Event('message'));
        const first = clients[0].transport;
        await clients[0].connect();
        expect(clients[0].transport).not.toBe(first);
        expect(clients[0].transport.port).toBe(workers[0]);
        expect(workers).toHaveLength(1);
    });

    it('drops a worker that fails before it answers, and starts a new one on reconnect', async () => {
        failWorkers = true;
        const { ctx } = context();
        await plugin.setup(ctx, { servers: [{ worker: 'w.js' }, { url: 'https://b/mcp' }] });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('worker:w.js'), 'Connection closed');
        // Each of the three tries starts a new worker.
        expect(workers).toHaveLength(3);
        expect(workers.every(w => w.terminated)).toBe(true);
        failWorkers = false;
        await clients[0].connect();
        expect(workers).toHaveLength(4);
        expect(clients[0].transport.port).toBe(workers[3]);
    });

    it('replaces a worker whose last connection got no answer', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { worker: 'w.js' });
        workers[0].dispatchEvent(new Event('message'));
        await clients[0].connect();          // answered before: same worker
        expect(workers).toHaveLength(1);
        await clients[0].connect();          // the last connection heard nothing
        expect(workers[0].terminated).toBe(true);
        expect(workers).toHaveLength(2);
        expect(clients[0].transport.port).toBe(workers[1]);
    });

    it('keeps a worker that has answered when it later reports an error', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { worker: 'w.js' });
        workers[0].dispatchEvent(new Event('message'));
        workers[0].dispatchEvent(new Event('error'));
        expect(workers[0].terminated).toBeUndefined();
        expect(clients[0].transport.closed).toBeUndefined();
    });

    it('gives plugins the first worker server\'s Worker, and tells them of each one started (#463)', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp' }, { worker: 'w.js' }] });
        expect(ctx.sqlWorker.get()).toBe(workers[0]);
        expect(clients[1].transport.port).toBe(workers[0]);
        const started = [];
        const stop = ctx.sqlWorker.onStart((w) => started.push(w));
        await clients[1].connect();          // the last connection heard nothing: replaced
        expect(started).toEqual([workers[1]]);
        expect(ctx.sqlWorker.get()).toBe(workers[1]);
        stop();
        workers[1].dispatchEvent(new Event('error'));   // failed before answering: dropped
        expect(ctx.sqlWorker.get()).toBe(workers[2]);     // started on demand
        expect(started).toHaveLength(1);
    });

    it('offers the first server\'s upload store beside its MCP endpoint (SchmidtDSE/geo-query#586)', async () => {
        const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ path: 's3://b/uploads/public/a.parquet', rows: 1, columns: ['h10'] }) }));
        vi.stubGlobal('fetch', fetchImpl);
        const { ctx } = context();
        await plugin.setup(ctx, { url: 'https://app.example/api/mcp', headers: { Authorization: 'Bearer app' } });
        await expect(ctx.uploadTable('{}')).resolves.toMatchObject({ path: 's3://b/uploads/public/a.parquet' });
        expect(fetchImpl.mock.calls[0][0]).toBe('https://app.example/api/uploads');
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer app');
        vi.unstubAllGlobals();
        // another route, none, a worker, or an endpoint whose route cannot be guessed
        const named = context();
        await plugin.setup(named.ctx, { url: 'https://a/mcp', uploads_url: 'https://a/store' });
        expect(named.ctx.uploadTable).toBeTypeOf('function');
        for (const options of [{ url: 'https://a/mcp', uploads_url: false }, { url: 'https://a/sql' }]) {
            const c = context();
            await plugin.setup(c.ctx, options);
            expect(c.ctx.uploadTable).toBeUndefined();
        }
    });

    it('has no sqlWorker without a worker server', async () => {
        const { ctx } = context();
        await plugin.setup(ctx, { url: 'https://a/mcp' });
        expect(ctx.sqlWorker).toBeUndefined();
    });

    it('adds each server\'s prompt, and leaves the data files to get_schema', async () => {
        const { ctx, prompts } = context();
        ctx.catalog = { getAll: () => [{ id: 'roads', url: 'https://x/roads/collection.json', stac: { assets: { d: { href: 'roads.parquet', type: 'application/vnd.apache.parquet', roles: ['data'] } } } }] };
        await plugin.setup(ctx, { servers: [{ url: 'https://a/mcp', prompt: 'analyst' }, { url: 'https://b/mcp' }] });
        expect(prompts).toEqual(['prompt analyst from https://a/mcp']);
    });
});

describe('MCP client source', () => {
    it('loads the MCP client from the glen-harness release in core/harness.js', async () => {
        const { HARNESS_TAG } = await import('../core/harness.js');
        expect(HARNESS_MCP_CLIENT).toBe(`https://cdn.jsdelivr.net/gh/SchmidtDSE/glen-harness@${HARNESS_TAG}/src/mcp-client.js`);
    });
});

describe('catalog tools over Portolan collections (#441)', () => {
    const BASE = 'https://storage.example.org/cat/roads/collection.json';
    const roads = {
        type: 'Collection', id: 'road-blockages', title: 'Road blockages', description: 'Blocked roads.',
        'table:columns': [{ name: 'Damage', type: 'string', description: 'Damage class', values: ['Blocked', 'Partial'] }],
        assets: { data: { href: './data.parquet', type: 'application/vnd.apache.parquet', roles: ['data'] } },
        links: [],
    };

    async function catalogWith(...cols) {
        const c = new PortolanCatalog({ fetchJson: async () => null, pmtilesMetadata: async () => null });
        for (const [col, url] of cols) await c.addCollection(col, url);
        return c;
    }

    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
    afterEach(() => vi.restoreAllMocks());

    it('describes a listed collection with resolved paths and its column dictionary', async () => {
        const [getSchema] = createCatalogTools(await catalogWith([roads, BASE]));
        const md = await getSchema.execute({ dataset_id: 'Road-Blockages' });
        expect(md).toContain("read_parquet('s3://cat/roads/data.parquet')");
        expect(md).toContain("s3_endpoint='storage.example.org', s3_scope='s3://cat'");
        expect(md).toContain('`Damage` (string) — Damage class');
        expect(md).toContain("values: ['Blocked', 'Partial']");
    });

    it('refuses a collection the app does not list', async () => {
        const [getSchema] = createCatalogTools(await catalogWith([roads, BASE]));
        const out = JSON.parse(await getSchema.execute({ dataset_id: 'census-tract' }));
        expect(out.success).toBe(false);
        expect(out.error).toContain("This app's datasets are: road-blockages.");
    });
});

describe('matchSqlArg', () => {
    const q = (props, required) => [{ name: 'query', inputSchema: { type: 'object', properties: props, required } }];
    it('renames sql_query to the server\'s own SQL argument', () => {
        expect(matchSqlArg(q({ sql: { type: 'string' } }, ['sql']), 'query', { sql_query: 'S' })).toEqual({ sql: 'S' });
    });
    it('leaves arguments alone when the server takes sql_query', () => {
        const args = { sql_query: 'S' };
        expect(matchSqlArg(q({ sql_query: { type: 'string' } }, ['sql_query']), 'query', args)).toBe(args);
    });
    it('leaves other tools and unknown schemas alone', () => {
        const args = { sql_query: 'S' };
        expect(matchSqlArg(q({ sql: { type: 'string' } }), 'get_schema', args)).toBe(args);
        expect(matchSqlArg([], 'query', args)).toBe(args);
        expect(matchSqlArg(q({ limit: { type: 'number' } }), 'query', args)).toBe(args);
    });
    it('keeps the other arguments', () => {
        expect(matchSqlArg(q({ sql: { type: 'string' }, limit: { type: 'number' } }, ['sql']), 'query', { sql_query: 'S', limit: 5 }))
            .toEqual({ limit: 5, sql: 'S' });
    });
});
