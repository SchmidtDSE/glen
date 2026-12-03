/**
 * settings-section.js — The Settings section at the top of the layer panel,
 * where every control that changes what the map or a chart shows goes
 * (SchmidtDSE/glen#426): an app's params, layer filter sliders, the raster
 * time-series player and the trajectory playback controls. Only the legend
 * and the map's own buttons stay on the map.
 *
 * The section is made on first use, first in the layer panel
 * (`#sidebar-layers-pane` in the sidebar layout, `#menu` in the floating
 * one), and hides itself when nothing in it is showing. A page with no layer
 * panel (a test, an embed) falls back to the map's overlay rail.
 */

import { mountOverlay } from './overlay-rail.js';
import { panelSection, findSection, SECTION } from './panel-sections.js';

const PANE_IDS = ['sidebar-layers-pane', 'menu'];

/** Order within the section: params first, then the map's own controls. */
export const SETTING = {
    PARAMS: 0,
    FILTER: 20,
    PLAYER: 25,
    ANIMATION: 30,
};

/** The layer panel the section goes in, or null when the page has none. */
export function settingsPane(doc = globalThis.document) {
    if (!doc?.getElementById) return null;
    for (const id of PANE_IDS) {
        const el = doc.getElementById(id);
        if (el) return el;
    }
    return null;
}

/**
 * The Settings section's list, made on first use. The section itself is one
 * of the panel's sections (panel-sections.js), first in the panel.
 * @param {Document} [doc]
 * @param {Element} [pane] - defaults to the layer panel
 * @returns {Element|null} the list, or null without a layer panel
 */
export function settingsList(doc = globalThis.document, pane = settingsPane(doc)) {
    if (!pane) return null;
    const fresh = !findSection(pane, SECTION.SETTINGS);
    const { section, body } = panelSection(pane, SECTION.SETTINGS, {
        title: 'Settings',
        className: 'param-controls',
        bodyClass: 'param-controls-list',
    });
    if (fresh) section.hidden = true;
    return body;
}

/**
 * Put a control in the Settings section at `order`, or in the overlay rail
 * when the page has no layer panel.
 * @param {HTMLElement} el
 * @param {number} order - a SETTING value
 * @param {Object} [opts]
 * @param {Document} [opts.doc]
 * @param {number} [opts.railSlot] - the overlay-rail slot for the fallback
 */
export function mountSetting(el, order, { doc = el.ownerDocument || globalThis.document, railSlot = order } = {}) {
    // A layer's own control goes under that layer's row when it has one
    // (SchmidtDSE/glen#562); the map manager says where that is.
    const slot = el.dataset?.layerId && layerSlot?.(el.dataset.layerId);
    if (slot) {
        el.style.order = String(order);
        el.classList.add('setting');
        slot.appendChild(el);
        refreshSettings(doc);
        return slot;
    }
    const list = settingsList(doc);
    if (!list) return mountOverlay(el, railSlot, doc);
    el.style.order = String(order);
    el.classList.add('setting');
    list.appendChild(el);
    refreshSettings(doc);
    return list;
}

let layerSlot = null;

/**
 * Register where a layer's own controls go: a function from a layer id to
 * the slot under its row, or null when it has none. Set by the map manager.
 * @param {((layerId: string) => Element|null)|null} fn
 */
export function setLayerSlotResolver(fn) {
    layerSlot = fn;
}

/** Hide the section when nothing in it is showing; call after a control is shown, hidden or removed. */
export function refreshSettings(doc = globalThis.document, section = settingsPane(doc)?.querySelector(':scope > .param-controls')) {
    if (!section) return;
    const list = section.querySelector('.param-controls-list');
    section.hidden = ![...list.children].some(showing);
}

function showing(el) {
    if (el.hidden || el.style.display === 'none') return false;
    // a group (the params' rows) shows when any row in it does
    if (el.classList.contains('param-rows')) return [...el.children].some(showing);
    return true;
}
