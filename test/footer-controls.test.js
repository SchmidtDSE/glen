// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { arrangeFooterControls, giveExportIcon } from '../app/footer-controls.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
let footer;

beforeEach(() => {
    document.body.innerHTML = '<div id="f"><span class="model-menu"><select id="model-selector"></select></span></div>';
    footer = document.getElementById('f');
});

// What glen-harness v0.16.1 does: each control goes first in the footer.
function add(id, text, title, tag = 'button') {
    const el = document.createElement(tag);
    el.id = id;
    el.textContent = text;
    el.title = title;
    footer.prepend(el);
    return el;
}
const ids = () => [...footer.children].map((n) => n.id || n.querySelector('select').id);

describe('the chat footer\'s buttons', () => {
    it('stay in one order whatever order the harness adds them in, the menus side by side', async () => {
        arrangeFooterControls(footer);
        add('reasoning-effort', '', 'Reasoning level', 'select');
        add('auto-approve-btn', '⚡', 'Auto-approve');
        await tick();
        expect(ids()).toEqual(['auto-approve-btn', 'reasoning-effort', 'model-selector']);
        add('new-chat-btn', 'New chat', 'Clear this conversation and start another');
        add('settings-btn', '⚙', 'API settings');
        await tick();
        expect(ids()).toEqual(['new-chat-btn', 'settings-btn', 'auto-approve-btn', 'reasoning-effort', 'model-selector']);
    });

    it('get an icon and keep a name, their state and their click', async () => {
        const btn = add('new-chat-btn', 'New chat', 'Clear this conversation and start another');
        btn.hidden = true;
        let clicks = 0;
        btn.addEventListener('click', () => { clicks += 1; });
        const gear = add('settings-btn', '⚙', 'API settings');
        arrangeFooterControls(footer);
        expect(btn.querySelector('svg')).not.toBeNull();
        expect(btn.textContent).toBe('');
        expect(btn.getAttribute('aria-label')).toBe('New chat');
        expect(btn.title).toBe('Clear this conversation and start another');
        expect(gear.getAttribute('aria-label')).toBe('API settings');
        expect(btn.hidden).toBe(true);
        btn.click();
        expect(clicks).toBe(1);
    });
    it('draws Export\'s emoji as an icon beside its label', () => {
        const row = document.createElement('div');
        row.innerHTML = '<button id="export-btn">\u{1F4BE} Export session</button>';
        giveExportIcon(row);
        giveExportIcon(row);
        expect(row.querySelectorAll('svg').length).toBe(1);
        expect(row.textContent).toBe('Export session');
        giveExportIcon(null);
    });
});
