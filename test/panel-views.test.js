// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { panelSection, panelViews, noteViewNews, SECTION } from '../app/panel-sections.js';
import { mountSetting, setLayerSlotResolver, settingsList, SETTING } from '../app/settings-section.js';
import { MapManager } from '../app/map-manager.js';

const tick = () => new Promise(r => setTimeout(r, 0));

/** The panel's Map and Analysis views (SchmidtDSE/glen#562). */
describe('panel views', () => {
    let pane;
    beforeEach(() => {
        localStorage.clear();
        document.body.innerHTML = '<div id="sidebar-layers-pane"><div class="menu-header"><button id="menu-toggle"></button></div></div>';
        pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Map' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
    });

    const bar = () => pane.querySelector('.panel-views');

    it('shows Map, with no switch, while Analysis is empty', () => {
        const views = panelViews(pane);
        expect(views.view).toBe('map');
        expect(views.available).toBe(false);
        expect(bar().hidden).toBe(true);
        expect(bar().parentElement.className).toBe('menu-header');
        expect(pane.dataset.view).toBe('map');
        views.setView('analysis');
        expect(views.view).toBe('map');
    });

    it("opens on Analysis when the app itself puts something there", async () => {
        const views = panelViews(pane);
        const { section } = panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        section.hidden = false;
        await tick();
        expect(views.available).toBe(true);
        expect(views.view).toBe('analysis');
        expect(bar().hidden).toBe(false);
        section.hidden = true;
        await tick();
        expect(views.view).toBe('map');
    });

    it('marks a chart the agent drew instead of switching to it', async () => {
        const views = panelViews(pane);
        const { section } = panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        section.hidden = false;
        noteViewNews(pane, 'analysis');
        await tick();
        expect(views.view).toBe('map');
        expect(pane.querySelector('.panel-view[data-view="analysis"]').classList.contains('has-news')).toBe(true);
        pane.querySelector('.panel-view[data-view="analysis"]').click();
        expect(views.view).toBe('analysis');
        expect(views.news.size).toBe(0);
    });

    it("remembers the visitor's choice for the page", async () => {
        let views = panelViews(pane);
        panelSection(pane, SECTION.SETTINGS, { title: 'Settings' }).section.hidden = false;
        await tick();
        pane.querySelector('.panel-view[data-view="map"]').click();
        // a fresh page: the remembered choice wins over the app's content
        document.body.innerHTML = '<div id="p"></div>';
        pane = document.getElementById('p');
        panelSection(pane, SECTION.SETTINGS, { title: 'Settings' }).section.hidden = false;
        views = panelViews(pane);
        await tick();
        expect(views.view).toBe('map');
    });

    it('moves the switch into a header row made after it', () => {
        document.body.innerHTML = '<div id="p"></div>';
        pane = document.getElementById('p');
        const views = panelViews(pane);
        expect(bar().parentElement).toBe(pane);
        const header = document.createElement('div');
        header.className = 'menu-header';
        pane.prepend(header);
        views.setView('map');
        expect(bar().parentElement).toBe(header);
    });
});

describe("a layer's own controls go under its row", () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="sidebar-layers-pane"><div class="row" data-layer-id="fires"></div></div>';
        setLayerSlotResolver(null);
    });

    it('mounts in the slot the map manager gives, or in Settings without one', () => {
        const row = document.querySelector('.row');
        setLayerSlotResolver(id => (id === 'fires' ? row : null));
        const a = document.createElement('div');
        a.dataset.layerId = 'fires';
        mountSetting(a, SETTING.FILTER);
        expect(a.parentElement).toBe(row);
        const b = document.createElement('div');
        b.dataset.layerId = 'other';
        mountSetting(b, SETTING.FILTER);
        expect(b.parentElement).toBe(settingsList());
        setLayerSlotResolver(null);
    });
});

describe('legends under their rows on a phone', () => {
    function manager() {
        document.body.innerHTML = '<div id="layer-controls-container">'
            + '<div class="layer-item" data-layer-id="A"></div></div>';
        const mm = Object.create(MapManager.prototype);
        mm.layers = new Map([
            ['A', { displayName: 'Fee', visible: true, legendType: 'categorical', legendClasses: [{ name: 'GAP 1', 'color-hint': '00ff00' }, { name: 'GAP 2', 'color-hint': '0000ff' }] }],
            ['B', { displayName: 'No row', visible: true, sidebar: false, legendType: 'categorical', legendClasses: [{ name: 'x', 'color-hint': 'ff0000' }, { name: 'y', 'color-hint': '00ffff' }] }],
        ]);
        mm._controlsContainerEl = document.getElementById('layer-controls-container');
        mm._legendEl = document.createElement('div');
        mm._legendContent = document.createElement('div');
        mm._legendEl.appendChild(mm._legendContent);
        mm._legendItems = new Map();
        mm._legendGroups = new Map();
        mm._ensureLegend = () => {};
        return mm;
    }

    it('moves each section under its row and back, and keeps a rowless layer on the map', async () => {
        const mm = manager();
        await mm._showLegend('A');
        await mm._showLegend('B');
        const a = mm._legendItems.get('A');
        const b = mm._legendItems.get('B');
        expect(a.parentElement).toBe(mm._legendContent);
        mm.setLegendInline(true);
        expect(a.parentElement.className).toBe('layer-legend');
        expect(a.closest('.layer-item').dataset.layerId).toBe('A');
        expect(b.parentElement).toBe(mm._legendContent);
        expect(mm._legendEl.style.display).toBe('');
        mm._hideLegend('B');
        expect(mm._legendEl.style.display).toBe('none');   // nothing left on the map
        mm.setLegendInline(false);
        expect(a.parentElement).toBe(mm._legendContent);
        expect(mm._legendEl.style.display).toBe('');
    });
});
