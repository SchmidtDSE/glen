/**
 * model-menu.js — the chat footer's model menu, drawn in the page.
 *
 * glen-harness fills `#model-selector`, a `<select>`, and listens for its
 * `change`. A native `<select>` opens a menu the browser draws, and at the
 * bottom of the window that menu can be cut short: Chrome on Wayland sizes it
 * as if there were room below the box, the compositor squeezes it into the
 * window, and the models past the cut cannot be scrolled to. So the
 * `<select>` stays, hidden, as the harness's model list, and this button and
 * list stand in front of it: the list opens upward, scrolls, and its height
 * is the page's to set.
 *
 * The reasoning-level selector the harness adds beside it for a model with
 * several levels (`#reasoning-effort`) gets the same menu, so it matches the
 * footer rather than showing the browser's own box. The harness shows and
 * hides that select by its inline `display`, which the menu follows
 * (`followDisplay`); a stylesheet rule keeps the select itself out of sight.
 */

import { brainIcon } from './icons.js';

let menuCount = 0;

/**
 * Put an in-page menu in front of `select`. Returns `{ button, list, sync,
 * close, destroy }`. The menu follows the select's options and value: when the
 * harness refills it, and whenever it opens. `label` names the list for screen
 * readers; with `followDisplay` the menu is hidden while the select's inline
 * `display` is `none`, as the harness sets it.
 */
export function attachModelMenu(select, { label = 'Model', followDisplay = false } = {}) {
    const doc = select.ownerDocument;
    const win = doc.defaultView;
    const listId = `model-menu-list-${++menuCount}`;

    const wrap = doc.createElement('div');
    wrap.className = 'model-menu';
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'model-menu-button';
    button.title = select.title || `Select ${label.toLowerCase()}`;
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', listId);
    const list = doc.createElement('ul');
    list.id = listId;
    list.className = 'model-menu-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    list.tabIndex = -1;
    list.hidden = true;

    // Inline, since a stylesheet's `display` would outweigh `hidden`. A
    // select whose display the harness sets is hidden by sidebar.css instead.
    select.hidden = true;
    if (!followDisplay) select.style.display = 'none';
    select.tabIndex = -1;
    select.before(wrap);
    wrap.append(button, list, select);

    const options = () => [...select.options];
    const items = () => [...list.children];
    let active = -1;

    function setActive(i) {
        const all = items();
        if (!all.length) return;
        active = Math.max(0, Math.min(all.length - 1, i));
        all.forEach((li, j) => li.classList.toggle('is-active', j === active));
        list.setAttribute('aria-activedescendant', all[active].id);
        all[active].scrollIntoView?.({ block: 'nearest' });
    }

    // The harness marks a reasoning level with a brain emoji; the menu draws it as an icon.
    function show(node, text) {
        const level = text.replace(/^🧠\s*/u, '');
        node.textContent = level;
        if (level !== text) {
            node.insertAdjacentHTML('afterbegin', brainIcon(12));
            node.classList.add('has-icon');
        }
    }

    function sync() {
        const opts = options();
        const current = opts.find(o => o.value === select.value) || opts[0];
        show(button, current ? (current.textContent || current.value) : '');
        wrap.hidden = opts.length === 0 || (followDisplay && select.style.display === 'none');
        list.replaceChildren(...opts.map((o, i) => {
            const li = doc.createElement('li');
            li.id = `${listId}-${i}`;
            li.setAttribute('role', 'option');
            li.dataset.value = o.value;
            show(li, o.textContent || o.value);
            li.setAttribute('aria-selected', String(o === current));
            return li;
        }));
        active = -1;
    }

    function open() {
        if (!list.hidden || !options().length) return;
        sync();
        list.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        setActive(Math.max(0, options().findIndex(o => o.value === select.value)));
        list.focus({ preventScroll: true });
        doc.addEventListener('pointerdown', onOutside, true);
    }

    function close({ focusButton = false } = {}) {
        if (list.hidden) return;
        list.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        list.removeAttribute('aria-activedescendant');
        doc.removeEventListener('pointerdown', onOutside, true);
        if (focusButton) button.focus();
    }

    function choose(value) {
        close({ focusButton: true });
        if (value === select.value) return;
        select.value = value;
        select.dispatchEvent(new win.Event('change', { bubbles: true }));
        sync();
    }

    function onOutside(e) {
        if (!wrap.contains(e.target)) close();
    }

    button.addEventListener('click', () => (list.hidden ? open() : close()));
    button.addEventListener('keydown', (e) => {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
            e.preventDefault();
            open();
        }
    });
    list.addEventListener('click', (e) => {
        const li = e.target.closest?.('[role="option"]');
        if (li) choose(li.dataset.value);
    });
    list.addEventListener('keydown', (e) => {
        const n = items().length;
        switch (e.key) {
            case 'ArrowDown': setActive(active + 1); break;
            case 'ArrowUp': setActive(active - 1); break;
            case 'Home': setActive(0); break;
            case 'End': setActive(n - 1); break;
            case 'Enter':
            case ' ':
                if (active >= 0) choose(items()[active].dataset.value);
                break;
            case 'Escape': close({ focusButton: true }); break;
            case 'Tab': close(); return;
            default: return;
        }
        e.preventDefault();
    });

    // The harness refills the options (innerHTML, then appendChild) and sets
    // the value just after, in the same task; the observer runs after both.
    const observer = new win.MutationObserver(() => sync());
    observer.observe(select, {
        childList: true, subtree: true, characterData: true,
        ...(followDisplay && { attributes: true, attributeFilter: ['style'] }),
    });
    select.addEventListener('change', sync);
    sync();

    return {
        button, list, sync, close,
        destroy() {
            close();
            observer.disconnect();
            select.removeEventListener('change', sync);
            select.hidden = false;
            select.style.display = '';
            select.removeAttribute('tabindex');
            wrap.replaceWith(select);
        },
    };
}
