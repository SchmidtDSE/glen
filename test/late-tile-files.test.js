// A tile file that answers late: loading goes on without it, and its layer is corrected when it comes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PortolanCatalog } from '../core/portolan-catalog.js';
import { MapManager } from '../app/map-manager.js';

const meta = (geometry, id = 'data', fields = { name: 'String', n: 'Number' }) => ({
    vector_layers: [{ id, fields }], tilestats: { layers: [{ layer: id, geometry }] },
});
const col = (id, assets = { tiles: {} }) => ({
    type: 'Collection', id, links: [],
    assets: Object.fromEntries(Object.entries(assets).map(([k, a]) => [k, {
        href: `https://x.org/${id}/${k}.pmtiles`, type: 'application/vnd.pmtiles', roles: ['visual'], ...a,
    }])),
});
const urlOf = (id) => `https://x.org/${id}/collection.json`;

describe('PortolanCatalog with a tile file that does not answer', () => {
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); });
    afterEach(() => vi.restoreAllMocks());

    /** Archives by URL: metadata at once, or a function to answer with. */
    function make(cols, tileWaitMs = 20) {
        const answer = {};
        const asked = [];
        const c = new PortolanCatalog({
            tileWaitMs,
            fetchJson: async (u) => structuredClone(cols.find(x => urlOf(x.id) === u)),
            pmtilesMetadata: (u) => { asked.push(u); return u.includes('/slow/') ? new Promise((ok, no) => { answer[u] = { ok, no }; }) : Promise.resolve(meta('Point')); },
        });
        return { c, answer, asked };
    }

    it('loads the rest, then corrects the layer in the same record', async () => {
        const { c, answer } = make([col('slow', { tiles: { 'table:columns': [{ name: 'n', type: 'int' }] } }), col('fast')]);
        await c.load({ collections: [urlOf('slow'), urlOf('fast')] });
        expect(c.getMapLayerConfigs().map(x => [x.layerId, x.renderType])).toEqual([['slow', null], ['fast', 'circle']]);
        const rec = c.layers.get('slow');
        expect(rec).toMatchObject({ geometryType: null, fields: { n: 'int' }, fieldsFromTiles: false });
        const seen = [];
        c.onLayerRefined = (id) => seen.push(id);
        answer['https://x.org/slow/tiles.pmtiles'].ok(meta('LineString', 'roads'));
        await vi.waitFor(() => expect(seen).toEqual(['slow']));
        expect(c.layers.get('slow')).toBe(rec);
        expect(rec).toMatchObject({ geometryType: 'LineString', renderType: 'line', sourceLayer: 'roads', fieldsFromTiles: true, tooltip: ['name', 'n'] });
        expect([...c.datasets.get('slow').layerIds]).toEqual(['slow']);
    });

    it('waits once for all of them, and leaves a layer be when its file fails in the end', async () => {
        const assets = Object.fromEntries(['a', 'b', 'c', 'd'].map(k => [k, {}]));
        const { c, answer, asked } = make([col('slow', assets)], 80);
        const t = Date.now();
        await c.load({ collections: [urlOf('slow')] });
        expect(Date.now() - t).toBeLessThan(200);   // not 80 ms a file
        expect(asked).toHaveLength(4);
        c.onLayerRefined = vi.fn();
        answer['https://x.org/slow/a.pmtiles'].no(new Error('504'));
        await new Promise(r => setTimeout(r, 10));
        expect(c.onLayerRefined).not.toHaveBeenCalled();
        expect(c.layers.size).toBe(4);
    });

    it('reads a file drawn as several layers once', async () => {
        const { c, asked } = make([col('fast')]);
        await c.load({ collections: [{ url: urlOf('fast'), assets: [{ id: 'tiles' }, { id: 'tiles', alias: 'other' }] }] });
        expect(c.layers.size).toBe(2);
        expect(asked).toHaveLength(1);
    });

    it('corrects a version\'s source layer', async () => {
        const { c, answer } = make([col('slow', { v1: {}, v2: {} })]);
        await c.load({ collections: [{ url: urlOf('slow'), assets: [{ id: 'v', versions: [{ label: 'one', asset_id: 'v1' }, { label: 'two', asset_id: 'v2' }] }] }] });
        const seen = [];
        c.onLayerRefined = (id) => seen.push(id);
        answer['https://x.org/slow/v2.pmtiles'].ok(meta('Polygon', 'second'));
        await vi.waitFor(() => expect(seen).toEqual(['slow/v']));
        expect(c.getMapLayerConfigs()[0].versions[1].sourceLayer).toBe('second');
    });
});

describe('MapManager.refineLayer', () => {
    function make() {
        const mm = Object.create(MapManager.prototype);
        let style = [{ id: 'under', type: 'raster' }];
        const at = (id) => style.findIndex(l => l.id === id);
        mm.map = {
            on: vi.fn(), off: () => {}, addSource: () => {}, getSource: () => null,
            getLayer: (id) => style[at(id)], getStyle: () => ({ layers: structuredClone(style) }),
            addLayer: (l, before) => { style.splice(before ? at(before) : style.length, 0, structuredClone(l)); },
            removeLayer: (id) => { style = style.filter(l => l.id !== id); },
            setFilter: (id, f) => { style[at(id)].filter = f || undefined; },
            setPaintProperty: (id, k, v) => { style[at(id)].paint[k] = v; },
            queryRenderedFeatures: () => [], querySourceFeatures: () => [],
        };
        mm.layers = new Map();
        mm._refreshLegend = vi.fn();
        mm._showLegendIfVisible = () => {};
        return { mm, style: () => style, layer: (id) => style[at(id)] };
    }
    const guess = {
        layerId: 'r', type: 'vector', displayName: 'R', defaultVisible: true, source: { type: 'vector', url: 'pmtiles://x' }, sourceLayer: 'tiles',
        renderType: null, paint: { 'fill-color': '#111' }, columns: [{ name: 'n', type: 'int' }], columnsFromTiles: false, tooltipFields: ['n'],
    };
    const known = { ...guess, sourceLayer: 'roads', renderType: 'line', paint: { 'line-color': '#222' }, columns: [{ name: 'name', type: 'String' }], columnsFromTiles: true, tooltipFields: ['name'] };
    const over = { ...guess, layerId: 'over', source: { type: 'vector', url: 'pmtiles://y' } };

    it('redraws a wrong guess in its place, keeping visibility, filter and the hover handler', () => {
        const { mm, style, layer } = make();
        mm.registerLayer(guess); mm.registerLayer(over);
        const handlers = mm.map.on.mock.calls.length;
        for (const id of ['layer-r', 'layer-r-outline']) mm.map.setFilter(id, ['==', 'n', 1]);
        mm.refineLayer(known);
        expect(style().map(l => l.id)).toEqual(['under', 'layer-r', 'layer-over', 'layer-over-outline']);
        expect(layer('layer-r')).toMatchObject({ type: 'line', 'source-layer': 'roads', paint: { 'line-color': '#222' }, layout: { visibility: 'visible' }, filter: ['==', 'n', 1] });
        expect(mm.map.on.mock.calls.length).toBe(handlers);
        expect(mm.layers.get('r')).toMatchObject({ outlineLayerId: null, sourceLayer: 'roads', columnsFromTiles: true, tooltipFields: ['name'], defaultPaint: { 'line-color': '#222' } });
        // and back to polygons, with an outline
        mm.refineLayer(guess);
        expect(style().map(l => l.id)).toEqual(['under', 'layer-r', 'layer-r-outline', 'layer-over', 'layer-over-outline']);
        expect(layer('layer-r-outline')).toMatchObject({ type: 'line', filter: ['==', 'n', 1], 'source-layer': 'tiles' });
    });

    it('touches nothing drawn when the guess was right', () => {
        const { mm } = make();
        mm.registerLayer(guess);
        mm.map.addLayer = mm.map.removeLayer = () => { throw new Error('redrawn'); };
        mm.refineLayer({ ...guess, columns: known.columns, columnsFromTiles: true, tooltipFields: ['name'] });
        expect(mm.layers.get('r')).toMatchObject({ columns: known.columns, columnsFromTiles: true, tooltipFields: ['name'] });
    });

    it('keeps a restyle and hover fields set meanwhile, with the corrected style behind reset', () => {
        const { mm, layer } = make();
        mm.registerLayer(guess);
        mm.setStyle('r', { 'fill-color': '#f00' });
        mm.setTooltip('r', ['mine']);
        mm.refineLayer({ ...known, renderType: null, paint: { 'fill-color': '#0f0' } });
        expect(layer('layer-r')).toMatchObject({ 'source-layer': 'roads', paint: { 'fill-color': '#f00' } });
        expect(mm.layers.get('r').tooltipFields).toEqual(['mine']);
        mm.resetStyle('r');
        expect(layer('layer-r').paint['fill-color']).toBe('#0f0');
    });

    it('corrects one version of a versioned layer', () => {
        const { mm, layer } = make();
        const v = (sourceLayer) => ({ ...guess, defaultVersionIndex: 0, versions: ['a', sourceLayer].map((l, i) => ({ label: l, type: 'vector', sourceId: `s${i}`, source: { type: 'vector', url: `pmtiles://${i}` }, sourceLayer: l })) });
        mm.registerLayer(v('a'));
        mm.refineLayer(v('b'));
        expect(layer('layer-r--v-0')['source-layer']).toBe('a');
        expect(layer('layer-r--v-1')).toMatchObject({ 'source-layer': 'b', layout: { visibility: 'none' } });
        expect(mm.layers.get('r').mapLayerId).toBe('layer-r--v-0');
    });
});
