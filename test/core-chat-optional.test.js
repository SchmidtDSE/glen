// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { chatEnabled, harnessModules, loadHarness, REGISTRY_MODULE, CHAT_MODULES } from '../core/chat.js';
import { buildLayout } from '../app/layout-manager.js';
import { initMobileSheet } from '../app/mobile-sheet.js';

/** A window whose sheet media query matches or not. */
function fakeWindow(matches) {
    const computed = window.getComputedStyle.bind(window);
    return {
        matchMedia: () => ({ matches, addEventListener() {}, removeEventListener() {} }),
        addEventListener() {},
        innerHeight: 800,
        getComputedStyle: computed,
        CustomEvent: window.CustomEvent,
    };
}

beforeEach(() => {
    document.body.innerHTML = '<div id="map"></div><div id="menu"></div>';
    document.body.className = '';
    localStorage.clear();
    window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});

describe('what a page loads from glen-harness (SchmidtDSE/glen#572)', () => {
    it('has a chat unless the config says "chat": false', () => {
        expect(chatEnabled({})).toBe(true);
        expect(chatEnabled({ chat: true })).toBe(true);
        expect(chatEnabled({ chat: false })).toBe(false);
        expect(chatEnabled(undefined)).toBe(true);
    });

    it('loads only the tool registry with no chat, and the agent and chat with one', () => {
        expect(harnessModules({ chat: false })).toEqual([REGISTRY_MODULE]);
        expect(harnessModules({})).toEqual([REGISTRY_MODULE, ...CHAT_MODULES]);
        for (const m of ['src/core.js', 'src/agent.js', 'src/llm-models.js', 'ui/chat-ui.js', 'ui/deps.js']) {
            expect(harnessModules({ chat: false })).not.toContain(m);
        }
    });

    it('imports no agent or chat module for a page with no chat', async () => {
        const loaded = [];
        class ToolRegistry {}
        const load = async (path) => { loaded.push(path); return path === REGISTRY_MODULE ? { ToolRegistry } : { [path]: true }; };
        const none = await loadHarness({ chat: false }, load);
        expect(loaded).toEqual(['src/tool-registry.js']);
        expect(none).toEqual({ ToolRegistry, chat: null });

        loaded.length = 0;
        const withChat = await loadHarness({}, load);
        expect(loaded).toEqual(['src/tool-registry.js', 'src/core.js', 'ui/chat-ui.js', 'ui/deps.js']);
        expect(withChat.ToolRegistry).toBe(ToolRegistry);
        expect(withChat.chat).toEqual({ 'src/core.js': true, 'ui/chat-ui.js': true, 'ui/deps.js': true });
    });
});

describe('the layout with no chat', () => {
    it('builds no chat in the floating layout, and mounts the layers on #menu', () => {
        const refs = buildLayout({ header: { enabled: false } }, { chat: false });
        expect(refs).toEqual({ chatMount: null, menuMountId: 'menu' });
        expect(document.getElementById('chat-container')).toBeNull();
        expect(document.getElementById('chat-input')).toBeNull();
    });

    it('gives the sidebar to the layer panel, with the app\'s links in its footer', () => {
        const refs = buildLayout({
            header: { enabled: false },
            sidebar: { enabled: true, title: 'Explorer' },
            links: { docs: 'https://example.org/about', contact: false },
        }, { chat: false });
        expect(refs).toEqual({ chatMount: null, menuMountId: 'sidebar-layers-pane' });
        expect(document.body.classList.contains('no-chat')).toBe(true);
        for (const id of ['chat-messages', 'chat-input', 'chat-section-header', 'model-selector']) {
            expect(document.getElementById(id)).toBeNull();
        }
        expect(document.querySelector('.sidebar-splitter')).toBeNull();
        expect(document.getElementById('sidebar-layers-pane')).not.toBeNull();
        const links = [...document.querySelectorAll('#sidebar-footer a')].map(a => [a.textContent, a.getAttribute('href')]);
        expect(links).toEqual([['About', 'https://example.org/about'], ['Data', '#data']]);
    });

    it('leaves the links to the header nav when it shows them', () => {
        buildLayout({ sidebar: { enabled: true }, links: { docs: 'https://example.org/about' } }, { chat: false });
        expect(document.getElementById('app-header-nav')).not.toBeNull();
        expect(document.getElementById('sidebar-footer')).toBeNull();
    });

    it('still builds the chat by default', () => {
        const refs = buildLayout({ header: { enabled: false }, sidebar: { enabled: true } });
        expect(refs.chatMount.input.id).toBe('chat-input');
        expect(document.body.classList.contains('no-chat')).toBe(false);
    });

    it('offers no Chat tab on a phone', () => {
        const aside = document.createElement('aside');
        document.body.appendChild(aside);
        initMobileSheet(aside, { win: fakeWindow(true), chat: false });
        expect([...document.querySelectorAll('.sheet-tab')].map(b => b.dataset.tab)).toEqual(['map', 'analysis']);
    });
});
