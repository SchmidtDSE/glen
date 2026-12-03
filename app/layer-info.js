/**
 * layer-info.js — what a layer is, under its row in the layer panel
 * (SchmidtDSE/glen#563).
 *
 * An ⓘ after a layer's name opens a short panel: the first sentence of its
 * collection's description, who made it and its license, its citation, its
 * columns, and a link to the collection in a catalog browser. Everything
 * comes from the STAC record the app already loaded, and the panel is built
 * the first time it is opened, the column list the first time that is
 * opened, so a long layer list stays light. Some layers have about 100
 * columns; those get a filter box.
 *
 * Collection descriptions are often written for the model as much as for
 * people (SchmidtDSE/geo-workflows#1117), so only the first sentence shows;
 * the catalog link has the rest.
 */

import { datasetCitation } from './dataset-citations.js';

/** The hosted Portolan browser, a fork of STAC Browser. */
export const DEFAULT_CATALOG_BROWSER = 'https://browser.portolan-sdi.org/';

/** Columns above this many get a filter box. */
export const FILTER_FROM = 15;

/**
 * The catalog browser's page for a collection, or null.
 *
 * STAC Browser opens any STAC document at `#/external/<host>/<path>`.
 *
 * @param {string|null} collectionUrl - the collection's JSON
 * @param {string|false|null} [browser] - the browser's address; false for none
 * @returns {string|null}
 */
export function catalogBrowserUrl(collectionUrl, browser = DEFAULT_CATALOG_BROWSER) {
    if (browser === false || !collectionUrl) return null;
    const base = typeof browser === 'string' && /^https?:\/\//.test(browser) ? browser : DEFAULT_CATALOG_BROWSER;
    const m = /^https?:\/\/(.+)$/.exec(String(collectionUrl));
    if (!m) return null;
    return `${base.replace(/\/?#.*$/, '').replace(/\/?$/, '/')}#/external/${m[1]}`;
}

/**
 * The first sentence of a description: up to the first full stop followed by
 * a space and a capital or digit, or the whole text when it has none, capped in length.
 * A full stop after a capital is an abbreviation ("the U.S. Fish and Wildlife
 * Service"), not a sentence's end.
 * @param {string} text
 * @param {number} [cap]
 * @returns {string}
 */
export function firstSentence(text, cap = 280) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const m = /^(.+?[a-z0-9)\]"”%][.!?])\s+(?=[A-Z0-9(“"])/.exec(t);
    const s = m ? m[1] : t;
    return s.length > cap ? `${s.slice(0, cap - 1).trimEnd()}…` : s;
}

/**
 * What the panel shows for a layer, from its catalog dataset.
 *
 * @param {object} ds - a catalog dataset: `description`, `columns`, `url`,
 *   `_rawStac`
 * @param {object} [opts]
 * @param {string|false} [opts.browser] - the catalog browser (see catalogBrowserUrl)
 * @returns {{summary: string, citation: ReturnType<typeof datasetCitation>,
 *            columns: {name: string, type?: string, description?: string}[],
 *            browserUrl: string|null}|null}
 */
export function layerDetails(ds, { browser } = {}) {
    if (!ds) return null;
    return {
        summary: firstSentence(ds.description || ds._rawStac?.description),
        citation: datasetCitation(ds._rawStac || {}, ds.url || null),
        columns: (Array.isArray(ds.columns) ? ds.columns : []).filter(c => c?.name),
        browserUrl: catalogBrowserUrl(ds.url, browser),
    };
}

/** Only http(s) links reach an href; catalog text is untrusted. */
const safeHref = (href) => (typeof href === 'string' && /^https?:\/\//i.test(href) ? href : null);

function el(doc, tag, className, text) {
    const e = doc.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
}

function link(doc, href, text) {
    const url = safeHref(href);
    if (!url) return null;
    const a = el(doc, 'a', null, text);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
}

/**
 * The panel's content.
 * @param {Document} doc
 * @param {NonNullable<ReturnType<typeof layerDetails>>} info
 * @returns {DocumentFragment}
 */
export function buildLayerInfo(doc, info) {
    const frag = doc.createDocumentFragment();
    const d = info.citation || {};

    if (info.summary) frag.appendChild(el(doc, 'p', 'li-summary', info.summary));

    const meta = el(doc, 'p', 'li-meta');
    const parts = [];
    if (d.producers?.length) parts.push(doc.createTextNode(d.producers.join(', ')));
    if (d.license) parts.push(link(doc, d.licenseUrl, `License: ${d.license}`) || doc.createTextNode(`License: ${d.license}`));
    parts.forEach((p, i) => { if (i) meta.append(' · '); meta.append(p); });
    if (parts.length) frag.appendChild(meta);

    if (d.citation || d.doiUrl) {
        const cite = el(doc, 'p', 'li-cite', d.citation || 'Cite as ');
        const doi = d.doiUrl && !(d.citation || '').includes(d.doiUrl.replace(/^https?:\/\/(dx\.)?doi\.org\//, ''));
        if (doi) { if (d.citation) cite.append(' '); cite.append(link(doc, d.doiUrl, d.doiUrl) || d.doiUrl); }
        frag.appendChild(cite);
    }

    if (info.columns.length) frag.appendChild(columnsBlock(doc, info.columns));

    const links = el(doc, 'p', 'li-links');
    const items = [
        link(doc, info.browserUrl, 'Open in catalog'),
        link(doc, d.aboutUrl, 'Publisher page'),
    ].filter(Boolean);
    items.forEach((a, i) => { if (i) links.append(' · '); links.append(a); });
    if (items.length) frag.appendChild(links);
    return frag;
}

/** The columns, folded until opened and built on first open. */
function columnsBlock(doc, columns) {
    const details = el(doc, 'details', 'li-columns');
    details.appendChild(el(doc, 'summary', null, `Columns (${columns.length})`));
    details.addEventListener('toggle', () => {
        if (!details.open || details.querySelector('ul')) return;
        const list = el(doc, 'ul', 'li-column-list');
        const rows = columns.map(c => {
            const li = el(doc, 'li', 'li-column');
            const head = el(doc, 'div', 'li-column-head');
            head.append(el(doc, 'code', null, c.name));
            if (c.type) head.append(el(doc, 'span', 'li-type', String(c.type)));
            li.append(head);
            if (c.description) {
                const desc = el(doc, 'div', 'li-desc', String(c.description));
                li.append(desc);
                // one line until tapped, then the whole description
                li.tabIndex = 0;
                li.setAttribute('aria-expanded', 'false');
                const toggle = () => li.setAttribute('aria-expanded', String(li.getAttribute('aria-expanded') !== 'true'));
                li.addEventListener('click', toggle);
                li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
            }
            list.appendChild(li);
            return { li, text: `${c.name} ${c.description || ''}`.toLowerCase() };
        });
        if (columns.length > FILTER_FROM) {
            const filter = el(doc, 'input', 'li-filter');
            filter.type = 'search';
            filter.placeholder = 'Filter columns';
            filter.setAttribute('aria-label', 'Filter columns');
            filter.addEventListener('input', () => {
                const q = filter.value.trim().toLowerCase();
                for (const r of rows) r.li.hidden = Boolean(q) && !r.text.includes(q);
            });
            details.appendChild(filter);
        }
        details.appendChild(list);
    });
    return details;
}
