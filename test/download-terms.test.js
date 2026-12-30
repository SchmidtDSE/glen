// @vitest-environment jsdom
// Datasets whose terms allow no download of their records (SchmidtDSE/geo-query#388).
import { describe, it, expect, vi } from 'vitest';
import { readsRows, restrictedDatasets, datasetRead } from '../app/download-terms.js';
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

describe('the download buttons', () => {
    const start = async (config) => {
        let ready, action;
        const notes = {};
        const ctx = {
            tools: { tools: new Map([['query', { inputSchema: { properties: {} } }]]), execute: vi.fn() },
            catalog: { getAll: () => [{ _rawStac: KBA, url: 'https://c/collection.json' }] },
            config, onReady: (fn) => { ready = fn; }, addToolNote: (n, t) => { notes[n] = t; },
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

    it('are not offered on its rows', async () => {
        const { make, note } = await start();
        expect(make(`SELECT * FROM ${HEX}`)).toBeNull();
        expect(make("SELECT * FROM read_parquet('s3://public-x/a.parquet')").children).toHaveLength(3);
        expect(note).toMatch(/The terms of Key Biodiversity Areas do not allow downloading its records/);
    });

    it('appear on every result of a private app, with nothing said of terms', async () => {
        const { make, note } = await start({ downloads: 'private' });
        expect(make(`SELECT * FROM ${HEX}`).querySelector('button').style.display).toBe('');
        expect(note).not.toMatch(/terms/);
    });

    it('stay restricted for any other value of the setting', async () => {
        for (const downloads of [true, 'Private', 'all', undefined]) {
            const { make } = await start({ downloads });
            expect(make(`SELECT * FROM ${HEX}`)).toBeNull();
        }
    });

    it('appear on a summary', async () => {
        const { make } = await start();
        expect(make(summary).querySelector('button').style.display).toBe('');
    });
});
