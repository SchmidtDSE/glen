import { describe, it, expect, vi } from 'vitest';

vi.mock('../app/map-draw.js', () => ({
    MapDraw: class { constructor(map) { this.map = map; } async init() { this.ready = true; } getRegionWKT() { return null; }
        getGeometries() { return this.geometry ? [this.geometry] : []; } hasRegion() { return Boolean(this.geometry); } setRegion(g) { this.geometry = g; } },
}));
vi.mock('../app/upload-manager.js', () => ({
    POINT_CELL_COLUMNS: ['h10'],
    UploadManager: class { constructor(mm, cfg, deps) { this.mm = mm; this.cfg = cfg; this.store = deps?.store; } init() { this.ready = true; } getUploads() { return []; } },
    s3UploadStore: (cfg) => ({ verb: 'Uploading', kind: 's3', cfg, put: async () => ({ url: 'https://s3/x' }) }),
    workerUploadStore: (w, loadFiles) => ({ verb: 'Adding', kind: 'browser', put: async () => { await loadFiles(); return { url: '/upload/x.geojson' }; } }),
    serverUploadStore: (table, fallback) => ({ verb: 'Uploading', kind: 'server', fallback, put: async (a) => ({ url: (await table(a.text)).path }) }),
}));

const { default: draw } = await import('../core/plugins/draw.js');
const { default: uploadsPlugin, chooseStore } = await import('../core/plugins/uploads.js');
const uploads = { ...uploadsPlugin, loadFiles: vi.fn(async () => ({})) };

function ctx() {
    const hooks = [];
    return {
        map: { map: { id: 'maplibre' } },
        tools: { registered: [], registerLocal(t) { this.registered.push(t.name); } },
        onReady: (fn) => hooks.push(fn),
        hooks,
    };
}

describe('glen core draw and uploads plugins (#441)', () => {
    it('draw adds the draw control on the MapLibre map, the tool, and the chat notices', async () => {
        const c = ctx();
        await draw.setup(c, {});
        expect(c.draw).toMatchObject({ ready: true, map: { id: 'maplibre' } });
        expect(c.tools.registered).toEqual(['get_drawn_region']);
        expect(c.hooks).toHaveLength(1);
    });

    it('keeps the drawn area in the link, and draws a link\'s once the page is ready (SchmidtDSE/glen#506)', async () => {
        const win = Object.assign(new EventTarget(), {
            location: { href: 'https://app.test/?drawn=0,0_1,0_1,1', pathname: '/', search: '?drawn=0,0_1,0_1,1', hash: '' },
            history: { state: null, replaceState: vi.fn() },
        });
        vi.stubGlobal('window', win);
        try {
            const c = ctx();
            await draw.setup(c, {});
            expect(c.draw.geometry).toBeUndefined();
            c.hooks[0]({ agent: null, ui: null });
            expect(c.draw.geometry.coordinates[0]).toEqual([[0, 0], [1, 0], [1, 1], [0, 0]]);
            c.draw.geometry = { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 0]]] };
            win.dispatchEvent(new Event('region-edited'));
            expect(win.history.replaceState.mock.calls.at(-1)[2]).toBe('/?drawn=0,0_2,0_2,2');
            c.draw.geometry = null;
            win.dispatchEvent(new Event('region-cleared'));
            expect(win.history.replaceState.mock.calls.at(-1)[2]).toBe('/');
        } finally { vi.unstubAllGlobals(); }
    });

    it('uploads passes its options to the upload manager and adds the tool and notices', async () => {
        const c = ctx();
        await uploads.setup(c, { max_features: 200 });
        expect(c.uploads).toMatchObject({ ready: true, cfg: { max_features: 200 } });
        expect(c.uploads.mm).toBe(c.map);
        expect(c.tools.registered).toEqual(['get_uploaded_dataset']);
        expect(c.hooks).toHaveLength(1);
    });

    it('uploads go to the SQL worker when there is one, and to a bucket only when the options name one (#463)', async () => {
        const browser = ctx();
        browser.sqlWorker = { get: () => ({}), onStart: () => {} };
        await uploads.setup(browser, { geo_query_wasm: 'v9' });
        expect(await browser.uploads.store.put({ text: '{}', hash: 'x' })).toEqual({ url: '/upload/x.geojson' });
        expect(browser.uploads.store.verb).toBe('Adding');
        expect(uploads.loadFiles).toHaveBeenCalledWith('v9');

        const server = ctx();
        await uploads.setup(server, { bucket_url: 'https://s3' });
        expect(server.uploads.store.verb).toBe('Uploading');
        expect(await server.uploads.store.put({ text: '{}', hash: 'x' })).toEqual({ url: 'https://s3/x' });
    });

    it('takes storage from the options, and refuses "browser" with no SQL worker', () => {
        const stores = { s3UploadStore: () => 's3', workerUploadStore: () => 'browser', serverUploadStore: (t, f) => ({ server: t, fallback: f }), cfg: {}, loadFiles: () => {} };
        expect(chooseStore({ sqlWorker: {} }, { storage: 's3' }, stores)).toBe('s3');
        expect(() => chooseStore({}, { storage: 'browser' }, stores)).toThrow(/no SQL in the browser/);
        expect(() => chooseStore({}, { storage: 'ftp' }, stores)).toThrow(/"browser", "server" or "s3"/);
        // the query server's store (SchmidtDSE/geo-query#586): by default, with a bucket behind it only when the options name one
        const uploadTable = () => {};
        expect(chooseStore({ uploadTable }, {}, stores)).toEqual({ server: uploadTable, fallback: null });
        expect(chooseStore({ uploadTable }, { storage: 'server' }, stores)).toEqual({ server: uploadTable, fallback: null });
        expect(() => chooseStore({}, { storage: 'server' }, stores)).toThrow(/stores no uploads/);
        expect(chooseStore({ uploadTable }, { bucket_url: 'https://b' }, stores)).toEqual({ server: uploadTable, fallback: 's3' });
        expect(chooseStore({ uploadTable }, { bucket_url: 'https://b', storage: 'server' }, stores)).toEqual({ server: uploadTable, fallback: null });
        expect(chooseStore({ uploadTable }, { storage: 's3' }, stores)).toBe('s3');
        // no store and no bucket named: refused, never the public bucket
        expect(() => chooseStore({}, {}, stores)).toThrow(/stores no uploads/);
        expect(chooseStore({}, { bucket_url: 'https://b' }, stores)).toBe('s3');
        // a worker's SQL cannot read the server's store
        expect(chooseStore({ uploadTable, sqlWorker: {} }, {}, stores)).toBe('browser');
    });

    it('stores uploads on the query server when it offers a store', async () => {
        const c = ctx();
        c.uploadTable = vi.fn(async () => ({ path: 's3://b/uploads/public/ab.parquet', rows: 3, columns: [] }));
        await uploads.setup(c, {});
        expect(await c.uploads.store.put({ text: '{"a":1}', hash: 'x' })).toEqual({ url: 's3://b/uploads/public/ab.parquet' });
        expect(c.uploadTable).toHaveBeenCalledWith('{"a":1}');
    });

    it('fails an upload it cannot place, with the reason', async () => {
        const c = ctx();
        await uploads.setup(c, { storage: 'browser' });
        expect(c.uploads.store.verb).toBe('Adding');
        await expect(c.uploads.store.put({ text: '{}', hash: 'x' })).rejects.toThrow(/no SQL in the browser/);
    });
});
