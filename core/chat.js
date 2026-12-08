/**
 * What glen core loads from glen-harness, with and without chat
 * (SchmidtDSE/glen#572).
 *
 * Every page loads the harness's tool registry, which has no imports of its
 * own: plugins register their tools in it, and ctx.query runs SQL through it.
 * Only a page with chat loads the agent loop, the model list and the chat
 * (src/core.js, ui/chat-ui.js, ui/deps.js), and the chat's stylesheets and
 * libraries after them. An app turns chat off with `"chat": false` in its
 * layers-input.json; it is on otherwise, as it always was.
 */

import { harnessUrl } from './harness.js';

/** The tool registry, the one harness module a page with no chat loads. */
export const REGISTRY_MODULE = 'src/tool-registry.js';

/** The agent loop and model list, the chat, and the chat's page dependencies. */
export const CHAT_MODULES = ['src/core.js', 'ui/chat-ui.js', 'ui/deps.js'];

/** Import one harness module by its path in the harness. */
const importHarness = (path) => import(harnessUrl(path));

/** Whether the app has a chat: unless its config says `"chat": false`. */
export function chatEnabled(config = {}) {
    return config?.chat !== false;
}

/** The harness modules a page with this config loads, by path. */
export function harnessModules(config = {}) {
    return chatEnabled(config) ? [REGISTRY_MODULE, ...CHAT_MODULES] : [REGISTRY_MODULE];
}

/**
 * Load what the page needs from the harness.
 *
 * @param {Object} config - the app's config
 * @param {(path: string) => Promise<Object>} [load] - imports one harness
 *   module by path; tests pass their own
 * @returns {Promise<{ToolRegistry: Function, chat: Object|null}>} the
 *   registry, and with chat the exports of the three chat modules together
 */
export async function loadHarness(config = {}, load = importHarness) {
    const [registry, ...chat] = await Promise.all(harnessModules(config).map(load));
    return {
        ToolRegistry: registry.ToolRegistry,
        chat: chat.length ? Object.assign({}, ...chat) : null,
    };
}

/**
 * The harness's export builder (ui/export-report.js), for an app with no
 * chat that exports its report.
 *
 * @param {(path: string) => Promise<Object>} [load]
 * @returns {Promise<{buildExport: Function, downloadHtml: Function}>}
 */
export function loadExportBuilder(load = importHarness) {
    return load('ui/export-report.js');
}

/**
 * The harness's list of the chat's page libraries (ui/deps.js), alone: an
 * app's markdown pages render with its marked, chat or no chat.
 *
 * @param {(path: string) => Promise<Object>} [load]
 * @returns {Promise<{CHAT_SCRIPTS: Array<Object>}>}
 */
export function loadChatDepsList(load = importHarness) {
    return load('ui/deps.js');
}
