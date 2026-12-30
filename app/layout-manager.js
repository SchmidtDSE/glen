/**
 * layout-manager.js — builds the outer UI chrome.
 *
 * Exports one function, called once from main.js before the chat is built.
 * Returns mount refs that the chat and MapManager consume:
 *
 *   {
 *     chatMount: { container, messages, input, send, mic, header, footer, footerRight },
 *     menuMountId: string   // DOM id where MapManager.generateMenu() should mount
 *   }
 *
 * Since v5 there is one layout (SchmidtDSE/glen#572, docs/design/v5-layout.md):
 * a sidebar beside the map, made of tabs — Layers, Report, Table and Chat — one on
 * show at a time, each with the sidebar's full height. On a phone the sidebar
 * is a bottom sheet with the same tabs (mobile-sheet.js). v4's floating layout,
 * and the splitter between the layer panel and the chat, are gone;
 * `sidebar.enabled` is no longer read.
 *
 * An app with no chat (`"chat": false`) gets no chat markup, no Chat tab and
 * `chatMount: null`. The sidebar's footer then keeps the app's links, unless
 * the app header's nav already shows them.
 */

import { buildAppHeader, resolveHeaderConfig } from './app-header.js';
import { applyTheme } from './theme.js';
import { freshLink, FRESH_LINK_TITLE, guardFreshLink } from './link-state.js';
import { initMobileSheet } from './mobile-sheet.js';
import { sidebarTabs } from './sidebar-tabs.js';
import { micIcon } from './icons.js';
import { attachModelMenu } from './model-menu.js';
import { arrangeFooterControls } from './footer-controls.js';

// State exposed to main.js so it can wire map.resize() into the drag loop.
export const sidebarHooks = {
    /** @type {(() => void) | null} — called on every rAF tick during drag */
    onResizeTick: null,
    /** @type {(() => void) | null} — called once on drag-end / collapse transitionend */
    onResizeEnd: null,
    /** @type {{destroy:()=>void, setDetent:(d:string)=>void} | null} */
    sheet: null,
    /** @type {{active: string, setTab: Function} | null} — the sidebar's tabs */
    tabs: null,
};

export function buildLayout(appConfig, { chat = true } = {}) {
    const title = appConfig.sidebar?.title || 'Data Assistant';

    // Theme first: the header and sidebar are one surface and both read the
    // --chrome-* tokens the theme class selects.
    applyTheme(appConfig);

    // Then app chrome: it sets --app-header-h, which the sidebar's `top`
    // reads. No-ops when no `header` block is configured.
    const { absorbsLinks } = buildAppHeader(appConfig);

    // Remove any hardcoded chat scaffold left over from legacy index.html
    // files, which would otherwise show a second chat.
    document.getElementById('chat-container')?.remove();

    return buildSidebarLayout(appConfig, title, { chat, linksAbsorbed: absorbsLinks });
}

/* ----- The sidebar -------------------------------------------------------- */

function buildSidebarLayout(appConfig, title, { chat, linksAbsorbed }) {
    document.body.classList.add('sidebar-mode');
    document.body.classList.toggle('no-chat', !chat);

    const defaultWidth = Number(appConfig.sidebar?.default_width) || 480;
    document.documentElement.style.setProperty('--sidebar-width', defaultWidth + 'px');

    const sidebar = el('aside', { id: 'sidebar', 'aria-label': title });
    const resizeHandle = el('div', {
        class: 'sidebar-resize-handle', role: 'separator', tabindex: '0',
        'aria-orientation': 'vertical', 'aria-label': 'Sidebar width',
    });

    const header = el('div', { id: 'sidebar-header' });
    const h3 = el('h3');
    // The app's name starts it again from its defaults
    const home = el('a', { class: 'sidebar-title-link', href: freshLink(location.href), title: FRESH_LINK_TITLE });
    home.textContent = title;
    h3.appendChild(guardFreshLink(home));
    const hideBtn = el('button', { id: 'sidebar-hide', title: 'Hide sidebar', 'aria-label': 'Hide sidebar' });
    hideBtn.textContent = '→';
    header.append(h3, hideBtn);

    // The Layers and Report tabs: MapManager.generateMenu() mounts here.
    const layersPane = el('div', { id: 'sidebar-layers-pane', role: 'tabpanel' });
    sidebar.append(resizeHandle, header, layersPane);

    let chatMount = null;
    if (chat) {
        // The Chat tab: messages, input and footer (links and the model menu).
        const messages = el('div', { id: 'chat-messages' });
        const inputContainer = el('div', { id: 'chat-input-container' });
        const input = el('textarea', {
            id: 'chat-input',
            placeholder: 'Ask about the data…',
            rows: '1',
            autocomplete: 'off',
            'aria-label': 'Message to the assistant',
        });
        const mic = el('button', { id: 'chat-mic', title: 'Record voice input', 'aria-label': 'Record voice input' });
        mic.hidden = true;
        mic.innerHTML = micIcon();
        const send = el('button', { id: 'chat-send' });
        send.textContent = 'Send';
        inputContainer.append(input, mic, send);

        const footer = el('div', { id: 'sidebar-footer' });
        const footerRight = el('div', { id: 'chat-footer-right' });
        const modelSelector = el('select', { id: 'model-selector', title: 'Select model' });
        footerRight.append(modelSelector);
        footer.append(footerRight);
        // The harness fills the <select>; the page draws its menu (model-menu.js).
        attachModelMenu(modelSelector);
        attachReasoningMenu(footerRight, modelSelector);
        arrangeFooterControls(footerRight);

        // Until the agent is ready the Chat tab says so, and is busy.
        messages.setAttribute('aria-busy', 'true');
        const starting = el('div', { class: 'chat-starting' });
        starting.textContent = 'Starting the assistant…';
        messages.append(starting);

        sidebar.append(messages, inputContainer, footer);
        chatMount = {
            container: sidebar, messages, input, send, mic, header, footer, footerRight,
            linksAbsorbed,
        };
    } else {
        const links = linksAbsorbed ? [] : resolveHeaderConfig(appConfig).nav;
        if (links.length) {
            const footer = el('div', { id: 'sidebar-footer' });
            for (const link of links) {
                const a = el('a', { class: 'footer-link', href: link.href });
                a.textContent = link.label;
                if (link.external) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
                footer.append(a);
            }
            sidebar.append(footer);
        }
    }
    document.body.appendChild(sidebar);

    // Floating "show" button pinned to the top-right of the map, visible
    // only while the sidebar is hidden. Click restores.
    const showBtn = el('button', { id: 'sidebar-show-btn', title: 'Show sidebar', 'aria-label': 'Show sidebar' });
    showBtn.textContent = '←';
    document.body.appendChild(showBtn);

    initSidebarResize(resizeHandle, defaultWidth);
    initSidebarCollapse(sidebar, hideBtn, showBtn);
    sidebarHooks.tabs = sidebarTabs(sidebar, { chat, labels: appConfig.tabs, open: appConfig.sidebar?.open });
    addSkipLink(chat, chatMount?.input);
    // Takes over only below the narrow breakpoint, and hands back above it.
    sidebarHooks.sheet = initMobileSheet(sidebar);

    return { chatMount, menuMountId: 'sidebar-layers-pane' };
}

/**
 * The chat is ready: its tab stops being busy and the "starting" line goes.
 * @param {{messages: HTMLElement}|null} chatMount
 */
export function chatStarted(chatMount) {
    const messages = chatMount?.messages;
    if (!messages) return;
    messages.querySelector(':scope > .chat-starting')?.remove();
    messages.setAttribute('aria-busy', 'false');
}

/* ----- Sidebar resize: edge drag + localStorage + rAF map reflow -------- */

const SIDEBAR_WIDTH_KEY = 'geo-agent-sidebar-width';

function sidebarWidthBounds() {
    const min = 280;
    const max = Math.max(min, Math.floor(0.6 * window.innerWidth));
    return { min, max };
}

function clampSidebarWidth(w) {
    const { min, max } = sidebarWidthBounds();
    return Math.min(max, Math.max(min, w));
}

function applySidebarWidth(w) {
    document.documentElement.style.setProperty('--sidebar-width', w + 'px');
    const { min, max } = sidebarWidthBounds();
    const handle = document.querySelector('.sidebar-resize-handle');
    for (const [k, v] of Object.entries({ now: w, min, max })) handle?.setAttribute(`aria-value${k}`, String(Math.round(v)));
}

const currentSidebarWidth = () => parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width'),
) || 420;

/** How far one press of an arrow key moves the sidebar's edge, in pixels. */
const KEY_STEP = 32;

function initSidebarResize(handle, defaultWidth) {
    // Boot: localStorage overrides config.default_width if within bounds.
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    const initial = clampSidebarWidth(Number.isFinite(stored) && stored > 0 ? stored : defaultWidth);
    applySidebarWidth(initial);

    // Re-clamp on window resize so sidebar never exceeds 60vw.
    window.addEventListener('resize', () => {
        const cur = parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width'),
        );
        if (Number.isFinite(cur)) {
            applySidebarWidth(clampSidebarWidth(cur));
            sidebarHooks.onResizeEnd?.();
        }
    });

    // Drag behavior.
    let dragging = false;
    let startX = 0;
    let startW = 0;
    let rafPending = false;
    let pendingW = 0;

    const onMove = (e) => {
        if (!dragging) return;
        // Left-edge drag: pulling LEFT (clientX decreases) makes the sidebar wider.
        const dx = startX - e.clientX;
        pendingW = clampSidebarWidth(startW + dx);
        if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(() => {
                rafPending = false;
                applySidebarWidth(pendingW);
                sidebarHooks.onResizeTick?.();
            });
        }
    };

    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.userSelect = '';

        // Persist final width and do one more reflow after layout settles.
        const { min, max } = sidebarWidthBounds();
        const finalW = clampSidebarWidth(pendingW);
        applySidebarWidth(finalW);
        if (finalW >= min && finalW <= max) {
            localStorage.setItem(SIDEBAR_WIDTH_KEY, String(finalW));
        }
        sidebarHooks.onResizeEnd?.();
    };

    handle.addEventListener('mousedown', (e) => {
        // Respect the narrow-viewport CSS that sets pointer-events: none.
        if (getComputedStyle(handle).pointerEvents === 'none') return;
        e.preventDefault();
        dragging = true;
        startX = e.clientX;
        startW = currentSidebarWidth();
        pendingW = startW;
        document.body.style.userSelect = 'none';
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    });

    // The arrow keys move the edge the way they point, as the drag does.
    handle.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: KEY_STEP, ArrowRight: -KEY_STEP }[e.key];
        if (!step) return;
        e.preventDefault();
        const w = clampSidebarWidth(currentSidebarWidth() + step);
        applySidebarWidth(w);
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w));
        sidebarHooks.onResizeEnd?.();
    });
}

/* ----- Skip link --------------------------------------------------------- */

/**
 * The page's first stop for the keyboard, shown only while focused: past the
 * header and the map to the message box, or to the sidebar's tabs in an app
 * with no chat (WCAG 2.4.1, SchmidtDSE/glen#366).
 */
function addSkipLink(chat, input) {
    const skip = el('button', { type: 'button', class: 'skip-link' });
    skip.textContent = chat ? 'Skip to the chat' : 'Skip to the sidebar';
    skip.addEventListener('click', () => {
        document.getElementById('sidebar-show-btn')?.click();
        if (chat) {
            // As if the reader picked the tab, which also raises a phone's sheet.
            document.querySelector('.sidebar-tab[data-tab="chat"]')?.click();
            input.focus();
        } else {
            document.querySelector('.sidebar-tab[aria-selected="true"]')?.focus();
        }
    });
    document.body.prepend(skip);
}

/* ----- Sidebar collapse / show ------------------------------------------ */

function initSidebarCollapse(sidebar, hideBtn, showBtn) {
    const setCollapsed = (collapsed) => {
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        // Off screen, its controls are out of the keyboard's way too.
        sidebar.inert = collapsed;
    };

    // Each button goes away when pressed, so focus moves to the other.
    hideBtn.addEventListener('click', () => { setCollapsed(true); showBtn.focus(); });
    showBtn.addEventListener('click', () => { setCollapsed(false); hideBtn.focus(); });

    // Reflow the map canvas after the slide transition completes in EITHER
    // direction. Using transitionend on the sidebar (not the body) because
    // that's what actually transitions.
    sidebar.addEventListener('transitionend', (e) => {
        if (e.propertyName !== 'transform') return;
        sidebarHooks.onResizeEnd?.();
    });
}

/* ----- Small DOM helper -------------------------------------------------- */

function el(tag, attrs = {}) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v != null) node.setAttribute(k, v);
    }
    return node;
}

/**
 * The reasoning-level selector glen-harness adds to the footer once the chat
 * starts (`#reasoning-effort`, for a model with several levels) gets the
 * same in-page menu as the model selector. A new model can bring other
 * levels, which the harness sets just after the model's change.
 */
export function attachReasoningMenu(footerRight, modelSelector) {
    const win = footerRight.ownerDocument.defaultView;
    let menu = null;
    const attach = () => {
        const select = footerRight.querySelector('select#reasoning-effort');
        if (!select || menu) return;
        menu = attachModelMenu(select, { label: 'Reasoning level', followDisplay: true });
        observer.disconnect();
    };
    const observer = new win.MutationObserver(attach);
    observer.observe(footerRight, { childList: true });
    attach();
    modelSelector?.addEventListener('change', () => win.setTimeout(() => menu?.sync(), 0));
    return { get menu() { return menu; } };
}
