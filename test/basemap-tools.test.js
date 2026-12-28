// @vitest-environment jsdom
// What the agent knows about the basemap and can do with it (SchmidtDSE/glen#579).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { createBasemapTools, identifyUrl, imageOnShow } from '../app/basemap-tools.js';
import { createCoreMapTools } from '../core/map-tools.js';

let view;
function createManager(options = {}) {
    view = { center: { lng: -93.6, lat: 42 }, zoom: 14 };
    class FakeMap {
        constructor() { this.visibility = {}; }
        addControl() {}
        on() {}
        getLayer(id) { return /^(natgeo|satellite|plain)-(base|overlay)$/.test(id) ? { id } : null; }
        getSource() { return null; }
        setLayoutProperty(id, _p, v) { this.visibility[id] = v; }
        getCenter() { return view.center; }
        getZoom() { return view.zoom; }
    }
    vi.stubGlobal('pmtiles', { Protocol: class { tile() {} } });
    vi.stubGlobal('maplibregl', { addProtocol() {}, Map: FakeMap, NavigationControl: class {} });
    return new MapManager('map', options);
}
afterEach(() => vi.unstubAllGlobals());

const row = (date, res, from, to, order, extra = {}) => ({ layerId: 4, attributes: {
    'DATE (YYYYMMDD)': date, 'RESOLUTION (M)': res, DESCRIPTION: 'WV02', SOURCE: 'Vantor', SOURCE_INFO: 'Vivid',
    FROM_CACHE_LEVEL: String(from), TO_CACHE_LEVEL: String(to), DRAW_ORDER: String(order), ...extra,
} });
const LOW = row('Null', '15', 0, 11, 70, { SOURCE: 'Earthstar Geographics', SOURCE_INFO: 'TerraColor NextGen', DESCRIPTION: 'TerraColor NextGen' });
// Esri's answer for Ames, Iowa, 2026-12-28
const AMES = [row('20250714', '0.5', 12, 19, 80), row('20191120', '0.0762', 20, 21, 100), LOW];

describe('the basemap in get_map_state', () => {
    it('names the one on show, what it shows and that it cannot be queried, before the layers', () => {
        const mm = createManager();
        const state = mm.getMapState();
        expect(state.basemap).toMatchObject({ name: 'natgeo', label: 'NatGeo', shows: expect.stringMatching(/rivers/), note: expect.stringMatching(/queried/) });
        expect(state.basemap.credit).toMatch(/^Tiles © Esri/);
        expect(Object.keys(state).indexOf('basemap')).toBeLessThan(Object.keys(state).indexOf('layers'));
        mm.setBasemap('satellite');
        expect(mm.getMapState().basemap.name).toBe('satellite');
    });

    it('is left out when one layer is asked for', () => {
        const mm = createManager();
        mm.layers.set('a', { displayName: 'A', type: 'raster', visible: true, filter: null, defaultFilter: null });
        mm.describeLegend = () => ({ legend: null });
        expect(mm.getMapState({ layerId: 'a' })).not.toHaveProperty('basemap');
    });

    it('describes a custom basemap by the app\'s words, never by NatGeo\'s', () => {
        const url = 'https://t/{z}/{x}/{y}.png';
        const told = createManager({ customBasemap: { url, label: 'Topo', description: 'Contours and trails', attribution: 'USGS' } });
        expect(told.describeBasemap()).toMatchObject({ label: 'Topo', shows: 'Contours and trails', credit: 'USGS' });
        const untold = createManager({ customBasemap: { url, label: 'Topo' } }).describeBasemap();
        expect(untold).not.toHaveProperty('shows');
        expect(untold).not.toHaveProperty('credit');
        // a new label alone keeps NatGeo's tiles, so its description too
        expect(createManager({ customBasemap: { label: 'Reference' } }).describeBasemap()).toMatchObject({ label: 'Reference', shows: expect.stringMatching(/rivers/) });
    });
});

describe('set_basemap', () => {
    it('is in the core tools, switches the map and marks the reader\'s button', () => {
        document.body.innerHTML = '<button class="basemap-btn" data-basemap="satellite"></button>';
        const mm = createManager();
        const tool = createCoreMapTools(mm, { layers: new Map() }).find(t => t.name === 'set_basemap');
        expect(tool.inputSchema.properties.basemap.enum).toEqual(['natgeo', 'satellite', 'plain']);
        const out = JSON.parse(tool.execute({ basemap: 'satellite' }));
        expect(out).toMatchObject({ success: true, basemap: { name: 'satellite' } });
        expect(mm.map.visibility).toMatchObject({ 'satellite-base': 'visible', 'natgeo-base': 'none', 'plain-overlay': 'none' });
        expect(document.querySelector('.basemap-btn').getAttribute('aria-pressed')).toBe('true');
        expect(JSON.parse(tool.execute({ basemap: 'osm' })).error).toMatch(/natgeo, satellite, plain/);
        expect(mm.describeBasemap().name).toBe('satellite');
    });

    it('lists a custom basemap by its label', () => {
        const [tool] = createBasemapTools(createManager({ customBasemap: { url: 'https://t/{z}', label: 'Topo', description: 'Contours' } }));
        expect(tool.description).toContain('- natgeo: Topo, Contours');
    });
});

describe('get_basemap_imagery_date', () => {
    let mm, fetchJson, run;
    beforeEach(() => {
        mm = createManager();
        fetchJson = vi.fn(async () => ({ results: AMES }));
        const tool = createBasemapTools(mm, { fetchJson }).find(t => t.name === 'get_basemap_imagery_date');
        run = async (args) => JSON.parse(await tool.execute(args));
    });

    it('asks nothing of Esri unless the satellite basemap is on', async () => {
        expect((await run({})).error).toMatch(/NatGeo.*set_basemap/);
        expect(fetchJson).not.toHaveBeenCalled();
    });

    it('answers for the view\'s centre, or a point', async () => {
        mm.setBasemap('satellite');
        expect(await run({})).toMatchObject({ success: true, point: [-93.6, 42], zoom: 14, image: { date: '2025-07-14', resolution_m: 0.5, source: 'Vantor' } });
        await run({ point: [10, 0] });
        expect(new URL(fetchJson.mock.calls[1][0]).searchParams.get('geometry')).toBe('10,0');
        expect((await run({ point: [10] })).error).toMatch(/left out/);
        expect((await run({ point: [10, 95] })).error).toMatch(/degrees/);
        // an empty list is a model's way of leaving it out
        expect((await run({ point: [] })).point).toEqual([-93.6, 42]);
    });

    it('reports a service that fails, or answers with an error', async () => {
        mm.setBasemap('satellite');
        fetchJson.mockRejectedValueOnce(new Error('HTTP 503'));
        expect(await run({})).toMatchObject({ success: false, error: expect.stringMatching(/503/) });
        fetchJson.mockResolvedValueOnce({ error: { code: 400, message: 'Invalid geometry' } });
        expect(await run({})).toMatchObject({ success: false, error: expect.stringMatching(/Invalid geometry/) });
    });

    it('works for a custom basemap that is World Imagery', async () => {
        mm = createManager({ customBasemap: { url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', label: 'Photo' } });
        const tool = createBasemapTools(mm, { fetchJson }).find(t => t.name === 'get_basemap_imagery_date');
        expect(JSON.parse(await tool.execute({})).success).toBe(true);
    });
});

describe('imageOnShow', () => {
    it('gives the mosaic with no date low down, and the dated image as another zoom\'s', () => {
        const out = imageOnShow(AMES, 8);
        expect(out.image).toMatchObject({ date: null, resolution_m: 15, map_zooms: [0, 10] });
        expect(out.note).toMatch(/no date/);
        expect(out.at_other_zooms).toEqual([expect.objectContaining({ date: '2025-07-14', map_zooms: [11, 18] })]);
    });

    it('changes image where MapLibre changes tile level, half a zoom before the whole one', () => {
        expect(imageOnShow(AMES, 10.4).image.date).toBeNull();
        expect(imageOnShow(AMES, 10.5).image.date).toBe('2025-07-14');
    });

    it('keeps to the levels the basemap loads, however far in the map is', () => {
        const out = imageOnShow(AMES, 21);
        expect(out.image.date).toBe('2025-07-14');
        expect(JSON.stringify(out)).not.toContain('2019');
    });

    it('takes the image drawn on top, and says when there is none', () => {
        expect(imageOnShow([row('20200101', '1', 12, 19, 80), row('20240314', '0.15', 12, 19, 100)], 14).image.date).toBe('2024-03-14');
        expect(imageOnShow([row('20240320', '0.31', 12, 17, 80)], 18)).toMatchObject({ image: null, note: expect.stringMatching(/no image/), at_other_zooms: [{ date: '2024-03-20' }] });
        expect(imageOnShow(undefined, 5)).toEqual({ image: null, note: expect.any(String) });
    });

    it('builds a request whose extent surrounds the point', () => {
        const p = new URL(identifyUrl(-76.4, -6.5)).searchParams;
        const [w, s, e, n] = p.get('mapExtent').split(',').map(Number);
        expect(w < -76.4 && e > -76.4 && s < -6.5 && n > -6.5).toBe(true);
        expect(p.get('layers')).toBe('all:4');
    });
});
