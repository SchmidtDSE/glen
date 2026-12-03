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
