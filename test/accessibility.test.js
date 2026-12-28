// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import axe from 'axe-core';
import { buildLayout } from '../app/layout-manager.js';
import { MapManager } from '../app/map-manager.js';
import { CardFrame } from '../app/card-frame.js';

/**
 * WCAG 2.1 AA, as far as markup alone can show it (SchmidtDSE/glen#366): axe
 * over the page's chrome, and the keyboard's way through it. Colour contrast
 * and anything that needs layout are left to a real browser.
 */
const config = {
    header: { enabled: true, title: 'App', nav: [{ label: 'About', href: 'about.html' }] },
    sidebar: { title: 'Data Assistant' },
};

async function violations() {
    const { violations: found } = await axe.run(document.body, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'], rules: { 'color-contrast': { enabled: false } },
    });
    return found.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

function addLayers(pane) {
    const mm = Object.create(MapManager.prototype);
    mm.layers = new Map();
    mm.map = { getSource: () => null, addSource: () => {}, getLayer: () => null, addLayer: () => {}, setLayoutProperty: () => {}, setFilter: () => {} };
    for (const m of ['_wireTooltip', '_showLegendIfVisible', '_refreshLegend', '_promoteLegendType', '_refreshCycleBtnState']) mm[m] = () => {};
    mm._hasLegend = () => false;
    const raster = { type: 'raster', paint: {}, source: { type: 'raster', tiles: ['https://t/1'] } };
    mm.registerLayer({ ...raster, layerId: 'a/cog', datasetId: 'a', displayName: 'Carbon', group: 'Climate' });
    mm.registerLayer({
        ...raster, layerId: 'b/cog', datasetId: 'b', displayName: 'Land cover', defaultVersionIndex: 0,
        versions: ['1985', '2025'].map(label => ({ label, type: 'raster', sourceId: `s-${label}`, source: { type: 'raster', tiles: [`https://t/${label}`] } })),
    });
    mm.generateControls(pane);
}

beforeEach(() => {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    document.body.innerHTML = '<div id="map"></div>';
    document.body.className = '';
    localStorage.clear();
});

describe('axe over the page', () => {
    it('finds nothing in the header, sidebar, chat, layer panel and a card', async () => {
        buildLayout(config);
        const pane = document.getElementById('sidebar-layers-pane');
        const list = document.createElement('div');
        pane.append(list);
        addLayers(list);
        pane.append(new CardFrame(document, { title: 'Area by class', onEnlarge() {}, onFold() {}, onRemove() {} }).el);
        expect(document.querySelectorAll('.version-select')).toHaveLength(1);
        expect(await violations()).toEqual([]);
    });

    it('finds nothing in an app with no chat', async () => {
        buildLayout({ ...config, links: { docs: 'https://example.org' } }, { chat: false });
        expect(await violations()).toEqual([]);
    });

    it('would find a menu with no name', async () => {
        buildLayout(config);
        document.getElementById('sidebar-layers-pane').innerHTML = '<select><option>1985</option></select>';
        expect((await violations())[0]).toMatch(/^select-name/);
    });
});

describe('the keyboard', () => {
    it('meets a skip link first, which opens the sidebar on the chat', () => {
        buildLayout(config);
        const skip = document.querySelector('button, a, input, select, textarea, [tabindex]');
        expect(skip.textContent).toBe('Skip to the chat');
        document.querySelector('.sidebar-tab[data-tab="layers"]').click();
        document.getElementById('sidebar-hide').click();
        skip.click();
        expect(document.body.classList.contains('sidebar-collapsed')).toBe(false);
        expect(document.body.dataset.tab).toBe('chat');
        expect(document.activeElement.id).toBe('chat-input');
    });

    it('skips to the sidebar\'s tab in an app with no chat', () => {
        buildLayout(config, { chat: false });
        document.querySelector('.skip-link').click();
        expect(document.activeElement.getAttribute('aria-selected')).toBe('true');
    });

    it('cannot get lost in a hidden sidebar, and keeps its place when it hides or shows', () => {
        buildLayout(config);
        const hide = document.getElementById('sidebar-hide');
        const show = document.getElementById('sidebar-show-btn');
        hide.click();
        expect(document.getElementById('sidebar').inert).toBe(true);
        expect(document.activeElement).toBe(show);
        show.click();
        expect(document.getElementById('sidebar').inert).toBe(false);
        expect(document.activeElement).toBe(hide);
    });

    it('resizes the sidebar with the arrow keys, within its bounds', () => {
        buildLayout({ ...config, sidebar: { default_width: 400 } });
        const handle = document.querySelector('.sidebar-resize-handle');
        const press = (key) => handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        expect(handle.getAttribute('aria-valuenow')).toBe('400');
        press('ArrowLeft');
        expect(handle.getAttribute('aria-valuenow')).toBe('432');
        expect(localStorage.getItem('geo-agent-sidebar-width')).toBe('432');
        for (let i = 0; i < 20; i++) press('ArrowRight');
        expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemin'));
    });

    it('stops at a card\'s figure only while the figure scrolls', () => {
        let resized;
        vi.stubGlobal('ResizeObserver', class { constructor(fn) { resized = fn; } observe() {} });
        const card = new CardFrame(document, { title: 'Habitats' });
        document.body.append(card.el);
        card.body.style.overflowX = 'auto';
        Object.defineProperty(card.body, 'clientWidth', { value: 300 });
        let width = 700;
        Object.defineProperty(card.body, 'scrollWidth', { get: () => width });
        resized();
        expect([card.body.tabIndex, card.body.getAttribute('role'), card.body.getAttribute('aria-label')]).toEqual([0, 'group', 'Habitats']);
        width = 300;
        resized();
        expect(card.body.hasAttribute('tabindex')).toBe(false);
        vi.unstubAllGlobals();
    });
});
