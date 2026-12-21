// describe_layer reports a raster's classes from the data, never an app's
// trimmed legend, and a long list as its count, a legend table and a lookup
// by code (SchmidtDSE/glen#673).
import { describe, it, expect } from 'vitest';
import { rasterBand } from '../core/portolan.js';
import { describeBand, legendTables, INLINE_CLASSES_CHARS } from '../core/map-tools.js';
import { formatParquetAssets } from '../app/stac-details.js';

const cls = (n, from = 7000) => Array.from({ length: n }, (_, i) => ({
    value: from + i, name: `type-${from + i}`, title: `Vegetation type ${from + i}`, color_hint: 'AABBCC',
}));
const cog = (classes) => ({ href: 'evt.tif', type: 'image/tiff; application=geotiff', roles: ['data'], 'raster:bands': [{ data_type: 'int16', nodata: -9999, 'classification:classes': classes }] });
const ds = (extra = {}) => ({
    url: 'https://s3-west.nrp-nautilus.io/public-landfire/evt/collection.json',
    stac: { assets: { 'evt-cog': cog([]), ...extra } },
});
const legendAsset = {
    href: './legend.parquet', type: 'application/x-parquet', roles: ['metadata'], title: 'Class legend',
    description: 'One row for each `evt` code. Join it on `evt`.',
    'table:columns': [{ name: 'evt' }, { name: 'name' }],
};

describe('a raster band\'s classes in describe_layer', () => {
    it('keeps the data\'s classes apart from an app\'s trimmed legend_classes', () => {
        const band = rasterBand(cog(cls(20)), null, { legend_classes: cls(5).map(c => ({ value: c.value, label: c.title, color: '#AABBCC' })) });
        expect(band.classes).toHaveLength(5);       // what the map paints
        expect(band.dataClasses).toHaveLength(20);  // what the data holds
        const d = describeBand(band, ds());
        expect(d.class_count).toBe(20);
        expect(d.classes).toHaveLength(20);
        expect(d.classes[0]).toEqual({ value: 7000, name: 'Vegetation type 7000' });   // no colour
        expect(d.legend).toMatchObject({ shows: 5, of: 20 });
        expect(d.legend.note).toMatch(/legend shows 5 of the data's 20 classes/);
        expect(d.dataClasses).toBeUndefined();
    });

    it('says nothing of the legend when it shows every class', () => {
        const d = describeBand(rasterBand(cog(cls(10))), ds());
        expect(d.class_count).toBe(10);
        expect(d.legend).toBeUndefined();
    });

    it('gives a long list as its count and the legend table to join, never cut', () => {
        const many = cls(856);
        expect(JSON.stringify(many.map(c => ({ value: c.value, name: c.title }))).length).toBeGreaterThan(INLINE_CLASSES_CHARS);
        const d = describeBand(rasterBand(cog(many)), ds({ 'evt-legend': legendAsset }));
        expect(d.class_count).toBe(856);
        expect(d.classes).toBeNull();
        expect(d.classes_note).toMatch(/856 classes.*Join the legend table.*`codes`/);
        expect(d.legend_tables).toEqual([{
            asset: 'evt-legend', title: 'Class legend',
            read_parquet: "read_parquet('s3://public-landfire/evt/legend.parquet')",
            columns: ['evt', 'name'], description: legendAsset.description,
        }]);
    });

    it('looks up the names of the codes asked for, and names the codes it does not know', () => {
        const d = describeBand(rasterBand(cog(cls(856))), ds(), ['7124', 7017, 9999]);
        expect(d.classes).toEqual([{ value: 7124, name: 'Vegetation type 7124' }, { value: 7017, name: 'Vegetation type 7017' }]);
        expect(d.unknown_codes).toEqual(['9999']);
        expect(d.classes_note).toMatch(/2 classes asked for by code, of 856/);
    });

    it('gives an app\'s own classes as the legend when the data has none', () => {
        const band = rasterBand({ href: 'x.tif', roles: ['data'], 'raster:bands': [{}] }, null, { legend_classes: [{ value: 1, label: 'Burned', color: '#FF0000' }] });
        const d = describeBand(band, ds());
        expect(d.class_count).toBeUndefined();
        expect(d.legend).toEqual({ shows: 1, classes: [{ value: 1, name: 'Burned' }] });
    });

    it('finds only parquet assets with the metadata role as legend tables', () => {
        expect(legendTables(ds({ thumb: { href: 't.png', roles: ['thumbnail'] }, hex: { href: './hex/', type: 'application/x-parquet', roles: ['data'] } }))).toEqual([]);
    });
});

describe('get_stac_details and a band\'s classes', () => {
    it('prints a band\'s class count, not its list, on a parquet asset', () => {
        const col = { assets: { hex: { href: 's3://b/hex/', type: 'application/x-parquet', 'raster:bands': [{ data_type: 'int16', 'classification:classes': cls(856) }] } } };
        const text = formatParquetAssets(col).join('\n');
        expect(text).toContain('856 classes (names: describe_layer');
        expect(text).not.toContain('type-7001');
    });
});
