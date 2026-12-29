// @vitest-environment jsdom
// The colours the report's Table draws over the layers, in the map's legend
// (SchmidtDSE/glen#722), and the layer beneath them stepping back.
import { describe, it, expect } from 'vitest';
import { MapManager } from '../app/map-manager.js';

const KEY = { title: 'Overall score', colors: ['#f0f921', '#6a00a8'], ends: ['0', '100'], over: 'report-subjects-fill' };

function manager() {
    const mm = Object.create(MapManager.prototype);
    const layers = {
        'report-subjects-fill': { type: 'fill', source: 'report-subjects', sourceLayer: 'ebsa' },
        'layer-ebsa': { type: 'fill', source: 'src-ebsa', sourceLayer: 'ebsa', paint: { 'fill-opacity': 0.5 } },
        'layer-line': { type: 'line', source: 'src-ebsa', sourceLayer: 'ebsa', paint: { 'line-opacity': 1 } },
        'layer-other': { type: 'fill', source: 'src-other', sourceLayer: 'ebsa', paint: {} },
    };
    const urls = { 'report-subjects': 'pmtiles://e', 'src-ebsa': 'pmtiles://e', 'src-other': 'pmtiles://o' };
    mm.map = {
        getLayer: id => layers[id],
        getSource: id => ({ url: urls[id] }),
        getPaintProperty: (id, p) => layers[id].paint[p],
        setPaintProperty: (id, p, v) => { layers[id].paint[p] = v; },
    };
    const state = (name) => ({ displayName: name, visible: true, mapLayerId: `layer-${name}`, legendType: 'categorical', legendClasses: [{ name: 'low', 'color-hint': '0000ff' }, { name: 'high', 'color-hint': '00ff00' }] });
    mm.layers = new Map(['ebsa', 'line', 'other'].map(n => [n, state(n)]));
    mm._legendEl = document.createElement('div');
    mm._legendContent = document.createElement('div');
    mm._legendItems = new Map();
    mm._legendGroups = new Map();
    mm._ensureLegend = () => {};
    mm.paint = layers;
    return mm;
}
const titles = mm => [...mm._legendContent.querySelectorAll('.legend-section')].filter(e => e.style.display !== 'none').map(e => e.querySelector('h4').textContent);
const tick = () => new Promise(r => setTimeout(r, 0));

describe('the map key (SchmidtDSE/glen#722)', () => {
    it('comes first in the legend, in place of the layer that fills the same features', async () => {
        const mm = manager();
        for (const id of mm.layers.keys()) await mm._showLegend(id);
        mm.setMapKey(KEY);
        expect(titles(mm)).toEqual(['Overall score', 'line', 'other']);
        expect(mm._mapKeyEl.querySelector('.legend-labels').textContent).toBe('0100');
        expect(mm.paint['layer-ebsa'].paint['fill-opacity']).toBe(0);
        expect(mm.paint['layer-line'].paint['line-opacity']).toBe(1);
        expect(mm.layers.get('ebsa').visible).toBe(true);
        mm.setMapKey(KEY);   // new scores: still one key
        expect(titles(mm)).toHaveLength(3);
        mm.setMapKey(null);
        await tick();
        expect(titles(mm).sort()).toEqual(['ebsa', 'line', 'other']);
        expect(mm.paint['layer-ebsa'].paint['fill-opacity']).toBe(0.5);
    });

    it('keeps the legend of a layer shown meanwhile out, and brings it in after', async () => {
        const mm = manager();
        mm.setMapKey(KEY);
        await mm._showLegend('ebsa');
        expect(titles(mm)).toEqual(['Overall score']);
        mm.setMapKey(null);
        await tick();
        expect(titles(mm)).toContain('ebsa');
    });

    it('stays off the map on a phone, where the sheet shows it', () => {
        const mm = manager();
        for (const s of mm.layers.values()) s.visible = false;
        mm._controlsContainerEl = null;
        mm.setLegendInline(true);
        mm.setMapKey(KEY);
        expect(mm._legendEl.style.display).toBe('none');
        expect(mm.paint['layer-ebsa'].paint['fill-opacity']).toBe(0);
        mm.setLegendInline(false);
        expect(titles(mm)).toEqual(['Overall score']);
    });

    it('leaves an opacity set meanwhile, and shows no panel when nothing is left', () => {
        const mm = manager();
        for (const s of mm.layers.values()) s.visible = false;
        mm.setMapKey(KEY);
        expect(mm._legendEl.style.display).toBe('');
        mm.paint['layer-ebsa'].paint['fill-opacity'] = 0.9;
        mm.setMapKey(null);
        expect(mm.paint['layer-ebsa'].paint['fill-opacity']).toBe(0.9);
        expect(mm._legendEl.style.display).toBe('none');
    });
});
