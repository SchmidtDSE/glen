// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { attachModelMenu } from '../app/model-menu.js';

const tick = () => new Promise(r => setTimeout(r, 0));
const MODELS = ['deepseek-v4-flash', 'glm-5', 'kimi', 'qwen3', 'qwen3-small',
    'minimax-m2', 'gemma', 'qwen4-35b-a3b', 'mimo-v2.6-flash', 'deepseek-or'];

// What glen-harness's populateModelSelector does to the <select>.
function populate(select, ids, selected = ids[0]) {
    select.innerHTML = '';
    for (const id of ids) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = `${id} (NRP)`;
        select.appendChild(opt);
    }
    if (ids.length) select.value = selected;
}

let select, footer;
beforeEach(() => {
    document.body.innerHTML = '<div id="chat-footer-right"></div>';
    footer = document.getElementById('chat-footer-right');
    select = document.createElement('select');
    select.id = 'model-selector';
    footer.append(select);
});

describe('the model menu in front of the harness\'s <select>', () => {
    it('hides the select and stays hidden until the harness fills it', async () => {
        const menu = attachModelMenu(select);
        expect(select.hidden).toBe(true);
        expect(select.style.display).toBe('none');
        expect(menu.button.closest('.model-menu').hidden).toBe(true);
        // The harness still finds the select where it looks for it.
        expect(footer.querySelector('#model-selector')).toBe(select);
        populate(select, MODELS, 'kimi');
        await tick();
        expect(menu.button.closest('.model-menu').hidden).toBe(false);
        expect(menu.button.textContent).toBe('kimi (NRP)');
    });

    it('lists every model when opened, the current one selected', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS, 'gemma');
        await tick();
        menu.button.click();
        expect(menu.list.hidden).toBe(false);
        expect(menu.button.getAttribute('aria-expanded')).toBe('true');
        const opts = [...menu.list.querySelectorAll('[role="option"]')];
        expect(opts.map(li => li.dataset.value)).toEqual(MODELS);
        expect(opts.filter(li => li.getAttribute('aria-selected') === 'true').map(li => li.dataset.value)).toEqual(['gemma']);
    });

    it('sets the select and fires change when a model is chosen', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS);
        await tick();
        const seen = [];
        select.addEventListener('change', () => seen.push(select.value));
        menu.button.click();
        menu.list.querySelector('[data-value="mimo-v2.6-flash"]').click();
        expect(seen).toEqual(['mimo-v2.6-flash']);
        expect(menu.list.hidden).toBe(true);
        expect(menu.button.textContent).toBe('mimo-v2.6-flash (NRP)');
    });

    it('fires no change for the model already chosen', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS);
        await tick();
        let changes = 0;
        select.addEventListener('change', () => changes++);
        menu.button.click();
        menu.list.querySelector('[data-value="deepseek-v4-flash"]').click();
        expect(changes).toBe(0);
    });

    it('works from the keyboard', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS);
        await tick();
        const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        key(menu.button, 'ArrowDown');
        expect(menu.list.hidden).toBe(false);
        expect(document.activeElement).toBe(menu.list);
        key(menu.list, 'End');
        key(menu.list, 'ArrowUp');
        key(menu.list, 'Enter');
        expect(select.value).toBe(MODELS[MODELS.length - 2]);
        expect(menu.list.hidden).toBe(true);
        expect(document.activeElement).toBe(menu.button);
        key(menu.button, 'Enter');
        key(menu.list, 'Escape');
        expect(menu.list.hidden).toBe(true);
        expect(select.value).toBe(MODELS[MODELS.length - 2]);
    });

    it('closes on a click outside it', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS);
        await tick();
        menu.button.click();
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(menu.list.hidden).toBe(true);
    });

    it('follows the harness when it refills the list (a saved key, a new tier)', async () => {
        const menu = attachModelMenu(select);
        populate(select, MODELS);
        await tick();
        populate(select, ['my/own-model']);
        await tick();
        expect(menu.button.textContent).toBe('my/own-model (NRP)');
        menu.button.click();
        expect([...menu.list.children].map(li => li.dataset.value)).toEqual(['my/own-model']);
    });

    it('gives the select back when destroyed', () => {
        const menu = attachModelMenu(select);
        menu.destroy();
        expect(select.hidden).toBe(false);
        expect(select.style.display).toBe('');
        expect(select.parentElement).toBe(footer);
        expect(footer.querySelector('.model-menu')).toBeNull();
    });
});

describe('the reasoning-level menu in front of the harness\'s second <select>', () => {
    // What glen-harness v0.13.1's initReasoningToggle and _fillReasoningLevels do
    function harnessSelect() {
        const s = document.createElement('select');
        s.id = 'reasoning-effort';
        s.title = 'Reasoning level: lower answers faster, higher thinks longer on hard questions.';
        s.style.display = 'none';
        footer.prepend(s);
        return s;
    }
    function fill(s, levels, current) {
        s.style.display = levels.length >= 2 ? '' : 'none';
        if (levels.length < 2) return;
        s.replaceChildren(...levels.map(v => {
            const o = document.createElement('option');
            o.value = v;
            o.textContent = `🧠 ${v}`;
            return o;
        }));
        s.value = current;
    }

    it('is attached when the harness adds the select, and follows its show and hide', async () => {
        const { attachReasoningMenu } = await import('../app/layout-manager.js');
        const ref = attachReasoningMenu(footer, select);
        expect(ref.menu).toBeNull();
        const s = harnessSelect();
        await tick();
        const wrap = ref.menu.button.closest('.model-menu');
        expect(ref.menu.list.getAttribute('aria-label')).toBe('Reasoning level');
        expect(wrap.hidden).toBe(true);
        fill(s, ['low', 'medium', 'high'], 'medium');
        await tick();
        expect(wrap.hidden).toBe(false);
        expect(ref.menu.button.textContent).toBe('medium');
        expect(ref.menu.button.querySelector('svg')).not.toBeNull();
        // the harness's own display is left to it; the stylesheet hides the select
        expect(s.style.display).toBe('');
        expect(s.hidden).toBe(true);
        // a model with no levels: the harness hides it, and so does the menu
        fill(s, [], null);
        await tick();
        expect(wrap.hidden).toBe(true);
    });

    it('sends the harness a change when a level is chosen', async () => {
        const { attachReasoningMenu } = await import('../app/layout-manager.js');
        const s = harnessSelect();
        const ref = attachReasoningMenu(footer, select);
        fill(s, ['low', 'medium', 'high'], 'medium');
        await tick();
        const seen = [];
        s.addEventListener('change', () => seen.push(s.value));
        ref.menu.button.click();
        ref.menu.list.querySelector('[data-value="high"]').click();
        expect(seen).toEqual(['high']);
        expect(ref.menu.button.textContent).toBe('high');
    });

    it('shows the new model\'s level after a model change that keeps the same levels', async () => {
        const { attachReasoningMenu } = await import('../app/layout-manager.js');
        const s = harnessSelect();
        const ref = attachReasoningMenu(footer, select);
        fill(s, ['low', 'high'], 'low');
        await tick();
        populate(select, MODELS, 'kimi');
        select.addEventListener('change', () => { s.value = 'high'; });
        select.dispatchEvent(new Event('change'));
        await tick();
        expect(ref.menu.button.textContent).toBe('high');
    });
});
