/**
 * panel-sections.js — The sections of the layer panel, and the one rule for
 * how they sit together (SchmidtDSE/glen#559).
 *
 * The panel holds four kinds of thing: inputs (Settings), outputs (Charts),
 * the map's own display and the panel's actions (Map), and the layer list
 * (Layers). Each is a section made here, in that fixed order whichever
 * plugin asks first, with a heading that folds it and a rule above it. A
 * plugin mounts into a named section; it never appends to the panel itself.
 * See docs/design/panel-sections.md.
 */

/** The sections, in the order they appear. */
export const SECTION = {
    SETTINGS: 'settings',
    CHARTS: 'charts',
    MAP: 'map',
    LAYERS: 'layers',
};

const ORDER = [SECTION.SETTINGS, SECTION.CHARTS, SECTION.MAP, SECTION.LAYERS];

const FOLD_KEY = 'glen.panel.folded';

/** The names of the sections this visitor has folded on this page. */
function readFolded(win) {
    try {
        const all = JSON.parse(win?.localStorage?.getItem(FOLD_KEY) || '{}');
        const list = all[win.location?.pathname || ''];
        return new Set(Array.isArray(list) ? list : []);
    } catch {
        return new Set();
    }
}

function writeFolded(win, name, folded) {
    try {
        const all = JSON.parse(win.localStorage.getItem(FOLD_KEY) || '{}');
        const path = win.location?.pathname || '';
        const set = new Set(Array.isArray(all[path]) ? all[path] : []);
        if (folded) set.add(name); else set.delete(name);
        all[path] = [...set];
        win.localStorage.setItem(FOLD_KEY, JSON.stringify(all));
    } catch {
        // storage blocked: the fold still works, it just is not remembered
    }
}

/** A section already in the pane, or null. */
export function findSection(pane, name) {
    return pane?.querySelector(`:scope > .panel-section[data-section="${name}"]`) || null;
}

/**
 * The named section of `pane`, made on first use and put in its place.
 * @param {Element} pane - the layer panel (`#sidebar-layers-pane` or `#menu`)
 * @param {string} name - a SECTION value
 * @param {Object} opts
 * @param {string} opts.title - the heading
 * @param {string} [opts.className] - extra classes for the section
 * @param {string} [opts.bodyClass] - extra classes for its body
 * @returns {{section: HTMLElement, body: HTMLElement}}
 */
export function panelSection(pane, name, { title, className = '', bodyClass = '' } = {}) {
    let section = findSection(pane, name);
    if (!section) section = makeSection(pane.ownerDocument, name, title, className, bodyClass);
    place(pane, section, name);
    return { section, body: section.querySelector(':scope > .panel-section-body') };
}

function makeSection(doc, name, title, className, bodyClass) {
    const section = doc.createElement('section');
    section.className = `${className} menu-section panel-section`.trim();
    section.dataset.section = name;
    const id = `panel-section-${name}`;

    const heading = doc.createElement('h3');
    heading.className = 'section-title';
    const fold = doc.createElement('button');
    fold.type = 'button';
    fold.className = 'section-fold';
    fold.id = `${id}-title`;
    fold.setAttribute('aria-controls', `${id}-body`);
    fold.textContent = title;
    heading.appendChild(fold);

    const body = doc.createElement('div');
    body.className = `panel-section-body ${bodyClass}`.trim();
    body.id = `${id}-body`;
    section.setAttribute('aria-labelledby', fold.id);
    section.append(heading, body);

    const win = doc.defaultView;
    setFolded(section, readFolded(win).has(name));
    fold.addEventListener('click', () => {
        const folded = !section.classList.contains('folded');
        setFolded(section, folded);
        writeFolded(win, name, folded);
    });
    return section;
}

function setFolded(section, folded) {
    section.classList.toggle('folded', folded);
    section.querySelector(':scope > .section-title > .section-fold')
        ?.setAttribute('aria-expanded', String(!folded));
}

/**
 * Unfold a section, as when something new arrives in it that the visitor
 * should see (a chart the agent just drew). Remembered like a click.
 */
export function unfoldSection(pane, name) {
    const section = findSection(pane, name);
    if (!section || !section.classList.contains('folded')) return;
    setFolded(section, false);
    writeFolded(section.ownerDocument.defaultView, name, false);
}

/**
 * Put a section in order: before the first section that comes after it,
 * else after the last that comes before it, else after the panel's header
 * row (its title and fold button), else first.
 */
function place(pane, section, name) {
    const rank = ORDER.indexOf(name);
    const others = [...pane.querySelectorAll(':scope > .panel-section')].filter(s => s !== section);
    const later = others.find(s => ORDER.indexOf(s.dataset.section) > rank);
    if (later) {
        if (section.nextElementSibling !== later) later.before(section);
        return;
    }
    const earlier = others.filter(s => ORDER.indexOf(s.dataset.section) < rank).pop()
        || pane.querySelector(':scope > .menu-header');
    if (earlier) {
        if (earlier.nextElementSibling !== section) earlier.after(section);
    } else if (pane.firstElementChild !== section) {
        pane.prepend(section);
    }
}

// ── Views (SchmidtDSE/glen#562) ─────────────────────────────────────────
// The panel shows one of two views. Map holds the Map and Layers sections,
// which act on the map; Analysis holds Settings and Charts, the inputs and
// outputs of the app's queries. On a phone the sheet's tabs pick the view;
// elsewhere a switch at the top of the panel does. Analysis is offered only
// while it has something in it.

/** Which sections each view shows. */
export const VIEWS = {
    map: [SECTION.MAP, SECTION.LAYERS],
    analysis: [SECTION.SETTINGS, SECTION.CHARTS],
};

const VIEW_KEY = 'glen.panel.view';
const VIEW_LABELS = { map: 'Map', analysis: 'Analysis' };

function readView(win) {
    try {
        const v = JSON.parse(win.localStorage.getItem(VIEW_KEY) || '{}')[win.location?.pathname || ''];
        return v in VIEWS ? v : null;
    } catch {
        return null;
    }
}

function writeView(win, view) {
    try {
        const all = JSON.parse(win.localStorage.getItem(VIEW_KEY) || '{}');
        all[win.location?.pathname || ''] = view;
        win.localStorage.setItem(VIEW_KEY, JSON.stringify(all));
    } catch {
        // storage blocked: the choice lasts for this page only
    }
}

/** True when a section of the Analysis view is showing anything. */
export function hasAnalysis(pane) {
    return VIEWS.analysis.some(name => {
        const s = findSection(pane, name);
        return Boolean(s && !s.hidden);
    });
}

/**
 * The pane's views, made on first call and the same object after.
 *
 * - `view` — the view on show, `'map'` or `'analysis'`
 * - `available` — whether Analysis has anything in it
 * - `news` — the views with something new the visitor has not looked at
 * - `setView(name, {chosen})` — show a view; `chosen` remembers it as the
 *   visitor's choice
 * - `noteNews(name)` — mark a view as having something new, unless on show
 * - `subscribe(fn)` — called with the controller after every change
 *
 * @param {Element} pane - the layer panel
 */
export function panelViews(pane) {
    if (pane._glenViews) return pane._glenViews;
    const doc = pane.ownerDocument;
    const win = doc.defaultView;
    const listeners = new Set();
    const stored = readView(win);
    let chosen = Boolean(stored);

    const views = {
        view: stored || 'map',
        available: false,
        news: new Set(),
        setView(name, { chosen: byVisitor = false } = {}) {
            if (!(name in VIEWS)) return;
            if (name === 'analysis' && !views.available) name = 'map';
            views.view = name;
            views.news.delete(name);
            if (byVisitor) { chosen = true; writeView(win, name); }
            render();
        },
        noteNews(name) {
            if (views.view !== name) views.news.add(name);
            render();
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    };

    // The switch, in the panel's header row when it has one.
    const bar = doc.createElement('div');
    bar.className = 'panel-views';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Panel view');
    const buttons = {};
    for (const name of Object.keys(VIEWS)) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'panel-view';
        b.dataset.view = name;
        b.setAttribute('role', 'tab');
        b.textContent = VIEW_LABELS[name];
        b.addEventListener('click', () => views.setView(name, { chosen: true }));
        buttons[name] = b;
        bar.appendChild(b);
    }
    // In the header row when the panel has one. The views can be made before
    // the header (the phone sheet asks for them at layout time), so each
    // render moves the switch into a header that has since appeared.
    function placeBar() {
        const header = pane.querySelector(':scope > .menu-header');
        if (header && bar.parentElement !== header) header.prepend(bar);
        else if (!header && !bar.isConnected) pane.prepend(bar);
    }
    placeBar();

    function render() {
        placeBar();
        pane.dataset.view = views.view;
        // only on a change: the observer below watches `hidden`, and even an
        // unchanged write queues a mutation, which would call this again
        if (bar.hidden !== !views.available) bar.hidden = !views.available;
        for (const [name, b] of Object.entries(buttons)) {
            b.setAttribute('aria-selected', String(name === views.view));
            b.classList.toggle('has-news', views.news.has(name));
        }
        for (const fn of listeners) fn(views);
    }

    // Follow the Analysis sections as they gain and lose content. The first
    // time the app itself puts something there (its params or configured
    // charts, not a chart the agent drew), and the visitor has not picked a
    // view, show it: that content is what the app is for.
    function sync() {
        const was = views.available;
        views.available = hasAnalysis(pane);
        if (views.available && !was && !chosen && !views.news.has('analysis')) {
            chosen = true;
            views.view = 'analysis';
        }
        if (!views.available && views.view === 'analysis') views.view = 'map';
        render();
    }
    if (win?.MutationObserver) {
        new win.MutationObserver(sync).observe(pane, {
            childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'],
        });
    }
    pane._glenViews = views;
    sync();
    return views;
}

/** Mark a view as having something new, when the pane has views. */
export function noteViewNews(pane, name) {
    pane?._glenViews?.noteNews(name);
}

// ---- Finding a control the agent just made (SchmidtDSE/glen#570) ---------
// A layer's slider goes under the layer's row, which in a long layer list can
// be far below what the pane shows, inside a folded group or section, or in
// the other view. The agent's tools bring it into view and say where it is.

/** The row a layer's own control sits under, or null. */
function rowOf(el) {
    const slot = el.parentElement?.closest('.layer-controls');
    return slot?.parentElement?.closest('.layer-item, .layer-toggle-group') || null;
}

/**
 * Where a control in the panel is, in words the agent can pass on to the
 * reader, or null when it is not on the page.
 * @param {Element} el
 * @returns {string|null}
 */
export function placementOf(el) {
    if (!el?.isConnected) return null;
    const row = rowOf(el);
    if (row) {
        const name = row.querySelector(':scope > label')?.textContent.trim();
        const group = row.closest('details.layer-group')?.querySelector(':scope > summary')?.textContent.trim();
        const where = name ? `under the layer "${name}" in the Layers list` : 'under its layer in the Layers list';
        return group ? `${where}, in the "${group}" group` : where;
    }
    if (el.closest('.panel-section[data-section="settings"]')) return 'in the Settings section of the layer panel';
    if (el.closest('#map-overlay-rail')) return 'on the map, at the bottom left';
    return null;
}

const HIGHLIGHT_MS = 2400;

/**
 * Show the visitor a control the agent just made: open the layer group and
 * the section it is in, unfold the panel, switch to its view, scroll it into
 * view and highlight it for a moment. On a phone with the Chat tab open the
 * tab stays; the agent's reply says where the control is.
 * @param {Element} el
 */
export function revealInPanel(el) {
    if (!el?.isConnected) return;
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    const section = el.closest('.panel-section');
    const pane = section?.parentElement;
    if (pane) {
        const name = section.dataset.section;
        unfoldSection(pane, name);
        if (pane.classList.contains('collapsed')) {
            const toggle = pane.querySelector(':scope > .menu-header #menu-toggle');
            if (toggle) toggle.click(); else pane.classList.remove('collapsed');
        }
        const view = Object.keys(VIEWS).find(v => VIEWS[v].includes(name));
        const views = pane._glenViews;
        if (view && views && views.view !== view) views.setView(view);
    }
    el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    el.classList.remove('just-added');
    // restart the highlight when the same control is made again
    void el.offsetWidth;
    el.classList.add('just-added');
    clearTimeout(el._glenHighlight);
    el._glenHighlight = setTimeout(() => el.classList.remove('just-added'), HIGHLIGHT_MS);
}
