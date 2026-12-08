// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { panelSection, panelViews, revealInPanel, SECTION } from '../app/panel-sections.js';
import { setLayerSlotResolver } from '../app/settings-section.js';
import { MapManager } from '../app/map-manager.js';
import { createMapControlTools } from '../app/map-control-tools.js';

/**
 * Agent-made sliders brought into view (SchmidtDSE/glen#570), by the page and
 * never by switching tabs; the agent is told nothing about the layout
 * (SchmidtDSE/glen#572).
 */
describe('a control the agent just made', () => {
    let pane, layersBody;
    beforeEach(() => {
        localStorage.clear();
        document.body.innerHTML = '<div id="sidebar-layers-pane"></div>';
        pane = document.getElementById('sidebar-layers-pane');
        ({ body: layersBody } = panelSection(pane, SECTION.LAYERS, { title: 'Layers' }));
        layersBody.innerHTML = '<details class="layer-group"><summary class="layer-group-title">Fire</summary>'
            + '<div class="layer-item" data-layer-id="fires"><label class="layer-toggle"><input type="checkbox"><span>Historic Fire Perimeters</span></label>'
            + '<div class="layer-controls"><div class="reactive-controls setting" data-layer-id="fires"></div></div></div></details>';
    });
    const slider = () => pane.querySelector('.setting[data-layer-id="fires"]');

    it('opens its group and section, scrolls and marks it when its tab is on show', () => {
        vi.useFakeTimers();
        const views = panelViews(pane);
        const el = slider();
        const section = pane.querySelector('.panel-section[data-section="layers"]');
        section.classList.add('folded');
        el.scrollIntoView = vi.fn();

        revealInPanel(el);
        expect(views.view).toBe('layers');
        expect(pane.querySelector('details').open).toBe(true);
        expect(section.classList.contains('folded')).toBe(false);
        expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(el.classList.contains('just-added')).toBe(true);
        expect(views.news.size).toBe(0);
        vi.advanceTimersByTime(3000);
        expect(el.classList.contains('just-added')).toBe(false);
        vi.useRealTimers();
    });

    it('marks its tab instead while another is open, and shows it when that tab opens', () => {
        const views = panelViews(pane);
        views.setCovered(true);              // the Chat tab is open
        const el = slider();
        el.scrollIntoView = vi.fn();
        revealInPanel(el);
        expect(views.news.has('layers')).toBe(true);
        expect(pane.querySelector('details').open).toBe(false);
        expect(el.scrollIntoView).not.toHaveBeenCalled();

        views.setCovered(false);             // the visitor opens Layers
        expect(views.news.size).toBe(0);
        expect(pane.querySelector('details').open).toBe(true);
        expect(el.scrollIntoView).toHaveBeenCalled();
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

    it('brings the slider into view and says nothing of where it is', async () => {
        const { mm, pane } = manager(true);
        pane.querySelector('details').open = false;
        const res = await mm.createSlider({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, mode: 'range' });
        expect(res.success).toBe(true);
        expect(res.placement).toBeUndefined();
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

    it('is described with nothing about the layout', () => {
        const tool = createMapControlTools({}).find(t => t.name === 'create_slider');
        expect(tool.description).not.toMatch(/Layers list|placement|settings panel/i);
    });
});
