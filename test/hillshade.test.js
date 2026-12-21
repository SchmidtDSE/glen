import { describe, it, expect } from 'vitest';
import { hillshadeOptions, hillshadePlace, addHillshade, DEFAULT_PAINT, HILLSHADE_LAYER, HILLSHADE_SOURCE } from '../app/hillshade.js';

/** A stand-in for a MapLibre map: an ordered layer list and styledata listeners. */
function fakeMap(layers) {
    const style = layers.map(l => ({ ...l }));
    const listeners = [];
    const sources = {};
    const fire = () => listeners.forEach(f => f());
    let events = 0;
    return {
        style, sources,
        events: () => events,
        addSource: (id, s) => { sources[id] = s; },
        addLayer: (l) => { style.push({ ...l }); },
        getLayer: (id) => style.find(l => l.id === id),
        getStyle: () => ({ layers: style.map(l => ({ ...l })) }),
        moveLayer(id, before) {
            const i = style.findIndex(l => l.id === id);
            const [l] = style.splice(i, 1);
            const j = before ? style.findIndex(x => x.id === before) : style.length;
            style.splice(j, 0, l);
            events++; fire();
        },
        getLayoutProperty: (id, k) => style.find(l => l.id === id)?.layout?.[k] ?? 'visible',
        setLayoutProperty(id, k, v) {
            const l = style.find(x => x.id === id);
            l.layout = { ...l.layout, [k]: v };
            events++; fire();
        },
        on: (ev, f) => { if (ev === 'styledata') listeners.push(f); },
        fire,
    };
}

const ids = (map) => map.style.map(l => l.id);
const vis = (map) => map.getLayoutProperty(HILLSHADE_LAYER, 'visibility');

describe('hill shading above raster layers (SchmidtDSE/glen#660)', () => {
    it('is offered only when the app asks, on by default, with its paint over the default', () => {
        expect(hillshadeOptions(undefined)).toBeNull();
        expect(hillshadeOptions(false)).toBeNull();
        expect(hillshadeOptions(true)).toEqual({ visible: true, paint: DEFAULT_PAINT });
        const o = hillshadeOptions({ visible: false, paint: { 'hillshade-exaggeration': 0.3 } });
        expect(o.visible).toBe(false);
        expect(o.paint).toMatchObject({ 'hillshade-exaggeration': 0.3, 'hillshade-illumination-direction': 315 });
    });

    it('goes just above the topmost raster layer on show, and is hidden with none', () => {
        const base = { id: 'natgeo-base', type: 'raster' };
        expect(hillshadePlace([base, { id: 'outline', type: 'line' }])).toMatchObject({ visible: false });
        expect(hillshadePlace([base, { id: 'ndvi', type: 'raster' }, { id: 'routes', type: 'line' }]))
            .toEqual({ visible: true, before: 'routes', move: true });
        // a hidden raster doesn't count
        expect(hillshadePlace([base, { id: 'ndvi', type: 'raster' }, { id: 'lc', type: 'raster', layout: { visibility: 'none' } }, { id: 'routes', type: 'line' }]))
            .toMatchObject({ before: 'lc' });
        // already in place
        expect(hillshadePlace([base, { id: 'ndvi', type: 'raster' }, { id: HILLSHADE_LAYER, type: 'hillshade' }, { id: 'routes', type: 'line' }]))
            .toMatchObject({ visible: true, move: false });
    });

    it('follows the rasters as they come and go, under the vector layers, and settles without looping', () => {
        const map = fakeMap([{ id: 'natgeo-base', type: 'raster' }, { id: 'ndvi', type: 'raster', layout: { visibility: 'none' } }, { id: 'routes', type: 'line' }]);
        const shade = addHillshade(map, hillshadeOptions(true));
        expect(map.sources[HILLSHADE_SOURCE]).toMatchObject({ type: 'raster-dem', encoding: 'terrarium' });
        expect(vis(map)).toBe('none');
        map.setLayoutProperty('ndvi', 'visibility', 'visible');
        expect(ids(map)).toEqual(['natgeo-base', 'ndvi', HILLSHADE_LAYER, 'routes']);
        expect(vis(map)).toBe('visible');
        // a raster raised to the top takes the shading with it
        map.addLayer({ id: 'lc', type: 'raster' });
        map.fire();
        expect(ids(map).slice(-2)).toEqual(['lc', HILLSHADE_LAYER]);
        const before = map.events();
        map.fire();
        expect(map.events()).toBe(before);
        shade.set(false);
        expect(vis(map)).toBe('none');
        expect(shade.on()).toBe(false);
        shade.set(true);
        expect(vis(map)).toBe('visible');
    });

    it('starts off when the app says so, and adds nothing when not offered', () => {
        const map = fakeMap([{ id: 'ndvi', type: 'raster' }]);
        const shade = addHillshade(map, hillshadeOptions({ visible: false }));
        expect(vis(map)).toBe('none');
        shade.set(true);
        expect(vis(map)).toBe('visible');
        const bare = fakeMap([{ id: 'ndvi', type: 'raster' }]);
        expect(addHillshade(bare, null)).toBeNull();
        expect(ids(bare)).toEqual(['ndvi']);
    });
});
