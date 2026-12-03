import { describe, it, expect } from 'vitest';
import {
    rewriteHref, routeHint, parquetPath, isQueryableAsset, formatColumns,
    formatParquetAssets, formatCollection, formatItems, pyRepr, pyStr,
} from '../app/stac-details.js';

describe('S3 paths', () => {
    it('rewrites the built-in sources and leaves other hosts alone', () => {
        expect(rewriteHref('https://s3-west.nrp-nautilus.io/public-cpad/cpad.parquet')).toBe('s3://public-cpad/cpad.parquet');
        expect(rewriteHref('https://data.source.coop/cboettig/x.parquet')).toBe('s3://us-west-2.opendata.source.coop/cboettig/x.parquet');
        expect(rewriteHref('https://minio.example.org/b/x.parquet')).toBe('https://minio.example.org/b/x.parquet');
    });

    it('takes an app\'s own sources', () => {
        const sources = [{ https_prefix: 'https://minio.example.org/', s3_prefix: 's3://' }];
        expect(parquetPath('https://minio.example.org/b/hex/', sources)).toEqual({ path: 's3://b/hex/**', hint: null });
    });

    it('derives a routing hint for an unknown host, as the server does', () => {
        expect(routeHint('https://minio.example.org/b/k/x.parquet')).toEqual({ path: 's3://b/k/x.parquet', endpoint: 'minio.example.org', scope: 's3://b' });
        expect(routeHint('https://bkt.s3.us-west-2.amazonaws.com/k.parquet')).toEqual({ path: 's3://bkt/k.parquet', endpoint: 's3.us-west-2.amazonaws.com', scope: 's3://bkt' });
        expect(routeHint('https://host/onlybucket')).toBeNull();
        expect(parquetPath('https://minio.example.org/b/x.parquet').hint.endpoint).toBe('minio.example.org');
    });

    it('treats parquet files and hex directories as queryable, not tiles or rasters', () => {
        expect(isQueryableAsset({ href: 'https://x/a.parquet' })).toBe(true);
        expect(isQueryableAsset({ href: 'https://x/hex/' })).toBe(true);
        expect(isQueryableAsset({ href: 'https://x/a.pmtiles' })).toBe(false);
        expect(isQueryableAsset({ href: 'https://x/a.tif', type: 'image/tiff' })).toBe(false);
    });
});

describe('Python-style values', () => {
    it('prints values as the server did', () => {
        expect(pyRepr([1, 'a', true, null, { k: 'v' }])).toBe("[1, 'a', True, None, {'k': 'v'}]");
        expect(pyStr('mixed (per-row)')).toBe('mixed (per-row)');
        expect(pyStr([8, 6])).toBe('[8, 6]');
    });
});

describe('formatCollection', () => {
    const col = {
        id: 'cpad', title: 'CPAD', description: 'Protected areas.',
        assets: {
            parquet: {
                href: 'https://s3-west.nrp-nautilus.io/public-cpad/cpad.parquet', type: 'application/vnd.apache.parquet',
                title: 'Holdings', 'file:size': 2 * 1024 ** 3,
                'table:columns': [{ name: 'ACCESS_TYP', type: 'string', description: 'Access', values: ['Open', 'No'] }, { name: 'geometry', type: 'binary' }],
            },
            hex: {
                href: 'https://s3-west.nrp-nautilus.io/public-cpad/hex/', type: 'application/vnd.apache.parquet',
                'h3:native_resolution': 10,
                'table:columns': [{ name: 'ACCESS_TYP' }, { name: 'h10', type: 'string' }],
            },
            tiles: { href: 'https://s3-west.nrp-nautilus.io/public-cpad/cpad.pmtiles' },
        },
    };

    it('lists each table once with its columns, and every description once', () => {
        const md = formatCollection(col, { url: 'https://s3-west.nrp-nautilus.io/public-cpad/stac-collection.json' });
        expect(md).toContain('collection_url: `https://s3-west.nrp-nautilus.io/public-cpad/stac-collection.json`');
        expect(md).toContain("  - Holdings (2.00 GiB): `read_parquet('s3://public-cpad/cpad.parquet')`");
        expect(md).toContain("  - hex: `read_parquet('s3://public-cpad/hex/**')`");
        expect(md).toContain('    - h3:native_resolution: 10');
        expect(md).toContain('    - columns (2): `ACCESS_TYP`, `geometry` (binary)');
        expect(md).toContain('    - columns (2): `ACCESS_TYP`, `h10`');   // shorter than how it differs
        expect(md.match(/`ACCESS_TYP` \(string\) — Access/g)).toHaveLength(1);
        expect(md).toContain("      values: ['Open', 'No']");
        expect(md).not.toContain('pmtiles');
        expect(md).not.toContain('Key columns');
    });

    it('describes a table without its own columns by the collection\'s, once (#441)', () => {
        const md = formatCollection({
            id: 'c', assets: { p: { href: 'https://s3-west.nrp-nautilus.io/b/x.parquet' } },
            'table:columns': [{ name: 'GEOID', type: 'string', description: 'Census GEOID' }],
        });
        expect(md).toContain("  - p: `read_parquet('s3://b/x.parquet')`\n    - columns (1): `GEOID`");
        expect(md.match(/Census GEOID/g)).toHaveLength(1);
        expect(md).not.toContain('Key columns');
    });

    it('lists the collection\'s columns as Key columns when it has no tables', () => {
        const md = formatCollection({
            id: 'c', assets: { cog: { href: 'https://s3-west.nrp-nautilus.io/b/x.tif', type: 'image/tiff' } },
            'table:columns': [{ name: 'GEOID', type: 'string' }],
        });
        expect(md).toContain('\nKey columns:\n    - `GEOID` (string)');
    });

    it('lists sub-datasets compactly, including those with no tables', () => {
        const md = formatCollection({ id: 'parent', title: 'Parent', assets: {} }, {
            children: [
                { id: 'a', title: 'A', assets: { p: { href: 'https://s3-west.nrp-nautilus.io/b/a.parquet', 'table:columns': [{ name: 'x' }] } } },
                { id: 'rasters', title: 'Rasters', assets: {} },
            ],
        });
        expect(md).toContain('**Sub-datasets (2):**');
        expect(md).toContain("*A* (`a`):\n  - p: `read_parquet('s3://b/a.parquet')`\n  - columns: call get_stac_details('a')");
        expect(md).toContain("*Rasters* (`rasters`):\n  - columns: call get_stac_details('rasters')");
        expect(md).not.toContain('`x`');
    });

    it('takes descriptions from the collection when the assets list only names and types (#441)', () => {
        const md = formatCollection({
            id: 'fee', 'table:columns': [{ name: 'GAP_Sts', type: 'string', description: 'GAP status', values: ['1', '2'] }],
            assets: {
                parquet: { href: 'https://s3-west.nrp-nautilus.io/b/fee.parquet', 'table:columns': [{ name: 'GAP_Sts', type: 'string' }] },
                hex: { href: 'https://s3-west.nrp-nautilus.io/b/hex/', 'table:columns': [{ name: 'GAP_Sts', type: 'string' }, { name: 'h8', type: 'string' }] },
            },
        });
        expect(md).toContain('    - `GAP_Sts` (string) — GAP status');
        expect(md).toContain("      values: ['1', '2']");
        expect(md).not.toContain('Key columns');
    });

    it('describes an asset without its own list by the collection\'s (#441)', () => {
        const md = formatCollection({
            id: 'wcb', 'table:columns': [{ name: 'ProjectID', type: 'string', description: 'WCB project id' }, { name: 'Acres', type: 'double', description: 'Project acres' }],
            assets: {
                parquet: { href: 'https://s3-west.nrp-nautilus.io/b/wcb.parquet', type: 'application/vnd.apache.parquet' },
                hex: { href: 'https://s3-west.nrp-nautilus.io/b/hex/', 'table:columns': [{ name: 'ProjectID', type: 'string' }, { name: 'h8', type: 'string' }] },
            },
        });
        expect(md).toContain("  - parquet: `read_parquet('s3://b/wcb.parquet')`\n    - columns (2): `ProjectID`, `Acres`");
        expect(md).toContain('    - columns (2): `ProjectID`, `h8`');
        expect(md).toContain('    - `Acres` (double) — Project acres');
    });

    /** SchmidtDSE/glen#565: a wide table's list printed per asset pushed its descriptions past the tool-result cap. */
    describe('wide tables', () => {
        const wide = Array.from({ length: 170 }, (_, i) => ({ name: `column_${i}`, type: 'string', description: `What column ${i} holds, in a sentence of some length.` }));
        const geo = { name: 'geom', type: 'binary' };
        const hexRes = { 'h3:native_resolution': 10, 'h3:parent_resolutions': [9, 8, 0] };

        it('lists the columns once, and a hex table by how it differs', () => {
            const h3 = ['h10', 'h9', 'h8', 'h0'].map(name => ({ name, type: 'uint64' }));
            const md = formatCollection({
                id: 'parcels', 'table:columns': wide,
                assets: {
                    parquet: { title: 'Parcels', href: 'https://s3-west.nrp-nautilus.io/b/p.parquet', 'table:columns': [...wide, geo] },
                    hex: { href: 'https://s3-west.nrp-nautilus.io/b/hex/h0=*/data_0.parquet', ...hexRes, 'table:columns': [...wide, ...h3] },
                    weights: { href: 'https://s3-west.nrp-nautilus.io/b/w/h0=*/data_0.parquet', ...hexRes, 'table:columns': [wide[0], ...h3] },
                },
            });
            expect(md.match(/`column_17`/g)).toHaveLength(2);   // the first list, and its description
            expect(md).toContain('    - columns: as Parcels, plus `h10`, `h9`, `h8`, `h0`, without `geom` (binary)');
            expect(md).toContain('    - columns (5): `column_0`, `h10`, `h9`, `h8`, `h0`');
            expect(md).toContain('`column_169` (string) — What column 169 holds');
            // the descriptions start early, not after two copies of the list
            expect(md.indexOf('Column descriptions')).toBeLessThan(3000);   // 7,935 before
        });

        it('names the H3 columns of a hex table that borrows the collection\'s list', () => {
            const md = formatCollection({
                id: 'parcels', 'table:columns': [...wide.slice(0, 30), geo],
                assets: {
                    parquet: { title: 'Parcels', href: 'https://s3-west.nrp-nautilus.io/b/p.parquet' },
                    hex: { href: 'https://s3-west.nrp-nautilus.io/b/hex/h0=*/data_0.parquet', ...hexRes },
                },
            });
            expect(md).toContain('    - columns (31): `column_0`, `column_1`,');
            expect(md).toContain('    - columns: as Parcels, plus `h10`, `h9`, `h8`, `h0`, without `geom` (binary)');
            expect(md).toContain('    - `h10` — H3 cell id at resolution 10');
            expect(md).toContain('    - `h0` — H3 cell id at resolution 0');
        });
    });

    it('formatColumns hides geometry columns', () => {
        expect(formatColumns([{ name: 'geom' }, { name: 'BBOX' }, { name: 'n', type: 'int' }])).toEqual(['    - `n` (int)']);
    });

    it('notes the endpoint for a table on an unknown host', () => {
        const lines = formatParquetAssets({ assets: { p: { href: 'https://minio.example.org/b/x.parquet' } } });
        expect(lines[0]).toBe("  - p: `read_parquet('s3://b/x.parquet')`");
        expect(lines[1]).toContain("s3_endpoint='minio.example.org', s3_scope='s3://b'");
    });
});

describe('STAC items (#462)', () => {
    const URL = 'https://h/cat/heat/collection.json';
    const col = {
        id: 'heat', title: 'Heat',
        extent: { temporal: { interval: [['2025-06-15T00:00:00Z', '2025-08-31T23:59:59Z']] } },
        links: [{ rel: 'item', href: './a/a.json' }, { rel: 'item', href: './b/b.json' }, { rel: 'root', href: '../catalog.json' }],
        assets: { mirror: { href: './items.parquet', type: 'application/vnd.apache.parquet', roles: ['collection-mirror'], title: 'STAC items as GeoParquet' } },
    };
    const item = {
        id: 'a',
        assets: {
            data: { href: './a.tif', type: 'image/tiff; application=geotiff', bands: [{ name: 'tmax_c', unit: 'Cel' }, {}] },
            table: { href: './a.parquet', type: 'application/vnd.apache.parquet' },
        },
    };

    it('says how many items, their extent, the first item\'s assets, and where the full list is', () => {
        expect(formatItems(col, item, { sampleUrl: 'https://s3-west.nrp-nautilus.io/b/heat/a/a.json' })).toEqual([
            '\n**Items (2)**, 2025-06-15 to 2025-08-31.',
            "First item's assets (`a`):",
            '  - `data`: COG, 2 bands: `tmax_c` (Cel), `band 2`',
            "  - `table`: GeoParquet, this item's: `read_parquet('s3://b/heat/a/a.parquet')`",
            "The item list, with every item's dates and asset hrefs, is the items GeoParquet above.",
        ]);
    });

    it('prints only the count without a sample item or extent, and nothing without items', () => {
        expect(formatItems({ links: col.links }, null)).toEqual(['\n**Items (2)**.']);
        expect(formatItems({ links: [] }, item)).toEqual([]);
    });

    it('closes the collection text, after its SQL data', () => {
        const text = formatCollection(col, { url: URL, sampleItem: { doc: item, url: 'https://h/cat/heat/a/a.json' } });
        expect(text.indexOf('SQL data')).toBeLessThan(text.indexOf('**Items (2)**'));
        expect(formatCollection({ id: 'x', links: [] }, {})).not.toContain('Items');
    });
});

describe('formatCollection citation section (#482)', () => {
    const cited = {
        id: 'ghm', title: 'Global Human Modification', description: 'Human pressure on land.',
        license: 'CC-BY-4.0',
        'sci:citation': 'Kennedy, C. et al. 2019. Global human modification. figshare. https://doi.org/10.6084/m9.figshare.7283087',
        'sci:doi': '10.6084/m9.figshare.7283087',
        'sci:publications': [
            { citation: 'Kennedy, C. et al. 2019. Managing the middle. Global Change Biology 25:811-826.', doi: '10.1111/gcb.14549' },
            { doi: 'https://doi.org/10.1000/xyz' },
            {},
        ],
        links: [
            { rel: 'cite-as', href: 'https://doi.org/10.6084/m9.figshare.7283087' },
            { rel: 'license', href: 'https://creativecommons.org/licenses/by/4.0/' },
        ],
        assets: { parquet: { href: 'https://s3-west.nrp-nautilus.io/b/ghm.parquet', type: 'application/vnd.apache.parquet' } },
    };

    it('prints the citation, publications and license after the description, before the SQL data', () => {
        const text = formatCollection(cited, {});
        expect(text).toContain('**Citation**\nKennedy, C. et al. 2019. Global human modification.');
        expect(text).toContain('- Kennedy, C. et al. 2019. Managing the middle. Global Change Biology 25:811-826. https://doi.org/10.1111/gcb.14549');
        expect(text).toContain('- https://doi.org/10.1000/xyz');
        expect(text).toContain('License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)');
        expect(text.indexOf('Human pressure')).toBeLessThan(text.indexOf('**Citation**'));
        expect(text.indexOf('**Citation**')).toBeLessThan(text.indexOf('SQL data'));
    });

    it('does not repeat a DOI the citation carries, or a cite-as link that is the DOI', () => {
        const text = formatCollection(cited, {});
        expect(text).not.toContain('DOI: ');
        expect(text).not.toContain('Cite as: ');
    });

    it('shows the DOI and a distinct cite-as link when there is no citation text', () => {
        const text = formatCollection({
            id: 'x', 'sci:doi': '10.5/abc',
            links: [{ rel: 'cite-as', href: 'https://zenodo.org/records/1' }],
        }, {});
        expect(text).toContain('DOI: https://doi.org/10.5/abc');
        expect(text).toContain('Cite as: https://zenodo.org/records/1');
    });

    it('does not repeat a cite-as link that a listed publication shows', () => {
        const text = formatCollection({
            id: 'x', 'sci:citation': 'Data citation.',
            'sci:publications': [{ citation: 'Paper.', doi: '10.1186/abc' }],
            links: [{ rel: 'cite-as', href: 'https://doi.org/10.1186/abc' }],
        }, {});
        expect(text).not.toContain('Cite as: ');
        expect(text).toContain('- Paper. https://doi.org/10.1186/abc');
    });

    it('prints a cite-as link alone', () => {
        const text = formatCollection({ id: 'x', links: [{ rel: 'cite-as', href: 'https://doi.org/10.5/abc' }] }, {});
        expect(text).toContain('**Citation**\nCite as: https://doi.org/10.5/abc');
    });

    it('prints no section when the collection carries no citation fields', () => {
        const text = formatCollection({ id: 'x', license: 'CC0-1.0', 'sci:publications': [{}], links: [] }, {});
        expect(text).not.toContain('Citation');
        expect(text).not.toContain('License');
    });
});
