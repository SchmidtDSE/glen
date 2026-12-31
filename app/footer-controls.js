/**
 * footer-controls.js — the chat footer's buttons as one set.
 *
 * glen-harness puts each of its buttons first in the footer as it makes it, so
 * their order was the order they happened to be made in, with the auto-approve
 * bolt between the reasoning and model menus, and their marks were a mix of
 * text and emoji. Here they get solid icons of one style, and a fixed order:
 * the icons, then the two menus side by side (SchmidtDSE/glen-template#13).
 * The nodes themselves move, so the tab order is the order on screen.
 */
import { boltIcon, brainIcon, broomIcon, gearIcon, saveIcon } from './icons.js';

/** The buttons that get an icon in place of the harness's text. */
const ICONS = {
    'new-chat-btn': broomIcon,
    'settings-btn': gearIcon,
    'auto-approve-btn': boltIcon,
    'reasoning-btn': brainIcon,
    'export-btn': saveIcon,
};

/** Left to right. Anything else in the footer goes first. */
const ORDER = ['new-chat-btn', 'export-btn', 'settings-btn', 'auto-approve-btn', 'reasoning-btn', 'reasoning-effort', 'model-selector'];

/** A control's place: its own id, or that of the <select> a menu stands in front of. */
function rank(node) {
    return ORDER.indexOf(node.id || node.querySelector?.('select')?.id);
}

function giveIcons(footerRight) {
    for (const [id, icon] of Object.entries(ICONS)) {
        const btn = footerRight.querySelector(`#${id}`);
        if (!btn || btn.querySelector('svg')) continue;
        // The text was the button's name for a screen reader; an icon has none.
        if (!btn.hasAttribute('aria-label')) btn.setAttribute('aria-label', id === 'new-chat-btn' ? 'New chat' : btn.title);
        btn.classList.add('footer-icon');
        btn.innerHTML = icon();
    }
}

function putInOrder(footerRight) {
    const now = [...footerRight.children];
    const wanted = [...now].sort((a, b) => rank(a) - rank(b));
    // Only when something is out of place: the move is itself a change the observer sees.
    if (wanted.some((node, i) => node !== now[i])) footerRight.append(...wanted);
}

/** The Export button in the layer panel's row: its emoji becomes an icon beside its label. */
export function giveExportIcon(row) {
    const btn = row?.querySelector('#export-btn');
    if (!btn || btn.querySelector('svg')) return;
    const label = btn.textContent.replace(/^\P{L}+/u, '');
    btn.innerHTML = saveIcon(13);
    btn.append(label);
}

/** Keep the footer's buttons in order and in icons as the harness adds them. */
export function arrangeFooterControls(footerRight) {
    const arrange = () => { giveIcons(footerRight); putInOrder(footerRight); };
    const observer = new footerRight.ownerDocument.defaultView.MutationObserver(arrange);
    observer.observe(footerRight, { childList: true });
    arrange();
    return { arrange, disconnect: () => observer.disconnect() };
}
