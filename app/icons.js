/**
 * icons.js — the few inline SVGs shared between the header nav, the chat
 * footer links and the voice-input button.
 *
 * They live here rather than inline at each use so the two places cannot
 * drift apart, and so size is a parameter: the footer wants 15–16px, the nav
 * a little smaller beside its label.
 *
 * All are `aria-hidden` and `fill="currentColor"` / `stroke="currentColor"`:
 * each sits next to its own text label, so announcing it again would just be
 * noise, and it should follow whatever colour the link is. The mic and stop
 * icons have no text beside them: their button carries an `aria-label`.
 */

/** GitHub mark. */
export function githubIcon(size = 14) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false">${GITHUB_PATH}</svg>`;
}

/** Leaf, for the carbon dashboard. */
export function leafIcon(size = 14) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${LEAF_PATHS}</svg>`;
}

/** Info, for the About / docs link. */
export function infoIcon(size = 14) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${INFO_PATHS}</svg>`;
}

/** Database, for the data sources page. */
export function databaseIcon(size = 14) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${DATABASE_PATHS}</svg>`;
}

/** Envelope, for Contact us. */
export function mailIcon(size = 14) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${MAIL_PATHS}</svg>`;
}

/** Microphone, for the voice-input button. */
export function micIcon(size = 15) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${MIC_PATHS}</svg>`;
}

/** Broom, solid, for New chat. */
export function broomIcon(size = 14) {
    return solid(size, BROOM_PATHS);
}

/** Gear, solid, for the API settings. */
export function gearIcon(size = 14) {
    return solid(size, GEAR_PATHS);
}

/** Lightning bolt, for auto-approve: the stylesheet fills it when on and outlines it when off. */
export function boltIcon(size = 16) {
    return solid(size, BOLT_PATHS);
}

/** Brain, solid, for the reasoning controls. */
export function brainIcon(size = 14) {
    return solid(size, BRAIN_PATHS);
}

/** Floppy disk, solid, for Export. */
export function saveIcon(size = 14) {
    return solid(size, SAVE_PATHS);
}

const solid = (size, paths) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false">${paths}</svg>`;

/** Square, for the voice-input button while it is recording. */
export function stopIcon(size = 15) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${STOP_PATHS}</svg>`;
}

const GITHUB_PATH = `<path fill-rule="evenodd" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>`;

const LEAF_PATHS = `<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19.2 2.96a1 1 0 0 1 1.8.66c.4 5.85-1.18 12.96-9 16.4"/><path d="M2 21c0-3 1.85-5.36 5.08-6"/>`;

const INFO_PATHS = `<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>`;

const DATABASE_PATHS = `<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>`;

const MAIL_PATHS = `<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>`;

const MIC_PATHS = `<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>`;

const BROOM_PATHS = `<g transform="rotate(45 12 12)"><rect x="10.7" y="-1.5" width="2.6" height="12" rx="1.3"/><rect x="7.5" y="11.2" width="9" height="2.6" rx="1"/><path d="M7.6 15h8.8l2.1 8h-3.4l-.6-4-.5 4h-4l-.5-4-.6 4H5.5z"/></g>`;

const GEAR_PATHS = `<circle cx="12" cy="12" r="5.6" fill="none" stroke="currentColor" stroke-width="4"/><path fill="none" stroke="currentColor" stroke-width="4" d="M18.0 12.0L22.4 12.0M16.2 16.2L19.4 19.4M12.0 18.0L12.0 22.4M7.8 16.2L4.6 19.4M6.0 12.0L1.6 12.0M7.8 7.8L4.6 4.6M12.0 6.0L12.0 1.6M16.2 7.8L19.4 4.6"/>`;

const BOLT_PATHS = `<path stroke="currentColor" stroke-width="0.6" stroke-linejoin="round" d="M9 1.5h7.5L13 8.5h5L8.5 22.5l2.3-9.7H6z"/>`;

const BRAIN_PATHS = `<g stroke-width="1.6"><path d="M11.2 4.3v15.4a3.4 3.4 0 0 1-6.3 1.2 3.6 3.6 0 0 1-2.6-5 3.9 3.9 0 0 1 0-6.6 3.6 3.6 0 0 1 2.5-4.7 3.4 3.4 0 0 1 6.4-.3z"/><path d="M12.8 4.3v15.4a3.4 3.4 0 0 0 6.3 1.2 3.6 3.6 0 0 0 2.6-5 3.9 3.9 0 0 0 0-6.6 3.6 3.6 0 0 0-2.5-4.7 3.4 3.4 0 0 0-6.4-.3z"/></g>`;

const SAVE_PATHS = `<path fill-rule="evenodd" d="M4.5 2.5h12.3l4.7 4.7v12.3a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM7 5v4.5h8.5V5zM12 12.5a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z"/>`;

const STOP_PATHS = `<rect x="5" y="5" width="14" height="14" rx="2"/>`;
