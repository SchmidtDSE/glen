import { describe, it, expect, beforeEach } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { PALETTES } from '../app/hex-layer-helpers.js';

/**
 * Minimal MapLibre Map mock — records calls and exposes inspectable state.
 * Only implements the methods addHexTileLayer / removeHexTileLayer touch.
 */
function createMockMap() {
    const sources = new Map();
    const layers = new Map();
    const fitBoundsCalls = [];
    return {
        addSource(id, source) {
            if (sources.has(id)) throw new Error(`Source already exists: ${id}`);
            sources.set(id, source);
        },
        getSource(id) { return sources.get(id) || null; },
        removeSource(id) {
            if (!sources.has(id)) throw new Error(`No source: ${id}`);
            sources.delete(id);
        },
        addLayer(layer) {
            if (layers.has(layer.id)) throw new Error(`Layer already exists: ${layer.id}`);
            layers.set(layer.id, layer);
        },
        getLayer(id) { return layers.get(id) || null; },
        removeLayer(id) {
            if (!layers.has(id)) throw new Error(`No layer: ${id}`);
            layers.delete(id);
        },
        setLayoutProperty() {},
        setFilter() {},
        setPaintProperty() {},
        queryRenderedFeatures() { return []; },
        on() {},
        off() {},
        fitBounds(bounds, options) { fitBoundsCalls.push({ bounds, options }); },
        // Camera (pitch) — records tilts for extrusion assertions
        getPitch() { return this._pitch; },
        getMaxPitch() { return 75; },
        easeTo(opts) { this._easeToCalls.push(opts); if (opts.pitch != null) this._pitch = opts.pitch; },
        // Introspection helpers (not real MapLibre API)
        _sources: sources,
        _layers: layers,
        _fitBoundsCalls: fitBoundsCalls,
        _pitch: 0,
        _easeToCalls: [],
    };
}

/**
 * Build a MapManager with the mock map. MapManager's constructor may
 * call methods on the map — the mock ignores them gracefully.
 */
function createManager() {
    const mm = Object.create(MapManager.prototype);
    mm.map = createMockMap();
    mm.layers = new Map();
    // Stub legend helpers the mutators might call.
    mm._showLegend = () => {};
    mm._hideLegend = () => {};
    mm._refreshLegend = () => {};
    return mm;
}

describe('MapManager.addHexTileLayer', () => {
    let mm;
    beforeEach(() => { mm = createManager(); });

    it('registers a vector source and fill layer for a fresh URL', () => {
        const tileUrl = 'https://example.com/tiles/hex/abc123/{z}/{x}/{y}.pbf';
        const result = mm.addHexTileLayer({
            tileUrl,
            valueColumn: 'density',
            valueStats: { by_res: { '6': { min: 0, max: 1 } } },
            bounds: [-125, 31, -102, 49],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'Density',
            fitBounds: false,
            layerName: 'layer',
        });

        expect(result.success).toBe(true);
        expect(result.layer_id).toBe('hex-abc123');
        expect(result.already_exists).toBe(false);

        const src = mm.map._sources.get('hex-abc123');
        expect(src).toEqual({ type: 'vector', tiles: [tileUrl], minzoom: 0, maxzoom: 14 });

        const layer = mm.map._layers.get('hex-abc123');
        expect(layer.type).toBe('fill');
        expect(layer.source).toBe('hex-abc123');
        expect(layer['source-layer']).toBe('layer');
        expect(layer.paint['fill-opacity']).toBe(0.7);

        expect(mm.layers.get('hex-abc123')).toBeDefined();
        expect(mm.layers.get('hex-abc123').displayName).toBe('Density');
        expect(mm.layers.get('hex-abc123').type).toBe('vector');
        expect(mm.layers.get('hex-abc123').sourceLayer).toBe('layer');
    });

    it('renders a fill-extrusion layer and tilts the camera when extrude=true (#317)', () => {
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/e3d/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [-125, 31, -102, 49],
            palette: 'viridis',
            opacity: 0.7,
            displayName: '3D',
            fitBounds: false,
            extrude: true,
        });
        expect(result.success).toBe(true);

        const layer = mm.map._layers.get('hex-e3d');
        expect(layer.type).toBe('fill-extrusion');
        expect(layer.paint['fill-extrusion-color']).toBeDefined();
        expect(layer.paint['fill-extrusion-height']).toBeDefined();
        expect(layer.paint['fill-extrusion-base']).toBe(0);
        expect(layer.paint['fill-color']).toBeUndefined();

        expect(mm.layers.get('hex-e3d').extruded).toBe(true);
        // Camera tilted off flat
        expect(mm.map._easeToCalls.length).toBe(1);
        expect(mm.map._easeToCalls[0].pitch).toBe(45);
    });

    it('fits and tilts in one camera move when the map starts flat (#416)', () => {
        mm.map.cameraForBounds = (b, o) => ({ center: [30, 26], zoom: 5, bearing: 0, _b: b, _o: o });
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/eg1/{z}/{x}/{y}.pbf',
            valueColumn: 'pop',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [25.03, 21.97, 36.89, 31.64],
            palette: 'ylorrd',
            opacity: 0.95,
            displayName: 'Egypt',
            fitBounds: true,
            extrude: true,
        });
        // No separate fitBounds for the tilt to cancel: one easeTo carries both.
        expect(mm.map._fitBoundsCalls.length).toBe(0);
        expect(mm.map._easeToCalls).toHaveLength(1);
        expect(mm.map._easeToCalls[0]).toMatchObject({ center: [30, 26], zoom: 5, pitch: 45, duration: 800 });
    });

    it('fits without tilting when the map is already pitched (#416)', () => {
        mm.map._pitch = 30;
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/eg2/{z}/{x}/{y}.pbf',
            valueColumn: 'pop',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [25.03, 21.97, 36.89, 31.64],
            palette: 'ylorrd',
            opacity: 0.95,
            displayName: 'Egypt',
            fitBounds: true,
            extrude: true,
        });
        expect(mm.map._fitBoundsCalls.length).toBe(1);
        expect(mm.map._easeToCalls).toHaveLength(0);
    });

    it('honors an explicit extrude_max_height at the top of the ramp (#317)', () => {
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/eh/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: '3D',
            fitBounds: false,
            extrude: true,
            extrudeMaxHeight: 2500,
        });
        const height = mm.map._layers.get('hex-eh').paint['fill-extrusion-height'];
        // case → match → res 6 branch → interpolate ... max stop → 2500
        const branch = height[3][3];
        expect(branch[branch.length - 1]).toBe(2500);
    });

    it('leaves an already-tilted camera alone when adding an extruded layer (#317)', () => {
        mm.map._pitch = 30; // user already tilted
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/tilted/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis', opacity: 0.7, displayName: '3D', fitBounds: false,
            extrude: true,
        });
        expect(mm.map._easeToCalls.length).toBe(0);
    });

    it('does not tilt or extrude by default', () => {
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/flat/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '6': { min: 0, max: 100 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'flat',
            fitBounds: false,
        });
        expect(mm.map._layers.get('hex-flat').type).toBe('fill');
        expect(mm.layers.get('hex-flat').extruded).toBe(false);
        expect(mm.map._easeToCalls.length).toBe(0);
    });

    it('defaults source-layer to "layer" when layerName is omitted', () => {
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/nolayer/{z}/{x}/{y}.pbf',
            valueColumn: 'v',
            valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'X',
            fitBounds: false,
        });
        expect(result.success).toBe(true);
        expect(mm.map._layers.get('hex-nolayer')['source-layer']).toBe('layer');
    });

    it('does not apply a client-side res filter — server pyramid decides per zoom', () => {
        // Regression: previously we filtered to a single H3 resolution, which
        // hid every tile whose server-chosen target_res differed from finest_res.
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/nofilter/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '3': { min: 1, max: 1000 }, '6': { min: 1, max: 50 }, '8': { min: 1, max: 1 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'X',
            fitBounds: false,
        });
        expect(result.success).toBe(true);
        const layer = mm.map._layers.get('hex-nofilter');
        expect(layer.filter).toBeUndefined();
        expect(mm.layers.get('hex-nofilter').filter).toBeNull();
        expect(mm.layers.get('hex-nofilter').defaultFilter).toBeNull();
    });

    it('still validates a caller-supplied resolution against value_stats.by_res', () => {
        // The resolution arg is preserved for forward compatibility (a future
        // tile-URL ?res=N override); the validation guards against typos.
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/resvalid/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '5': { min: 1, max: 100 }, '8': { min: 1, max: 1 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'X',
            fitBounds: false,
            resolution: 5,
        });
        expect(result.success).toBe(true);
        const layer = mm.map._layers.get('hex-resvalid');
        expect(layer.filter).toBeUndefined();
    });

    it('rejects a resolution not present in value_stats.by_res', () => {
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/badres/{z}/{x}/{y}.pbf',
            valueColumn: 'count',
            valueStats: { by_res: { '5': { min: 1, max: 100 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'X',
            fitBounds: false,
            resolution: 9,
        });
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/resolution/i);
        expect(result.error).toContain('5');
    });

    it('uses the provided layerName as source-layer', () => {
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/named/{z}/{x}/{y}.pbf',
            valueColumn: 'v',
            valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [0, 0, 1, 1],
            palette: 'viridis',
            opacity: 0.7,
            displayName: 'X',
            fitBounds: false,
            layerName: 'hex',
        });
        expect(result.success).toBe(true);
        expect(mm.map._layers.get('hex-named')['source-layer']).toBe('hex');
        expect(mm.layers.get('hex-named').sourceLayer).toBe('hex');
    });

    it('calls fitBounds when fitBounds: true', () => {
        mm.addHexTileLayer({
            tileUrl: 'https://example.com/tiles/hex/xyz/{z}/{x}/{y}.pbf',
            valueColumn: 'v', valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [-10, -20, 30, 40],
            palette: 'viridis', opacity: 0.7, displayName: 'X',
            fitBounds: true,
        });
        expect(mm.map._fitBoundsCalls).toHaveLength(1);
        expect(mm.map._fitBoundsCalls[0].bounds).toEqual([[-10, -20], [30, 40]]);
    });

    it('returns error for invalid tileUrl', () => {
        const result = mm.addHexTileLayer({
            tileUrl: 'https://example.com/not-a-hex-url',
            valueColumn: 'v', valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [0, 0, 1, 1], palette: 'viridis',
            opacity: 0.7, displayName: 'X', fitBounds: false,
        });
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Invalid tile_url/);
    });

    it('is idempotent by hash — second call with same URL returns already_exists', () => {
        const opts = {
            tileUrl: 'https://example.com/tiles/hex/samehash/{z}/{x}/{y}.pbf',
            valueColumn: 'v', valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [0, 0, 1, 1], palette: 'viridis',
            opacity: 0.7, displayName: 'First', fitBounds: false,
        };
        const r1 = mm.addHexTileLayer(opts);
        expect(r1.already_exists).toBe(false);

        const r2 = mm.addHexTileLayer({ ...opts, displayName: 'Second' });
        expect(r2.success).toBe(true);
        expect(r2.already_exists).toBe(true);
        expect(r2.layer_id).toBe(r1.layer_id);
        // The same colours: nothing to restyle.
        expect(r2.restyled).toBe(false);
        // The idempotent return uses the originally-registered displayName, not the new one.
        // (This locks down the current contract — registry is not mutated on re-add.)
        expect(r2.display_name).toBe('First');

        // No duplicate source or layer — mock would throw on duplicate add
        expect(mm.map._sources.size).toBe(1);
        expect(mm.map._layers.size).toBe(1);
        // Display name unchanged from first call
        expect(mm.layers.get(r1.layer_id).displayName).toBe('First');
    });
});

describe('MapManager.addHexTileLayer scale (SchmidtDSE/glen#481)', () => {
    let mm;
    beforeEach(() => { mm = createManager(); });
    const base = {
        valueColumn: 'count',
        valueStats: { by_res: { '10': { min: 1, max: 220474 } } },
        bounds: [-122.3, 37.7, -122.1, 37.9], palette: 'viridis',
        opacity: 0.7, displayName: 'Birds', fitBounds: false,
    };
    const logInput = ['ln', ['+', 1, ['get', 'count']]];

    it('draws colour and height on a log scale and says so in the result', () => {
        const r = mm.addHexTileLayer({ ...base, tileUrl: 'https://h/tiles/hex/e5b1/{z}/{x}/{y}.pbf', extrude: true, scale: 'log' });
        expect(r).toMatchObject({ success: true, scale: 'log' });
        expect(r.scale_note).toBeUndefined();
        const paint = mm.map._layers.get('hex-e5b1').paint;
        expect(paint['fill-extrusion-color'][3][3][2]).toEqual(logInput);
        expect(paint['fill-extrusion-height'][3][3][2]).toEqual(logInput);
        expect(mm.layers.get('hex-e5b1').hexScale).toBe('log');
        // The idempotent re-add reports the scale already drawn.
        expect(mm.addHexTileLayer({ ...base, tileUrl: 'https://h/tiles/hex/e5b1/{z}/{x}/{y}.pbf' }).scale).toBe('log');
    });

    it('stays linear by default', () => {
        const r = mm.addHexTileLayer({ ...base, tileUrl: 'https://h/tiles/hex/lin/{z}/{x}/{y}.pbf' });
        expect(r.scale).toBe('linear');
        expect(mm.map._layers.get('hex-lin').paint['fill-color'][3][3][2]).toEqual(['get', 'count']);
    });

    it('falls back to linear, with a note, when values reach -1 or below', () => {
        const r = mm.addHexTileLayer({ ...base, tileUrl: 'https://h/tiles/hex/neg/{z}/{x}/{y}.pbf', valueStats: { by_res: { '8': { min: -5, max: 5 } } }, scale: 'log' });
        expect(r.scale).toBe('linear');
        expect(r.scale_note).toMatch(/linear/);
        expect(mm.layers.get('hex-neg').hexScale).toBe('linear');
    });

    it('notes a log scale under the legend, beside the resolution', () => {
        mm._colorPaintChanged = () => false;
        mm.addHexTileLayer({ ...base, tileUrl: 'https://h/tiles/hex/leg/{z}/{x}/{y}.pbf', scale: 'log' });
        const state = mm.layers.get('hex-leg');
        expect(mm._hexLegendNote(state, { res: 10 })).toBe('H3 resolution 10 · log scale');
        expect(mm._hexLegendNote({ ...state, hexScale: 'linear' }, { res: 10 })).toBe('H3 resolution 10');
        // A restyled layer no longer has the ramp it was added with.
        mm._colorPaintChanged = () => true;
        expect(mm._hexLegendNote(state, { res: 10 })).toBe('H3 resolution 10');
    });
});

describe('MapManager.addHexTileLayer (format: geojson)', () => {
    let mm;
    beforeEach(() => { mm = createManager(); });

    const geojsonOpts = (overrides = {}) => ({
        tileUrl: 'https://example.com/tiles/hex/gj123/{z}/{x}/{y}.pbf',
        geojsonUrl: 'https://s3.example.com/hex/gj123/data.geojson',
        format: 'geojson',
        valueColumn: 'count',
        valueStats: { by_res: { '9': { min: 1, max: 100 } } },
        bounds: [-122, 38, -121, 39],
        palette: 'viridis',
        opacity: 0.7,
        displayName: 'Carbon',
        fitBounds: false,
        ...overrides,
    });

    it('registers a GeoJSON source pointed at geojson_url (not the .pbf)', () => {
        const result = mm.addHexTileLayer(geojsonOpts());
        expect(result.success).toBe(true);
        expect(result.layer_id).toBe('hex-gj123');

        const src = mm.map._sources.get('hex-gj123');
        expect(src).toEqual({ type: 'geojson', data: 'https://s3.example.com/hex/gj123/data.geojson' });
    });

    it('draws the features the tool already read, when it passes them (SchmidtDSE/glen#522)', () => {
        const fc = { type: 'FeatureCollection', features: [] };
        mm.addHexTileLayer(geojsonOpts({ geojsonData: fc }));
        expect(mm.map._sources.get('hex-gj123')).toEqual({ type: 'geojson', data: fc });
    });

    it('builds a fill layer with NO source-layer and a flat (non-res-match) paint', () => {
        mm.addHexTileLayer(geojsonOpts());
        const layer = mm.map._layers.get('hex-gj123');
        expect(layer.type).toBe('fill');
        expect(layer.source).toBe('hex-gj123');
        expect('source-layer' in layer).toBe(false);

        // Flat interpolate directly over the value — never branches on `res`,
        // which GeoJSON features don't carry.
        const expr = layer.paint['fill-color'];
        const json = JSON.stringify(expr);
        expect(json).not.toContain('match');
        expect(json).not.toContain('"res"');
        expect(expr[3][0]).toBe('interpolate');
    });

    it('derives the hash from tile_url, not geojson_url', () => {
        const r = mm.addHexTileLayer(geojsonOpts());
        // geojson_url shape (.../hex/<hash>/data.geojson) isn't parseable by
        // extractHashFromUrl; the hash must come from the .pbf template.
        expect(r.layer_id).toBe('hex-gj123');
        expect(mm.layers.get('hex-gj123').sourceLayer).toBeNull();
    });

    it('uses the finest (largest) resolution stats for the flat ramp', () => {
        mm.addHexTileLayer(geojsonOpts({
            valueStats: { by_res: { '6': { min: 1, max: 9999 }, '9': { min: 2, max: 80 } } },
        }));
        const expr = mm.map._layers.get('hex-gj123').paint['fill-color'];
        // finest res = 9 → domain min 2, max 80
        expect(expr[3]).toEqual(['interpolate', ['linear'], ['get', 'count'],
            ...PALETTES.viridis.flatMap((c, i) => [2 + 78 * i / 16, c])]);
    });

    it('errors when format is geojson but geojson_url is missing', () => {
        const r = mm.addHexTileLayer(geojsonOpts({ geojsonUrl: undefined }));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/geojson_url/);
    });

    it('still requires a valid tile_url for the hash', () => {
        const r = mm.addHexTileLayer(geojsonOpts({ tileUrl: 'https://example.com/bad' }));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/Invalid tile_url/);
    });
});

describe('MapManager.removeHexTileLayer', () => {
    let mm;
    beforeEach(() => { mm = createManager(); });

    function addOne(hash = 'abc') {
        return mm.addHexTileLayer({
            tileUrl: `https://example.com/tiles/hex/${hash}/{z}/{x}/{y}.pbf`,
            valueColumn: 'v', valueStats: { by_res: { '5': { min: 0, max: 1 } } },
            bounds: [0, 0, 1, 1], palette: 'viridis',
            opacity: 0.7, displayName: 'X', fitBounds: false,
        });
    }

    it('removes an existing hex layer (source, layer, registry entry)', () => {
        const { layer_id } = addOne('abc');
        const r = mm.removeHexTileLayer(layer_id);
        expect(r.success).toBe(true);
        expect(r.layer_id).toBe(layer_id);
        expect(mm.map._sources.has(layer_id)).toBe(false);
        expect(mm.map._layers.has(layer_id)).toBe(false);
        expect(mm.layers.has(layer_id)).toBe(false);
    });

    it('refuses removal of a non-hex layer_id', () => {
        const r = mm.removeHexTileLayer('protected-areas');
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/not a hex layer/);
    });

    it('returns error for unknown hex layer', () => {
        addOne('known');
        const r = mm.removeHexTileLayer('hex-unknown');
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/Unknown hex layer/);
        expect(r.error).toContain('hex-known');
    });
});

describe('MapManager.addHexTileLayer on a layer already drawn', () => {
    const tileUrl = 'https://example.com/tiles/hex/samehash/{z}/{x}/{y}.pbf';
    const base = {
        tileUrl, valueColumn: 'v', valueStats: { by_res: { '5': { min: 0, max: 40 }, '6': { min: 0, max: 40 } } },
        bounds: [0, 0, 1, 1], palette: 'viridis', opacity: 0.7, displayName: 'Dist', fitBounds: false, scale: 'linear',
    };
    const stops = (mm) => JSON.stringify(mm.layers.get('hex-samehash').defaultPaint['fill-color']);

    it('takes a new range in place, without reloading the tiles', () => {
        const mm = createManager();
        const setPaint = [];
        mm.map.setPaintProperty = (id, k, v) => setPaint.push([id, k, v]);
        mm.addHexTileLayer(base);
        mm.map._sources.get('hex-samehash').setTiles = () => { throw new Error('reloaded'); };
        const before = stops(mm);
        const r = mm.addHexTileLayer({ ...base, valueStats: { by_res: { '5': { min: 10, max: 30 }, '6': { min: 10, max: 30 } } } });
        expect(r).toMatchObject({ success: true, already_exists: true, restyled: true, range: [10, 30], palette: 'viridis', scale: 'linear' });
        expect(r.message).toMatch(/takes this call's colours/);
        expect(stops(mm)).not.toBe(before);
        expect(stops(mm)).toContain('10');
        expect(setPaint.some(([id, k]) => id === 'hex-samehash' && k === 'fill-color')).toBe(true);
        expect(mm.layers.get('hex-samehash').hexValueStats.by_res['5']).toEqual({ min: 10, max: 30 });
        expect(mm.map._layers.size).toBe(1);
    });

    it('takes a new palette and scale', () => {
        const mm = createManager();
        mm.addHexTileLayer(base);
        const r = mm.addHexTileLayer({ ...base, palette: 'ylorrd', scale: 'log' });
        expect(r).toMatchObject({ restyled: true, palette: 'ylorrd', scale: 'log' });
        expect(mm.layers.get('hex-samehash').hexPalette).toBe('ylorrd');
        expect(mm.layers.get('hex-samehash').hexScale).toBe('log');
    });

    it('keeps a GeoJSON layer as it was, with the old advice', () => {
        const mm = createManager();
        mm.addHexTileLayer(base);
        mm.layers.get('hex-samehash').hexFlat = true;
        const before = stops(mm);
        const r = mm.addHexTileLayer({ ...base, valueStats: { by_res: { '5': { min: 10, max: 30 } } } });
        expect(r.already_exists).toBe(true);
        expect(r.restyled).toBeUndefined();
        expect(r.message).toMatch(/remove_hex_tile_layer first/);
        expect(stops(mm)).toBe(before);
    });
});
