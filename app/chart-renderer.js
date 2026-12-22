/**
 * chart-renderer.js — The Charts section's cards (#277): each a figure from
 * glen's one registry (figures.js, SchmidtDSE/glen#669) over a query's rows,
 * in the Charts section of the side panel, newest first (SchmidtDSE/glen#391,
 * #426). The agent's `render_chart` (chart-tool.js) and an app's configured
 * charts open them; a spec is render_chart's arguments or a figure spec in
 * the report card's names.
 *
 * Bar charts are glen-charts' horizontal SVG bars (svg-bar-chart.js); line,
 * scatter and histogram are drawn with Observable Plot (plot-figures.js),
 * loaded the first time one is drawn.
 */

import { panelSection, unfoldSection, noteViewNews, SECTION } from './panel-sections.js';
import { drawFigure, figureFromChart, validateChartSpec } from './figures.js';
import { loadPlot, plotFigure, PLOT_TYPES } from './plot-figures.js';

export { buildPlotOptions } from './plot-figures.js';
export { validateChartSpec };

const typeOf = (spec) => spec.type ?? spec.chart_type;

export class ChartRenderer {
    /**
     * @param {Object} [opts]
     * @param {Document} [opts.doc] — injectable for tests
     * @param {Element} [opts.mount] — the side panel the Charts section goes
     *   in: after the Settings section if there is one, else first
     */
    constructor(opts = {}) {
        this.doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
        this.mount = opts.mount || null;
        this._plot = null;
        this._seq = 0;
        this._panels = new Map();   // id → card entry
        // id → { spec, rows } for every chart drawn this session, kept after
        // its card closes: the exported report re-draws each one (#388).
        this._charts = new Map();
        this._removeListeners = new Set();
        this._section = null;
        this._list = null;
    }

    /**
     * Lazy-load Observable Plot once (d3 first, then Plot). Reuses a valid
     * preloaded global if present; otherwise injects the SRI-pinned scripts.
     */
    async _loadPlot() {
        if (!this._plot) this._plot = await loadPlot();
        return this._plot;
    }

    /** The Charts section, made on the first chart: second in the panel, after Settings. */
    _ensureSection() {
        if (this._section) return this._list;
        const { section, body } = panelSection(this.mount || this.doc.body, SECTION.CHARTS, {
            title: 'Charts',
            className: 'chart-cards',
            bodyClass: 'chart-cards-list',
        });
        this._section = section;
        this._list = body;
        return body;
    }

    /**
     * Render a chart on a card. Returns { id } once mounted. Given the id of a
     * chart already drawn, redraws that chart in place with the new spec and
     * rows (SchmidtDSE/glen#426).
     * @param {Object} spec — see buildPlotOptions
     * @param {Array<Object>} rows
     * @param {Object} [opts]
     * @param {string} [opts.id] - the chart's id: an existing chart to update,
     *   or the id a new chart takes
     * @param {boolean} [opts.removable=true] - give a new card a remove button.
     *   An app's configured charts have none, since nothing could bring one
     *   back; every card folds to its title instead.
     */
    async render(spec, rows, { id: wantId, removable = true } = {}) {
        validateChartSpec(spec);      // reject a bad spec before touching the DOM
        // Plot loads when a chart has rows to draw, not for an empty placeholder
        if (PLOT_TYPES.includes(typeOf(spec)) && rows?.length) await this._loadPlot();

        const existing = wantId ? this._panels.get(wantId) : null;
        if (existing) {
            existing.spec = spec;
            existing.rows = rows;
            this._charts.set(wantId, { spec, rows });
            this._fillHead(existing);
            this._drawFigure(existing);
            return { id: wantId };
        }
        const id = wantId || `chart-${++this._seq}`;
        if (wantId) ++this._seq;
        this._charts.set(id, { spec, rows });
        if (!this.doc) return { id };   // headless (shouldn't happen in-app)

        const d = this.doc;
        const list = this._ensureSection();
        const card = d.createElement('article');
        card.className = 'card chart chart-card';
        card.dataset.chartId = id;

        const head = d.createElement('div');
        head.className = 'card-head';
        const title = d.createElement('h4');
        title.className = 'chart-card-title';
        const actions = d.createElement('span');
        actions.className = 'chart-card-actions';
        const pop = button(d, 'chart-card-pop', 'Enlarge chart', '⤢');
        pop.addEventListener('click', () => this.enlarge(id));
        const fold = button(d, 'chart-card-fold', 'Fold chart', '▾');
        fold.setAttribute('aria-expanded', 'true');
        fold.addEventListener('click', () => this.setFolded(id, fold.getAttribute('aria-expanded') === 'true'));
        actions.append(pop, fold);
        if (removable) {
            const close = button(d, 'chart-card-close', 'Remove chart', '✕');
            close.addEventListener('click', () => this.remove(id));
            actions.append(close);
        }
        head.append(title, actions);

        const sub = d.createElement('div');
        sub.className = 'sub';
        const body = d.createElement('div');
        body.className = 'chart-card-body';
        const status = d.createElement('div');
        status.className = 'chart-card-status';
        status.setAttribute('role', 'status');
        card.append(head, sub, body, status);
        list.prepend(card);   // newest first

        const entry = { card, title, sub, body, status, fold, spec, rows, observer: null, raf: 0, width: 0 };
        this._fillHead(entry);
        this._drawFigure(entry);

        // Re-draw when the side panel's width changes.
        if (typeof ResizeObserver !== 'undefined') {
            entry.observer = new ResizeObserver(() => {
                if (Math.abs((body.clientWidth || 0) - entry.width) < 2) return;
                if (entry.raf) cancelAnimationFrame(entry.raf);
                entry.raf = requestAnimationFrame(() => this._drawFigure(entry));
            });
            entry.observer.observe(body);
        }

        this._panels.set(id, entry);
        this._syncSection();
        // bring a chart the agent just drew into view, unfolding the section
        // if the visitor had folded it; an app's own charts open in place
        if (removable) {
            unfoldSection(this.mount || d.body, SECTION.CHARTS);
            noteViewNews(this.mount || d.body, 'report');
            card.scrollIntoView?.({ block: 'nearest' });
        }
        return { id };
    }

    /**
     * Fold a card to its title, or open it again. A folded card keeps its
     * place and stays live; it redraws at its width when opened.
     */
    setFolded(id, folded) {
        const entry = this._panels.get(id);
        if (!entry) return;
        entry.card.classList.toggle('chart-card--folded', !!folded);
        entry.fold.setAttribute('aria-expanded', String(!folded));
        entry.fold.setAttribute('aria-label', folded ? 'Open chart' : 'Fold chart');
        entry.fold.title = folded ? 'Open chart' : 'Fold chart';
        if (!folded) this._drawFigure(entry);
    }

    _fillHead(entry) {
        const { spec } = entry;
        entry.title.textContent = spec.title || `${cap(typeOf(spec))} chart`;
        // A bar chart's value axis has no label of its own: name it under the title.
        entry.sub.textContent = typeOf(spec) === 'bar' ? (spec.y_label || spec.value_label || '') : '';
        entry.sub.hidden = !entry.sub.textContent;
    }

    /** (Re)draw an entry's figure at its card's current width. */
    _drawFigure(entry) {
        if (!entry || !entry.body) return;
        entry.width = entry.body.clientWidth || 0;
        // a chart loading for the first time shows that, not an empty chart,
        // even when a change of width (its tab opening) asks for a redraw
        if (!entry.rows.length && entry.card.getAttribute('aria-busy') === 'true') return;
        const width = Math.max(220, entry.body.clientWidth || 400);
        const figure = this._figure(entry.spec, entry.rows, { width, height: Math.round(Math.min(320, Math.max(200, width * 0.62))) });
        if (figure) entry.body.replaceChildren(figure);
    }

    /** A figure element for a spec and rows, or null on a draw error. */
    _figure(spec, rows, { width, height }) {
        const d = this.doc || (typeof document !== 'undefined' ? document : null);
        try {
            const fig = figureFromChart(spec);
            if (PLOT_TYPES.includes(fig.type)) return this._plot ? plotFigure(fig, rows, { width, height, plot: this._plot }) : null;
            if (!d) return null;
            const box = d.createElement('div');
            box.className = 'chart-figure';
            drawFigure(box, fig, { rows }, { width, height });
            return box;
        } catch {
            return null;   // keep the prior figure on a transient draw error
        }
    }

    /** Show one chart large, in a dialog over the page. */
    enlarge(id) {
        const chart = this._charts.get(id);
        const d = this.doc;
        if (!chart || !d) return;
        const dialog = d.createElement('dialog');
        dialog.className = 'chart-dialog';
        const head = d.createElement('div');
        head.className = 'card-head';
        const title = d.createElement('h4');
        title.textContent = chart.spec.title || `${cap(typeOf(chart.spec))} chart`;
        const close = button(d, 'chart-card-close', 'Close', '✕');
        close.addEventListener('click', () => dialog.close());
        head.append(title, close);
        const body = d.createElement('div');
        body.className = 'chart chart-dialog-body';
        dialog.append(head, body);
        dialog.addEventListener('close', () => dialog.remove());
        dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
        d.body.appendChild(dialog);
        dialog.showModal?.();
        const width = Math.min(960, Math.max(320, (d.defaultView?.innerWidth || 1000) * 0.8 - 40));
        const figure = this._figure(chart.spec, chart.rows, { width, height: Math.round(width * 0.55) });
        if (figure) body.replaceChildren(figure);
    }

    /**
     * For the session export (glen-harness ChatUI): a chart's SQL at the
     * settings its figure shows, with those settings, when the chart follows
     * the Settings panel's controls; otherwise null. The chart tool provides
     * it (queryForExport), since it holds the charts' SQL and the controls.
     *
     * @param {string} id - the `chart_id` render_chart returned
     * @returns {{sql: string, settings: {label: string, value: string}[]}|null}
     */
    exportQuery(id) {
        try {
            return this.queryForExport?.(id) ?? null;
        } catch {
            return null;
        }
    }

    /**
     * A chart as static markup for the exported report: re-drawn at report
     * width from the spec and rows it was last drawn with, so a closed chart
     * still exports. Data values are written as text nodes, so the markup is
     * escaped by construction. Null when the chart is unknown, or Plot is not
     * loaded for a chart that needs it.
     *
     * @param {string} id - the `chart_id` render_chart returned
     * @param {{width?: number, height?: number}} [size]
     * @returns {string|null}
     */
    exportFigure(id, { width = 780, height = 380 } = {}) {
        const chart = this._charts.get(id);
        if (!chart) return null;
        const fig = this._figure(chart.spec, chart.rows, { width, height });
        if (!fig) return null;
        return PLOT_TYPES.includes(typeOf(chart.spec)) ? fig.outerHTML : fig.innerHTML;
    }

    /**
     * Show that a chart is re-running, or why its last run failed. The figure
     * stays on screen, dimmed while loading, until new rows replace it.
     * @param {string} id
     * @param {{loading?: boolean, error?: string|null}} state
     */
    setStatus(id, { loading = false, error = null } = {}) {
        const entry = this._panels.get(id);
        if (!entry) return;
        entry.card.classList.toggle('chart-card--loading', !!loading);
        entry.card.setAttribute('aria-busy', loading ? 'true' : 'false');
        // a chart with no rows yet is loading for the first time, not updating
        const first = !entry.rows.length;
        entry.status.textContent = loading ? (first ? 'Loading…' : 'Updating…') : (error || '');
        entry.status.classList.toggle('chart-card-status--error', !loading && !!error);
        // a chart that never drew shows its error, or that it is loading, alone,
        // not an empty chart's "No rows to chart."
        if ((error || loading) && first) entry.body.replaceChildren();
    }

    /** Hide or show a chart's card, as a chart's `when` does. */
    setHidden(id, hidden) {
        const entry = this._panels.get(id);
        if (!entry) return;
        entry.card.hidden = !!hidden;
        if (!hidden) this._drawFigure(entry);   // a hidden card had no width to draw at
        this._syncSection();
    }

    /** Whether a chart's card is open. */
    has(id) {
        return this._panels.has(id);
    }

    /** The open charts, for get_map_state. */
    describe() {
        return [...this._panels.entries()].map(([id, e]) => ({
            chart_id: id,
            title: e.spec.title || null,
            chart_type: typeOf(e.spec),
            rows: e.rows.length,
            ...(e.card.hidden && { hidden: true }),
        }));
    }

    remove(id) {
        const entry = this._panels.get(id);
        if (!entry) return false;
        if (entry.observer) entry.observer.disconnect();
        if (entry.raf) cancelAnimationFrame(entry.raf);
        entry.card.remove();
        this._panels.delete(id);
        this._syncSection();
        for (const fn of this._removeListeners) fn(id);
        return true;
    }

    /** onRemove(fn): fn(id) whenever a chart's card closes. */
    onRemove(fn) {
        this._removeListeners.add(fn);
        return () => this._removeListeners.delete(fn);
    }

    removeAll() {
        for (const id of [...this._panels.keys()]) this.remove(id);
    }

    /** The section shows only while it has a chart to show. */
    _syncSection() {
        if (!this._section) return;
        this._section.hidden = ![...this._panels.values()].some(e => !e.card.hidden);
    }
}

function button(d, className, label, text) {
    const b = d.createElement('button');
    b.type = 'button';
    b.className = className;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.textContent = text;
    return b;
}

function cap(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
