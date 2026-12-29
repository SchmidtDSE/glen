// @vitest-environment jsdom
// Datasets whose terms allow no download of their records (SchmidtDSE/geo-query#388).
import { describe, it, expect, vi } from 'vitest';
import { readsRows, restrictedDatasets, datasetRead, exportCheckUrl, createExportCheck } from '../app/download-terms.js';
import plugin from '../core/plugins/downloads.js';

const KBA = {
    id: 'kba/sites', title: 'Key Biodiversity Areas', 'glen:download': false,
    assets: {
        parquet: { href: 'https://s3-west.nrp-nautilus.io/public-kba/kba-2026-03/sites.parquet' },
        hex: { href: 'https://s3-west.nrp-nautilus.io/public-kba/kba-2026-03/sites/hex/h0=*/data_0.parquet' },
        parcels: { href: 'https://data.example.org/private/parcels.parquet' },
    },
};
const HEX = "read_parquet('s3://public-kba/kba-2026-03/sites/hex/h0=*/data_0.parquet')";

describe('rows or a summary', () => {
    it.each([
        ['SELECT * FROM t', true],
        ['SELECT DISTINCT name FROM t LIMIT 5', true],
        ['SELECT country, count(*) FROM t GROUP BY country', false],
        ['SELECT sum(area) FROM t', false],
        ['SELECT COUNT (*) FROM t', false],
        ['WITH c AS (SELECT iso, ST_Union_Agg(geom) g FROM t) SELECT * FROM c', false],
        ['SELECT *, row_number() OVER (ORDER BY a), sum(a) OVER (PARTITION BY b) FROM t', true],
        ['SELECT sum(a * (b + 1)) FILTER (WHERE (c > 1)) OVER () FROM t', true],
        ['SELECT sum(a) FILTER (WHERE c > 1) FROM t', false],
        ["SELECT name -- count(*) group by\n, 'sum(x)' AS note /* max(a) */ FROM t", true],
        ['SELECT "count(" FROM t', true],
        ['SELECT greatest(a, b), account(c) FROM t', true],
    ])('%s', (sql, rows) => expect(readsRows(sql)).toBe(rows));
});

describe('whether a query reads a restricted dataset', () => {
    const flagged = restrictedDatasets([KBA, { id: 'open', assets: { a: { href: 'https://s3-west.nrp-nautilus.io/public-x/a.parquet' } } }, { id: 'yes', 'glen:download': true }, null]);
    it('takes only the flagged ones', () => expect(flagged.map(d => d.id)).toEqual(['kba/sites']));
    it.each([
        [`SELECT * FROM ${HEX}`, true],
        ["FROM read_parquet('s3://public-kba/kba-2026-03/sites/hex/h0=577/data_0.parquet')", true],
        ["FROM read_parquet('s3://public-kba/**/*.parquet')", true],
        ["FROM read_parquet('https://s3-west.nrp-nautilus.io/public-kba/kba-2026-03/sites.parquet')", true],
        ["FROM read_parquet('s3://private/parcels.parquet')", true],
        ["FROM read_parquet('s3://public-x/a.parquet')", false],
        ["FROM read_parquet('s3://public-kba/other/x.parquet')", false],
        ["SELECT 'kba' FROM t -- 's3://public-kba/kba-2026-03/sites.parquet'", false],
    ])('%s', (sql, yes) => expect(!!datasetRead(sql, flagged)).toBe(yes));
});

describe('the server\'s check', () => {
    it('sits beside the MCP endpoint', () => {
        expect(exportCheckUrl('https://app/api/mcp')).toBe('https://app/api/exports/check');
        expect(exportCheckUrl('https://h/mcp/')).toBe('https://h/exports/check');
        expect(exportCheckUrl('https://h/other')).toBeNull();
    });
    it('says no only when the server does', async () => {
        const ask = (res) => createExportCheck({ url: 'https://h/exports/check', headers: () => ({ Authorization: 'x' }), fetchImpl: res })('SELECT 1');
        const no = vi.fn(async () => ({ ok: true, json: async () => ({ allowed: false }) }));
        expect(await ask(no)).toBe(false);
        expect(no.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'x' }, body: '{"sql":"SELECT 1"}' });
        expect(await ask(async () => ({ ok: true, json: async () => ({ allowed: true }) }))).toBe(true);
        expect(await ask(async () => ({ ok: false }))).toBe(true);
        expect(await ask(async () => ({ ok: true, json: async () => { throw new Error('a page, not JSON'); } }))).toBe(true);
        expect(await ask(async () => { throw new Error('offline'); })).toBe(true);
    });
});

describe('the download buttons', () => {
    const start = async (checkExport, config) => {
        let ready, action;
        const notes = {};
        const ctx = {
            tools: { tools: new Map([['query', { inputSchema: { properties: {} } }]]), execute: vi.fn() },
            catalog: { getAll: () => [{ _rawStac: KBA, url: 'https://c/collection.json' }] },
            config, checkExport, onReady: (fn) => { ready = fn; }, addToolNote: (n, t) => { notes[n] = t; },
        };
        await plugin.setup(ctx, {});
        ready({ ui: { addResultAction: (fn) => { action = fn; } } });
        const make = (sql) => {
            const els = action({ name: 'query', success: true, sqlQuery: sql, result: '| a |\n|---|\n| 1 |', args: { sql_query: sql } });
            if (!els) return null;
            const bar = document.createElement('div');
            bar.className = 'tool-result-actions';
            bar.append(...els);
            document.body.appendChild(bar);
            return bar;
        };
        return { make, note: notes.query(() => false) };
    };
    const summary = `SELECT iso, count(*) FROM ${HEX} GROUP BY iso`;

    it('are not offered on its rows, with no question to the server', async () => {
        const check = vi.fn();
        const { make, note } = await start(check);
        expect(make(`SELECT * FROM ${HEX}`)).toBeNull();
        expect(make("SELECT * FROM read_parquet('s3://public-x/a.parquet')").children).toHaveLength(3);
        expect(check).not.toHaveBeenCalled();
        expect(note).toMatch(/The terms of Key Biodiversity Areas do not allow downloading its records/);
    });

    it('appear on a summary once the server agrees, asked once', async () => {
        const check = vi.fn(async () => true);
        const { make } = await start(check);
        const bars = [make(summary), make(summary)];
        expect(bars[0].querySelector('button').style.display).toBe('none');
        await vi.waitFor(() => expect(bars[1].querySelector('button').style.display).toBe(''));
        expect(check).toHaveBeenCalledTimes(1);
    });

    it('go, with their bar, when the server says it is rows after all', async () => {
        const { make } = await start(async () => false);
        const bar = make(summary);
        await vi.waitFor(() => expect(bar.isConnected).toBe(false));
    });

    it('appear on every result of a private app, with nothing said of terms', async () => {
        const check = vi.fn();
        const { make, note } = await start(check, { downloads: 'private' });
        expect(make(`SELECT * FROM ${HEX}`).querySelector('button').style.display).toBe('');
        expect(check).not.toHaveBeenCalled();
        expect(note).not.toMatch(/terms/);
    });

    it('stay restricted for any other value of the setting', async () => {
        for (const downloads of [true, 'Private', 'all', undefined]) {
            const { make } = await start(vi.fn(), { downloads });
            expect(make(`SELECT * FROM ${HEX}`)).toBeNull();
        }
    });

    it('appear on a summary where no server can be asked', async () => {
        const { make } = await start(undefined);
        expect(make(summary).querySelector('button').style.display).toBe('');
    });
});
