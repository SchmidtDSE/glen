// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { panelSection, findSection, unfoldSection, SECTION } from '../app/panel-sections.js';
import { ensurePanelActions } from '../app/panel-actions.js';
import { ReactiveControl } from '../app/reactive-control.js';

/** The layer panel's sections and how they sit together (SchmidtDSE/glen#559). */
describe('panel sections', () => {
    let pane;
    beforeEach(() => {
        localStorage.clear();
        document.body.innerHTML = '<div id="sidebar-layers-pane"><div class="menu-header"></div></div>';
        pane = document.getElementById('sidebar-layers-pane');
    });

    const order = () => [...pane.querySelectorAll(':scope > .panel-section')].map(s => s.dataset.section);
    const fold = name => findSection(pane, name).querySelector('.section-fold');

    it('keeps the fixed order whichever section is made first, after the header row', () => {
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        panelSection(pane, SECTION.MAP, { title: 'Map' });
        panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        expect(order()).toEqual(['settings', 'charts', 'map', 'layers']);
        expect(pane.firstElementChild.className).toBe('menu-header');
    });

    it('returns the same section and body on every call', () => {
        const a = panelSection(pane, SECTION.MAP, { title: 'Map', bodyClass: 'x' });
        const b = panelSection(pane, SECTION.MAP, { title: 'Map' });
        expect(b.section).toBe(a.section);
        expect(b.body).toBe(a.body);
        expect(a.body.classList.contains('x')).toBe(true);
        expect(pane.querySelectorAll('.panel-section')).toHaveLength(1);
    });

    it('gives each section a heading button that folds it and says so', () => {
        const { section, body } = panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        const btn = fold(SECTION.CHARTS);
        expect(btn.textContent).toBe('Charts');
        expect(btn.getAttribute('aria-controls')).toBe(body.id);
        expect(section.getAttribute('aria-labelledby')).toBe(btn.id);
        expect(btn.getAttribute('aria-expanded')).toBe('true');
        btn.click();
        expect(section.classList.contains('folded')).toBe(true);
        expect(btn.getAttribute('aria-expanded')).toBe('false');
    });

    it('remembers a fold for the page, and unfolds when told to', () => {
        panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        fold(SECTION.CHARTS).click();
        document.body.innerHTML = '<div id="sidebar-layers-pane"></div>';
        pane = document.getElementById('sidebar-layers-pane');
        const { section } = panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        expect(section.classList.contains('folded')).toBe(true);
        unfoldSection(pane, SECTION.CHARTS);
        expect(section.classList.contains('folded')).toBe(false);
        expect(JSON.parse(localStorage.getItem('glen.panel.folded'))[location.pathname]).toEqual([]);
    });

    it('puts the panel actions in the Map section, above the layer list', () => {
        const { body: mapBody } = panelSection(pane, SECTION.MAP, { title: 'Map' });
        const { body: layersBody } = panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        const controls = document.createElement('div');
        layersBody.appendChild(controls);
        const row = ensurePanelActions(controls);
        expect(row.parentElement).toBe(mapBody);
    });

    it('names the layer a filter slider acts on when its label does not', () => {
        const named = new ReactiveControl({ layerId: 'fires', displayName: 'Wildfires (USGS)', config: { field: 'Y', label: 'Fire year', min: 1, max: 9 } });
        expect(pane.querySelector('[data-layer-id="fires"] .rc-layer').textContent).toBe('Filters Wildfires (USGS)');
        const plain = new ReactiveControl({ layerId: 'b', displayName: 'Burn year', config: { field: 'Y', min: 1, max: 9 } });
        expect(pane.querySelector('[data-layer-id="b"] .rc-layer')).toBe(null);
        named.destroy();
        plain.destroy();
    });
});
