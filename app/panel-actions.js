/**
 * panel-actions.js — the row of panel-level buttons in the Basemap section.
 *
 * Shared by three features that each may or may not be present: the map-wide
 * actions built with the menu (globe, send-to-back), the optional upload
 * button, and the export button, which only appears once there is a
 * conversation to export. None of them can own the row, so whichever mounts
 * first creates it.
 *
 * It lives in its own module rather than in one of those three so importing
 * it does not drag in an unrelated feature — upload in particular is loaded
 * lazily and should stay that way.
 */

import { findSection, SECTION } from './panel-sections.js';

export const PANEL_ACTIONS_ID = 'panel-actions';

/**
 * Get the actions row, creating it on first use: at the end of the panel's
 * Map section (under the basemap buttons), or directly before `controls`
 * when the panel has no Basemap section.
 *
 * Above the layer list, not below it: under the basemap buttons the row stays
 * in view, where below a long layer list it scrolled out of sight and people
 * could not find export.
 *
 * @param {HTMLElement} controls — #layer-controls-container, the layer list
 * @returns {HTMLElement}
 */
export function ensurePanelActions(controls) {
    const doc = controls.ownerDocument || document;
    const existing = doc.getElementById(PANEL_ACTIONS_ID);
    if (existing) return existing;

    const row = doc.createElement('div');
    row.id = PANEL_ACTIONS_ID;
    row.className = 'panel-actions';
    const pane = controls.closest('.panel-section')?.parentElement;
    const mapBody = findSection(pane, SECTION.MAP)?.querySelector(':scope > .panel-section-body');
    if (mapBody) mapBody.appendChild(row);
    else controls.before(row);
    return row;
}
