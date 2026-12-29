// move_layer and the draw order in get_map_state (SchmidtDSE/glen#714).
import { describe, it, expect, beforeEach } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { createMapControlTools } from '../app/map-control-tools.js';

/** A manager over a style given bottom to top; each layer's sublayers by its fields. */
function createManager(styleIds, layers) {
    const mm = Object.create(MapManager.prototype);
    const style = styleIds.map(id => ({ id }));
    mm.map = {
        getLayer: (id) => style.find(l => l.id === id) || null,
        getStyle: () => ({ layers: style.map(l => ({ ...l })) }),
        setLayoutProperty: () => {},
        moveLayer: (id, before) => {
            const [l] = style.splice(style.findIndex(x => x.id === id), 1);
            style.splice(before ? style.findIndex(x => x.id === before) : style.length, 0, l);
        },
    };
    mm.order = () => style.map(l => l.id);
    mm.layers = new Map(Object.entries(layers).map(([id, s]) => [id, {
        layerId: id, displayName: id, type: 'raster', visible: true, filter: null, defaultFilter: null, ...s,
    }]));
    mm._hasLegend = () => false;
    mm._syncToggleGroupLegends = () => {};
    mm._syncRow = () => {};
    mm.describeBasemap = () => null;
    mm.describeLegend = () => ({ legend: null });
    return mm;
}

describe('moveLayer (SchmidtDSE/glen#714)', () => {
    let mm;
    beforeEach(() => {
        mm = createManager(
            ['base', 'a', 'b-fill', 'b-line', 'c1', 'c2', 'hidden', 'labels'],
            {
                a: { mapLayerId: 'a' },
                b: { type: 'vector', mapLayerId: 'b-fill', outlineLayerId: 'b-line' },
                c: { mapLayerId: 'c1', versions: [{ mapLayerId: 'c1' }, { mapLayerId: 'c2' }] },
                h: { mapLayerId: 'hidden', visible: false },
            },
        );
    });

    it('moves to the top or bottom of the layers, leaving what is over and under them', () => {
        expect(mm.moveLayer('a', { position: 'top' })).toEqual({ success: true, layer: 'a', layer_order: ['a', 'c', 'b'] });
        expect(mm.order()).toEqual(['base', 'b-fill', 'b-line', 'c1', 'c2', 'hidden', 'a', 'labels']);
        expect(mm.moveLayer('c', { position: 'bottom' }).layer_order).toEqual(['a', 'b', 'c']);
        expect(mm.order()).toEqual(['base', 'c1', 'c2', 'b-fill', 'b-line', 'hidden', 'a', 'labels']);
    });

    it('moves just above or below another layer, a layer\'s parts together', () => {
        mm.moveLayer('a', { above: 'b' });
        expect(mm.order()).toEqual(['base', 'b-fill', 'b-line', 'a', 'c1', 'c2', 'hidden', 'labels']);
        mm.moveLayer('c', { below: 'b' });
        expect(mm.order()).toEqual(['base', 'c1', 'c2', 'b-fill', 'b-line', 'a', 'hidden', 'labels']);
        mm.moveLayer('b', { above: 'a' });
        expect(mm.order()).toEqual(['base', 'c1', 'c2', 'a', 'b-fill', 'b-line', 'hidden', 'labels']);
        // already there
        expect(mm.moveLayer('b', { above: 'a' }).layer_order).toEqual(['b', 'a', 'c']);
        expect(mm.order()).toEqual(['base', 'c1', 'c2', 'a', 'b-fill', 'b-line', 'hidden', 'labels']);
    });

    it('shows a hidden layer, then places it', () => {
        expect(mm.moveLayer('h', { below: 'a' }).layer_order).toEqual(['c', 'b', 'a', 'h']);
        expect(mm.layers.get('h').visible).toBe(true);
    });

    it('moves the layers a time series, an imagery search and a trajectory place themselves', () => {
        mm = createManager(['s1', 's2', 'anchor', 'f1', 'ts', 'lines', 'dots', 'x'], {
            img: { type: 'imagery', mapLayerId: 'anchor', imagery: { layers: new Map([['2', { mapLayerId: 's2' }], ['1', { mapLayerId: 's1' }]]), describe: () => ({}) } },
            ts: { mapLayerId: 'ts', frameLayers: new Map([['2020', 'f1']]) },
            tr: { type: 'animation', mapLayerId: null, animation: { layerIds: { lines: 'lines', dots: 'dots', labels: 'not-added' }, describe: () => ({}) } },
            x: { mapLayerId: 'x' },
        });
        mm.moveLayer('img', { above: 'ts' });
        expect(mm.order()).toEqual(['f1', 'ts', 's1', 's2', 'anchor', 'lines', 'dots', 'x']);
        mm.moveLayer('tr', { position: 'bottom' });
        expect(mm.order()).toEqual(['lines', 'dots', 'f1', 'ts', 's1', 's2', 'anchor', 'x']);
        mm.moveLayer('ts', { position: 'top' });
        expect(mm.order()).toEqual(['lines', 'dots', 's1', 's2', 'anchor', 'x', 'f1', 'ts']);
        expect(mm.getMapState().layer_order).toEqual(['ts', 'x', 'img', 'tr']);
    });

    it('refuses what it cannot do, and moves nothing', () => {
        const before = mm.order();
        const err = (id, where) => { const r = mm.moveLayer(id, where); expect(r.success).toBe(false); return r.error; };
        expect(err('nope', { position: 'top' })).toMatch(/Unknown layer: nope/);
        expect(err('a', { above: 'nope' })).toMatch(/Unknown layer: nope/);
        expect(err('a', {})).toMatch(/exactly one/);
        expect(err('a', { position: 'top', above: 'b' })).toMatch(/exactly one/);
        expect(err('a', { position: 'middle' })).toMatch(/"top" or "bottom"/);
        expect(err('a', { above: 'a' })).toMatch(/itself/);
        expect(err('a', { above: 'h' })).toMatch(/h is hidden/);
        expect(mm.order()).toEqual(before);
    });

    it('is a tool, and takes "" for an argument left out', () => {
        const tool = createMapControlTools(mm).find(t => t.name === 'move_layer');
        expect(JSON.parse(tool.execute({ layer_id: 'a', position: '', above: 'b', below: '' }))).toMatchObject({ success: true, layer_order: ['c', 'a', 'b'] });
        expect(JSON.parse(tool.execute()).success).toBe(false);
    });

    it('gives the order in get_map_state before the layers, and not for one layer', () => {
        const state = mm.getMapState();
        expect(state.layer_order).toEqual(['c', 'b', 'a']);
        const keys = Object.keys(state);
        expect(keys.indexOf('layer_order')).toBeLessThan(keys.indexOf('layers'));
        expect(mm.getMapState({ layerId: 'a' }).layer_order).toBeUndefined();
    });
});
