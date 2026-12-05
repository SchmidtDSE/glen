// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { panelSection, placementOf, revealInPanel, SECTION } from '../app/panel-sections.js';
import { setLayerSlotResolver } from '../app/settings-section.js';
import { MapManager } from '../app/map-manager.js';
import { createMapControlTools } from '../app/map-control-tools.js';

/** Agent-made sliders brought into view and placed in words (SchmidtDSE/glen#570). */
describe('a control the agent just made', () => {
    let pane, layersBody;
    beforeEach(() => {
        localStorage.clear();
        document.body.innerHTML = '<div id="sidebar-layers-pane"><div class="menu-header"><button id="menu-toggle"></button></div></div>';
        pane = document.getElementById('sidebar-layers-pane');
        ({ body: layersBody } = panelSection(pane, SECTION.LAYERS, { title: 'Layers' }));
        layersBody.innerHTML = '<details class="layer-group"><summary class="layer-group-title">Fire</summary>'
            + '<div class="layer-item" data-layer-id="fires"><label class="layer-toggle"><input type="checkbox"><span>Historic Fire Perimeters</span></label>'
            + '<div class="layer-controls"><div class="reactive-controls setting" data-layer-id="fires"></div></div></div></details>'
            + '<div class="layer-item" data-layer-id="roads"><label><span>Roads</span></label><div class="layer-controls"><div class="setting" data-layer-id="roads"></div></div></div>';
    });
    const slider = id => pane.querySelector(`.setting[data-layer-id="${id}"]`);

    it('says which row and group it is under', () => {
        expect(placementOf(slider('fires'))).toBe('under the layer "Historic Fire Perimeters" in the Layers list, in the "Fire" group');
        expect(placementOf(slider('roads'))).toBe('under the layer "Roads" in the Layers list');
    });

    it('says Settings, the map, or nothing when it has no row', () => {
        const { body } = panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        const a = document.createElement('div');
        body.appendChild(a);
        expect(placementOf(a)).toBe('in the Settings section of the layer panel');
        document.body.insertAdjacentHTML('beforeend', '<div id="map-overlay-rail"><div class="r"></div></div>');
        expect(placementOf(document.querySelector('#map-overlay-rail .r'))).toBe('on the map, at the bottom left');
        expect(placementOf(document.createElement('div'))).toBe(null);
    });

    it('opens its group, section and panel, switches view, scrolls and marks it', () => {
        vi.useFakeTimers();
        const el = slider('fires');
        const group = pane.querySelector('details');
        const section = pane.querySelector('.panel-section[data-section="layers"]');
        section.classList.add('folded');
        pane.classList.add('collapsed');
        const toggle = pane.querySelector('#menu-toggle');
        toggle.addEventListener('click', () => pane.classList.toggle('collapsed'));
        pane._glenViews = { view: 'analysis', setView: vi.fn() };
        el.scrollIntoView = vi.fn();

        revealInPanel(el);
        expect(group.open).toBe(true);
        expect(section.classList.contains('folded')).toBe(false);
        expect(pane.classList.contains('collapsed')).toBe(false);
        expect(pane._glenViews.setView).toHaveBeenCalledWith('map');
        expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(el.classList.contains('just-added')).toBe(true);
        vi.advanceTimersByTime(3000);
        expect(el.classList.contains('just-added')).toBe(false);
        vi.useRealTimers();
    });

    it('leaves the view alone when already on it', () => {
        pane._glenViews = { view: 'map', setView: vi.fn() };
        revealInPanel(slider('roads'));
        expect(pane._glenViews.setView).not.toHaveBeenCalled();
    });
});

describe('create_slider', () => {
    function manager(visible) {
        document.body.innerHTML = '<div id="sidebar-layers-pane"></div>';
        const pane = document.getElementById('sidebar-layers-pane');
        const { body } = panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        body.innerHTML = '<details class="layer-group"><summary>Fire</summary><div class="layer-item" data-layer-id="fires"><label><span>Historic Fire Perimeters</span></label></div></details>';
        const mm = Object.create(MapManager.prototype);
        mm.layers = new Map([['fires', { type: 'vector', displayName: 'Historic Fire Perimeters', visible, mapLayerId: 'fires-fill' }]]);
        mm._controlsContainerEl = body;
        mm.map = { setFilter: () => {} };
        setLayerSlotResolver(id => mm._rowSlot(id, 'layer-controls'));
        return { mm, pane };
    }

    it('brings the slider into view and says where it is', async () => {
        const { mm, pane } = manager(true);
        pane.querySelector('details').open = false;
        const res = await mm.createSlider({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, mode: 'range' });
        expect(res.success).toBe(true);
        expect(res.placement).toBe('under the layer "Historic Fire Perimeters" in the Layers list, in the "Fire" group');
        expect(pane.querySelector('details').open).toBe(true);
        expect(pane.querySelector('.layer-controls > .just-added')).not.toBe(null);
        expect(res.note).toBeUndefined();
        setLayerSlotResolver(null);
    });

    it('says a hidden layer hides its slider, and does not reveal it', async () => {
        const { mm, pane } = manager(false);
        pane.querySelector('details').open = false;
        const res = await mm.createSlider({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025 });
        expect(res.note).toMatch(/show_layer/);
        expect(pane.querySelector('details').open).toBe(false);
        setLayerSlotResolver(null);
    });

    it('is described as going under the layer in the Layers list', () => {
        const tool = createMapControlTools({}).find(t => t.name === 'create_slider');
        expect(tool.description).toMatch(/under the layer's name in the Layers list/);
        expect(tool.description).not.toMatch(/settings panel/i);
    });
});
