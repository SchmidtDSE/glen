/**
 * run-query.js — Run SQL through the `query` tool another plugin registered
 * (an MCP server's, from plugins/mcp.js), for glen core's tools that run SQL
 * themselves (render_chart's `sql` path, filter_by_query, downloads) and for
 * plugins, as `ctx.query`.
 */

/**
 * Run SQL through whichever `query` tool is registered, naming the SQL
 * argument as that tool's schema does (`sql_query` on geo-query, `sql` on
 * some servers).
 *
 * @param {Object} tools - the harness ToolRegistry
 * @param {string} sql
 * @param {Object} [extra] - `s3_endpoint` and `s3_scope`, passed when the
 *   query tool takes them
 * @returns {Promise<string>} the tool's result text
 */
export async function runQuery(tools, sql, extra = null) {
    const tool = tools.tools?.get?.('query');
    if (!tool) throw new Error('no query tool is registered; pass data instead, or add an SQL server with plugins/mcp.js');
    const props = tool.inputSchema?.properties || {};
    const key = 'sql_query' in props || !('sql' in props) ? 'sql_query' : 'sql';
    const pass = Object.fromEntries(Object.entries(extra || {}).filter(([k]) => k in props));
    const res = await tools.execute('query', { [key]: sql, ...pass });
    if (!res?.success) throw new Error(String(res?.result ?? 'query failed'));
    return res.result;
}

/** How many of a page's own queries go to the SQL engine at once, unless the app sets `max_queries_in_flight`. */
export const QUERY_MAX_IN_FLIGHT = 3;

/** The most an app may set: the shared MCP server runs 16 queries at once for every app. */
export const QUERY_MAX_IN_FLIGHT_CAP = 16;

/**
 * The app's `max_queries_in_flight`: a whole number from 1 to 16, or the
 * default of 3 for anything else. A report whose queries each take seconds
 * loads in fewer rounds with more, at the cost of more of the server at once.
 */
export function queryLimit(config = {}) {
    const n = config?.max_queries_in_flight;
    return Number.isInteger(n) && n >= 1 ? Math.min(n, QUERY_MAX_IN_FLIGHT_CAP) : QUERY_MAX_IN_FLIGHT;
}

/**
 * `ctx.query`: run a SELECT outside the chat and get its rows, for a plugin
 * that shows SQL results itself (SchmidtDSE/glen#572). It goes through the
 * registered `query` tool, so it reaches whichever SQL engine the app has (an
 * MCP server, or the browser's worker) without a client of its own, and the
 * rows never pass through the model.
 *
 * The tool is looked up on each call, so a plugin may take `ctx.query` at
 * setup whatever the order of plugins in the config; it fails until an SQL
 * plugin has registered `query`. At most `maxInFlight` queries run at once and
 * the rest wait their turn, so a plugin that fires many does not flood the
 * server. The row parser loads on the first call, so a page that never calls
 * it loads no SQL code.
 *
 * Tokens are the caller's: expand the controls' {{TOKEN}}s first with
 * `expand(sql, ctx.params.tokens())` from app/params.js. Rows are parsed as
 * JSON, so a 64-bit integer above 2^53, such as an H3 cell id, loses its last
 * digits: cast it to VARCHAR in the SQL (downloads do this for every column,
 * at the cost of a DESCRIBE first; app/query-download.js).
 *
 * @param {Object} tools - the harness ToolRegistry
 * @param {Object} [opts]
 * @param {number} [opts.maxInFlight]
 * @param {() => Promise<Object>} [opts.load] - loads app/query-download.js (for tests)
 * @returns {(sql: string, extra?: Object) => Promise<Object[]>} rows as objects;
 *   `extra` passes `s3_endpoint` or `s3_scope` when the tool takes them
 */
export function createQuery(tools, { maxInFlight = QUERY_MAX_IN_FLIGHT, load = () => import('../app/query-download.js') } = {}) {
    const limit = Math.max(1, maxInFlight);
    let running = 0;
    const waiting = [];
    const acquire = () => (running < limit ? (running++, Promise.resolve()) : new Promise(resolve => waiting.push(resolve)));
    // A finished query hands its place straight to the next in line.
    const release = () => { const next = waiting.shift(); if (next) next(); else running--; };
    return async function query(sql, extra = {}) {
        if (typeof sql !== 'string' || !sql.trim()) throw new Error('query needs SQL text');
        await acquire();
        try {
            const tool = tools.tools?.get?.('query');
            if (!tool) throw new Error('no query tool is registered; add an SQL server with plugins/mcp.js');
            const { rowFetcher } = await load();
            return await rowFetcher(tool, (s, e) => runQuery(tools, s, e), extra)(sql);
        } finally {
            release();
        }
    };
}

/** How long `ctx.callTool` waits for a tool to be registered, as an optional server connects in the background. */
export const CALL_TOOL_WAIT_MS = 15000;

/**
 * `ctx.callTool`: call a tool another plugin registered, from the page
 * rather than the chat (SchmidtDSE/glen#585), such as a tab calling the
 * tools of an MCP server the app lists in plugins/mcp.js's `servers`. The
 * page and the agent share the one connection, and what the page can call
 * the agent can too. See docs/design/v5-extensions.md.
 *
 * An optional server connects in the background, so a tool not registered
 * yet is waited for, up to `waitMs`. The harness's client sends a call once
 * more after a timeout, so a tool that starts long work should be safe to
 * call twice (hexsdm's `fit_sdm` returns the stored run for the same request).
 *
 * @param {Object} tools - the harness ToolRegistry
 * @param {Object} [opts]
 * @param {number} [opts.waitMs]
 * @param {(ms: number) => Promise<void>} [opts.sleep] - for tests
 * @returns {(name: string, args?: Object) => Promise<string>} the tool's
 *   result text (parse JSON yourself); throws the tool's error
 */
export function createCallTool(tools, { waitMs = CALL_TOOL_WAIT_MS, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
    const step = 250;
    return async function callTool(name, args = {}) {
        if (typeof name !== 'string' || !name) throw new Error('callTool needs a tool name');
        for (let waited = 0; !tools.tools?.get?.(name); waited += step) {
            if (waited >= waitMs) {
                throw new Error(`no tool "${name}" is registered: its server may be down, or not listed in plugins/mcp.js's servers`);
            }
            await sleep(step);
        }
        const res = await tools.execute(name, args ?? {});
        if (!res?.success) throw new Error(String(res?.result ?? `${name} failed`));
        return res.result;
    };
}
