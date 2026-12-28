/**
 * card-frame.js — The one card around every figure (SchmidtDSE/glen#669,
 * step 2): a report section's cards, the Charts section's configured charts
 * and the agent's. figures.js draws what goes in the body; this builds the
 * rest the same way for all three.
 *
 *   figure.report-card.report-card--<type>
 *     figcaption.report-card-head
 *       span.report-card-title
 *       span.report-card-actions   enlarge, fold and remove, as the caller asks
 *     p.report-card-subtitle
 *     div.report-card-body          the figure, or a message while it has none
 *     p.report-card-note
 *     div.report-card-status        "Updating…" or an error over a figure kept
 *
 * A card shows that it is loading with `aria-busy`, which the sidebar's tab
 * and the spinner before a message read. Where a card sits, and when its
 * query runs, stay with its caller.
 */

/** The types worth seeing large: a chart, not a number, a table or text. */
export const ENLARGE_TYPES = new Set(['bar', 'line', 'scatter', 'histogram', 'strip']);

export class CardFrame {
    /**
     * @param {Document} doc
     * @param {Object} opts
     * @param {string} [opts.type] - the figure type, as report-card--<type>
     * @param {string} [opts.title]
     * @param {string} [opts.subtitle]
     * @param {string} [opts.note]
     * @param {string} [opts.className] - more classes for the card, for its placement
     * @param {Function} [opts.onEnlarge] - gives the card an enlarge button
     * @param {Function} [opts.onFold] - gives it a fold button: onFold(folded)
     * @param {Function} [opts.onRemove] - gives it a remove button
     */
    constructor(doc, { type = '', title = '', subtitle = '', note = '', className = '', onEnlarge = null, onFold = null, onRemove = null } = {}) {
        this.doc = doc;
        this.el = doc.createElement('figure');
        this.type = '';
        this._extra = className;
        this.setType(type);

        this.head = doc.createElement('figcaption');
        this.head.className = 'report-card-head';
        this.titleEl = doc.createElement('span');
        this.titleEl.className = 'report-card-title';
        this.actions = doc.createElement('span');
        this.actions.className = 'report-card-actions';
        this.enlargeButton = null;
        this.foldButton = null;
        if (onEnlarge) {
            this.enlargeButton = button(doc, 'report-card-enlarge', 'Enlarge', '⤢');
            this.enlargeButton.addEventListener('click', () => onEnlarge());
            this.actions.append(this.enlargeButton);
        }
        if (onFold) {
            this.foldButton = button(doc, 'report-card-fold', 'Fold', '▾');
            this.foldButton.setAttribute('aria-expanded', 'true');
            this.foldButton.addEventListener('click', () => onFold(this.foldButton.getAttribute('aria-expanded') === 'true'));
            this.actions.append(this.foldButton);
        }
        if (onRemove) {
            const b = button(doc, 'report-card-remove', 'Remove', '✕');
            b.addEventListener('click', () => onRemove());
            this.actions.append(b);
        }
        this.head.append(this.titleEl, this.actions);

        this.subtitleEl = doc.createElement('p');
        this.subtitleEl.className = 'report-card-subtitle';
        this.body = doc.createElement('div');
        this.body.className = 'report-card-body';
        this.noteEl = doc.createElement('p');
        this.noteEl.className = 'report-card-note';
        this.statusEl = doc.createElement('div');
        this.statusEl.className = 'report-card-status';
        this.statusEl.setAttribute('role', 'status');
        this.el.append(this.head, this.subtitleEl, this.body, this.noteEl, this.statusEl);
        this.setText({ title, subtitle, note });
        scrollByKeyboard(this.body, () => this.titleEl.textContent);
    }

    /** The figure type, as the card's report-card--<type> class. */
    setType(type) {
        this.type = type || '';
        const keep = [...this.el.classList].filter(c => c === 'report-card--loading' || c === 'report-card--folded');
        this.el.className = ['report-card', this.type && `report-card--${this.type}`, this._extra, ...keep].filter(Boolean).join(' ');
    }

    /** The title, subtitle and note; each left out of the card while empty. */
    setText({ title, subtitle, note } = {}) {
        if (title !== undefined) this.titleEl.textContent = title || '';
        if (subtitle !== undefined) this.subtitleEl.textContent = subtitle || '';
        if (note !== undefined) this.noteEl.textContent = note || '';
        this.titleEl.hidden = !this.titleEl.textContent;
        this.head.hidden = !this.titleEl.textContent && !this.actions.children.length;
        this.subtitleEl.hidden = !this.subtitleEl.textContent;
        this.noteEl.hidden = !this.noteEl.textContent;
    }

    /** Whether the card's figure is loading. The figure on show is dimmed, not removed. */
    setBusy(busy) {
        this.el.setAttribute('aria-busy', String(!!busy));
        this.el.classList.toggle('report-card--loading', !!busy);
    }

    /** A message in place of the figure: why there is none, or that it is coming. */
    message(text) {
        const p = this.doc.createElement('p');
        p.className = 'report-card-empty';
        p.textContent = text;
        this.body.replaceChildren(p);
        this.canEnlarge(false);
    }

    /**
     * The line under the figure: "Loading…" or "Updating…" while a run is
     * out, else the last run's error, else nothing. A card with no figure
     * yet shows only that line.
     * @param {{loading?: boolean, error?: string|null, first?: boolean}} state
     */
    setStatus({ loading = false, error = null, first = false } = {}) {
        this.setBusy(loading);
        this.statusEl.textContent = loading ? (first ? 'Loading…' : 'Updating…') : (error || '');
        this.statusEl.classList.toggle('report-card-status--error', !loading && !!error);
        if ((error || loading) && first) {
            this.body.replaceChildren();
            this.canEnlarge(false);
        }
    }

    /** Fold the card to its head, or open it again. */
    setFolded(folded) {
        this.el.classList.toggle('report-card--folded', !!folded);
        if (!this.foldButton) return;
        this.foldButton.setAttribute('aria-expanded', String(!folded));
        const label = folded ? 'Open' : 'Fold';
        this.foldButton.setAttribute('aria-label', label);
        this.foldButton.title = label;
    }

    /** Whether the enlarge button shows: only once there is a figure to enlarge. */
    canEnlarge(yes) {
        if (this.enlargeButton) this.enlargeButton.hidden = !yes;
    }
}

/**
 * Show a figure large, in a dialog over the page. `draw({ width, height })`
 * returns the figure's element at that size, or null.
 * @returns {HTMLDialogElement|null}
 */
export function openEnlarged(doc, { title = '', draw }) {
    if (!doc) return null;
    const dialog = doc.createElement('dialog');
    dialog.className = 'report-card report-card-dialog';
    const head = doc.createElement('div');
    head.className = 'report-card-head';
    const t = doc.createElement('span');
    t.className = 'report-card-title';
    t.textContent = title;
    const close = button(doc, 'report-card-close', 'Close', '✕');
    close.addEventListener('click', () => dialog.close());
    head.append(t, close);
    const body = doc.createElement('div');
    body.className = 'report-card-body report-card-dialog-body';
    dialog.append(head, body);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    doc.body.appendChild(dialog);
    dialog.showModal?.();
    const width = Math.min(960, Math.max(320, (doc.defaultView?.innerWidth || 1000) * 0.8 - 40));
    const figure = draw({ width, height: Math.round(width * 0.55) });
    if (figure) body.replaceChildren(figure);
    return dialog;
}

/**
 * Let the keyboard reach a figure wider than its card, such as a table, while
 * it scrolls (WCAG 2.1.1, SchmidtDSE/glen#366). Not every browser makes a
 * scrolling box a tab stop itself, and one that does not scroll is no stop.
 */
function scrollByKeyboard(el, name) {
    const Observer = el.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    new Observer(() => {
        const scrolls = el.scrollWidth > el.clientWidth + 1
            && /auto|scroll/.test(el.ownerDocument.defaultView.getComputedStyle(el).overflowX);
        if (!scrolls) {
            for (const a of ['tabindex', 'role', 'aria-label']) el.removeAttribute(a);
            return;
        }
        el.tabIndex = 0;
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', name() || 'Figure');
    }).observe(el);
}

function button(doc, className, label, text) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = className;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.textContent = text;
    return b;
}
