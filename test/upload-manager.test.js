import { describe, it, expect, vi } from 'vitest';
import {
    validateUploadGeoJSON,
    explodeMultiPoints,
    allPropertyKeys,
    pointHexSql,
    POINT_CELL_COLUMNS,
    computeBounds,
    pickTooltipFields,
    buildObjectUrl,
    contentHash,
    s3UploadStore,
    workerUploadStore,
    serverUploadStore,
    storedTableSql,
    toLonLat,
    UploadManager,
} from '../app/upload-manager.js';

const poly = (coords, props = {}) => ({
    type: 'Feature', properties: props,
    geometry: { type: 'Polygon', coordinates: coords },
});
const SQUARE = [[[-122.3, 37.8], [-122.2, 37.8], [-122.2, 37.9], [-122.3, 37.9], [-122.3, 37.8]]];

describe('validateUploadGeoJSON', () => {
    it('accepts a FeatureCollection of polygons', () => {
        const r = validateUploadGeoJSON({ type: 'FeatureCollection', features: [poly(SQUARE)] });
        expect(r.ok).toBe(true);
        expect(r.kind).toBe('polygon');
        expect(r.geometryTypes).toEqual(['Polygon']);
        expect(r.features).toHaveLength(1);
    });

    it('accepts a bare Feature and a MultiPolygon', () => {
        expect(validateUploadGeoJSON(poly(SQUARE)).ok).toBe(true);
        const mp = { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [SQUARE] } };
        const r = validateUploadGeoJSON(mp);
        expect(r.ok).toBe(true);
        expect(r.geometryTypes).toEqual(['MultiPolygon']);
    });

    it('rejects non-objects and wrong top-level types', () => {
        expect(validateUploadGeoJSON(null).ok).toBe(false);
        expect(validateUploadGeoJSON({ type: 'Point' }).ok).toBe(false);
    });

    it('rejects empty collections', () => {
        expect(validateUploadGeoJSON({ type: 'FeatureCollection', features: [] }).ok).toBe(false);
    });

    it('rejects geometry other than polygons or points, steering to data-ingest', () => {
        const line = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } };
        const r = validateUploadGeoJSON(line);
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/data-ingest/i);
    });

    it('rejects a feature missing geometry', () => {
        const r = validateUploadGeoJSON({ type: 'Feature', properties: {} });
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/missing geometry/i);
    });

    it('enforces the feature cap', () => {
        const many = { type: 'FeatureCollection', features: Array.from({ length: 5 }, () => poly(SQUARE)) };
        const r = validateUploadGeoJSON(many, { maxFeatures: 3 });
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/too many features/i);
    });
});

describe('computeBounds', () => {
    it('computes [w,s,e,n] over polygon coordinates', () => {
        expect(computeBounds(poly(SQUARE))).toEqual([-122.3, 37.8, -122.2, 37.9]);
    });

    it('spans multiple features', () => {
        const other = [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]];
        const fc = { type: 'FeatureCollection', features: [poly(SQUARE), poly(other)] };
        expect(computeBounds(fc)).toEqual([-122.3, 0, 1, 37.9]);
    });

    it('returns null when there are no coordinates', () => {
        expect(computeBounds({ type: 'FeatureCollection', features: [] })).toBeNull();
    });
});

describe('pickTooltipFields', () => {
    it('unions property keys across features', () => {
        const feats = [poly(SQUARE, { a: 1, b: 2 }), poly(SQUARE, { b: 3, c: 4 })];
        expect(pickTooltipFields(feats)).toEqual(['a', 'b', 'c']);
    });

    it('caps the number of keys', () => {
        const feats = [poly(SQUARE, { a: 1, b: 2, c: 3, d: 4 })];
        expect(pickTooltipFields(feats, 2)).toEqual(['a', 'b']);
    });

    it('tolerates features without properties', () => {
        expect(pickTooltipFields([{ geometry: {} }])).toEqual([]);
    });
});

describe('buildObjectUrl', () => {
    it('builds a stable public URL and tolerates a trailing slash', () => {
        expect(buildObjectUrl('https://s3.example/bucket', 'uploads', 'abc123'))
            .toBe('https://s3.example/bucket/uploads/abc123/data.geojson');
        expect(buildObjectUrl('https://s3.example/bucket/', 'uploads', 'abc123'))
            .toBe('https://s3.example/bucket/uploads/abc123/data.geojson');
    });
});

describe('contentHash', () => {
    it('is deterministic, 16 hex chars, and content-addressed', async () => {
        const a = await contentHash('{"hello":"world"}');
        const b = await contentHash('{"hello":"world"}');
        const c = await contentHash('{"hello":"there"}');
        expect(a).toBe(b);
        expect(a).not.toBe(c);
        expect(a).toMatch(/^[0-9a-f]{16}$/);
    });
});

const pt = (lon, lat, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [lon, lat] } });
const fc = (features) => ({ type: 'FeatureCollection', features });

describe('point uploads (#435)', () => {
    it('accepts points, with their own larger cap', () => {
        const many = fc(Array.from({ length: 2000 }, (_, i) => pt(-122 + i * 1e-4, 37)));
        const r = validateUploadGeoJSON(many);
        expect(r.ok).toBe(true);
        expect(r.kind).toBe('point');
        expect(r.features).toHaveLength(2000);
        expect(validateUploadGeoJSON(many, { maxPointFeatures: 1999 }).error).toMatch(/too many points/i);
    });

    it('splits MultiPoints into Points that keep their properties, and caps the split count', () => {
        const mp = { type: 'Feature', properties: { sp: 'x' }, geometry: { type: 'MultiPoint', coordinates: [[-122, 37], [-121, 38]] } };
        const r = validateUploadGeoJSON(fc([mp, pt(-120, 36)]));
        expect(r.ok).toBe(true);
        expect(r.geometryTypes).toEqual(['MultiPoint', 'Point']);
        expect(r.features.map(f => f.geometry.type)).toEqual(['Point', 'Point', 'Point']);
        expect(r.features[1]).toMatchObject({ properties: { sp: 'x' }, geometry: { coordinates: [-121, 38] } });
        expect(validateUploadGeoJSON(fc([mp]), { maxPointFeatures: 1 }).ok).toBe(false);
    });

    it('rejects a mix of points and polygons', () => {
        const r = validateUploadGeoJSON(fc([pt(0, 0), poly(SQUARE)]));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/separate files/);
    });

    it('rejects missing, projected or swapped coordinates', () => {
        expect(validateUploadGeoJSON(pt(NaN, 0)).error).toMatch(/no valid coordinates/);
        expect(validateUploadGeoJSON(fc([{ type: 'Feature', geometry: { type: 'Point' } }])).ok).toBe(false);
        expect(validateUploadGeoJSON(pt(37.8, -122.3)).error).toMatch(/swapped or projected/);
        expect(validateUploadGeoJSON(pt(500000, 4200000)).ok).toBe(false);
        expect(validateUploadGeoJSON(fc([{ type: 'Feature', geometry: { type: 'MultiPoint', coordinates: [] } }])).error)
            .toMatch(/no points/);
    });

    it('leaves Points alone when splitting', () => {
        const p = pt(1, 2);
        expect(explodeMultiPoints([p])[0]).toBe(p);
    });

    it('collects every property key, uncapped', () => {
        const fs = Array.from({ length: 12 }, (_, i) => pt(0, 0, { [`k${i}`]: i }));
        expect(allPropertyKeys([...fs, pt(0, 0), { type: 'Feature' }])).toHaveLength(12);
    });

    it('computes cells the cng-datasets way: h10 from the point, every parent from h10', () => {
        expect(POINT_CELL_COLUMNS).toEqual(['h10', 'h9', 'h8', 'h7', 'h6', 'h5', 'h4', 'h3', 'h2', 'h1', 'h0']);
        const sql = pointHexSql('https://b.example/uploads/abc/data.geojson', ['species']);
        expect(sql).toContain("ST_Read('https://b.example/uploads/abc/data.geojson')");
        expect(sql).toContain('h3_latlng_to_cell(ST_Y(geom), ST_X(geom), 10) AS h10');
        for (let r = 9; r >= 0; r--) expect(sql).toContain(`h3_cell_to_parent(h10, ${r}) AS h${r}`);
        // Parents never come from the coordinate (data-workflows #697).
        expect(sql.match(/h3_latlng_to_cell/g)).toHaveLength(1);
        expect(sql).not.toContain('EXCLUDE');
    });

    it('drops a property that clashes with a cell column, and quotes the URL', () => {
        const sql = pointHexSql("https://b.example/it's.geojson", ['h8', 'name', 'h0']);
        expect(sql).toContain('SELECT * EXCLUDE ("h8", "h0"), h3_latlng_to_cell');
        expect(sql).toContain("ST_Read('https://b.example/it''s.geojson')");
    });
});

describe('upload stores', () => {
    it('PUTs a file to the bucket and gives its URL', async () => {
        const fetchImpl = vi.fn(async () => ({ ok: true }));
        const store = s3UploadStore({ bucketUrl: 'https://s3/b/', prefix: 'uploads' }, fetchImpl);
        expect(await store.put({ text: '{}', hash: 'abc' })).toEqual({ url: 'https://s3/b/uploads/abc/data.geojson' });
        expect(fetchImpl).toHaveBeenCalledWith('https://s3/b/uploads/abc/data.geojson', expect.objectContaining({ method: 'PUT', body: '{}' }));
        const refused = s3UploadStore({ bucketUrl: 'https://s3/b', prefix: 'u' }, async () => ({ ok: false, status: 403 }));
        await expect(refused.put({ text: '{}', hash: 'abc' })).rejects.toThrow('HTTP 403');
    });

    // plugins/mcp.js's handle on the worker, with a worker that can be replaced.
    function sqlWorker() {
        const listeners = [];
        const handle = {
            current: { id: 1 },
            get: () => handle.current,
            onStart: (fn) => listeners.push(fn),
            replace: async (w) => { handle.current = w; await Promise.all(listeners.map((fn) => fn(w))); },
        };
        return handle;
    }
    const files = () => {
        const calls = [];
        return {
            calls,
            addFile: vi.fn(async (worker, blob, name) => {
                calls.push({ worker, name, text: await blob.text() });
                return { name, path: `/upload/${name}`, read: `ST_Read('/upload/${name}')`, columns: [{ name: 'geom', type: 'GEOMETRY' }] };
            }),
        };
    };

    it('gives a file to the SQL worker, and the agent its path and columns (#463)', async () => {
        const w = sqlWorker();
        const lib = files();
        const store = workerUploadStore(w, async () => lib);
        const out = await store.put({ text: '{"type":"FeatureCollection"}', hash: 'abc' });
        expect(out).toEqual({ url: '/upload/abc.geojson', columns: [{ name: 'geom', type: 'GEOMETRY' }] });
        expect(lib.calls).toEqual([{ worker: { id: 1 }, name: 'abc.geojson', text: '{"type":"FeatureCollection"}' }]);
    });

    it('gives every file again to a worker that replaces the old one', async () => {
        const w = sqlWorker();
        const lib = files();
        const store = workerUploadStore(w, async () => lib);
        await w.replace({ id: 0 });               // nothing held yet: nothing to give
        expect(lib.calls).toHaveLength(0);
        await store.put({ text: 'A', hash: 'a' });
        await store.put({ text: 'B', hash: 'b' });
        await w.replace({ id: 2 });
        expect(lib.calls.slice(2)).toEqual([
            { worker: { id: 2 }, name: 'a.geojson', text: 'A' },
            { worker: { id: 2 }, name: 'b.geojson', text: 'B' },
        ]);
    });

    it('keeps no file the worker refused, and warns when a replacement refuses one', async () => {
        const w = sqlWorker();
        const lib = files();
        lib.addFile.mockRejectedValueOnce(new Error('abc.geojson could not be read'));
        const store = workerUploadStore(w, async () => lib);
        await expect(store.put({ text: 'bad', hash: 'abc' })).rejects.toThrow('could not be read');
        expect(store.held.size).toBe(0);
        await store.put({ text: 'A', hash: 'a' });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        lib.addFile.mockRejectedValueOnce(new Error('the worker did not answer'));
        await w.replace({ id: 3 });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('a.geojson'), 'the worker did not answer');
        warn.mockRestore();
    });
});

describe('projections', () => {
    const mercator = (crs) => ({
        type: 'FeatureCollection',
        crs: { type: 'name', properties: { name: crs } },
        features: [poly([[[-13615966, 4552076], [-13604834, 4552076], [-13604834, 4565000], [-13615966, 4552076]]], { a: 1 })],
    });

    it('converts Web Mercator to longitude/latitude and drops the crs', () => {
        for (const name of ['EPSG:3857', 'urn:ogc:def:crs:EPSG::3857', 'EPSG:102100']) {
            const r = toLonLat(mercator(name));
            expect(r.ok).toBe(true);
            expect(r.from).toBe(name);
            expect(r.geojson.crs).toBeUndefined();
            const [lon, lat] = r.geojson.features[0].geometry.coordinates[0][0];
            expect(lon).toBeCloseTo(-122.315, 2);
            expect(lat).toBeCloseTo(37.806, 3);
            expect(validateUploadGeoJSON(r.geojson).ok).toBe(true);
        }
    });

    it('leaves longitude/latitude alone, with or without a crs', () => {
        const plain = { type: 'FeatureCollection', features: [poly(SQUARE)] };
        expect(toLonLat(plain)).toEqual({ ok: true, geojson: plain, from: null });
        const named = { ...plain, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } } };
        expect(toLonLat(named).from).toBeNull();
    });

    it('refuses any other projection, saying how to export the file', () => {
        const r = toLonLat(mercator('EPSG:3310'));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/EPSG:3310.*EPSG:4326/);
    });

    it('refuses projected polygons with no crs', () => {
        const r = validateUploadGeoJSON(poly([[[500000, 4200000], [500100, 4200000], [500100, 4200100], [500000, 4200000]]]));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/outside longitude\/latitude range.*projected/);
    });
});

describe('a file stored on the query server (SchmidtDSE/geo-query#586)', () => {
    const table = { path: 's3://b/uploads/public/a.parquet', rows: 3, columns: [{ name: 'h10', type: null }] };

    it('gives the stored path, and falls back when the server cannot store it', async () => {
        expect(await serverUploadStore(async () => table).put({ text: '{}', hash: 'x' })).toEqual({ url: table.path, table });
        const fallback = { put: vi.fn(async () => ({ url: 'https://s3/x' })) };
        const unsupported = Object.assign(new Error('none'), { name: 'UploadUnsupported' });
        expect(await serverUploadStore(async () => { throw unsupported; }, fallback).put({ text: '{}', hash: 'x' })).toEqual({ url: 'https://s3/x' });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await serverUploadStore(async () => { throw new Error('HTTP 500'); }, fallback).put({ text: '{}', hash: 'x' })).toEqual({ url: 'https://s3/x' });
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
        // with no fallback (no bucket named in the options) the upload fails
        await expect(serverUploadStore(async () => { throw new Error('HTTP 500'); }).put({ text: '{}' })).rejects.toThrow(/HTTP 500/);
    });

    it('reads the stored rows with every resolution from h10, never from a coordinate', () => {
        const sql = storedTableSql(table.path);
        expect(sql).toMatch(/^\(SELECT \* EXCLUDE \(h0, h8, h10\), h10::UBIGINT AS h10, h3_cell_to_parent\(h10::UBIGINT, 9\) AS h9, /);
        expect(sql).toMatch(/h3_cell_to_parent\(h10::UBIGINT, 0\) AS h0 FROM read_parquet\('s3:\/\/b\/uploads\/public\/a\.parquet'\) WHERE h10 IS NOT NULL\)$/);
        expect(sql).not.toMatch(/ST_Read|h3_latlng_to_cell/);
    });

    it('records the stored file for the agent', async () => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        const read = [];
        target.addEventListener('geojson-read', (e) => read.push(e.detail));
        const store = { verb: 'Uploading', put: async () => ({ url: table.path, table }) };
        const m = new UploadManager({ map: {}, addUploadedLayer: () => ({ success: true, layer_id: 'up-1' }) }, {}, { store });
        const text = JSON.stringify({ type: 'FeatureCollection', features: [poly(SQUARE, { owner: 'BLM' })] });
        const r = await m.handleFile({ name: 'parcels.geojson', size: text.length, text: async () => text });
        vi.unstubAllGlobals();
        expect(r).toMatchObject({ success: true, url: table.path, stored: true, columns: table.columns, sqlSource: storedTableSql(table.path) });
        // the page gets the file's text, so the report stores the same file
        expect(read[0].text).toBe(text);
    });
});

describe('UploadManager.handleFile', () => {
    const file = (obj, name = 'area.geojson') => {
        const text = JSON.stringify(obj);
        return { name, size: text.length, text: async () => text };
    };
    const manager = (addUploadedLayer) => {
        const puts = [];
        const store = { verb: 'Uploading', put: async ({ text, hash }) => { puts.push(text); return { url: `/upload/${hash}.geojson` }; } };
        const m = new UploadManager({ map: {}, addUploadedLayer }, {}, { store });
        return { m, puts };
    };

    it('stores and draws a Web Mercator file in longitude/latitude', async () => {
        vi.stubGlobal('window', new EventTarget());
        const add = vi.fn(() => ({ success: true, layer_id: 'up-1' }));
        const { m, puts } = manager(add);
        const fc = {
            type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'EPSG:3857' } },
            features: [poly([[[-13615966, 4552076], [-13604834, 4552076], [-13604834, 4565000], [-13615966, 4552076]]])],
        };
        const r = await m.handleFile(file(fc));
        expect(r.success).toBe(true);
        expect(JSON.parse(puts[0]).crs).toBeUndefined();
        expect(add.mock.calls[0][0].bounds[1]).toBeCloseTo(37.806, 3);
        vi.unstubAllGlobals();
    });

    it('reads and draws a file for the page alone, storing it nowhere, when opened with store: false (SchmidtDSE/glen#687)', async () => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        const read = [], uploaded = [];
        target.addEventListener('geojson-read', (e) => read.push(e.detail));
        target.addEventListener('geojson-uploaded', (e) => uploaded.push(e.detail));
        const add = vi.fn(() => ({ success: true, layer_id: 'up-1' }));
        const { m, puts } = manager(add);
        const r = await m.handleFile(file({ type: 'FeatureCollection', features: [poly(SQUARE)] }), { store: false });
        vi.unstubAllGlobals();
        expect(r).toMatchObject({ success: true, local: true, layerId: 'up-1' });
        expect(add).toHaveBeenCalledTimes(1);
        expect(read).toHaveLength(1);
        expect(puts).toEqual([]);
        expect(uploaded).toEqual([]);
        expect(m.getUploads()).toEqual([]);
    });

    it('stores the next file as usual after open({ store: false }) whose picker was closed without one', () => {
        const { m } = manager(vi.fn());
        m._input = { click: () => {} };
        const calls = [];
        m.handleFile = (f, opts) => { calls.push(opts); };
        m.open({ store: false });
        m._picked({ name: 'a.geojson' });
        m.open({ store: false });
        m._picked(null);
        m._picked({ name: 'b.geojson' });
        m.open();
        m._picked({ name: 'c.geojson' });
        expect(calls).toEqual([{ store: false }, { store: true }, { store: true }]);
    });

    it('reports an error the map throws instead of leaving the upload hanging', async () => {
        const { m } = manager(() => { throw new Error('Invalid LngLat latitude value'); });
        const errors = [];
        const listener = (e) => errors.push(e.detail.message);
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        target.addEventListener('geojson-upload-error', listener);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const r = await m.handleFile(file({ type: 'FeatureCollection', features: [poly(SQUARE)] }));
        warn.mockRestore();
        vi.unstubAllGlobals();
        expect(r.success).toBe(false);
        expect(errors).toEqual(['Could not add the file: Invalid LngLat latitude value']);
    });

    it('draws the file and hands it to the page when storing it fails (SchmidtDSE/glen#585)', async () => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        const read = [], errors = [], uploaded = [];
        target.addEventListener('geojson-read', (e) => read.push(e.detail));
        target.addEventListener('geojson-upload-error', (e) => errors.push(e.detail.message));
        target.addEventListener('geojson-uploaded', (e) => uploaded.push(e.detail));
        const add = vi.fn(() => ({ success: true, layer_id: 'up-1' }));
        const store = { verb: 'Uploading', put: async () => { throw new Error('HTTP 403'); } };
        const m = new UploadManager({ map: {}, addUploadedLayer: add }, {}, { store });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const r = await m.handleFile(file({ type: 'FeatureCollection', features: [poly(SQUARE, { owner: 'BLM' })] }, 'parcels.geojson'));
        warn.mockRestore();
        vi.unstubAllGlobals();
        expect(add).toHaveBeenCalledTimes(1);
        expect(read).toHaveLength(1);
        expect(read[0]).toMatchObject({ displayName: 'parcels', kind: 'polygon', attributes: [{ name: 'owner', type: 'string' }] });
        expect(read[0].geojson.features[0].properties).toEqual({ owner: 'BLM' });
        expect(r.success).toBe(false);
        expect(errors[0]).toMatch(/"parcels" is on the map, but the chat cannot read it: upload failed \(HTTP 403\)/);
        expect(uploaded).toHaveLength(0);
        expect(m.getUploads()).toHaveLength(0);
        // the agent hears of it, and why (SchmidtDSE/glen#734)
        expect(m.getUnstored()).toMatchObject([{ displayName: 'parcels', featureCount: 1, status: 'failed', error: 'HTTP 403' }]);
        await m.whenStored(10_000);   // nothing to wait for
        // the same file given again and stored
        store.put = async () => ({ url: 'https://s3/x' });
        vi.stubGlobal('window', target);
        await m.handleFile(file({ type: 'FeatureCollection', features: [poly(SQUARE, { owner: 'BLM' })] }, 'parcels.geojson'));
        vi.unstubAllGlobals();
        expect(m.getUnstored()).toEqual([]);
        expect(m.getUploads()).toHaveLength(1);
    });

    it('lists a file while it is being stored, and waits for it up to a limit (SchmidtDSE/glen#734)', async () => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        let answer;
        const store = { verb: 'Uploading', put: () => new Promise((r) => { answer = r; }) };
        const m = new UploadManager({ map: {}, addUploadedLayer: () => ({ success: true, layer_id: 'up-1' }) }, {}, { store });
        const shown = new Promise(r => target.addEventListener('geojson-read', r, { once: true }));
        const handled = m.handleFile(file({ type: 'FeatureCollection', features: [poly(SQUARE)] }, 'plots.geojson'));
        await shown;
        await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
        await m.whenStored(5);
        expect(m.getUnstored()).toMatchObject([{ displayName: 'plots', status: 'storing' }]);
        const waited = m.whenStored(10_000).then(() => m.getUploads().length);
        answer({ url: 'https://s3/plots' });
        expect(await waited).toBe(1);
        expect((await handled).success).toBe(true);
        expect(m.getUnstored()).toEqual([]);
        vi.unstubAllGlobals();
    });
});
