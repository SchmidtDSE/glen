// @vitest-environment jsdom
// One path for turning layers on and off (SchmidtDSE/glen#657): showLayer and
// hideLayer are the only way, whoever asks, and the checkbox, the cycle button
// and every listener follow. A layer turned on is raised to the top.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { createMapControlTools } from '../app/map-control-tools.js';

function createManager() {
    const mm = Object.create(MapManager.prototype);
    mm.layers = new Map();
    const style = [{ id: 'basemap' }];   // bottom to top
    mm.map = {
        getSource: () => null, addSource: () => {},
        getLayer: (id) => style.find(l => l.id === id) || null,
        addLayer: (def) => style.push({ id: def.id }),
        setLayoutProperty: () => {}, setFilter: () => {},
        getStyle: () => ({ layers: style.map(l => ({ ...l })) }),
        moveLayer: vi.fn((id, before) => {
            const i = style.findIndex(l => l.id === id);
            const [l] = style.splice(i, 1);
            const j = before ? style.findIndex(x => x.id === before) : style.length;
            style.splice(j, 0, l);
        }),
    };
    mm._style = style;
    mm._wireTooltip = () => {};
    mm._showLegendIfVisible = () => {};
    mm._hasLegend = () => false;
    mm._refreshLegend = () => {};
    mm._promoteLegendType = () => {};
    mm._refreshCycleBtnState = vi.fn();
    return mm;
}

const raster = (layerId, extra = {}) => ({
    layerId, datasetId: layerId, displayName: layerId.toUpperCase(), type: 'raster',
    source: { type: 'raster', tiles: [`https://t/${layerId}`] }, paint: {}, ...extra,
});
const order = (mm) => mm._style.map(l => l.id);

describe('one path for turning layers on and off (SchmidtDSE/glen#657)', () => {
    let mm, container;
    beforeEach(() => {
        mm = createManager();
        container = document.createElement('div');
        for (const id of ['a', 'b', 'c']) mm.registerLayer(raster(id));
        mm.generateControls(container);
    });
    const checkbox = (id) => container.querySelector(`[data-layer-id="${id}"] input[type=checkbox]`);

    it('keeps the checkbox in step whoever shows or hides the layer', () => {
        const tools = createMapControlTools(mm);
        const run = (name, args) => JSON.parse(tools.find(t => t.name === name).execute(args));
        expect(run('show_layer', { layer_id: 'b' })).toMatchObject({ success: true, visible: true });
        expect(checkbox('b').checked).toBe(true);
        mm.hideLayer('b');                      // the report, a link, live hex
        expect(checkbox('b').checked).toBe(false);
        expect(mm._refreshCycleBtnState).toHaveBeenCalled();
    });

    it('tells every listener, and stops telling one that unsubscribes', () => {
        const heard = [];
        const off = mm.onVisibility((id, v) => heard.push(`${id}:${v}`));
        mm.onVisibility((id) => { if (id === 'c') throw new Error('boom'); });
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        checkbox('a').checked = true;
        checkbox('a').dispatchEvent(new Event('change'));
        mm.showLayer('c');
        off();
        mm.hideLayer('a');
        expect(heard).toEqual(['a:true', 'c:true']);
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });

    it('raises a layer turned on above the others, and lists the visible ones topmost first', () => {
        expect(order(mm)).toEqual(['basemap', 'layer-a', 'layer-b', 'layer-c']);
        mm.showLayer('a');
        expect(order(mm)).toEqual(['basemap', 'layer-b', 'layer-c', 'layer-a']);
        mm.showLayer('b');
        expect(mm.visibleTopDown(['a', 'b', 'c'])).toEqual(['b', 'a']);
        // already on: stays where it is
        mm.map.moveLayer.mockClear();
        mm.showLayer('a');
        expect(mm.map.moveLayer).not.toHaveBeenCalled();
        // put back where it was
        mm.showLayer('c', { raise: false });
        expect(mm.visibleTopDown(['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
    });

    it('keeps what the map draws over the layers above a raised one', () => {
        mm._style.push({ id: 'report-outline' });
        mm.showLayer('a');
        expect(order(mm)).toEqual(['basemap', 'layer-b', 'layer-c', 'layer-a', 'report-outline']);
    });
});
