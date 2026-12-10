import { describe, it, expect } from 'vitest';
import { createQuery, createCallTool, queryLimit, QUERY_MAX_IN_FLIGHT, CALL_TOOL_WAIT_MS } from '../core/run-query.js';

/** A registry with one `query` tool whose execute the test supplies. */
function registry(execute, properties = { sql_query: {}, format: { enum: ['markdown', 'json'] } }) {
    const tools = new Map([['query', { name: 'query', inputSchema: { properties } }]]);
    return { tools, execute: (name, args) => execute(args) };
}

describe('ctx.query (SchmidtDSE/glen#572)', () => {
    it('returns rows from a tool that answers in JSON', async () => {
        const calls = [];
        const query = createQuery(registry(async (args) => {
            calls.push(args);
            return { success: true, result: '[{"n":1},{"n":2}]' };
        }));
        expect(await query('SELECT n FROM t')).toEqual([{ n: 1 }, { n: 2 }]);
        expect(calls).toEqual([{ sql_query: 'SELECT n FROM t', format: 'json' }]);
    });

    it('wraps the SQL in one JSON cell for a server without the JSON format, under its own argument name', async () => {
        const calls = [];
        const query = createQuery(registry(async (args) => {
            calls.push(args);
            return { success: true, result: '| rows |\n|---|\n| [{"name":"Lynx"}] |' };
        }, { sql: {} }));
        expect(await query('SELECT name FROM species;')).toEqual([{ name: 'Lynx' }]);
        expect(calls[0].sql).toMatch(/^SELECT to_json\(array_agg\(__r\)\) AS rows FROM \(\nSELECT name FROM species\n\) __r$/);
    });

    it('passes on the arguments the tool takes', async () => {
        let seen;
        const query = createQuery(registry(async (args) => { seen = args; return { success: true, result: '[]' }; },
            { sql_query: {}, s3_endpoint: {}, format: { enum: ['json'] } }));
        await query('SELECT 1', { s3_endpoint: 'minio.example.org', other: 'x' });
        expect(seen).toEqual({ sql_query: 'SELECT 1', s3_endpoint: 'minio.example.org', format: 'json' });
    });

    it('returns no rows for an empty result', async () => {
        const query = createQuery(registry(async () => ({ success: true, result: 'null' })));
        expect(await query('SELECT 1 WHERE false')).toEqual([]);
    });

    it('throws the error the tool returns', async () => {
        const query = createQuery(registry(async () => ({ success: false, result: 'Catalog Error: Table t does not exist' })));
        await expect(query('SELECT * FROM t')).rejects.toThrow(/Table t does not exist/);
    });

    it('fails clearly with no query tool, and finds one registered later', async () => {
        const tools = { tools: new Map(), execute: async () => ({ success: true, result: '[{"n":1}]' }) };
        const query = createQuery(tools);
        await expect(query('SELECT 1')).rejects.toThrow(/no query tool is registered/);
        tools.tools.set('query', { inputSchema: { properties: { sql_query: {}, format: { enum: ['json'] } } } });
        expect(await query('SELECT 1')).toEqual([{ n: 1 }]);
    });

    it('refuses empty SQL', async () => {
        const query = createQuery(registry(async () => ({ success: true, result: '[]' })));
        await expect(query('  ')).rejects.toThrow(/needs SQL/);
    });

    it(`runs at most ${QUERY_MAX_IN_FLIGHT} at once and queues the rest, through failures`, async () => {
        let running = 0, peak = 0;
        const query = createQuery(registry(async (args) => {
            running++;
            peak = Math.max(peak, running);
            await new Promise(r => setTimeout(r, 5));
            running--;
            if (args.sql_query === 'SELECT 3') return { success: false, result: 'boom' };
            return { success: true, result: `[{"q":"${args.sql_query}"}]` };
        }));
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => query(`SELECT ${i}`)));
        expect(peak).toBe(QUERY_MAX_IN_FLIGHT);
        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(7);
        expect(results[3].status).toBe('rejected');
        expect(results[7].value).toEqual([{ q: 'SELECT 7' }]);
    });

    it('takes the app\'s max_queries_in_flight from 1 to 16, and 3 for anything else', async () => {
        expect(queryLimit({})).toBe(QUERY_MAX_IN_FLIGHT);
        expect(queryLimit({ max_queries_in_flight: 8 })).toBe(8);
        expect(queryLimit({ max_queries_in_flight: 40 })).toBe(16);
        for (const bad of [0, -2, 2.5, '8', null]) expect(queryLimit({ max_queries_in_flight: bad })).toBe(QUERY_MAX_IN_FLIGHT);
        let running = 0, peak = 0;
        const query = createQuery(registry(async () => {
            running++;
            peak = Math.max(peak, running);
            await new Promise(r => setTimeout(r, 5));
            running--;
            return { success: true, result: '[]' };
        }), { maxInFlight: queryLimit({ max_queries_in_flight: 8 }) });
        await Promise.all(Array.from({ length: 12 }, (_, i) => query(`SELECT ${i}`)));
        expect(peak).toBe(8);
    });

    it('loads the row parser only when first called', async () => {
        let loads = 0;
        const query = createQuery(registry(async () => ({ success: true, result: '[]' })), {
            load: () => { loads++; return import('../app/query-download.js'); },
        });
        expect(loads).toBe(0);
        await query('SELECT 1');
        expect(loads).toBe(1);
    });
});

describe('ctx.callTool (SchmidtDSE/glen#585)', () => {
    const fitTool = () => ({ tools: new Map([['fit_sdm', { name: 'fit_sdm' }]]), calls: [] });

    it('calls a registered tool with its arguments and gives back its text', async () => {
        const reg = fitTool();
        reg.execute = async (name, args) => { reg.calls.push([name, args]); return { success: true, result: '{"status":"done"}' }; };
        const callTool = createCallTool(reg);
        expect(JSON.parse(await callTool('fit_sdm', { occurrences: { gbif: { species: 'Lynx pardinus' } } }))).toEqual({ status: 'done' });
        expect(reg.calls).toEqual([['fit_sdm', { occurrences: { gbif: { species: 'Lynx pardinus' } } }]]);
        await callTool('fit_sdm');
        expect(reg.calls[1]).toEqual(['fit_sdm', {}]);
    });

    it('throws the error the tool returns', async () => {
        const reg = fitTool();
        reg.execute = async () => ({ success: false, result: 'Error executing fit_sdm: too few records' });
        await expect(createCallTool(reg)('fit_sdm', {})).rejects.toThrow('too few records');
    });

    it('waits for a tool an optional server registers late, and gives up after the wait', async () => {
        const reg = { tools: new Map(), execute: async () => ({ success: true, result: 'ok' }) };
        let slept = 0;
        const sleep = async (ms) => { slept += ms; if (slept >= 1000) reg.tools.set('list_sdm_algorithms', {}); };
        expect(await createCallTool(reg, { sleep })('list_sdm_algorithms')).toBe('ok');
        expect(slept).toBe(1000);

        let waited = 0;
        const never = createCallTool({ tools: new Map(), execute: async () => ({}) }, { sleep: async (ms) => { waited += ms; } });
        await expect(never('fit_sdm')).rejects.toThrow(/no tool "fit_sdm" is registered/);
        expect(waited).toBe(CALL_TOOL_WAIT_MS);
        await expect(never('')).rejects.toThrow('callTool needs a tool name');
    });
});
