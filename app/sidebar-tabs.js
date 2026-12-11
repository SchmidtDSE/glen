/**
 * sidebar-tabs.js — the sidebar's tabs, at every width (SchmidtDSE/glen#572).
 *
 * View, Explore and Table are the layer panel's views (panel-sections.js);
 * Chat is the agent. Explore and Table show only when the app has something
 * in them. One tab shows at a time, and each has the sidebar's
 * full height. On a phone the sidebar is the bottom sheet (mobile-sheet.js)
 * with these same tabs. See docs/design/v5-layout.md.
 *
 * The agent never switches tabs. A tab that gains something while another is
 * open gets a dot, and what arrived is brought into view when the visitor
 * opens it. A tab with something still loading in it (an element marked
 * `aria-busy="true"`: a chart re-running, a live hex layer building, the
 * agent starting) shows a spinner.
 *
 * The tabs are named for what the reader does: View (the layers and
 * basemap), Explore (the report and its settings), Table, Chat. Their ids
 * stay `layers` and `report`, which configs, links and CSS use.
 *
 * An app may rename any tab with `tabs`, as in `"tabs": {"table": "Leaderboard"}`.
 *
 * A plugin may add a tab of its own (`addTab`, as `ctx.addTab` in glen core),
 * such as the SDM tab (SchmidtDSE/glen#585): it goes before Chat, and gets a
 * pane of its own that shows when the tab is open.
 */

import { findSection, panelViews, VIEWS } from './panel-sections.js';

/** The tabs, in order. */
export const TABS = [
    ['layers', 'View'],
    ['report', 'Explore'],
    ['table', 'Table'],
    ['chat', 'Chat'],
];

/** Fired on the document when the tab changes, `detail.tab`. */
export const TAB_EVENT = 'glen:sidebar-tab';

const TAB_KEY = 'glen.sidebar.tab';

/** The tab the visitor last chose on this page, or null. */
export function storedTab(win = globalThis.window) {
    return readTab(win);
}

function readTab(win) {
    try {
        return JSON.parse(win.localStorage.getItem(TAB_KEY) || '{}')[win.location?.pathname || ''] || null;
    } catch {
        return null;
    }
}

function writeTab(win, tab) {
    try {
        const all = JSON.parse(win.localStorage.getItem(TAB_KEY) || '{}');
        all[win.location?.pathname || ''] = tab;
        win.localStorage.setItem(TAB_KEY, JSON.stringify(all));
    } catch {
        // storage blocked: the choice lasts for this page only
    }
}

/**
 * The tab a page opens on: the visitor's last choice on this page, else Chat
 * when the app has chat, else the panel's own view (Report when the app has
 * settings or charts, Layers otherwise).
 * @param {{stored: string|null, chat: boolean, view: string}} state
 * @returns {string}
 */
export function openingTab({ stored, chat, view }) {
    if (stored === 'chat' && chat) return 'chat';
    if (stored && stored in VIEWS) return stored;
    return chat ? 'chat' : view;
}

/**
 * Build the tab bar after the sidebar's header and keep the tabs, the
 * panel's views and `body[data-tab]` in step.
 *
 * @param {HTMLElement} sidebar - `#sidebar`, holding `#sidebar-layers-pane`
 * @param {Object} [opts]
 * @param {boolean} [opts.chat] - false for an app with no chat: no Chat tab
 * @param {Object<string, string>} [opts.labels] - the app's own tab labels, by tab name
 * @returns {{ readonly active: string, setTab: (name: string, opts?: {chosen?: boolean}) => void,
 *   addTab: (name: string, label: string) => HTMLElement|null, noteNews: (name: string) => void, bar: HTMLElement }}
 */
export function sidebarTabs(sidebar, { chat = true, labels = {}, open = null } = {}) {
    const doc = sidebar.ownerDocument;
    const win = doc.defaultView;
    const pane = doc.getElementById('sidebar-layers-pane');
    const views = panelViews(pane);

    const bar = doc.createElement('div');
    bar.id = 'sidebar-tabs';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Sidebar');
    const buttons = {};
    const panes = {};        // plugins' tabs: name → pane
    const news = new Set();  // plugins' tabs that gained something while closed
    const named = (name, label) => (typeof labels?.[name] === 'string' && labels[name].trim()) || label;
    const makeButton = (name, label) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'sidebar-tab';
        b.dataset.tab = name;
        b.setAttribute('role', 'tab');
        b.textContent = named(name, label);
        b.addEventListener('click', () => tabs.setTab(name, { chosen: true }));
        buttons[name] = b;
        return b;
    };
    for (const [name, label] of TABS) {
        if (name === 'chat' && !chat) continue;
        bar.appendChild(makeButton(name, label));
    }
    const header = sidebar.querySelector(':scope > #sidebar-header');
    if (header) header.after(bar); else sidebar.prepend(bar);

    let active = openingTab({ stored: readTab(win), chat, view: views.view });
    // The app's own opening tab (sidebar.open), from the first frame: Explore
    // or Table shows loading until its content is in. The reader's last
    // choice on this page still wins.
    const want = typeof open === 'string' ? open.trim().toLowerCase() : '';
    const openId = want ? Object.keys(buttons).find(n => n === want || buttons[n].textContent.trim().toLowerCase() === want) : null;
    if (openId && !readTab(win)) {
        if (openId in VIEWS) {
            views.expect(openId);
            views.setView(openId);
        }
        active = openId;
    }
    let pendingOpen = null;   // the app's opening tab, waiting for its content (openAppTab)

    const tabs = {
        get active() { return active; },
        bar,
        setTab(name, { chosen = false } = {}) {
            if (!(name in buttons)) return;
            if (name in VIEWS && !views.has(name)) name = 'layers';
            active = name;
            news.delete(name);
            if (chosen) {
                writeTab(win, name);
                pendingOpen = null;   // the reader's choice wins over the app's
            }
            if (name in VIEWS) {
                views.setCovered(false);
                views.setView(name, { chosen });
            } else {
                views.setCovered(true);
            }
            render();
            // a bar with more tabs than fit scrolls; keep the open one in sight
            buttons[name].scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            doc.dispatchEvent(new win.CustomEvent(TAB_EVENT, { detail: { tab: name } }));
        },
        /**
         * Add a plugin's tab before Chat, and return its pane to fill; null
         * for a name already taken. A tab the visitor last had open opens again.
         */
        addTab(name, label) {
            if (!name || name in buttons || name in VIEWS) return null;
            const b = makeButton(name, label || name);
            bar.insertBefore(b, buttons.chat || null);
            const p = doc.createElement('div');
            p.className = 'sidebar-tab-pane';
            p.id = `sidebar-tab-${name}`;
            p.dataset.tab = name;
            p.setAttribute('role', 'tabpanel');
            p.hidden = true;
            // after the layer panel and any earlier plugin's pane
            const last = Object.values(panes).filter(x => x.isConnected).pop() || pane;
            last.after(p);
            panes[name] = p;
            if (readTab(win) === name) tabs.setTab(name);
            else render();
            return p;
        },
        /**
         * Open the tab the app asks to open on (`sidebar.open`), by id or
         * label, unless the reader has chosen a tab on this page before. An
         * Explore or Table tab with nothing in it yet opens once its content
         * arrives, if the reader has not picked a tab by then. Returns
         * whether the tab is known.
         */
        openAppTab(want) {
            if (typeof want !== 'string' || !want.trim() || readTab(win)) return false;
            const w = want.trim().toLowerCase();
            const id = Object.keys(buttons).find(n => n === w || buttons[n].textContent.trim().toLowerCase() === w);
            if (!id) return false;
            if (id in VIEWS && !views.has(id)) pendingOpen = id;
            else tabs.setTab(id);
            return true;
        },
        /**
         * The app's start-up is done: an opening view whose content never
         * came is dropped, and the page shows what it would have opened on.
         */
        settle() {
            if (!openId || !(openId in VIEWS)) return;
            const was = active;
            views.settle(openId);
            if (was === openId && !views.has(openId)) {
                active = openingTab({ stored: null, chat, view: views.view });
                if (active in VIEWS) views.setView(active); else views.setCovered(true);
            }
            render();
        },
        /** Mark a plugin's tab as having something new, unless it is open. */
        noteNews(name) {
            if (!(name in panes) || name === active) return;
            news.add(name);
            render();
        },
    };

    // Whether a tab has something still loading in it.
    function busy(name) {
        if (name === 'chat') return doc.getElementById('chat-messages')?.getAttribute('aria-busy') === 'true';
        if (name in panes) return Boolean(panes[name].querySelector('[aria-busy="true"]'));
        return VIEWS[name].some(s => findSection(pane, s)?.querySelector('[aria-busy="true"]'))
            || Boolean(pane.querySelector(`.panel-pending[data-view="${name}"]`));
    }

    function render() {
        doc.body.dataset.tab = active;
        doc.body.classList.toggle('plugin-tab', active in panes);
        for (const [name, p] of Object.entries(panes)) p.hidden = name !== active;
        for (const [name, b] of Object.entries(buttons)) {
            b.setAttribute('aria-selected', String(name === active));
            b.tabIndex = name === active ? 0 : -1;
            b.classList.toggle('has-news', name in VIEWS ? views.news.has(name) : news.has(name));
            const loading = busy(name);
            b.classList.toggle('is-busy', loading);
            if (loading) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
        }
        for (const name of Object.keys(VIEWS)) if (buttons[name]) buttons[name].hidden = !views.has(name);
        // one tab is no choice: no bar
        bar.hidden = Object.values(buttons).filter(b => !b.hidden).length < 2;
    }

    // Follow the views: Report comes and goes with its content, and when the
    // pane changes view by itself (Report for the app's own settings, Layers
    // when Report empties) the tab follows, unless Chat is open.
    views.subscribe(v => {
        if (active in VIEWS && active !== v.view) active = v.view;
        if (pendingOpen && views.has(pendingOpen)) {
            const id = pendingOpen;
            pendingOpen = null;
            tabs.setTab(id);
            return;
        }
        render();
    });

    // Follow what is loading in each tab.
    if (win?.MutationObserver) {
        // the tab bar's own changes are not news: rendering marks the tabs
        // busy, and reacting to that would render for ever
        new win.MutationObserver(records => {
            if (records.some(r => !bar.contains(r.target))) render();
        }).observe(sidebar, {
            subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'],
        });
    }

    // Arrow keys move between tabs, as in any tab list.
    bar.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        // in the bar's order: a plugin's tab sits before Chat
        const shown = [...bar.querySelectorAll('.sidebar-tab')].filter(b => !b.hidden);
        const i = shown.findIndex(b => b.dataset.tab === active);
        const next = shown[(i + (e.key === 'ArrowRight' ? 1 : shown.length - 1)) % shown.length];
        if (!next) return;
        e.preventDefault();
        tabs.setTab(next.dataset.tab, { chosen: true });
        next.focus();
    });

    if (active in VIEWS) views.setView(active); else views.setCovered(true);
    render();
    // once laid out, the opening tab in sight too
    win?.requestAnimationFrame?.(() => buttons[active]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
    return tabs;
}
