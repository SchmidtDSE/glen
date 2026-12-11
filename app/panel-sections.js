/**
 * panel-sections.js — The sections of the layer panel, and the one rule for
 * how they sit together (SchmidtDSE/glen#559).
 *
 * The panel holds six kinds of thing: what the app's report is about
 * (Subject, app/report.js), inputs (Settings), the report's cards (Report),
 * outputs (Charts),
 * the basemap and the panel's actions (Basemap), and the layer list
 * (Layers). Each is a section made here, in that fixed order whichever
 * plugin asks first, with a heading that folds it and a rule above it. A
 * plugin mounts into a named section; it never appends to the panel itself.
 * See docs/design/panel-sections.md.
 */

/** The sections, in the order they appear. */
export const SECTION = {
    SUBJECT: 'subject',
    SETTINGS: 'settings',
    REPORT: 'report',
    CHARTS: 'charts',
    MAP: 'map',
    LAYERS: 'layers',
    TABLE: 'table',
};

const ORDER = [SECTION.SUBJECT, SECTION.SETTINGS, SECTION.REPORT, SECTION.CHARTS, SECTION.MAP, SECTION.LAYERS, SECTION.TABLE];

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
 * @param {Element} pane - the layer panel (`#sidebar-layers-pane`)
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
 * else after the last that comes before it, else first.
 */
function place(pane, section, name) {
    const rank = ORDER.indexOf(name);
    const others = [...pane.querySelectorAll(':scope > .panel-section')].filter(s => s !== section);
    const later = others.find(s => ORDER.indexOf(s.dataset.section) > rank);
    if (later) {
        if (section.nextElementSibling !== later) later.before(section);
        return;
    }
    const earlier = others.filter(s => ORDER.indexOf(s.dataset.section) < rank).pop();
    if (earlier) {
        if (earlier.nextElementSibling !== section) earlier.after(section);
    } else if (pane.firstElementChild !== section) {
        pane.prepend(section);
    }
}

// ── Views (SchmidtDSE/glen#562, SchmidtDSE/glen#572) ────────────────────
// The panel shows one of two views, each a tab of the sidebar
// (sidebar-tabs.js): Layers holds the Basemap and Layers sections, which act
// on the map; Report holds Settings and Charts, the inputs and outputs of the
// app's queries. Report is offered only while it has something in it. The
// Chat tab covers both, which is why the views know whether they are covered.

/** Which sections each view shows. */
export const VIEWS = {
    layers: [SECTION.MAP, SECTION.LAYERS],
    report: [SECTION.SUBJECT, SECTION.SETTINGS, SECTION.REPORT, SECTION.CHARTS],
    table: [SECTION.TABLE],
};

const VIEW_KEY = 'glen.panel.view';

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

/** True when a section of the Report view is showing anything. */
export function hasReport(pane) {
    return hasView(pane, 'report');
}

/** True when a view has anything to show: Layers always does. */
export function hasView(pane, name) {
    if (name === 'layers') return true;
    return (VIEWS[name] || []).some(section => {
        const s = findSection(pane, section);
        return Boolean(s && !s.hidden);
    });
}

/**
 * The pane's views, made on first call and the same object after.
 *
 * - `view` — the view the pane shows, `'layers'` or `'report'`
 * - `covered` — true while another tab (Chat) is on show instead of the pane
 * - `available` — whether Report has anything in it
 * - `news` — the views with something new the visitor has not looked at
 * - `chosen` — whether the visitor has picked a view
 * - `setView(name, {chosen})` — show a view; `chosen` remembers it as the
 *   visitor's choice
 * - `setCovered(covered)` — the pane hidden behind another tab, or shown again
 * - `noteNews(name, el)` — mark a view as having something new, unless it is
 *   on show; `el`, when given, is brought into view when the view is opened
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
    // what arrived in a view while it was not on show, revealed when it is
    const waiting = new Map();
    // views the app opens on before their content is in (sidebar.open), each
    // with a loading note until it arrives
    const expected = new Map();   // name → the note

    const views = {
        view: stored || 'layers',
        covered: false,
        available: false,
        news: new Set(),
        chosen: Boolean(stored),
        /** Whether a view has anything to show. */
        has(name) {
            return expected.has(name) || (name === 'report' ? views.available : hasView(pane, name));
        },
        /**
         * Count a view as there before its content is, for a page that opens
         * on it: it shows a loading note until the content arrives, or until
         * settle() says none is coming.
         */
        expect(name) {
            if (!(name in VIEWS) || name === 'layers' || expected.has(name) || hasView(pane, name)) return;
            const note = doc.createElement('p');
            note.className = 'panel-pending';
            note.dataset.view = name;
            note.setAttribute('aria-busy', 'true');
            note.textContent = 'Loading…';
            pane.appendChild(note);
            expected.set(name, note);
            render();
        },
        /** Stop expecting content that did not come: the view goes if it is empty. */
        settle(name) {
            const note = expected.get(name);
            if (!note) return;
            note.remove();
            expected.delete(name);
            if (views.view === name && !views.has(name)) views.view = 'layers';
            render();
        },
        setView(name, { chosen: byVisitor = false } = {}) {
            if (!(name in VIEWS)) return;
            if (!views.has(name)) name = 'layers';
            views.view = name;
            if (byVisitor) { views.chosen = true; writeView(win, name); }
            seen();
            render();
        },
        setCovered(covered) {
            views.covered = Boolean(covered);
            seen();
            render();
        },
        noteNews(name, el = null) {
            if (el) waiting.set(name, el);
            if (views.view !== name || views.covered) views.news.add(name);
            else if (el) reveal(name);
            render();
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    };

    // The view on show has been seen: clear its dot, and bring into view what
    // arrived in it meanwhile.
    function seen() {
        if (views.covered) return;
        views.news.delete(views.view);
        reveal(views.view);
    }
    function reveal(name) {
        const el = waiting.get(name);
        waiting.delete(name);
        if (el) showControl(el);
    }

    function render() {
        pane.dataset.view = views.view;
        for (const [name, note] of expected) note.hidden = views.view !== name || views.covered;
        // the first section the view shows has no rule above it
        const shown = VIEWS[views.view].map(n => findSection(pane, n)).filter(sec => sec && !sec.hidden);
        for (const sec of pane.querySelectorAll(':scope > .panel-section')) sec.classList.toggle('view-first', sec === shown[0]);
        for (const fn of listeners) fn(views);
    }

    // Follow the Report sections as they gain and lose content. The first
    // time the app itself puts something there (its params or configured
    // charts, not a chart the agent drew), and the visitor has not picked a
    // view, show it: that content is what the app is for.
    function sync() {
        const was = views.available;
        views.available = hasReport(pane);
        // an expected view's content has arrived: its loading note goes
        for (const [name, note] of [...expected]) {
            if (hasView(pane, name)) { note.remove(); expected.delete(name); }
        }
        if (views.available && !was && !views.chosen && !views.news.has('report')) {
            views.chosen = true;
            views.view = 'report';
        }
        if (views.view !== 'layers' && !views.has(views.view)) views.view = 'layers';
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

// ---- A control the agent just made (SchmidtDSE/glen#570) ------------------
// A layer's slider goes under the layer's row, which in a long layer list can
// be far below what the pane shows, inside a folded group or section, or in a
// tab that is not open. The page shows the visitor where it is; the agent is
// told nothing about the layout (SchmidtDSE/glen#572).

const HIGHLIGHT_MS = 2400;

/**
 * Bring a control the agent just made to the visitor's attention. When its
 * view is on show, open the layer group and section it is in, scroll it into
 * view and highlight it for a moment. Otherwise its tab gets a dot, and the
 * same happens when the visitor opens that tab. The tab is never switched.
 * @param {Element} el
 */
export function revealInPanel(el) {
    if (!el?.isConnected) return;
    const section = el.closest('.panel-section');
    const pane = section?.parentElement;
    const views = pane?._glenViews;
    const view = section && Object.keys(VIEWS).find(v => VIEWS[v].includes(section.dataset.section));
    if (views && view) {
        views.noteNews(view, el);
        return;
    }
    showControl(el);
}

function showControl(el) {
    if (!el?.isConnected) return;
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    const section = el.closest('.panel-section');
    if (section?.parentElement) unfoldSection(section.parentElement, section.dataset.section);
    el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    el.classList.remove('just-added');
    // restart the highlight when the same control is made again
    void el.offsetWidth;
    el.classList.add('just-added');
    clearTimeout(el._glenHighlight);
    el._glenHighlight = setTimeout(() => el.classList.remove('just-added'), HIGHLIGHT_MS);
}

/**
 * The layer panel's groups in the app's `groups` order (SchmidtDSE/glen#606).
 * Groups it names come first, in its order; the rest, and the ungrouped rows
 * (key ''), follow in config order. Draw order on the map is unchanged: it
 * stays the config order.
 * @param {Array<[string, *]>} entries - [group name, rows], in config order
 * @param {string[]} [order] - group names from the app's `groups`
 * @returns {Array<[string, *]>}
 */
export function orderGroups(entries, order) {
    if (!Array.isArray(order) || !order.length) return entries;
    const rank = new Map();
    for (const name of order) {
        if (typeof name === 'string' && name && !rank.has(name)) rank.set(name, rank.size);
    }
    const named = entries.filter(([k]) => rank.has(k)).sort((a, b) => rank.get(a[0]) - rank.get(b[0]));
    return [...named, ...entries.filter(([k]) => !rank.has(k))];
}
