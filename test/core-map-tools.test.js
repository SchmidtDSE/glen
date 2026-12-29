import { describe, it, expect, vi } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { applyPublishedStyle, setRasterColormap, layerExtent, createCoreMapTools } from '../core/map-tools.js';
import { flyTo } from '../app/map-control-tools.js';

function fakeMap() {
    const style = { layers: [{ id: 'bg' }, { id: 'layer-pop', type: 'raster', source: 'src-pop' }, { id: 'top' }], sources: { 'src-pop': { type: 'raster', tiles: ['old'], tileSize: 256 } } };
    return {
        style,
        getStyle: () => structuredClone(style),
        getSource: (id) => style.sources[id],
        removeLayer: vi.fn((id) => { style.layers = style.layers.filter(l => l.id !== id); }),
        removeSource: vi.fn((id) => { delete style.sources[id]; }),
        addSource: vi.fn((id, s) => { style.sources[id] = s; }),
        addLayer: vi.fn((def, before) => {
            const i = style.layers.findIndex(l => l.id === before);
            style.layers.splice(i < 0 ? style.layers.length : i, 0, def);
        }),
        fitBounds: vi.fn(),
    };
}

function setup() {
    const map = fakeMap();
    const states = new Map([
        ['roads', { filter: null }],
        ['pop', { sourceId: 'src-pop', mapLayerId: 'layer-pop' }],
    ]);
    const mapManager = {
        map,
        layers: states,
        setStyle: vi.fn(() => ({ success: true })),
        setFilter: vi.fn((id, f) => { states.get(id).filter = f; return { success: true }; }),
        clearFilter: vi.fn((id) => { states.get(id).filter = null; return { success: true }; }),
        flyTo: vi.fn(() => ({ success: true })),
        _refreshLegend: vi.fn(),
    };
    const catalog = {
        layers: new Map([
            ['roads', {
                layerId: 'roads', datasetId: 'roads', kind: 'vector', renderType: 'circle', filter: null,
                styles: new Map([
                    ['default', { renderType: 'circle', paint: { 'circle-color': '#0aa' }, filter: null }],
                    ['jamaica', { renderType: 'circle', paint: { 'circle-color': '#f00' }, filter: ['==', ['get', 'country'], 'Jamaica'] }],
                    ['fills', { renderType: 'fill', paint: { 'fill-color': '#f00' }, filter: null }],
                ]),
            }],
            ['pop', { layerId: 'pop', datasetId: 'pop', kind: 'raster', url: 'https://h/pop.tif', band: {}, colormap: 'viridis', rescale: '0,10' }],
        ]),
        datasets: new Map([['roads', { bbox: [-78, 17, -76, 19] }], ['pop', { bbox: null }]]),
        rasterTileUrl: (l) => `tiles?cm=${l.colormap}&r=${l.rescale}`,
    };
    return { mapManager, catalog, map, states };
}

describe('apply_style', () => {
    // Over the real MapManager: core hands it everything a style brings, and reset_style undoes it all.
    const JAM = ['==', ['get', 'country'], 'Jamaica'];
    function onMap({ tooltipFromApp = false } = {}) {
        const { catalog } = setup();
        const roads = catalog.layers.get('roads');
        Object.assign(roads, { fields: { country: 'String', name: 'String', len: 'Number' }, fieldsFromTiles: true, tooltipFromApp, defaultStyle: 'default' });
        Object.assign(roads.styles.get('default'), { paint: { 'circle-color': '#0aa' }, tooltipFields: ['name'] });
        Object.assign(roads.styles.get('jamaica'), { outlinePaint: { 'line-color': '#f0f' }, tooltipFields: ['country', 'len', 'gone'] });
        const painted = {};
        const mm = Object.create(MapManager.prototype);
        mm.layers = new Map([['roads', {
            layerId: 'roads', mapLayerId: 'm', outlineLayerId: 'o', displayName: 'Roads', visible: true, type: 'vector',
            defaultPaint: { 'circle-color': '#0aa' }, defaultOutlinePaint: { 'line-color': '#000' },
            filter: null, defaultFilter: null, styleFilter: null, tooltipFields: ['name'], defaultTooltipFields: ['name'],
        }]]);
        mm._refreshLegend = () => {};
        mm.map = { setPaintProperty: (id, p, v) => { painted[`${id}:${p}`] = v; }, getLayer: () => ({ type: 'circle' }), setFilter: () => {}, queryRenderedFeatures: () => [] };
        const tools = createCoreMapTools(mm, catalog);
        const run = (name, args = {}) => JSON.parse(tools.find(t => t.name === name).execute({ layer_id: 'roads', ...args }));
        return { run, painted, state: mm.layers.get('roads'), catalog };
    }

    it('swaps paint, outline, filter and hover fields together, and reset_style undoes them', () => {
        const { run, painted, state } = onMap();
        expect(run('apply_style', { style: 'jamaica' })).toMatchObject({ success: true, style: 'jamaica' });
        expect(painted).toEqual({ 'm:circle-color': '#f00', 'o:line-color': '#f0f' });
        expect(state.filter).toEqual(JAM);
        expect(state.tooltipFields).toEqual(['country', 'len']);     // "gone" is not in the tiles
        expect(run('describe_layer').active_style).toBe('jamaica');
        run('reset_style');
        expect(painted).toEqual({ 'm:circle-color': '#0aa', 'o:line-color': '#000' });
        expect(state.filter).toBeNull();
        expect(state.tooltipFields).toEqual(['name']);
        expect(run('describe_layer').active_style).toBe('default');
    });

    it('drops the previous style\'s filter, but not one the user set', () => {
        const { run, state } = onMap();
        run('apply_style', { style: 'jamaica' });
        run('apply_style', { style: 'default' });
        expect(state.filter).toBeNull();
        const own = ['==', ['get', 'Damage'], 'road_damage'];
        state.filter = own;
        run('apply_style', { style: 'default' });
        expect(state.filter).toEqual(own);
    });

    it('keeps the hover fields the app set, and those set since with set_tooltip', () => {
        const app = onMap({ tooltipFromApp: true });
        app.run('apply_style', { style: 'jamaica' });
        expect(app.state.tooltipFields).toEqual(['name']);
        const { run, state } = onMap();
        run('set_tooltip', { fields: ['len'] });
        run('apply_style', { style: 'jamaica' });
        expect(state.tooltipFields).toEqual(['len']);
        run('reset_tooltip');
        expect(state.tooltipFields).toEqual(['country', 'len']);     // the style on show's
    });

    it('guesses for a style that names none', () => {
        const { run, state, catalog } = onMap();
        catalog.layers.get('roads').styles.get('jamaica').tooltipFields = null;
        run('apply_style', { style: 'jamaica' });
        expect(state.tooltipFields).toEqual(['name', 'country', 'len']);
    });

    it('names the styles that exist when asked for one that does not', () => {
        const { mapManager, catalog } = setup();
        expect(applyPublishedStyle(mapManager, catalog, 'roads', 'nope').error).toContain('default, jamaica, fills');
        expect(applyPublishedStyle(mapManager, catalog, 'roads', 'fills').success).toBe(false);
        expect(applyPublishedStyle(mapManager, catalog, 'pop', 'default').error).toContain('raster');
    });
});

describe('set_raster_colormap', () => {
    it('rebuilds the raster source in place with the new tiles', () => {
        const { mapManager, catalog, map, states } = setup();
        const r = setRasterColormap(mapManager, catalog, 'pop', { colormap: 'Magma', rescale: '0,4' });
        expect(r).toEqual({ success: true, layer: 'pop', colormap: 'magma', range: '0,4' });
        expect(map.style.sources['src-pop'].tiles).toEqual(['tiles?cm=magma&r=0,4']);
        expect(map.style.layers.map(l => l.id)).toEqual(['bg', 'layer-pop', 'top']);
        expect(states.get('pop')).toMatchObject({ colormap: 'magma', rescale: '0,4' });
        expect(mapManager._refreshLegend).toHaveBeenCalledWith('pop');
    });

    it('refuses vector layers', () => {
        const { mapManager, catalog } = setup();
        expect(setRasterColormap(mapManager, catalog, 'roads', { colormap: 'magma' }).success).toBe(false);
    });
});

describe('fly_to', () => {
    it('frames a layer extent, a bbox, or a centre', () => {
        const { mapManager, catalog, map } = setup();
        const ext = (id) => layerExtent(catalog, id);
        expect(flyTo(mapManager, ext, { layer_id: 'roads' }).success).toBe(true);
        expect(map.fitBounds).toHaveBeenCalledWith([[-78, 17], [-76, 19]], expect.any(Object));
        expect(flyTo(mapManager, ext, { layer_id: 'pop' }).success).toBe(false);
        expect(flyTo(mapManager, ext, { bbox: [0, 10, 1, 5] }).success).toBe(false);
        flyTo(mapManager, ext, { center: [-77, 18], zoom: 8 });
        expect(mapManager.flyTo).toHaveBeenCalledWith({ center: [-77, 18], zoom: 8 });
        expect(flyTo(mapManager, ext, { center: [18, -177] }).success).toBe(false);
        expect(flyTo(mapManager, ext, {}).success).toBe(false);
    });
});

describe('createCoreMapTools', () => {
    it('offers map tools only, and geocode only with a geocoder', () => {
        const { mapManager, catalog } = setup();
        const names = createCoreMapTools(mapManager, catalog).map(t => t.name);
        expect(names).not.toContain('geocode');
        expect(names.some(n => /sql|query|hex|stac/.test(n))).toBe(false);
        expect(createCoreMapTools(mapManager, catalog, { geocoder: { forwardGeocode: async () => [] } }).map(t => t.name)).toContain('geocode');
    });

    it('reuses the shared map-control tools with Portolan hints', () => {
        const { mapManager, catalog } = setup();
        const tools = createCoreMapTools(mapManager, catalog);
        const names = tools.map(t => t.name);
        for (const n of ['show_layer', 'move_layer', 'set_filter', 'set_style', 'create_slider', 'fly_to', 'set_projection', 'apply_style', 'set_raster_colormap', 'describe_layer']) {
            expect(names).toContain(n);
        }
        const text = tools.map(t => t.description).join('\n');
        expect(text).not.toMatch(/get_stac_details|get_schema|SELECT DISTINCT|read_parquet/);
        expect(tools.find(t => t.name === 'fly_to').inputSchema.properties).toHaveProperty('layer_id');
    });

    it('resets a raster by restoring its colour map', () => {
        const { mapManager, catalog, map } = setup();
        catalog.layers.get('pop').defaultColormap = 'viridis';
        catalog.layers.get('pop').defaultRescale = '0,10';
        const reset = createCoreMapTools(mapManager, catalog).find(t => t.name === 'reset_style');
        expect(JSON.parse(reset.execute({ layer_id: 'pop' }))).toMatchObject({ success: true, colormap: 'viridis' });
        mapManager.resetStyle = vi.fn(() => ({ success: true }));
        reset.execute({ layer_id: 'roads' });
        expect(mapManager.resetStyle).toHaveBeenCalledWith('roads');
    });

    it('keeps array parameters decodable under constrained decoding', () => {
        const { mapManager, catalog } = setup();
        const filter = createCoreMapTools(mapManager, catalog).find(t => t.name === 'set_filter');
        expect(filter.inputSchema.properties.filter.items).toEqual({});
    });
});

describe('a series of items (#462)', () => {
    it('gets set_time only when the catalog has a series, and keeps its colours', () => {
        const { mapManager, catalog } = setup();
        const names = () => createCoreMapTools(mapManager, catalog).map(t => t.name);
        expect(names()).not.toContain('set_time');
        catalog.layers.get('pop').series = { control: { bind: 'frame', frames: 'items' }, frames: [], first: '2025-06-15', last: '2025-08-31' };
        expect(names()).toContain('set_time');
        expect(setRasterColormap(mapManager, catalog, 'pop', { colormap: 'magma' })).toMatchObject({ success: false });
        expect(catalog.layers.get('pop').colormap).toBe('viridis');
    });
});

describe('a versioned raster', () => {
    it('keeps its colours, which config sets per version', () => {
        const { mapManager, catalog } = setup();
        catalog.layers.get('pop').versions = [{ label: 'a' }];
        expect(setRasterColormap(mapManager, catalog, 'pop', { colormap: 'magma' })).toMatchObject({ success: false });
    });
});

describe('the full app\'s remaining map tools in glen core', () => {
    it('lists the datasets, and leaves get_user_location to the geolocate plugin', () => {
        const { mapManager, catalog } = setup();
        catalog.getAll = () => [{ id: 'roads', title: 'Roads' }];
        const tools = createCoreMapTools(mapManager, catalog);
        expect(JSON.parse(tools.find(t => t.name === 'list_datasets').execute())).toEqual({ success: true, datasets: [{ id: 'roads', title: 'Roads' }] });
        expect(tools.map(t => t.name)).not.toContain('get_user_location');
    });
});

describe('set_time for the full app\'s time series', () => {
    it('is offered for a frame-list series too', () => {
        const { mapManager, catalog } = setup();
        catalog.layers.get('pop').frames = { control: { bind: 'frame', frames: 'x' }, source: { indexUrl: 'https://x' } };
        expect(createCoreMapTools(mapManager, catalog).map(t => t.name)).toContain('set_time');
    });

    it('is offered for an animated trajectory layer', () => {
        const { mapManager, catalog } = setup();
        catalog.layers.get('roads').animation = { type: 'trajectory', cycle: 'year' };
        expect(createCoreMapTools(mapManager, catalog).map(t => t.name)).toContain('set_time');
    });
});
