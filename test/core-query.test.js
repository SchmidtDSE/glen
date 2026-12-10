import { describe, it, expect } from 'vitest';
import { createQuery, queryLimit, QUERY_MAX_IN_FLIGHT } from '../core/run-query.js';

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
