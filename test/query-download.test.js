// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import * as lib from '../app/query-download.js';
import plugin, { downloadButtons, fileStem, canHandOver, saveOnServer } from '../core/plugins/downloads.js';

const { rowFetcher, parseJsonRows, parseCellRows, downloadSql, toCsv, toGeoJson, buildDownload, isDownloadable, restoreSafeIntegers, packedSql, unpackRows } = lib;

/** Rows as packedSql's query answers them. */
const packed = (rows, columns) => [{ packed: { n: rows.length, bytes: 9, rows: rows.map(r => columns.map(c => r[c.column_name] ?? null)) } }];

const COLUMNS = [
    { column_name: 'name', column_type: 'VARCHAR' },
    { column_name: 'h8', column_type: 'UBIGINT' },
    { column_name: 'geom', column_type: 'GEOMETRY(\'OGC:CRS84\')' },
    { column_name: 'outline', column_type: 'GEOMETRY' },
];

describe('rowFetcher', () => {
    it('asks a tool with format json for JSON, passing the call\'s endpoint but not its SQL', async () => {
        const run = vi.fn(async () => '[{"a":1}]');
        const tool = { inputSchema: { properties: { sql_query: {}, format: { enum: ['markdown', 'json'] } } } };
        const rows = await rowFetcher(tool, run, { sql_query: 'SELECT 2', s3_scope: 's3://b' })('SELECT 1');
        expect(rows).toEqual([{ a: 1 }]);
        expect(run).toHaveBeenCalledWith('SELECT 1', { s3_scope: 's3://b', format: 'json' });
    });

    it('wraps the SQL in to_json for a tool without it, as geo-query is', async () => {
        const run = vi.fn(async () => '| rows |\n|:--|\n| [{"a":"x|y"}] |');
        const rows = await rowFetcher({ inputSchema: { properties: { sql_query: {} } } }, run)('SELECT 1;  ');
        expect(rows).toEqual([{ a: 'x|y' }]);
        expect(run.mock.calls[0][0]).toBe('SELECT to_json(array_agg(__r)) AS rows FROM (\nSELECT 1\n) __r');
    });
});

describe('parsing rows', () => {
    it('reads no rows from either form', () => {
        expect(parseJsonRows('null')).toEqual([]);
        expect(parseJsonRows('[]')).toEqual([]);
        expect(parseCellRows('| rows |\n|:--|\n|  |')).toEqual([]);
        expect(parseCellRows('| rows |\n|---|\n| null |')).toEqual([]);
        expect(parseCellRows('No results found.')).toEqual([]);
    });

    it('turns an error the tool returned as text into a failure', () => {
        expect(() => parseJsonRows('SQL Error: Catalog Error: no table x')).toThrow('Catalog Error');
        expect(() => parseCellRows('SQL Error: Binder Error')).toThrow('Binder Error');
        expect(() => parseJsonRows('{"a":1}')).toThrow();
    });
});

describe('downloadSql', () => {
    it('casts 64-bit integers to text and writes geometry as GeoJSON or WKT', () => {
        expect(downloadSql('SELECT * FROM t -- note', COLUMNS, 'geojson', 10)).toBe(
            'SELECT * REPLACE (CAST("h8" AS VARCHAR) AS "h8", ST_AsGeoJSON("geom") AS "geom", ST_AsText("outline") AS "outline") '
            + 'FROM (\nSELECT * FROM t -- note\n) __d LIMIT 11');
        expect(downloadSql('SELECT 1', COLUMNS, 'csv', 10)).toContain('ST_AsText("geom") AS "geom", ST_AsText("outline")');
    });

    it('leaves a query with nothing to convert alone, and quotes odd names', () => {
        expect(downloadSql('SELECT 1 AS a', [{ column_name: 'a', column_type: 'INTEGER' }], 'csv', 5)).toBe('SELECT * FROM (\nSELECT 1 AS a\n) __d LIMIT 6');
        expect(downloadSql('q', [{ column_name: 'a"b', column_type: 'BIGINT' }], 'csv', 5)).toContain('CAST("a""b" AS VARCHAR) AS "a""b"');
    });
});

describe('files', () => {
    it('writes CSV in column order, quoting where needed and nested values as JSON', () => {
        const csv = toCsv([
            { b: 'plain', a: 1 },
            { a: null, b: 'has, comma "and" quotes' },
            { a: 3, b: [1, 2] },
            { a: 4, b: 'line\nbreak' },
        ], ['a', 'b']);
        expect(csv).toBe('a,b\r\n1,plain\r\n,"has, comma ""and"" quotes"\r\n3,"[1,2]"\r\n4,"line\nbreak"\r\n');
    });

    it('writes a FeatureCollection with the other columns as properties', () => {
        const fc = JSON.parse(toGeoJson([
            { name: 'a', geom: { type: 'Point', coordinates: [1, 2] } },
            { name: 'b', geom: '{"type":"Point","coordinates":[3,4]}' },
            { name: 'c', geom: null },
        ], 'geom'));
        expect(fc.type).toBe('FeatureCollection');
        expect(fc.features.map(f => f.geometry?.coordinates ?? null)).toEqual([[1, 2], [3, 4], null]);
        expect(fc.features[0].properties).toEqual({ name: 'a' });
    });
});

describe('buildDownload', () => {
    const fetcher = (rows) => vi.fn(async (sql) => (sql.startsWith('DESCRIBE') ? COLUMNS : packed(rows, COLUMNS)));

    it('describes the query, then fetches its rows with the columns converted', async () => {
        const fetchRows = fetcher([{ name: 'x', h8: '617700169958293503', geom: { type: 'Point', coordinates: [0, 0] }, outline: 'POINT (0 0)' }]);
        const res = await buildDownload(fetchRows, 'SELECT * FROM t', 'geojson');
        expect(fetchRows.mock.calls[0][0]).toBe('DESCRIBE SELECT * FROM (\nSELECT * FROM t\n) __d');
        expect(res).toMatchObject({ ok: true, rows: 1, truncated: false, ext: 'geojson', mime: 'application/geo+json' });
        expect(JSON.parse(res.text).features[0].properties).toEqual({ name: 'x', h8: '617700169958293503', outline: 'POINT (0 0)' });
    });

    it('keeps 64-bit integers that a number cannot hold as text, and the rest as numbers', async () => {
        const columns = [{ column_name: 'n', column_type: 'BIGINT' }, { column_name: 'h8', column_type: 'UBIGINT' }, { column_name: 's', column_type: 'VARCHAR' }];
        const fetchRows = vi.fn(async (sql) => (sql.startsWith('DESCRIBE') ? columns
            : packed([{ n: '42', h8: '617700169958293503', s: '7' }, { n: '-9007199254740993', h8: null, s: 'x' }], columns)));
        const res = await buildDownload(fetchRows, 'SELECT 1', 'csv');
        expect(res.text).toBe('n,h8,s\r\n42,617700169958293503,7\r\n-9007199254740993,,x\r\n');
        expect(restoreSafeIntegers([{ n: '42', s: '7' }], ['n'])).toEqual([{ n: 42, s: '7' }]);
    });

    it('keeps the first rows of a larger result and says so', async () => {
        const res = await buildDownload(fetcher([{ name: 'a' }, { name: 'b' }, { name: 'c' }]), 'SELECT 1', 'csv', { limit: 2 });
        expect(res).toMatchObject({ ok: true, rows: 2, truncated: true, ext: 'csv' });
        expect(res.text.split('\r\n')[2]).toBe('b,,,');
    });

    it('refuses GeoJSON without a geometry column, and reports a failed query', async () => {
        const noGeom = vi.fn(async () => [{ column_name: 'a', column_type: 'INTEGER' }]);
        expect(await buildDownload(noGeom, 'SELECT 1', 'geojson')).toMatchObject({ ok: false, error: expect.stringMatching(/no geometry column/) });
        expect(noGeom).toHaveBeenCalledTimes(1);
        const failing = async () => { throw new Error('HTTP 500'); };
        expect(await buildDownload(failing, 'SELECT 1', 'csv')).toEqual({ ok: false, error: 'HTTP 500' });
    });
});

describe('packed rows', () => {
    it('asks for the rows as arrays, and leaves them out over a size or row limit only when told to', () => {
        const cols = [{ column_name: 'a "b"', column_type: 'VARCHAR' }];
        const sql = packedSql('SELECT 1;', cols, 'csv', 5);
        expect(sql).toContain('json_array("a ""b""")');
        expect(sql).toMatch(/LIMIT 6/);
        expect(sql).not.toMatch(/CASE/);
        expect(packedSql('SELECT 1', cols, 'csv', 5, 1000)).toMatch(/CASE WHEN count\(\*\) <= 5 AND .* <= 1000 THEN/);
    });

    it('reads them back as objects, from an object or its text, with none or too many told apart', () => {
        const cols = [{ column_name: 'a' }, { column_name: 'b' }];
        const p = { n: 1, bytes: 5, rows: [[1, null]] };
        expect(unpackRows([{ packed: p }], cols)).toEqual({ n: 1, bytes: 5, rows: [{ a: 1, b: null }] });
        expect(unpackRows([{ packed: JSON.stringify(p) }], cols).rows).toEqual([{ a: 1, b: null }]);
        expect(unpackRows([{ packed: { n: 0, bytes: 0, rows: null } }], cols).rows).toEqual([]);
        expect(unpackRows([{ packed: { n: 9, bytes: 99, rows: null } }], cols)).toEqual({ n: 9, bytes: 99, rows: null });
        expect(() => unpackRows([], cols)).toThrow(/returned nothing/);
    });
});

describe('a result too large for the page, saved by the server (SchmidtDSE/geo-query#388)', () => {
    const client = {};
    const result = { name: 'offer_download', success: true, args: { sql: 'SELECT * FROM t', title: 'Sites' } };
    const offers = new Map([['SELECT * FROM t', { sql: 'SELECT * FROM t', geometry: true }]]);
    const setup = (exported) => {
        const calls = [];
        const execute = vi.fn(async (name, args) => {
            calls.push([name, args]);
            if (name === 'export_results') return exported;
            if (args.sql_query.includes('DESCRIBE')) return { success: true, result: '[{"column_name":"a","column_type":"INTEGER"}]' };
            const rows = args.sql_query.includes('CASE WHEN') ? null : [[1], [2]];
            return { success: true, result: JSON.stringify([{ packed: { n: 2, bytes: 5e7, rows } }]) };
        });
        const query = { mcpClient: client, inputSchema: { properties: { sql_query: {}, format: { enum: ['json'] } } } };
        const tools = { tools: new Map([['query', query], ['export_results', { mcpClient: client }]]), execute };
        const save = vi.fn();
        return { calls, save, tools, els: downloadButtons(result, { tools, offers, lib, doc: document, save }).slice(1) };
    };

    it('gives the server\'s link in place of a file', async () => {
        const { els, save, calls } = setup({ success: true, result: 'Saved 45,811 rows as CSV: https://b/exports/x-0f.csv\nGive the user this link. It expires in 30 days.' });
        els[0].click();
        await vi.waitFor(() => expect(els[2].querySelector('a')).toBeTruthy());
        expect(els[2].querySelector('a').href).toBe('https://b/exports/x-0f.csv');
        expect(els[2].textContent).toBe('Download the CSV file (45,811 rows). Anyone with this link can open it; it expires in 30 days.');
        expect(calls.at(-1)).toEqual(['export_results', { sql: 'SELECT * FROM t', format: 'csv', title: 'Sites' }]);
        expect(save).not.toHaveBeenCalled();
        expect(els[0].disabled).toBe(false);
    });

    it('a private app\'s link is said to work only for people signed in', async () => {
        const { els } = setup({ success: true, result: 'Saved 12 rows as CSV: https://app/api/exports/a/x-0f.csv\nOnly people signed in to this app can open this link. It expires in 30 days.' });
        els[0].click();
        await vi.waitFor(() => expect(els[2].querySelector('a')).toBeTruthy());
        expect(els[2].textContent).toBe('Download the CSV file (12 rows). Only people signed in to this app can open it; it expires in 30 days.');
    });

    it('builds the file in the page after all when the tool refuses', async () => {
        for (const refusal of [{ success: true, result: 'SQL Error: exports are not available yet for apps with private data. See https://x/y' }, { success: false, result: 'down' }]) {
            const { els, save } = setup(refusal);
            els[0].click();
            await vi.waitFor(() => expect(save).toHaveBeenCalled());
            expect(save.mock.calls[0][0]).toBe('a\r\n1\r\n2\r\n');
            expect(els[2].textContent).toBe('2 rows.');
        }
        expect(await saveOnServer({ execute: async () => { throw new Error('x'); } }, 'SELECT 1', 'csv')).toBeNull();
    });

    it('needs the tool on the server the query ran on, with no endpoint of its own', () => {
        const { tools } = setup(null);
        expect(canHandOver(tools, { sql_query: 'x', s3_endpoint: null })).toBe(true);
        expect(canHandOver(tools, { s3_endpoint: 'minio.example' })).toBe(false);
        expect(canHandOver({ tools: new Map([['query', { mcpClient: {} }], ['export_results', { mcpClient: client }]]) })).toBe(false);
        expect(canHandOver({ tools: new Map([['query', {}]]) })).toBe(false);
    });
});

describe('downloads plugin', () => {
    const queryTool = { inputSchema: { properties: { sql_query: {}, s3_endpoint: {}, format: { enum: ['markdown', 'json'] } } } };
    const COLS = { plain: '[{"column_name":"a","column_type":"INTEGER"}]', geo: '[{"column_name":"a","column_type":"INTEGER"},{"column_name":"g","column_type":"GEOMETRY"}]' };
    const engine = (cols = COLS.plain) => vi.fn(async (name, args) => ({
        success: true,
        result: args.sql_query.startsWith('DESCRIBE') ? cols : '[{"packed":{"n":2,"bytes":6,"rows":[[1],[2]]}}]',
    }));
    const start = async (execute = engine(), extra = {}) => {
        let ready, action;
        const tools = { tools: new Map([['query', queryTool]]), execute, registerLocal: (t) => tools.tools.set(t.name, t) };
        const ctx = { tools, onReady: (fn) => { ready = fn; }, ...extra };
        await plugin.setup(ctx, { max_rows: 10 });
        const ui = { currentTurn: null, addResultAction: (fn) => { action = fn; } };
        ready({ ui });
        const offer = async (args) => ({ name: 'offer_download', success: true, source: 'local', args, result: await tools.tools.get('offer_download').execute(args) });
        return { ui, ctx, tools, offer, action: (r) => action(r), ready };
    };
    const args = { sql: 'SELECT * FROM t', title: 'Parks in Napa', s3_endpoint: 'minio.example' };

    it('shows nothing for a query, while the agent works or after (SchmidtDSE/glen#741)', async () => {
        const { ui, action } = await start();
        const query = { name: 'query', success: true, sqlQuery: 'SELECT 1', result: '| a |\n|--|\n| 1 |', args: { sql_query: 'SELECT 1' } };
        ui.currentTurn = {};
        expect(action(query)).toBeNull();
        ui.currentTurn = null;
        expect(action(query)).toBeNull();
    });

    it('shows an offer under the answer only, never in the steps', async () => {
        const { ui, action, offer } = await start();
        const r = await offer(args);
        expect(r.result).toBe('Download buttons for CSV will appear under your answer. Columns: a. There is no GEOMETRY column, so no GeoJSON.');
        ui.currentTurn = {};
        expect(action(r)).toBeNull();
        ui.currentTurn = null;
        expect(action(r).map(e => e.textContent)).toEqual(['Parks in Napa', 'CSV', '']);
    });

    it('has a GeoJSON button when the result has a geometry', async () => {
        const { action, offer } = await start(engine(COLS.geo));
        const r = await offer(args);
        expect(r.result).toMatch(/^Download buttons for CSV and GeoJSON will appear/);
        expect(action(r).map(e => e.textContent)).toEqual(['Parks in Napa', 'CSV', 'GeoJSON', '']);
    });

    it('runs the query and saves the file, with the call\'s endpoint', async () => {
        const execute = engine();
        const { tools, offer } = await start(execute);
        const r = await offer(args);
        const save = vi.fn();
        const els = downloadButtons(r, { tools, offers: new Map([[args.sql, { sql: args.sql, geometry: false }]]), lib, doc: document, save, now: () => new Date(2026, 10, 24, 9, 5) });
        els[1].click();
        await vi.waitFor(() => expect(save).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith('a\r\n1\r\n2\r\n', 'query-2026-11-24-0905.csv', 'text/csv');
        for (const [, sent] of execute.mock.calls) expect(sent).toMatchObject({ format: 'json', s3_endpoint: 'minio.example' });
        expect(els[2].textContent).toBe('2 rows.');
        expect(els[1].disabled).toBe(false);
    });

    it('tells the agent of SQL that does not run, and offers nothing', async () => {
        const { action, offer, tools } = await start(vi.fn(async () => ({ success: true, result: 'SQL Error: no such column b' })));
        const r = await offer(args);
        expect(r.result).toMatch(/^Error: SQL Error: no such column b/);
        expect(action(r)).toBeNull();
        expect(await tools.tools.get('offer_download').execute({ title: 'x' })).toMatch(/^Error: give the SELECT/);
        tools.tools.delete('query');
        expect((await offer(args)).result).toMatch(/^Error: the query tool is not available/);
    });

    it('fills in the page\'s tokens when it is offered, so a later change does not alter the file', async () => {
        const execute = engine();
        let year = 2020;
        const scope = { fill: (sql) => sql.replace('{{YEAR}}', year), whyUnbound: () => 'no' };
        const { offer, action } = await start(execute, { scope });
        const r = await offer({ sql: 'SELECT {{YEAR}} AS a', title: 'Year' });
        year = 2025;
        URL.createObjectURL = vi.fn(() => 'blob:x');
        URL.revokeObjectURL = vi.fn();
        HTMLAnchorElement.prototype.click = vi.fn();
        const els = action(r);
        els[1].click();
        await vi.waitFor(() => expect(els[2].textContent).toBe('2 rows.'));
        expect(execute).toHaveBeenCalledTimes(3);
        for (const [, sent] of execute.mock.calls) expect(sent.sql_query).toContain('SELECT 2020 AS a');
    });

    it('registers no tool on a harness without result actions, and warns', async () => {
        const { tools, ready } = await start();
        tools.tools.delete('offer_download');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        ready({ ui: {} });
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/v0\.6\.0/));
        expect(tools.tools.has('offer_download')).toBe(false);
        warn.mockRestore();
    });

    it('adds nothing, and tells the agent nothing, in an app with "downloads": false', async () => {
        const ctx = { config: { downloads: false }, tools: { tools: new Map() }, onReady: vi.fn(), addToolNote: vi.fn() };
        await plugin.setup(ctx, {});
        expect(ctx.onReady).not.toHaveBeenCalled();
        expect(ctx.addToolNote).not.toHaveBeenCalled();
    });

    it('names the file by the time of the download', () => {
        expect(fileStem(new Date(2026, 0, 2, 3, 4))).toBe('query-2026-01-02-0304');
    });
});
