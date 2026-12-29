import { describe, it, expect, vi } from 'vitest';
import { createMapControlTools, createProjectionTool, DEFAULT_HINTS } from '../app/map-control-tools.js';

const SQL_WORDS = /get_stac_details|get_schema|SELECT DISTINCT|read_parquet|\bSQL\b/;

const bounds = (w, s, e, n) => ({ getWest: () => w, getSouth: () => s, getEast: () => e, getNorth: () => n });

function stubMap() {
    return {
        flyTo: vi.fn(() => ({ success: true })),
        resetStyle: vi.fn(() => ({ success: true, reset: 'map' })),
        getMapState: vi.fn(() => ({ layers: {} })),
        map: { fitBounds: vi.fn(), getCenter: () => ({ lng: -77.123456, lat: 18.5 }), getZoom: () => 8.123, getBounds: () => bounds(-78.00001, 18, -76.5, 19) },
    };
}

describe('createMapControlTools', () => {
    it('describes values without SQL or STAC tools by default', () => {
        const text = createMapControlTools(stubMap(), { geocoder: { forwardGeocode: async () => [] } })
            .map(t => t.description).join('\n');
        expect(text).not.toMatch(SQL_WORDS);
    });

    it('takes an app\'s wording through hints', () => {
        const hints = { filterValues: 'FILTER HINT', styleValues: 'STYLE HINT', flyTo: 'FLY', geocode: 'GEO' };
        const byName = Object.fromEntries(createMapControlTools(stubMap(), { geocoder: { forwardGeocode: async () => [] }, hints }).map(t => [t.name, t.description]));
        expect(byName.set_filter).toContain('FILTER HINT');
        expect(byName.set_style).toContain('STYLE HINT');
        expect(byName.fly_to).toBe('FLY');
        expect(byName.geocode).toBe('GEO');
        expect(byName.set_filter).not.toContain(DEFAULT_HINTS.filterValues);
    });

    it('passes fly_to through unchanged without a layer extent', () => {
        const mm = stubMap();
        const fly = createMapControlTools(mm).find(t => t.name === 'fly_to');
        expect(fly.inputSchema.required).toEqual(['center']);
        fly.execute({ center: [1, 2], zoom: 5 });
        expect(mm.flyTo).toHaveBeenCalledWith({ center: [1, 2], zoom: 5 });
    });

    it('frames a layer or bbox when given a layer extent', () => {
        const mm = stubMap();
        const fly = createMapControlTools(mm, { layerExtent: (id) => (id === 'a' ? [0, 1, 2, 3] : null) })
            .find(t => t.name === 'fly_to');
        expect(JSON.parse(fly.execute({ layer_id: 'a' }))).toEqual({ success: true, bbox: [0, 1, 2, 3] });
        expect(mm.map.fitBounds).toHaveBeenCalledWith([[0, 1], [2, 3]], expect.any(Object));
        expect(JSON.parse(fly.execute({ layer_id: 'b' })).success).toBe(false);
    });

    it('lets the host reset layers MapManager cannot', () => {
        const mm = stubMap();
        const reset = createMapControlTools(mm, { resetStyle: (id) => (id === 'r' ? { success: true, reset: 'host' } : undefined) })
            .find(t => t.name === 'reset_style');
        expect(JSON.parse(reset.execute({ layer_id: 'r' })).reset).toBe('host');
        expect(JSON.parse(reset.execute({ layer_id: 'v' })).reset).toBe('map');
    });

    it('adds the view to get_map_state on request', () => {
        const state = createMapControlTools(stubMap(), { reportView: true }).find(t => t.name === 'get_map_state');
        expect(JSON.parse(state.execute({})).view).toEqual({ center: [-77.1235, 18.5], zoom: 8.12, bounds: [-78, 18, -76.5, 19] });
    });

    it('keeps the bounds within ±180, west past east across the antimeridian (SchmidtDSE/glen#715)', () => {
        const mm = stubMap();
        const state = createMapControlTools(mm, { reportView: true }).find(t => t.name === 'get_map_state');
        const seen = (...b) => { mm.map.getBounds = () => bounds(...b); return JSON.parse(state.execute({})).view.bounds; };
        expect(seen(170, -10, 195, 10)).toEqual([170, -10, -165, 10]);
        expect(seen(-190, -10, -170, 10)).toEqual([170, -10, -170, 10]);
        expect(seen(-300, -80, 300, 80)).toEqual([-180, -80, 180, 80]);
        expect(seen(150, -10, 180, 10)).toEqual([150, -10, 180, 10]);
    });

    it('says what the view is for only where get_map_state reports it', () => {
        const text = (o) => createMapControlTools(stubMap(), o).find(t => t.name === 'get_map_state').description;
        expect(text({ reportView: true })).toMatch(/zoom.*bounds.*"here"/s);
        expect(text({})).not.toMatch(/zoom|bounds|"here"/);
    });

    it('puts the view before the layers and passes layer_id on (SchmidtDSE/glen#695)', () => {
        const mm = stubMap();
        const calls = [];
        const inner = mm.getMapState;
        mm.getMapState = (opts) => { calls.push(opts); return inner.call(mm, opts); };
        const state = createMapControlTools(mm, { reportView: true }).find(t => t.name === 'get_map_state');
        const keys = Object.keys(JSON.parse(state.execute({})));
        expect(keys.indexOf('view')).toBeLessThan(keys.indexOf('layers'));
        state.execute({ layer_id: 'v' });
        expect(calls.at(-1)).toEqual({ layerId: 'v' });
    });

    it('offers geolocation only on opt-in, and the projection tool alone', () => {
        expect(createMapControlTools(stubMap()).map(t => t.name)).not.toContain('get_user_location');
        expect(createMapControlTools(stubMap(), { geolocateTool: true }).map(t => t.name)).toContain('get_user_location');
        expect(createProjectionTool(stubMap()).name).toBe('set_projection');
    });
});
