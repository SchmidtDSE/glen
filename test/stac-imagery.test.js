import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    searchApi, dateWindow, windowInYear, windowTokens, windowLabel, searchBody, footprintKey, pickScenes, windowCentre, STALE_SCENES_MS, STALE_MOSAIC_MS, mosaicTileUrl, searchBbox, contains, StacImagery,
} from '../app/stac-imagery.js';
import { PortolanCatalog } from '../core/portolan-catalog.js';
import { describeLayer, createCoreMapTools } from '../core/map-tools.js';
import { MapManager } from '../app/map-manager.js';
import { bindParamFilters } from '../app/param-filters.js';
import { ParamBus } from '../app/params.js';
import { Scope } from '../app/scope.js';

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

    it('takes a year or a month whole, at either end or alone', () => {
        expect(dateWindow('2022')).toBe('2022-01-01T00:00:00Z/2022-12-31T23:59:59Z');
        expect(dateWindow('2020-02')).toBe('2020-02-01T00:00:00Z/2020-02-29T23:59:59Z');
        expect(dateWindow('2018-05/2018-06')).toBe('2018-05-01T00:00:00Z/2018-06-30T23:59:59Z');
        expect(dateWindow('2017/2019')).toBe('2017-01-01T00:00:00Z/2019-12-31T23:59:59Z');
        expect(dateWindow('2018-06-01T12:00:00Z/2018-06-02T00:00:00+02:00')).toBe('2018-06-01T12:00:00Z/2018-06-02T00:00:00+02:00');
        expect(dateWindow('2018-06-01T12:00:00Z', 2)).toBe('2018-05-31T00:00:00Z/2018-06-02T23:59:59Z');
        // RFC 3339 has seconds: a time without them gains them
        expect(dateWindow('2018-06-01T12:00Z/2018-06-02')).toBe('2018-06-01T12:00:00Z/2018-06-02T23:59:59Z');
        expect(dateWindow('2018-06-01T12:00+02:00/..')).toBe('2018-06-01T12:00:00+02:00/..');
        expect(windowLabel(dateWindow('2022'))).toBe('1 Jan – 31 Dec 2022');
    });

    it('refuses what a STAC API would refuse: other date forms, days the calendar lacks, a window ending before it starts', () => {
        expect(dateWindow('May 2018')).toBeNull();
        expect(dateWindow('2018-02-30')).toBeNull();
        expect(dateWindow('2018-13')).toBeNull();
        expect(dateWindow('2018-02-29/2018-03-01')).toBeNull();
        expect(dateWindow('2018-06-15/2018-05-01')).toBeNull();
        expect(dateWindow('2018/2018/2019')).toBeNull();
        expect(dateWindow('  ')).toBeNull();
        expect(dateWindow('2018-06-01T25:00Z')).toBeNull();
    });

    it('moves a window to another year, keeping its season', () => {
        const mayJune = dateWindow('2018-05-01/2018-06-15');
        expect(windowInYear(mayJune, '2022')).toBe('2022-05-01T00:00:00Z/2022-06-15T23:59:59Z');
        // a winter that crosses New Year keeps its span, starting in the year asked
        expect(windowInYear(dateWindow('2017-12-01/2018-02-28'), '2020')).toBe('2020-12-01T00:00:00Z/2021-02-28T23:59:59Z');
        expect(windowInYear(dateWindow('2020-02-29/2020-03-10'), '2021')).toBe('2021-02-28T00:00:00Z/2021-03-10T23:59:59Z');
        expect(windowInYear(dateWindow('2018-05-01/..'), '2022')).toBe('2022-05-01T00:00:00Z/..');
        expect(windowInYear(dateWindow('../2018-05-01'), '2022')).toBe('../2022-05-01T23:59:59Z');
        expect(windowInYear(null, '2022')).toBe('2022');
        expect(windowTokens('{{YEAR}}-05-01/{{END}}')).toEqual(['YEAR', 'END']);
        expect(windowTokens('{{YEAR}}-05-01/{{YEAR}}-06-30')).toEqual(['YEAR']);
        expect(windowTokens(null)).toEqual([]);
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

    it('starts no second search for a view and window a search under way covers', async () => {
        const map = fakeMap();
        let answer;
        const fetch = vi.fn(() => new Promise(r => { answer = r; }));
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        img.refresh();
        img.refresh();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(img.describe().searching).toBe(true);
        answer({ ok: true, status: 200, json: async () => ({ features: pinedale }) });
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        // a new window does search while one is under way, and the newer wins
        fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ features: [pinedale[0]] }) }));
        img.setTime({ date: '2018-06-12' });
        await vi.waitFor(() => expect(img.scenes).toHaveLength(1));
        expect(img._inflight).toBeNull();
        expect(img.describe().searching).toBeUndefined();
    });

    it('drops a search under way when the map zooms out past the minimum zoom', async () => {
        const map = fakeMap();
        let answer;
        const fetch = vi.fn(() => new Promise(r => { answer = r; }));
        const { img, status } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        map.setZoom(6);
        await img.refresh();
        answer({ ok: true, status: 200, json: async () => ({ features: pinedale }) });
        await new Promise(r => setTimeout(r, 10));
        expect(img.scenes).toEqual([]);
        expect(map.sources.size).toBe(0);
        expect(status.at(-1)).toEqual({ note: 'Zoom in to see imagery (from zoom 8).' });
    });

    it('takes a year as the season on show in that year, and a month as that month', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img } = imagery(map, fetch);
        img.setVisible(true);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        expect(img.setTime({ date: '2022' })).toEqual({ success: true });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        expect(fetch.bodies[1].datetime).toBe('2022-05-01T00:00:00Z/2022-06-15T23:59:59Z');
        img.setTime({ date: '2022-07' });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
        expect(fetch.bodies[2].datetime).toBe('2022-07-01T00:00:00Z/2022-07-31T23:59:59Z');
        expect(img.setTime({ date: '2018-02-30' })).toMatchObject({ success: false, error: expect.stringContaining('a year (YYYY)') });
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('follows the controls again when one its window uses changes, after set_time gave it other dates', async () => {
        const map = fakeMap();
        const fetch = fakeApi(pinedale);
        const { img } = imagery(map, fetch, { datetime: '{{YEAR}}-05-01/{{YEAR}}-06-30' });
        img.setTokens({ YEAR: 2018, OTHER: 'a' });
        img.setVisible(true);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        expect(img.describe().window_set_by).toBe('controls');
        img.setTime({ date: '2022' });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        expect(fetch.bodies[1].datetime).toBe('2022-05-01T00:00:00Z/2022-06-30T23:59:59Z');
        expect(img.describe().window_set_by).toBe('set_time');
        await vi.waitFor(() => expect(img.searched.window).toBe('2022-05-01T00:00:00Z/2022-06-30T23:59:59Z'));
        // another control moves: set_time's dates stay
        img.setTokens({ YEAR: 2018, OTHER: 'b' });
        await img.refresh();
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(img.describe().datetime).toBe('2022-05-01T00:00:00Z/2022-06-30T23:59:59Z');
        // the year moves: the controls take the window back
        img.setTokens({ YEAR: 2020, OTHER: 'b' });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
        expect(fetch.bodies[2].datetime).toBe('2020-05-01T00:00:00Z/2020-06-30T23:59:59Z');
        expect(img.describe().window_set_by).toBe('controls');
        // a window from config alone says nothing about controls
        expect(imagery(fakeMap(), fakeApi([])).img.describe().window_set_by).toBeUndefined();
    });

    describe('with the Settings controls', () => {
        // the preview's year slider, through the real bus and the real binding
        const setup = () => {
            const map = fakeMap();
            const fetch = fakeApi(pinedale);
            const { img, status } = imagery(map, fetch, { datetime: '{{YEAR}}-05-01/{{YEAR}}-06-30' });
            const bus = new ParamBus([
                { id: 'year', token: 'YEAR', control: 'slider', options: [2017, 2018, 2019, 2020, 2021, 2022], default: 2018 },
                { id: 'other', options: ['a', 'b'] },
            ]);
            const mm = { layers: new Map([['s2', { imagery: img }]]), applyParamFilter: () => {} };
            bindParamFilters(mm, new Scope({ params: bus }));
            img.setVisible(true);
            return { map, fetch, img, status, bus };
        };
        const searched = (fetch, n) => fetch.bodies[n - 1].datetime;

        it('moves the year control for a year it offers, so the reader sees it', async () => {
            const { fetch, img, bus } = setup();
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
            expect(img.setTime({ date: '2022' })).toEqual({ success: true, control: 'year' });
            expect(bus.values.year).toBe(2022);
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
            expect(searched(fetch, 2)).toBe('2022-05-01T00:00:00Z/2022-06-30T23:59:59Z');
            expect(img.describe().window_set_by).toBe('controls');
            // a year it does not offer: the window moves, the control stays
            expect(img.setTime({ date: '2024' })).toEqual({ success: true });
            expect(bus.values.year).toBe(2022);
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
            expect(img.describe().window_set_by).toBe('set_time');
        });

        it('goes back to a year the control already shows, which the bus sends no change for', async () => {
            const { fetch, img, bus } = setup();
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
            // the first round's case: a year, then the year the control started on
            expect(img.setTime({ date: '2022' })).toEqual({ success: true, control: 'year' });
            await vi.waitFor(() => expect(img.searched?.window).toBe('2022-05-01T00:00:00Z/2022-06-30T23:59:59Z'));
            expect(img.setTime({ date: '2018' })).toEqual({ success: true, control: 'year' });
            expect(bus.values.year).toBe(2018);
            await vi.waitFor(() => expect(img.searched?.window).toBe('2018-05-01T00:00:00Z/2018-06-30T23:59:59Z'));
            // after a month from set_time, "controls" hands back to the year the control shows
            img.setTime({ date: '2018-06' });
            await vi.waitFor(() => expect(img.searched?.window).toBe('2018-06-01T00:00:00Z/2018-06-30T23:59:59Z'));
            expect(img.setTime({ date: 'controls' })).toEqual({ success: true });
            await vi.waitFor(() => expect(img.searched?.window).toBe('2018-05-01T00:00:00Z/2018-06-30T23:59:59Z'));
            expect(img.describe().window_set_by).toBe('controls');
        });

        it('keeps set_time\'s season for a year once set_time has given one, leaving the control', async () => {
            const { fetch, img, bus } = setup();
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
            img.setTime({ date: '2018-07' });
            await vi.waitFor(() => expect(img.searched?.window).toBe('2018-07-01T00:00:00Z/2018-07-31T23:59:59Z'));
            expect(img.setTime({ date: '2022' })).toEqual({ success: true });
            expect(bus.values.year).toBe(2018);
            await vi.waitFor(() => expect(img.searched?.window).toBe('2022-07-01T00:00:00Z/2022-07-31T23:59:59Z'));
        });

        it('draws again when the window comes back after the controls made it unreadable', async () => {
            const map = fakeMap();
            const fetch = fakeApi(pinedale);
            const { img, status } = imagery(map, fetch, { datetime: '{{START}}/{{END}}' });
            img.setTokens({ START: 2018, END: 2019 });
            img.setVisible(true);
            await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
            img.setTokens({ START: 2020, END: 2019 });
            expect(status.at(-1)).toEqual({ note: 'Choose dates to see imagery.' });
            expect(img.scenes).toEqual([]);
            img.setTokens({ START: 2018, END: 2019 });
            await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('hands the window back to the controls on date "controls", and refuses it with none', async () => {
            const { fetch, img } = setup();
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
            img.setTime({ date: '2018-06-10/2018-06-20' });
            await vi.waitFor(() => expect(img.describe().window_set_by).toBe('set_time'));
            expect(img.setTime({ date: 'controls' })).toEqual({ success: true });
            expect(img.describe()).toMatchObject({ window_set_by: 'controls', datetime: '2018-05-01T00:00:00Z/2018-06-30T23:59:59Z' });
            expect(imagery(fakeMap(), fakeApi([])).img.setTime({ date: 'controls' }).success).toBe(false);
        });

        it('keeps the window on screen when the control is removed', async () => {
            const { fetch, img, bus, status } = setup();
            await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
            bus.set('year', 2020);
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect(img.searched?.window).toBe('2020-05-01T00:00:00Z/2020-06-30T23:59:59Z'));
            bus.remove('year');
            expect(img.describe().datetime).toBe('2020-05-01T00:00:00Z/2020-06-30T23:59:59Z');
            expect(img.describe().window_set_by).toBeUndefined();
            await img.refresh();
            expect(fetch).toHaveBeenCalledTimes(2);
            expect(img.scenes).toHaveLength(4);
            expect(status.at(-1).note).not.toMatch(/Choose dates/);
            // and set_time's dates too
            img.setTime({ date: '2021' });
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
            expect(searched(fetch, 3)).toBe('2021-05-01T00:00:00Z/2021-06-30T23:59:59Z');
        });

        it('leaves set_time\'s dates when another control moves', async () => {
            const { fetch, img, bus } = setup();
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
            img.setTime({ date: '2018-06' });
            await vi.waitFor(() => expect(img.searched?.window).toBe('2018-06-01T00:00:00Z/2018-06-30T23:59:59Z'));
            bus.set('other', 'b');
            expect(img.describe().window_set_by).toBe('set_time');
            bus.set('year', 2019);
            await vi.waitFor(() => expect(img.searched?.window).toBe('2019-05-01T00:00:00Z/2019-06-30T23:59:59Z'));
        });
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

    it('gives the agent set_time, which an app without a timed or imagery layer does not get', async () => {
        const c = await load({ imagery: { datetime: '2018' } });
        const names = (cat) => createCoreMapTools({}, cat).map(t => t.name);
        expect(names(c)).toContain('set_time');
        const plain = new PortolanCatalog({ fetchJson: async () => ({ ...structuredClone(s2), assets: {} }), pmtilesMetadata: async () => null });
        await plain.load({ collections: [{ collection_url: COLLECTION_URL }] });
        expect(names(plain)).not.toContain('set_time');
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
        expect(await mm.setTime({ layer_id: 's2', start: '2017', end: '2018' })).toMatchObject({ datetime: '2017-01-01T00:00:00Z/2018-12-31T23:59:59Z' });
        expect(await mm.setTime({ layer_id: 's2', start: '2018-07' })).toMatchObject({ datetime: '2018-07-01T00:00:00Z/..' });
        expect(await mm.setTime({ layer_id: 's2', date: 'last summer' })).toMatchObject({ success: false });
        expect(mm.getMapState().layers.s2.imagery).toMatchObject({ max_cloud: 20, min_zoom: 8 });
        mm.hideLayer('s2');
        expect([...map.layers.values()].filter(l => l.id.startsWith('layer-imagery-')).every(l => l.layout.visibility === 'none')).toBe(true);
        fetchSpy.mockRestore();
    });

    it('takes the controls\' tokens, even before it has loaded', async () => {
        const map = fakeMap();
        const mm = Object.create(MapManager.prototype);
        Object.assign(mm, { map, layers: new Map(), _controlsContainerEl: null, applyParamFilter: () => {} });
        const bus = new ParamBus([{ id: 'year', control: 'slider', options: [2018, 2019, 2020], default: 2019 }]);
        bindParamFilters(mm, new Scope({ params: bus }));
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fakeApi(pinedale));
        mm.registerLayer({
            layerId: 's2', datasetId: 's2', displayName: 'Sentinel-2', type: 'imagery', defaultVisible: true,
            imagery: { api: API, collection: 'sentinel-2-l2a', settings: { datetime: '{{YEAR}}-06-01/{{YEAR}}-06-30' }, tileUrl: h => h },
        });
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchSpy.mock.calls[0][1].body).datetime).toBe('2019-06-01T00:00:00Z/2019-06-30T23:59:59Z');
        mm._visibilityChanged = () => ({});
        expect(await mm.setTime({ layer_id: 's2', date: '2020' })).toMatchObject({ success: true, control_set: 'year', window_set_by: 'controls' });
        expect(bus.values.year).toBe(2020);
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
        fetchSpy.mockRestore();
    });
});

describe('scenes a new search replaced', () => {
    // A map with MapLibre's once/on/off and isSourceLoaded, which goes idle
    // only when told to: an animated layer keeps it from going idle.
    function eventedMap() {
        const map = fakeMap();
        const listeners = new Map();
        const loadedSources = new Set();
        map.on = (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); };
        map.once = (ev, fn) => { const w = (e) => { map.off(ev, w); fn(e); }; w.inner = fn; map.on(ev, w); };
        map.off = (ev, fn) => { for (const f of listeners.get(ev) || []) if (f === fn || f.inner === fn) listeners.get(ev).delete(f); };
        map.fire = (ev, e) => { for (const f of [...(listeners.get(ev) || [])]) f(e); };
        map.count = (ev) => listeners.get(ev)?.size || 0;
        map.isSourceLoaded = (id) => loadedSources.has(id);
        map.loadAll = () => { for (const id of map.sources.keys()) loadedSources.add(id); };
        return map;
    }
    const sceneLayers = (map) => map.order.filter(id => id.startsWith('layer-imagery-'));
    const second = pinedale.map(f => ({ ...f, id: `${f.id}-later`, properties: { ...f.properties, datetime: f.properties.datetime.replace('2018-06', '2018-07').replace('2018-05', '2018-08') } }));

    async function twoWindows() {
        const map = eventedMap();
        const fetch = vi.fn(async (_url, init) => {
            const body = JSON.parse(init.body);
            return { ok: true, json: async () => ({ features: body.datetime.startsWith('2018-07') ? second : pinedale }) };
        });
        const { img } = imagery(map, fetch, { datetime: '2018-06' });
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(4));
        map.fire('idle');
        expect(sceneLayers(map)).toHaveLength(4);
        img.setTime({ date: '2018-07' });
        await vi.waitFor(() => expect(img.scenes[0].id).toMatch(/-later$/));
        return { map, img };
    }

    beforeEach(() => vi.useRealTimers());

    it('go once the new scenes\' tiles have loaded, though the map never goes idle', async () => {
        const { map } = await twoWindows();
        // both windows on the map while the new tiles load
        expect(sceneLayers(map)).toHaveLength(8);
        // a source's metadata alone is not its tiles
        map.loadAll();
        map.fire('sourcedata', { sourceId: 'src-imagery-x', sourceDataType: 'metadata' });
        expect(sceneLayers(map)).toHaveLength(8);
        map.fire('sourcedata', { sourceId: 'any', tile: {} });
        expect(sceneLayers(map)).toHaveLength(4);
        expect(map.sources.size).toBe(4);
        expect(map.count('idle')).toBe(0);
        expect(map.count('sourcedata')).toBe(0);
    });

    it('wait while any new scene is still loading', async () => {
        const { map, img } = await twoWindows();
        const newSources = img.scenes.map(s => img.layers.get(s.id).sourceId);
        map.isSourceLoaded = (id) => id !== newSources[2];
        map.fire('sourcedata', { tile: {} });
        expect(sceneLayers(map)).toHaveLength(8);
    });

    it('go after a time at most, with no idle and no tiles', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { map } = await twoWindows();
        expect(sceneLayers(map)).toHaveLength(8);
        vi.advanceTimersByTime(STALE_SCENES_MS);
        expect(sceneLayers(map)).toHaveLength(4);
        vi.useRealTimers();
    });

    it('do not pile up over a run of windows, and idle still drops them at once', async () => {
        const { map, img } = await twoWindows();
        // a third window before the second's tiles load: one wait, not two
        img.setTime({ date: '2018-06' });
        await vi.waitFor(() => expect(img.scenes[0].id).not.toMatch(/-later$/));
        expect(map.count('idle')).toBe(1);
        expect(map.count('sourcedata')).toBe(1);
        map.fire('idle');
        expect(sceneLayers(map)).toHaveLength(4);
        expect(map.count('sourcedata')).toBe(0);
    });
});

describe('scenes near the window\'s middle (prefer: "date")', () => {
    const at = (id, place, date, cc) => ({
        id, bbox: place, properties: { datetime: `${date}T18:00:00Z`, 'eo:cloud_cover': cc },
        assets: { visual: { href: `https://x/${id}.tif` } },
    });
    const A = [-110, 42, -109, 43];
    const B = [-109, 42, -108, 43];
    const items = [
        at('a-early-clear', A, '2019-05-02', 0), at('a-mid', A, '2019-05-16', 8), at('a-late', A, '2019-05-29', 3),
        at('b-early', B, '2019-05-03', 1), at('b-mid', B, '2019-05-15', 9),
    ];

    it('ranks each place\'s scenes by distance from the target, then cloud', () => {
        const target = windowCentre('2019-05-01T00:00:00Z/2019-05-31T23:59:59Z');
        expect(new Date(target).toISOString().slice(0, 10)).toBe('2019-05-16');
        expect(pickScenes(items, { target }).map(s => s.id)).toEqual(['a-mid', 'b-mid', 'a-late', 'b-early', 'a-early-clear']);
        // by cloud without one, as before
        expect(pickScenes(items).map(s => s.id)).toEqual(['a-early-clear', 'b-early', 'a-late', 'b-mid', 'a-mid']);
        expect(windowCentre('2019-05-01T00:00:00Z/..')).toBeNull();
    });

    it('is taken from the catalog and used for the search\'s scenes', async () => {
        const load = async (imagery) => {
            const c = new PortolanCatalog({ fetchJson: async () => structuredClone(s2), pmtilesMetadata: async () => null });
            await c.load({ titiler_url: 'https://titiler.test', collections: [{ collection_url: COLLECTION_URL, imagery }] });
            return c.getMapLayerConfigs()[0].imagery.settings;
        };
        expect((await load({ datetime: '2018-06', prefer: 'date' })).prefer).toBe('date');
        expect((await load({ datetime: '2018-06', prefer: 'anything' })).prefer).toBeUndefined();
        const map = fakeMap();
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ features: items }) }));
        const { img } = imagery(map, fetch, { datetime: '2019-05', prefer: 'date' });
        img.setVisible(true);
        await vi.waitFor(() => expect(img.scenes).toHaveLength(5));
        expect(img.scenes[0].id).toBe('a-mid');
    });
});

// SchmidtDSE/glen#658: a titiler-stacapi server searches and mosaics.
describe('a mosaic from a server', () => {
    const SERVER = 'https://mosaic.test';
    const render = { assets: ['visual', 'scl'], expression: 'b1;b2;b3;where(b4==3,1,0)', pixel_selection: 'lastbandlow' };

    function mosaicMap(zoom = 10) {
        const map = fakeMap({ zoom });
        const on = {};
        map.on = (ev, fn) => (on[ev] ??= new Set()).add(fn);
        map.once = map.on;
        map.off = (ev, fn) => on[ev]?.delete(fn);
        map.fire = (ev, e) => { for (const f of [...(on[ev] || [])]) f(e); };
        map.addLayer({ id: 'anchor', type: 'background', layout: {}, paint: {} });
        return map;
    }
    function layer(map, settings = {}, mosaic = {}) {
        const status = [];
        const fetch = vi.fn();
        const img = new StacImagery(map, {
            layerId: 's2', anchorId: 'anchor', api: API, collection: 'sentinel-2-l2a', fetch,
            mosaic: { url: SERVER, render, ...mosaic },
            settings: { datetime: '2019-06', max_cloud: 40, ...settings }, onStatus: s => status.push(s),
        });
        return { img, status, fetch };
    }
    const drawn = (map) => [...map.sources.values()].map(s => new URL(s.tiles[0]).searchParams);

    it('writes the dates, cloud limit, order and render into one tile URL', () => {
        const url = mosaicTileUrl({ url: `${SERVER}/`, collection: 's2', window: 'a/b', maxCloud: 40, sortby: 'properties.eo:cloud_cover', render: { ...render, tilesize: 256 } });
        expect(url).toMatch(/^https:\/\/mosaic\.test\/collections\/s2\/tiles\/WebMercatorQuad\/\{z\}\/\{x\}\/\{y\}\.png\?/);
        const q = new URL(url).searchParams;
        expect(q.get('filter')).toBe('eo:cloud_cover<40');
        expect(q.get('sortby')).toBe('properties.eo:cloud_cover');
        expect(q.getAll('assets')).toEqual(['visual', 'scl']);
        expect(q.get('expression')).toBe(render.expression);
        expect(q.getAll('tilesize')).toEqual(['256']);
        const plain = new URL(mosaicTileUrl({ url: SERVER, collection: 's2', window: 'a/b', maxCloud: null, render })).searchParams;
        expect([plain.has('filter'), plain.has('sortby')]).toEqual([false, false]);
    });

    it('draws one source with no search, and keeps it when the map moves', async () => {
        const map = mosaicMap();
        const { img, status, fetch } = layer(map);
        img.setVisible(true);
        await img.refresh();
        expect(fetch).not.toHaveBeenCalled();
        expect(map.sources.size).toBe(1);
        expect(drawn(map)[0].get('datetime')).toBe('2019-06-01T00:00:00Z/2019-06-30T23:59:59Z');
        expect(map.order.at(-1)).toBe('anchor');
        expect(status.at(-1)).toEqual({ busy: true });
        map.fire('idle');
        const note = { note: 'Mosaic of scenes under 40% cloud, 1 Jun – 30 Jun 2019.' };
        expect(status.at(-1)).toEqual(note);
        img.setVisible(false);
        expect(status.at(-1)).toEqual({});
        img.setVisible(true);
        expect(status.at(-1)).toEqual(note);
        expect(img.describe()).not.toHaveProperty('scenes');
        expect(img.describe()).toMatchObject({ max_cloud: 40, min_zoom: 9, mosaic: expect.any(String) });
    });

    it('keeps the old window beneath the new one until it has loaded, longer than it keeps scenes', () => {
        vi.useFakeTimers();
        try {
            const map = mosaicMap();
            const { img } = layer(map, { datetime: '2019-{{MONTH}}' });
            img.setTokens({ MONTH: '06' });
            img.setVisible(true);
            map.fire('idle');
            img.setTokens({ MONTH: '07' });
            expect(map.sources.size).toBe(2);
            expect(map.order.at(-2)).toContain('2019-07-01');
            vi.advanceTimersByTime(STALE_SCENES_MS + 1);
            expect(map.sources.size).toBe(2);
            vi.advanceTimersByTime(STALE_MOSAIC_MS);
            expect(drawn(map).map(q => q.get('datetime').slice(0, 7))).toEqual(['2019-07']);
        } finally { vi.useRealTimers(); }
    });

    it('draws nothing below its minimum zoom', () => {
        const map = mosaicMap(8.5);
        const { img, status } = layer(map);
        img.setVisible(true);
        expect(map.sources.size).toBe(0);
        expect(status.at(-1).note).toMatch(/from zoom 9/);
    });

    it('says when the server fails a tile, and not for another source', () => {
        const map = mosaicMap();
        const { img, status } = layer(map);
        img.setVisible(true);
        map.fire('error', { sourceId: 'roads', error: { status: 500 } });
        expect(status.at(-1)).toEqual({ busy: true });
        map.fire('error', { sourceId: [...map.sources.keys()][0], error: { status: 500 } });
        expect(status.at(-1).error).toContain('500');
        map.fire('idle');
        expect(status.at(-1).error).toContain('500');
    });

    it('is taken from the catalog entry, and described without scene limits', async () => {
        const c = new PortolanCatalog({ fetchJson: async () => structuredClone(s2), pmtilesMetadata: async () => null });
        await c.load({ collections: [{ collection_url: COLLECTION_URL, imagery: { mosaic_url: SERVER, datetime: '2019-06', sortby: 'properties.eo:cloud_cover' } }] });
        const [cfg] = c.getMapLayerConfigs();
        expect(cfg.imagery).toMatchObject({ mosaic: { url: SERVER, sortby: 'properties.eo:cloud_cover', render: { assets: ['visual'] } }, settings: { min_zoom: 9 } });
        expect(c.generatePrompt()).toContain('satellite imagery mosaic, searched by date from zoom 9');
        const d = describeLayer(c, c.layers.get('sentinel-2-l2a'));
        expect(d).toMatchObject({ mosaic: true, min_zoom: 9 });
        expect(d).not.toHaveProperty('max_scenes');
    });

    it('draws one collection several ways from a list', async () => {
        const c = new PortolanCatalog({ fetchJson: async () => structuredClone(s2), pmtilesMetadata: async () => null });
        await c.load({ collections: [{ collection_url: COLLECTION_URL, visible: true, display_name: 'True colour', imagery: [
            { mosaic_url: SERVER, datetime: '2019-06' },
            { id: 'ndvi', display_name: 'NDVI', visible: false, mosaic_url: SERVER, datetime: '2019-06', render: { assets: ['red', 'nir'], expression: '(b2-b1)/(b2+b1)' } },
        ] }] });
        expect(c.getMapLayerConfigs().map(l => [l.layerId, l.displayName, l.defaultVisible])).toEqual([
            ['sentinel-2-l2a', 'True colour', true], ['sentinel-2-l2a/ndvi', 'NDVI', false]]);
    });
});
