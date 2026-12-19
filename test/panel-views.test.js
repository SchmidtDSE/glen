// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { panelSection, panelViews, noteViewNews, findSection, SECTION } from '../app/panel-sections.js';
import { mountSetting, setLayerSlotResolver, settingsList, SETTING } from '../app/settings-section.js';
import { MapManager } from '../app/map-manager.js';
import { sidebarTabs, openingTab } from '../app/sidebar-tabs.js';
import { buildLayout, chatStarted } from '../app/layout-manager.js';

const tick = () => new Promise(r => setTimeout(r, 0));

/** The sidebar's tabs and the panel's two views (SchmidtDSE/glen#562, SchmidtDSE/glen#572). */
describe('sidebar tabs', () => {
    let pane, sidebar;
    function build({ chat = true } = {}) {
        document.body.innerHTML = '<aside id="sidebar"><div id="sidebar-header"></div>'
            + '<div id="sidebar-layers-pane"></div></aside>';
        sidebar = document.getElementById('sidebar');
        pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Basemap' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        return sidebarTabs(sidebar, { chat });
    }
    const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
    beforeEach(() => localStorage.clear());

    it('puts View, Explore and Chat after the header, and opens on Chat', () => {
        const tabs = build();
        expect(document.getElementById('sidebar-header').nextElementSibling.id).toBe('sidebar-tabs');
        expect([...document.querySelectorAll('.sidebar-tab')].map(b => b.textContent)).toEqual(['View', 'Explore', 'Table', 'Chat']);
        // Report and Table show only with something in them
        expect([...document.querySelectorAll('.sidebar-tab:not([hidden])')].map(b => b.textContent)).toEqual(['View', 'Chat']);
        expect(tabs.active).toBe('chat');
        expect(document.body.dataset.tab).toBe('chat');
        expect(tab('chat').getAttribute('aria-selected')).toBe('true');
        expect(pane._glenViews.covered).toBe(true);
    });

    it('offers Table only with a table in it', () => {
        const tabs = build();
        expect(tab('table').hidden).toBe(true);
        tabs.setTab('table');
        expect(tabs.active).toBe('layers');
        panelSection(pane, SECTION.TABLE, { title: 'Ranks' });
        tabs.setTab('table');
        expect(tabs.active).toBe('table');
        expect(pane.dataset.view).toBe('table');
        expect(findSection(pane, SECTION.TABLE).classList.contains('view-first')).toBe(true);
    });

    it('offers Report only while it has something in it', async () => {
        const tabs = build();
        expect(tab('report').hidden).toBe(true);
        tabs.setTab('report');
        expect(tabs.active).toBe('layers');
        const { section } = panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        section.hidden = false;
        await tick();
        expect(tab('report').hidden).toBe(false);
        // the app's own settings open Report, as the visitor has chosen nothing
        expect(tabs.active).toBe('report');
    });

    it('opens on Report, with no chat, when the app itself puts something there', async () => {
        const tabs = build({ chat: false });
        expect(tab('chat')).toBeNull();
        expect(tabs.active).toBe('layers');
        panelSection(pane, SECTION.SETTINGS, { title: 'Settings' }).section.hidden = false;
        await tick();
        expect(tabs.active).toBe('report');
        expect(document.body.dataset.tab).toBe('report');
        expect(pane.dataset.view).toBe('report');
    });

    it('hides the bar when there is only one tab', () => {
        build({ chat: false });
        expect(document.getElementById('sidebar-tabs').hidden).toBe(true);
    });

    it('marks a chart the agent drew instead of switching to it, and clears the dot when opened', async () => {
        const tabs = build();
        panelSection(pane, SECTION.CHARTS, { title: 'Charts' }).section.hidden = false;
        noteViewNews(pane, 'report');
        await tick();
        expect(tabs.active).toBe('chat');
        expect(tab('report').classList.contains('has-news')).toBe(true);
        tab('report').click();
        expect(tabs.active).toBe('report');
        expect(tab('report').classList.contains('has-news')).toBe(false);
    });

    it('marks the open view too while Chat covers it', () => {
        build();
        const views = panelViews(pane);
        expect(views.view).toBe('layers');
        views.noteNews('layers');
        expect(tab('layers').classList.contains('has-news')).toBe(true);
    });

    it("remembers the visitor's tab for the page", () => {
        build().setTab('layers', { chosen: true });
        const tabs = build();
        expect(tabs.active).toBe('layers');
        expect(document.body.dataset.tab).toBe('layers');
    });

    it('moves between tabs with the arrow keys', () => {
        const tabs = build();
        tabs.setTab('layers');
        document.getElementById('sidebar-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        expect(tabs.active).toBe('chat');   // Report is hidden, so skipped
        document.getElementById('sidebar-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        expect(tabs.active).toBe('layers');
    });
});

describe("a plugin's own tab (SchmidtDSE/glen#585)", () => {
    beforeEach(() => localStorage.clear());
    function build() {
        document.body.innerHTML = '<aside id="sidebar"><div id="sidebar-header"></div><div id="sidebar-layers-pane"></div></aside>';
        const pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Basemap' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        return sidebarTabs(document.getElementById('sidebar'), { chat: true });
    }
    const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);

    it('goes before Chat with a pane of its own, shown only while open', () => {
        const tabs = build();
        const sdm = tabs.addTab('sdm', 'SDM');
        expect([...document.querySelectorAll('.sidebar-tab:not([hidden])')].map(b => b.textContent)).toEqual(['View', 'SDM', 'Chat']);
        expect(document.getElementById('sidebar-layers-pane').nextElementSibling).toBe(sdm);
        expect(sdm.hidden).toBe(true);
        tab('sdm').click();
        expect(tabs.active).toBe('sdm');
        expect(sdm.hidden).toBe(false);
        expect(document.body.classList.contains('plugin-tab')).toBe(true);
        tab('layers').click();
        expect(sdm.hidden).toBe(true);
        expect(document.body.classList.contains('plugin-tab')).toBe(false);
        // a name already taken, or one of glen's own, gives no tab
        expect(tabs.addTab('sdm', 'Again')).toBeNull();
        expect(tabs.addTab('report', 'Mine')).toBeNull();
        // a second plugin's pane follows the first
        const other = tabs.addTab('other', 'Other');
        expect(sdm.nextElementSibling).toBe(other);
        // arrow keys follow the bar: View, SDM, Other, Chat
        tabs.setTab('layers');
        const key = k => document.getElementById('sidebar-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: k }));
        key('ArrowRight');
        expect(tabs.active).toBe('sdm');
        key('ArrowRight'); key('ArrowRight');
        expect(tabs.active).toBe('chat');
    });

    it('gets a dot for news while closed, a spinner while busy, and opens again for a visitor who left it open', async () => {
        const tabs = build();
        const sdm = tabs.addTab('sdm', 'SDM');
        tabs.noteNews('sdm');
        expect(tab('sdm').classList.contains('has-news')).toBe(true);
        tab('sdm').click();
        expect(tab('sdm').classList.contains('has-news')).toBe(false);
        const busy = document.createElement('div');
        busy.setAttribute('aria-busy', 'true');
        sdm.append(busy);
        await tick();
        expect(tab('sdm').classList.contains('is-busy')).toBe(true);
        const again = build();
        expect(again.active).toBe('chat');
        again.addTab('sdm', 'SDM');
        expect(again.active).toBe('sdm');
    });
});

describe("a subject's tabs in Explore's place (SchmidtDSE/glen#627)", () => {
    let pane;
    function build() {
        document.body.innerHTML = '<aside id="sidebar"><div id="sidebar-header"></div>'
            + '<div id="sidebar-layers-pane"></div></aside>';
        pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Basemap' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        const { section } = panelSection(pane, SECTION.SUBJECT, { title: 'Area' });
        section.hidden = false;
        return sidebarTabs(document.getElementById('sidebar'));
    }
    const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
    const names = () => [...document.querySelectorAll('.sidebar-tab:not([hidden])')].map(b => b.dataset.tab);
    const SPLIT = [{ id: 'species', label: 'Species' }, { id: 'region', label: 'Region' }];
    beforeEach(() => localStorage.clear());

    it('puts a button per tab where Explore was, each showing the Explore view', async () => {
        const tabs = build();
        await tick();
        expect(tabs.splitView('report', SPLIT)).toEqual(['species', 'region']);
        expect(names()).toEqual(['layers', 'species', 'region', 'chat']);
        expect(tab('report')).toBeNull();
        const heard = [];
        document.addEventListener('glen:sidebar-tab', e => heard.push(e.detail));
        tab('region').click();
        expect(tabs.active).toBe('region');
        expect(pane.dataset.view).toBe('report');
        expect(pane._glenViews.covered).toBe(false);
        expect(heard.at(-1)).toEqual({ tab: 'region', view: 'report', chosen: true });
        expect(tabs.splitView('report', SPLIT)).toEqual([]);   // once only
    });

    it("follows the subject's tab while the view is on show, and marks it while Chat is", async () => {
        const tabs = build();
        await tick();
        tabs.splitView('report', SPLIT);
        tabs.setTab('region', { chosen: true });
        const heard = [];
        document.addEventListener('glen:sidebar-tab', e => heard.push(e.detail));
        tabs.followView('report', 'species');
        expect(tabs.active).toBe('species');
        expect(heard).toEqual([{ tab: 'species', view: 'report', chosen: false }]);
        tabs.setTab('chat', { chosen: true });
        tabs.followView('report', 'region');
        expect(tabs.active).toBe('chat');
        pane._glenViews.noteNews('report');
        expect(tab('region').classList.contains('has-news')).toBe(true);
        expect(tab('species').classList.contains('has-news')).toBe(false);
        tabs.setTab('layers', { chosen: true });
        expect(tabs.active).toBe('layers');
    });

    it("opens again on the subject tab the visitor last had open", async () => {
        localStorage.setItem('glen.sidebar.tab', JSON.stringify({ [location.pathname]: 'region' }));
        const tabs = build();
        await tick();
        expect(tabs.active).toBe('chat');   // not known until the report splits Explore
        tabs.splitView('report', SPLIT);
        expect(tabs.active).toBe('region');
        expect(pane.dataset.view).toBe('report');
    });
});

describe('loading in a tab', () => {
    beforeEach(() => {
        localStorage.clear();
        window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    });

    it('shows a spinner on a tab while something in it is busy, and on Chat while the agent starts', async () => {
        document.body.innerHTML = '<div id="map"></div>';
        const refs = buildLayout({ header: { enabled: false } });
        const pane = document.getElementById('sidebar-layers-pane');
        const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
        expect(tab('chat').classList.contains('is-busy')).toBe(true);
        expect(refs.chatMount.messages.textContent).toBe('Starting the assistant…');

        const { body } = panelSection(pane, SECTION.CHARTS, { title: 'Charts' });
        const card = document.createElement('div');
        card.setAttribute('aria-busy', 'true');
        body.appendChild(card);
        await tick();
        expect(tab('report').classList.contains('is-busy')).toBe(true);
        expect(tab('layers').classList.contains('is-busy')).toBe(false);
        card.setAttribute('aria-busy', 'false');
        await tick();
        expect(tab('report').classList.contains('is-busy')).toBe(false);

        chatStarted(refs.chatMount);
        await tick();
        expect(tab('chat').classList.contains('is-busy')).toBe(false);
        expect(refs.chatMount.messages.textContent).toBe('');
    });
});

describe('the opening tab', () => {
    it("is the visitor's choice, else Chat, else the panel's view", () => {
        expect(openingTab({ stored: null, chat: true, view: 'layers' })).toBe('chat');
        expect(openingTab({ stored: 'report', chat: true, view: 'layers' })).toBe('report');
        expect(openingTab({ stored: 'chat', chat: false, view: 'layers' })).toBe('layers');
        expect(openingTab({ stored: 'nonsense', chat: false, view: 'report' })).toBe('report');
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

describe('the tab an app opens on (sidebar.open)', () => {
    beforeEach(() => localStorage.clear());
    function build(open) {
        document.body.innerHTML = '<aside id="sidebar"><div id="sidebar-header"></div><div id="sidebar-layers-pane"></div></aside>';
        const pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Basemap' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        const tabs = sidebarTabs(document.getElementById('sidebar'), { chat: true, open });
        return { tabs, pane };
    }
    const fillExplore = async (pane) => {
        const { section } = panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        section.hidden = false;
        await tick();
    };
    const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);

    it('opens on Explore from the first frame, loading until the report is in', async () => {
        const { tabs, pane } = build('Explore');
        expect(tabs.active).toBe('report');
        expect(document.body.dataset.tab).toBe('report');
        expect(tab('report').hidden).toBe(false);
        const note = pane.querySelector('.panel-pending');
        expect(note.hidden).toBe(false);
        expect(note.getAttribute('aria-busy')).toBe('true');
        await tick();
        expect(tab('report').classList.contains('is-busy')).toBe(true);
        await fillExplore(pane);
        expect(pane.querySelector('.panel-pending')).toBeNull();
        expect(tabs.active).toBe('report');
        tabs.settle();
        expect(tabs.active).toBe('report');
    });

    it('opens on what it would have when no report comes, and gives way to the reader', async () => {
        const none = build('report');
        none.tabs.settle();
        expect(none.tabs.active).toBe('chat');
        expect(tab('report').hidden).toBe(true);
        expect(none.pane.querySelector('.panel-pending')).toBeNull();
        // a tab the reader picked on an earlier visit wins
        document.querySelector('.sidebar-tab[data-tab="layers"]').click();
        const again = build('report');
        expect(again.tabs.active).toBe('layers');
        expect(again.pane.querySelector('.panel-pending')).toBeNull();
    });

    it('opens on a plugin\'s tab once the plugin adds it', () => {
        const { tabs } = build('SDM');
        expect(tabs.active).toBe('chat');
        tabs.addTab('sdm', 'SDM');
        expect(tabs.openAppTab('SDM')).toBe(true);
        expect(tabs.active).toBe('sdm');
    });
});
