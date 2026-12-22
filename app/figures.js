/**
 * figures.js — glen's one set of figure types (SchmidtDSE/glen#669): the
 * report's cards, the panel's charts and the agent's `render_chart` all draw
 * through it.
 *
 *   number, bar, strip, table, text   report-cards.js
 *   line, scatter, histogram          plot-figures.js, Observable Plot loaded on first use
 *   an app's own                      ctx.cardType(name, { render, load?, css? })
 *
 * A figure spec uses the report card's names: `type`, `category`, `series`
 * ([{ field, label?, color? }]), `group`, `field`, `columns`, `format`,
 * `title`. `render_chart`'s arguments (`chart_type`, `x`, `y`, `series` as a
 * column) are turned into these by `figureFromChart`, at the tool's edge, and
 * an app's configured chart may be written either way.
 */

import { CARD_DRAWERS, noteCard } from './report-cards.js';
import { PLOT_TYPES, drawPlot, loadPlot, loadedPlot } from './plot-figures.js';
import { fmt, escapeHtml } from './chart-format.js';

const BUILT_IN = {
    ...Object.fromEntries(Object.entries(CARD_DRAWERS).map(([name, draw]) => [name, { draw }])),
    ...Object.fromEntries(PLOT_TYPES.map(name => [name, { draw: drawPlot, prepare: loadPlot, ready: () => Boolean(loadedPlot()) }])),
};

/** The built-in figure types. */
export const FIGURE_TYPES = Object.keys(BUILT_IN);

const added = new Map();

/** Add an app's figure type, ctx.cardType's `{ render(body, spec, rows, helpers), load?, css? }`. */
export function registerFigure(name, def) {
    if (!BUILT_IN[name]) added.set(String(name), def);
}

/** A figure type by name, or null. */
export function figureOf(type) {
    return BUILT_IN[type] || added.get(type) || null;
}

/** Every figure type, built in and added. */
export function figureTypes() {
    return [...FIGURE_TYPES, ...added.keys()];
}

/** true when a type can draw now, else a promise that settles once it can (Plot loading). */
export function figureReady(type) {
    const def = BUILT_IN[type];
    if (!def?.prepare || def.ready()) return true;
    return def.prepare();
}

/**
 * Draw a figure into `body`, emptied first.
 * @param {Element} body
 * @param {Object} spec - a figure spec, in the report card's names
 * @param {Object} data - { rows, … } (see report-cards.js)
 * @param {Object} [opts] - { width, height, plot } for the Plot types
 */
export function drawFigure(body, spec, data = {}, opts = {}) {
    body.replaceChildren();
    const def = figureOf(spec.type);
    if (!def) {
        noteCard(body, `No card type "${spec.type}". Use one of ${figureTypes().join(', ')}.`);
        return;
    }
    const rows = data.rows || [];
    if (spec.type !== 'text' && !rows.length) {
        noteCard(body, 'No data for this one.');
        return;
    }
    if (def.draw) {
        def.draw(body, spec, { ...data, rows }, opts);
        return;
    }
    // an app's type: one that loads its own data draws only in a report
    if (def.load) {
        noteCard(body, `A "${spec.type}" card draws only in a report.`);
        return;
    }
    def.render(body, spec, rows, { subject: null, references: [], settings: {}, format: fmt, escapeHtml });
}

/**
 * render_chart's arguments as a figure spec. A spec that already has `type`
 * is in the card's names and is returned as it is.
 */
export function figureFromChart(args = {}) {
    if (args.type !== undefined) return args;
    const { chart_type: type, x, y, series, x_label, y_label, title, format, stacked, sort } = args;
    const base = { type, ...(title && { title }) };
    const values = y ? [{ field: y, label: y_label || y }] : [];
    switch (type) {
        case 'bar':
            return { ...base, category: x, series: values, ...(series && { group: series }), format: format || 'num', label_lines: 2, ...(stacked && { stacked: true }), ...(sort && { sort }) };
        case 'line':
        case 'scatter':
            return { ...base, category: x, series: values, ...(series && { group: series }), ...(x_label && { category_label: x_label }), ...(y_label && { value_label: y_label }) };
        case 'histogram':
            return { ...base, field: x, ...(x_label && { label: x_label }) };
        case 'number':
            return { ...base, field: y || x, ...(y_label && { label: y_label }), ...(format && { format }) };
        case 'table':
            return { ...base };
        default:
            return base;
    }
}

const CHART_TYPES = ['bar', 'line', 'scatter', 'histogram', 'number', 'table'];

/**
 * Check a chart before any query runs: render_chart's arguments, or an app's
 * configured chart in either names. Throws with what is wrong.
 */
export function validateChartSpec(spec = {}) {
    if (spec.type === undefined) {
        const type = spec.chart_type;
        if (!CHART_TYPES.includes(type)) throw new Error(`Unsupported chart_type "${type}". Use one of: ${CHART_TYPES.join(', ')}.`);
        if (['bar', 'line', 'scatter', 'histogram'].includes(type) && !spec.x) throw new Error(`chart_type "${type}" requires an x column.`);
        if (['bar', 'line', 'scatter'].includes(type) && !spec.y) throw new Error(`chart_type "${type}" requires a y column.`);
        if (type === 'number' && !spec.y && !spec.x) throw new Error('chart_type "number" requires a y column, the value shown.');
        return;
    }
    const s = spec;
    if (!figureOf(s.type)) throw new Error(`No chart type "${s.type}". Use one of: ${figureTypes().join(', ')}.`);
    if (['bar', 'line', 'scatter'].includes(s.type) && (!s.category || !s.series?.length)) throw new Error(`A "${s.type}" chart needs category and series.`);
    if (['histogram', 'number'].includes(s.type) && !s.field) throw new Error(`A "${s.type}" chart needs field.`);
}
