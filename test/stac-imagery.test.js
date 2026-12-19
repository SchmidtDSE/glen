import { describe, it, expect, vi } from 'vitest';
import {
    searchApi, dateWindow, windowLabel, searchBody, footprintKey, pickScenes, searchBbox, contains, StacImagery,
} from '../app/stac-imagery.js';
import { PortolanCatalog } from '../core/portolan-catalog.js';
import { describeLayer } from '../core/map-tools.js';
import { MapManager } from '../app/map-manager.js';
import { bindParamFilters } from '../app/param-filters.js';

// SchmidtDSE/glen#641: true-colour scenes from a STAC API search.

// Element84 Earth Search's Sentinel-2 collection, as served (trimmed).
const API = 'https://earth-search.aws.element84.com/v1';
const COLLECTION_URL = `${API}/collections/sentinel-2-l2a`;
const s2 = {
    type: 'Collection', id: 'sentinel-2-l2a', title: 'Sentinel-2 Level-2A', license: 'proprietary',
    description: 'Global Sentinel-2 data from the Multispectral Instrument (MSI) onboard Sentinel-2',
    links: [
        { rel: 'self', href: COLLECTION_URL },
        { rel: 'root', href: API },
        { rel: 'items', href: `${COLLECTION_URL}/items` },
    ],
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] }, temporal: { interval: [['2015-06-27T10:25:31Z', null]] } },
    item_assets: { visual: { type: 'image/tiff; application=geotiff; profile=cloud-optimized', title: 'True color image' } },
};

const scene = (id, tile, date, cloud, bbox = [-111, 42.36, -109.65, 43.35]) => ({
    type: 'Feature', id, bbox,
    properties: { datetime: `${date}T18:22:18Z`, 'eo:cloud_cover': cloud, 'grid:code': `MGRS-${tile}` },
    assets: { visual: { href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/${id}/TCI.tif` } },
});

// What Earth Search returned over Pinedale for May – mid June 2018, under 10% cloud.
const pinedale = [
    scene('S2A_12TWN_20180612_1_L2A', '12TWN', '2018-06-12', 0),
    scene('S2A_12TXN_20180612_1_L2A', '12TXN', '2018-06-12', 0.1, [-109.78, 42.33, -108.43, 43.34]),
    scene('S2B_12TWN_20180508_0_L2A', '12TWN', '2018-05-08', 0.4),
    scene('S2A_12TWN_20180612_0_L2A', '12TWN', '2018-06-12', 0.8),
    scene('S2B_12TXN_20180508_0_L2A', '12TXN', '2018-05-08', 2.1, [-109.78, 42.33, -108.43, 43.34]),
];

describe('the search', () => {
    it('finds the API from the entry, the collection\'s root link, or its URL', () => {
        expect(searchApi(s2, COLLECTION_URL)).toBe(API);
        expect(searchApi({ links: [] }, COLLECTION_URL)).toBe(API);
        expect(searchApi(s2, COLLECTION_URL, 'https://planetarycomputer.microsoft.com/api/stac/v1/')).toBe('https://planetarycomputer.microsoft.com/api/stac/v1');
    });

    it('reads date windows: a range, a date centred in its window, open ends', () => {
        expect(dateWindow('2018-05-01/2018-06-15')).toBe('2018-05-01T00:00:00Z/2018-06-15T23:59:59Z');
        expect(dateWindow('2018-05-16', 30)).toBe('2018-05-01T00:00:00Z/2018-05-31T23:59:59Z');
        expect(dateWindow('2018-05-01/..')).toBe('2018-05-01T00:00:00Z/..');
        expect(dateWindow('spring')).toBeNull();
        expect(dateWindow('../..')).toBeNull();
        expect(dateWindow(null)).toBeNull();
        expect(windowLabel(dateWindow('2018-05-01/2018-06-15'))).toBe('1 May – 15 Jun 2018');
        expect(windowLabel(dateWindow('2017-12-20/2018-01-10'))).toBe('20 Dec 2017 – 10 Jan 2018');
    });

    it('asks for the collection over the area in the window, under the cloud limit, clearest first', () => {
        expect(searchBody({ collection: 'sentinel-2-l2a', bbox: [-110.123456, 42.7, -109.6, 43], datetime: 'W', maxCloud: 10, limit: 100 })).toEqual({
            collections: ['sentinel-2-l2a'], bbox: [-110.12346, 42.7, -109.6, 43], limit: 100, datetime: 'W',
            sortby: [{ field: 'properties.eo:cloud_cover', direction: 'asc' }],
            query: { 'eo:cloud_cover': { lt: 10 } },
        });
        expect(searchBody({ collection: 'c', bbox: [0, 0, 1, 1], limit: 5 }).query).toBeUndefined();
    });

    it('searches a padded area, so a small pan is still covered', () => {
        const area = searchBbox([-110, 42, -109, 43]);
        expect(area).toEqual([-110.25, 41.75, -108.75, 43.25]);
        expect(contains(area, [-110.1, 41.9, -109.1, 43.1])).toBe(true);
        expect(contains(area, [-110.5, 42, -109.5, 43])).toBe(false);
        expect(searchBbox([-179.9, 80, 179.9, 89])).toEqual([-180, 77.75, 180, 85]);
    });
});

describe('the scenes drawn', () => {
    it('tells places apart by grid cell, else by footprint', () => {
        expect(footprintKey(pinedale[0])).toBe('MGRS-12TWN');
        expect(footprintKey({ properties: { 's2:mgrs_tile': '12TWN' } })).toBe('MGRS-12TWN');
        expect(footprintKey({ properties: { 'mgrs:utm_zone': 12, 'mgrs:latitude_band': 'T', 'mgrs:grid_square': 'WN' } })).toBe('MGRS-12TWN');
        expect(footprintKey({ properties: { 'landsat:wrs_path': '037', 'landsat:wrs_row': '030' } })).toBe('WRS-037-030');
        expect(footprintKey({ id: 'x', properties: {}, bbox: [-110.0001, 42, -109, 43] })).toBe('-110.00,42.00,-109.00,43.00');
    });

    it('keeps one scene a place a day, covers every place before filling gaps, and caps the count', () => {
        const picked = pickScenes(pinedale);
        // 12 June's tile processed twice: the clearer kept
        expect(picked.map(s => s.id)).toEqual([
            'S2A_12TWN_20180612_1_L2A', 'S2A_12TXN_20180612_1_L2A',
            'S2B_12TWN_20180508_0_L2A', 'S2B_12TXN_20180508_0_L2A',
        ]);
        expect(picked[0]).toMatchObject({ date: '2018-06-12', cloud: 0, place: 'MGRS-12TWN', bbox: [-111, 42.36, -109.65, 43.35] });
        expect(pickScenes(pinedale, { maxItems: 2 }).map(s => s.place)).toEqual(['MGRS-12TWN', 'MGRS-12TXN']);
    });

    it('leaves out a scene without the asset, an https link or a footprint', () => {
        const odd = [
            { ...pinedale[0], assets: {} },
            { ...pinedale[1], assets: { visual: { href: 's3://bucket/TCI.tif' } } },
            { ...pinedale[2], bbox: undefined },
            pinedale[4],
        ];
        expect(pickScenes(odd).map(s => s.id)).toEqual(['S2B_12TXN_20180508_0_L2A']);
        expect(pickScenes([{ ...pinedale[0], bbox: [-111, 42, 0, -109, 43, 10] }])[0].bbox).toEqual([-111, 42, -109, 43]);
    });
});

/** A MapLibre map's surface, recording sources and layers in draw order. */
function fakeMap({ zoom = 10, bounds = [-110.2, 42.7, -109.6, 43.0] } = {}) {
    const order = [];
    const sources = new Map();
    const layers = new Map();
    const handlers = {};
    return {
        order, sources, layers, handlers,
        getZoom: () => zoom,
        setZoom: (z) => { zoom = z; },
        getBounds: () => ({ getWest: () => bounds[0], getSouth: () => bounds[1], getEast: () => bounds[2], getNorth: () => bounds[3] }),
        on: (ev, fn) => { handlers[ev] = fn; },
        off: () => {},
        addSource: (id, s) => sources.set(id, s),
        getSource: (id) => sources.get(id),
        removeSource: (id) => sources.delete(id),
        addLayer: (l, before) => {
            layers.set(l.id, l);
            const i = before ? order.indexOf(before) : -1;
            if (i >= 0) order.splice(i, 0, l.id); else order.push(l.id);
        },
        getLayer: (id) => layers.get(id),
        removeLayer: (id) => { layers.delete(id); order.splice(order.indexOf(id), 1); },
        moveLayer: (id, before) => {
            order.splice(order.indexOf(id), 1);
            order.splice(order.indexOf(before), 0, id);
        },
        setLayoutProperty: (id, k, v) => { layers.get(id).layout[k] = v; },
        setPaintProperty: (id, k, v) => { layers.get(id).paint[k] = v; },
    };
}

/** A STAC API answering every search with `features`, recording the bodies. */
function fakeApi(features, { refuse = false } = {}) {
    const bodies = [];
    const fn = vi.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        bodies.push(body);
        if (refuse && body.sortby) return { ok: false, status: 400, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ type: 'FeatureCollection', features }) };
    });
    fn.bodies = bodies;
    return fn;
}

function imagery(map, fetch, settings = {}) {
    map.addLayer({ id: 'anchor', type: 'background', layout: { visibility: 'none' }, paint: {} });
    map.addLayer({ id: 'roads', type: 'line', layout: {}, paint: {} });
    const status = [];
    const img = new StacImagery(map, {
        layerId: 's2/imagery', anchorId: 'anchor', api: API, collection: 'sentinel-2-l2a',
        tileUrl: (href) => `https://titiler.test/cog/tiles/{z}/{x}/{y}.png?url=${encodeURIComponent(href)}&bidx=1&bidx=2&bidx=3`,
        settings: { datetime: '2018-05-01/2018-06-15', max_cloud: 10, ...settings },
        onStatus: (s) => status.push(s), fetch,
    });
    return { img, status };
}

describe('an imagery layer on the map', () => {
    it('draws each scene as a raster bounded to its footprint, beneath the anchor, clearest on top', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img, status } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        expect(fetch).toHaveBeenCalledWith(`${API}/search`, expect.objectContaining({ method: 'POST' }));
        expect(fetch.bodies[0]).toMatchObject({ collections: ['sentinel-2-l2a'], datetime: '2018-05-01T00:00:00Z/2018-06-15T23:59:59Z', query: { 'eo:cloud_cover': { lt: 10 } } });
        const ids = map.order.filter(id => id.startsWith('layer-imagery-'));
        // the clearest scene last before the anchor: drawn above the others
        expect(map.order.slice(-2)).toEqual(['anchor', 'roads']);
        expect(ids.at(-1)).toBe('layer-imagery-s2-imagery-S2A_12TWN_20180612_1_L2A');
        expect(ids[0]).toBe('layer-imagery-s2-imagery-S2B_12TXN_20180508_0_L2A');
        const src = map.sources.get('src-imagery-s2-imagery-S2A_12TWN_20180612_1_L2A');
        expect(src).toMatchObject({ type: 'raster', tileSize: 256, bounds: [-111, 42.36, -109.65, 43.35] });
        expect(src.tiles[0]).toContain('&bidx=1&bidx=2&bidx=3');
        expect(status.at(-1)).toEqual({ note: '4 scenes under 10% cloud, 1 May – 15 Jun 2018.' });
    });

    it('searches again only when the view leaves the area searched or the window changes', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        await img.refresh();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(img.setTime({ date: '2018-07-15' })).toEqual({ success: true });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        expect(fetch.bodies[1].datetime).toBe('2018-06-30T00:00:00Z/2018-07-30T23:59:59Z');
        expect(img.setTime({ date: 'next spring' }).success).toBe(false);
    });

    it('draws nothing below its minimum zoom, and says to zoom in', async () => {
        const map = fakeMap({ zoom: 6 });
        const fetch = fakeApi(pinedale);
        const { img, status } = imagery(map, fetch);
        img.setVisible(true);
        await img.refresh();
        expect(fetch).not.toHaveBeenCalled();
        expect(status.at(-1)).toEqual({ note: 'Zoom in to see imagery (from zoom 8).' });
        expect(img.describe().note).toMatch(/zoom 8/);
    });

    it('drops scenes the new view no longer finds, and keeps the ones it does', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        const kept = map.layers.get('layer-imagery-s2-imagery-S2A_12TWN_20180612_1_L2A');
        fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ features: [pinedale[0]] }) }));
        img.setTime({ date: '2018-06-12' });
        await vi.waitFor(() => expect(img.scenes).toHaveLength(1));
        expect(map.layers.get('layer-imagery-s2-imagery-S2A_12TWN_20180612_1_L2A')).toBe(kept);
        expect([...map.sources.keys()]).toEqual(['src-imagery-s2-imagery-S2A_12TWN_20180612_1_L2A']);
    });

    it('keeps the old scenes beneath the new ones until the map has drawn them', async () => {
        const map = fakeMap();
        let idle;
        map.once = (ev, fn) => { if (ev === 'idle') idle = fn; };
        const fetch = fakeApi(pinedale);
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        idle();
        fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ features: [scene('S2B_12TWN_20220616_0_L2A', '12TWN', '2022-06-16', 0)] }) }));
        img.setTime({ date: '2022-06-16' });
        await vi.waitFor(() => expect(img.scenes).toHaveLength(1));
        const imageryIds = () => map.order.filter(id => id.startsWith('layer-imagery-'));
        expect(imageryIds()).toHaveLength(5);
        expect(imageryIds().at(-1)).toBe('layer-imagery-s2-imagery-S2B_12TWN_20220616_0_L2A');
        idle();
        expect(imageryIds()).toEqual(['layer-imagery-s2-imagery-S2B_12TWN_20220616_0_L2A']);
        expect(map.sources.size).toBe(1);
    });

    it('asks again without sorting or the cloud query when the API refuses them, and filters here', async () => {
        const map = fakeMap();
        const fetch = fakeApi([...pinedale, scene('cloudy', '12TWN', '2018-05-20', 60)], { refuse: true });
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        expect(fetch.bodies[1].sortby).toBeUndefined();
        expect(img.scenes.map(s => s.id)).not.toContain('cloudy');
    });

    it('says when nothing is found, and when the search fails', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const map = fakeMap();
        const { img, status } = imagery(map, fakeApi([]));
        img.setVisible(true);
        await vi.waitFor(() => expect(status.at(-1)).toEqual({ note: 'No scenes under 10% cloud here, 1 May – 15 Jun 2018.' }));
        const down = imagery(fakeMap(), vi.fn(async () => ({ ok: false, status: 503 })));
        down.img.setVisible(true);
        await vi.waitFor(() => expect(down.status.at(-1).error).toMatch(/search failed: 503/));
        warn.mockRestore();
    });

    it('takes its window from the controls\' tokens, and waits for them', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img, status } = imagery(map, fetch, { datetime: '{{year}}-05-01/{{year}}-06-15' });
        img.setVisible(true);
        await img.refresh();
        expect(fetch).not.toHaveBeenCalled();
        expect(status.at(-1)).toEqual({ note: 'Choose dates to see imagery.' });
        img.setTokens({ year: 2019 });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        expect(fetch.bodies[0].datetime).toBe('2019-05-01T00:00:00Z/2019-06-15T23:59:59Z');
    });

    it('hides its scenes with the layer, and takes raster paint for all of them', async () => {
        const map = fakeMap();
        const { img } = imagery(map, fakeApi(pinedale));
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        img.setVisible(false);
        const scenes = [...map.layers.values()].filter(l => l.id.startsWith('layer-imagery-'));
        expect(scenes.every(l => l.layout.visibility === 'none')).toBe(true);
        expect(img.setPaint({ 'raster-opacity': 0.5, 'fill-color': '#f00' })).toEqual(['raster-opacity']);
        expect(scenes.every(l => l.paint['raster-opacity'] === 0.5)).toBe(true);
        img.destroy();
        expect(map.sources.size).toBe(0);
    });
});

describe('an imagery layer from config', () => {
    const load = async (entry) => {
        const c = new PortolanCatalog({ fetchJson: async () => structuredClone(s2), pmtilesMetadata: async () => null });
        await c.load({ titiler_url: 'https://titiler.test', collections: [{ collection_url: COLLECTION_URL, ...entry }] });
        return c;
    };

    it('takes the collection from the API, searching at its root, drawn in three bands through TiTiler', async () => {
        const c = await load({ display_name: 'Sentinel-2 true colour', visible: true, group: 'Imagery',
            imagery: { datetime: '2018-05-01/2018-06-15', max_cloud: 10 } });
        const [cfg] = c.getMapLayerConfigs();
        expect(cfg).toMatchObject({ layerId: 'sentinel-2-l2a', type: 'imagery', displayName: 'Sentinel-2 true colour', defaultVisible: true, group: 'Imagery',
            imagery: { api: API, collection: 'sentinel-2-l2a', settings: { datetime: '2018-05-01/2018-06-15', max_cloud: 10 } } });
        expect(cfg.imagery.tileUrl('https://x.test/TCI.tif')).toBe('https://titiler.test/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?url=https%3A%2F%2Fx.test%2FTCI.tif&bidx=1&bidx=2&bidx=3');
        expect(c.generatePrompt()).toContain('### `sentinel-2-l2a`: Sentinel-2 true colour');
        expect(c.generatePrompt()).toContain('- `sentinel-2-l2a` (true-colour imagery, searched by date from zoom 8, on at start)');
        expect(describeLayer(c, c.layers.get('sentinel-2-l2a'))).toMatchObject({
            kind: 'imagery', true_colour: true, stac_api: API, stac_collection: 'sentinel-2-l2a', asset: 'visual',
            datetime: '2018-05-01/2018-06-15', max_cloud: 10, min_zoom: 8, max_scenes: 48, license: 'proprietary',
        });
        expect(c.datasets.get('sentinel-2-l2a').title).toBe('Sentinel-2 true colour');
    });

    it('takes another API, asset, bands and limits', async () => {
        const c = await load({ imagery: { api: 'https://stac.test/v1', collection: 's2', asset: 'rendered', bidx: [3, 2, 1], min_zoom: 10, max_items: 12 } });
        const [cfg] = c.getMapLayerConfigs();
        expect(cfg.imagery).toMatchObject({ api: 'https://stac.test/v1', collection: 's2', settings: { asset: 'rendered', min_zoom: 10, max_items: 12 } });
        expect(cfg.imagery.tileUrl('https://x.test/a.tif')).toContain('&bidx=3&bidx=2&bidx=1');
    });
});

describe('an imagery layer in MapManager', () => {
    async function manager(visible = true) {
        const map = fakeMap();
        const mm = Object.create(MapManager.prototype);
        Object.assign(mm, { map, layers: new Map(), _controlsContainerEl: null });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fakeApi(pinedale));
        mm.registerLayer({
            layerId: 's2', datasetId: 's2', displayName: 'Sentinel-2', type: 'imagery', defaultVisible: visible,
            paint: { 'raster-opacity': 1 },
            imagery: { api: API, collection: 'sentinel-2-l2a', settings: { datetime: '2018-05-01/2018-06-15' }, tileUrl: h => `t?url=${h}` },
        });
        await vi.waitFor(() => expect(mm.layers.get('s2').imagery).toBeTruthy());
        return { mm, map, fetchSpy };
    }

    it('holds its place with an anchor, and shows, hides, styles and moves in time through the usual calls', async () => {
        const { mm, map, fetchSpy } = await manager(false);
        mm._visibilityChanged = (id, v) => ({ success: true, layer: id, visible: v });
        expect(map.layers.get('layer-s2')).toMatchObject({ type: 'background', layout: { visibility: 'none' } });
        mm.showLayer('s2');
        await vi.waitFor(() => expect(mm.layers.get('s2').imagery.scenes).toHaveLength(4));
        expect(map.order.at(-1)).toBe('layer-s2');
        expect(mm.setStyle('s2', { 'raster-opacity': 0.4 })).toMatchObject({ success: true, applied: ['raster-opacity'] });
        expect(mm.setStyle('s2', { 'fill-color': '#f00' }).success).toBe(false);
        const t = await mm.setTime({ layer_id: 's2', date: '2018-06-12' });
        expect(t).toMatchObject({ success: true, datetime: '2018-05-28T00:00:00Z/2018-06-27T23:59:59Z' });
        expect(await mm.setTime({ layer_id: 's2', start: '2018-07-01', end: '2018-07-31' })).toMatchObject({ datetime: '2018-07-01T00:00:00Z/2018-07-31T23:59:59Z', date_window: '1 Jul – 31 Jul 2018' });
        expect(mm.getMapState().layers.s2.imagery).toMatchObject({ max_cloud: 20, min_zoom: 8 });
        mm.hideLayer('s2');
        expect([...map.layers.values()].filter(l => l.id.startsWith('layer-imagery-')).every(l => l.layout.visibility === 'none')).toBe(true);
        fetchSpy.mockRestore();
    });

    it('takes the controls\' tokens, even before it has loaded', async () => {
        const map = fakeMap();
        const mm = Object.create(MapManager.prototype);
        Object.assign(mm, { map, layers: new Map(), _controlsContainerEl: null, applyParamFilter: () => {} });
        const bus = { tokens: () => ({ year: 2019 }), subscribe: () => () => {}, params: [], values: {} };
        bindParamFilters(mm, bus);
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fakeApi(pinedale));
        mm.registerLayer({
            layerId: 's2', datasetId: 's2', displayName: 'Sentinel-2', type: 'imagery', defaultVisible: true,
            imagery: { api: API, collection: 'sentinel-2-l2a', settings: { datetime: '{{year}}-06-01/{{year}}-06-30' }, tileUrl: h => h },
        });
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).datetime).toBe('2019-06-01T00:00:00Z/2019-06-30T23:59:59Z');
        fetchSpy.mockRestore();
    });
});
