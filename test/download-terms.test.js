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

describe('offer_download', () => {
    const start = async (config) => {
        let ready;
        const execute = vi.fn(async () => ({ success: true, result: '| rows |\n|---|\n| [{"column_name":"a","column_type":"INTEGER"}] |' }));
        const tools = { tools: new Map([['query', { inputSchema: { properties: {} } }]]), execute, registerLocal: (t) => tools.tools.set(t.name, t) };
        const ctx = {
            tools, catalog: { getAll: () => [{ _rawStac: KBA, url: 'https://c/collection.json' }] },
            config, onReady: (fn) => { ready = fn; },
        };
        await plugin.setup(ctx, {});
        ready({ ui: { addResultAction: vi.fn() } });
        const tool = tools.tools.get('offer_download');
        return { offer: (sql) => tool.execute({ sql, title: 'x' }), description: tool.description, execute };
    };

    it('is refused for its rows, before any query runs', async () => {
        const { offer, description, execute } = await start();
        expect(await offer(`SELECT * FROM ${HEX}`)).toMatch(/^Error: Not exported: .*Key Biodiversity Areas, whose terms do not allow downloads/);
        expect(execute).not.toHaveBeenCalled();
        expect(await offer("SELECT * FROM read_parquet('s3://public-x/a.parquet')")).toMatch(/^Download buttons for CSV/);
        expect(description).toMatch(/The terms of Key Biodiversity Areas do not allow downloading its records/);
    });

    it('is allowed for every result of a private app, with nothing said of terms', async () => {
        const { offer, description } = await start({ downloads: 'private' });
        expect(await offer(`SELECT * FROM ${HEX}`)).toMatch(/^Download buttons/);
        expect(description).not.toMatch(/terms/);
    });

    it('stays restricted for any other value of the setting', async () => {
        for (const downloads of [true, 'Private', 'all', undefined]) {
            expect(await (await start({ downloads })).offer(`SELECT * FROM ${HEX}`)).toMatch(/^Error/);
        }
    });

    it('is allowed for a summary', async () => {
        expect(await (await start()).offer(`SELECT iso, count(*) FROM ${HEX} GROUP BY iso`)).toMatch(/^Download buttons/);
    });
});
