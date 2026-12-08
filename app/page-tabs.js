/**
 * page-tabs.js — the app's own pages as sidebar tabs (SchmidtDSE/glen#572).
 *
 * An app lists its pages (about, methods, data) in `pages`, and each becomes
 * a tab after the others. A page is markdown or HTML, written inline or in a
 * file beside the page, and is loaded the first time its tab opens. The
 * content is the app author's own, like a text card's HTML, so it is not
 * sanitized. A page with `"sources": true` ends with the data sources list
 * (data-page.js), and then takes over the `#data` link from the dialog.
 *
 * A link to `#<id>` opens the page's tab, so one page can link to another.
 *
 *   "pages": [
 *     { "label": "About", "file": "about.md" },
 *     { "id": "methods", "label": "How the scores work", "markdown": "…" },
 *     { "label": "Data", "sources": true }
 *   ]
 */

import { DATA_PAGE_HASH } from './data-page.js';
import { TAB_EVENT } from './sidebar-tabs.js';

/** A page's tab name is its id after this prefix, so it never meets a view's. */
export const PAGE_PREFIX = 'page-';

const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The app's pages, each with its tab name. An entry with no label is
 * dropped, and so is one whose id another page already has.
 *
 * @param {Array<object>} [pages] - the app's `pages`
 * @returns {Array<{id: string, tab: string, label: string, file: string|null,
 *   markdown: string|null, html: string|null, sources: boolean}>}
 */
export function resolvePages(pages) {
    if (!Array.isArray(pages)) return [];
    const seen = new Set();
    const out = [];
    for (const p of pages) {
        const label = typeof p?.label === 'string' ? p.label.trim() : '';
        if (!label) continue;
        const id = slug(typeof p.id === 'string' && p.id.trim() ? p.id : label);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
            id,
            tab: PAGE_PREFIX + id,
            label,
            file: typeof p.file === 'string' && p.file ? p.file : null,
            markdown: typeof p.markdown === 'string' ? p.markdown : null,
            html: typeof p.html === 'string' ? p.html : null,
            sources: p.sources === true,
        });
    }
    return out;
}

/** Whether a file is markdown, by its extension. */
export function isMarkdownFile(file) {
    return /\.(md|markdown)$/i.test(String(file).split(/[?#]/)[0]);
}

/**
 * A page's body as HTML.
 *
 * @param {object} page - from resolvePages
 * @param {object} deps
 * @param {(file: string) => Promise<string>} deps.loadText - reads a file beside the page
 * @param {() => Promise<(md: string) => string>} deps.markdown - the markdown renderer, loaded on first use
 * @param {() => string} [deps.sources] - the data sources list as HTML
 * @returns {Promise<string>}
 */
export async function pageHtml(page, { loadText, markdown, sources = () => '' }) {
    let html = '';
    if (page.html != null) html = page.html;
    else if (page.markdown != null) html = (await markdown())(page.markdown);
    else if (page.file) {
        const text = await loadText(page.file);
        html = isMarkdownFile(page.file) ? (await markdown())(text) : text;
    }
    if (page.sources) html += `<div class="page-sources">${sources()}</div>`;
    return html;
}

/**
 * The tab a URL fragment opens: `#<id>` for a page, and `#data` for the page
 * with the sources list, when there is one. Null for any other fragment.
 *
 * @param {string} hash - `location.hash`
 * @param {ReturnType<typeof resolvePages>} pages
 * @returns {string|null}
 */
export function tabForHash(hash, pages) {
    const id = decodeURIComponent(String(hash || '').replace(/^#/, ''));
    if (!id) return null;
    const page = pages.find(p => p.id === id)
        || (`#${id}` === DATA_PAGE_HASH ? pages.find(p => p.sources) : null);
    return page ? page.tab : null;
}

/**
 * Add an empty pane for each page to the sidebar, hidden until its tab opens.
 *
 * @param {HTMLElement} sidebar
 * @param {ReturnType<typeof resolvePages>} pages
 * @param {HTMLElement} [after] - the pane to put them after
 * @returns {Object<string, HTMLElement>} the panes, by tab name
 */
export function addPagePanes(sidebar, pages, after = null) {
    const doc = sidebar.ownerDocument;
    const panes = {};
    let prev = after;
    for (const page of pages) {
        const pane = doc.createElement('div');
        pane.id = `sidebar-${page.tab}`;
        pane.className = 'sidebar-page';
        pane.setAttribute('role', 'tabpanel');
        pane.setAttribute('aria-label', page.label);
        pane.hidden = true;
        if (prev) prev.after(pane); else sidebar.appendChild(pane);
        prev = pane;
        panes[page.tab] = pane;
    }
    return panes;
}

/**
 * Fill each page's pane the first time its tab opens, and open a page's tab
 * when the URL fragment names it.
 *
 * @param {ReturnType<typeof resolvePages>} pages
 * @param {object} opts
 * @param {{active: string, setTab: Function}} opts.tabs - the sidebar's tabs
 * @param {Parameters<typeof pageHtml>[1]} opts.deps
 * @param {Document} [opts.doc]
 * @param {Window} [opts.win]
 * @returns {{fill: (tab: string) => Promise<void>, stop: () => void}}
 */
export function mountPages(pages, { tabs, deps, doc = document, win = window }) {
    const filled = new Map();
    const fill = (tab) => {
        const page = pages.find(p => p.tab === tab);
        const pane = doc.getElementById(`sidebar-${tab}`);
        if (!page || !pane) return Promise.resolve();
        if (!filled.has(tab)) {
            pane.setAttribute('aria-busy', 'true');
            filled.set(tab, pageHtml(page, deps).then(
                html => { // the data page's styles, so the sources list looks the same in both
                pane.innerHTML = `<article class="page-body data-page-body">${html}</article>`; },
                err => {
                    filled.delete(tab);  // the next open tries again
                    pane.innerHTML = '';
                    const p = doc.createElement('p');
                    p.className = 'page-error';
                    p.textContent = `This page could not be loaded (${err.message}).`;
                    pane.appendChild(p);
                },
            ).finally(() => pane.removeAttribute('aria-busy')));
        }
        return filled.get(tab);
    };

    const onTab = e => { fill(e.detail?.tab); };
    doc.addEventListener(TAB_EVENT, onTab);
    if (tabs.active) fill(tabs.active);

    const follow = () => {
        const tab = tabForHash(win.location.hash, pages);
        if (!tab) return;
        tabs.setTab(tab, { chosen: true });
        // the fragment has done its work; clear it so the link can be followed again
        win.history.replaceState(null, '', win.location.pathname + win.location.search);
    };
    win.addEventListener('hashchange', follow);
    follow();

    return {
        fill,
        stop() {
            doc.removeEventListener(TAB_EVENT, onTab);
            win.removeEventListener('hashchange', follow);
        },
    };
}
