/**
 * plot-figures.js — The figure types drawn with Observable Plot: line,
 * scatter and histogram (SchmidtDSE/glen#669). Plot loads from jsDelivr the
 * first time one is drawn, so a page that draws none pays nothing.
 *
 * `buildPlotOptions` is pure (Plot is injected) so the mark choice and the
 * axes are unit-tested without a DOM or a network fetch. It takes the chart
 * names (`chart_type`, `x`, `y`, `series` as a column); `plotFigure` turns a
 * figure spec in the report card's names into those, over long rows.
 */

// Observable Plot ships as ESM + a UMD bundle whose browser global expects a
// `d3` global, so we load d3 then Plot via SRI-pinned <script> tags — matching
// the opt-in CDN convention in map-draw.js / map-geocoder.js. Lazy: nothing
// loads until the first chart is drawn.
const D3_JS = 'https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js';
const D3_JS_SRI = 'sha384-CjloA8y00+1SDAUkjs099PVfnY2KmDC2BZnws9kh8D/lX1s46w6EPhpXdqMfjK6i';
const PLOT_JS = 'https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.16/dist/plot.umd.min.js';
const PLOT_JS_SRI = 'sha384-XzQ+KW4LBWHv6FLjiPA1vjDz//oGlY8We4XROgpir5jHgg2+Qvo/6fT5TjbnqyYi';

const CHART_TYPES = ['bar', 'line', 'scatter', 'histogram'];

/** The figure types this module draws. */
export const PLOT_TYPES = ['line', 'scatter', 'histogram'];

// Bold, readable defaults. Categorical range is the validated CVD-safe palette
// (dataviz skill, light surface) — assigned in fixed order, never cycled. A
// chart with no `series` uses one confident color instead of Plot's thin
// default. Text stays ink; only marks carry the data color.
const CATEGORICAL = ['#2a78d6', '#1baf7a', '#eda100', '#008300', '#4a3aa7', '#e34948', '#e87ba4', '#eb6834'];
const SERIES_1 = '#2a78d6';   // default single-series color (bold blue)
// axis and label text: the panel's own text colour, so a chart reads on the
// dark theme as on the light one; dark ink where the page sets none
const INK = 'var(--text, #1a1a1a)';
const CHART_FONT = "'Open Sans', system-ui, -apple-system, sans-serif";


/** Load a JS script by URL with SRI; resolves when loaded. */
function loadScript(url, integrity) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        if (integrity) {
            s.integrity = integrity;
            s.crossOrigin = 'anonymous';
        }
        s.onload = resolve;
        s.onerror = () => reject(new Error(`Failed to load ${url}`));
        document.head.appendChild(s);
    });
}

/** True when `p` looks like the Observable Plot namespace we need. */
function isPlot(p) {
    return !!p && typeof p.plot === 'function' && typeof p.barY === 'function' && typeof p.binX === 'function';
}

/**
 * Validate a chart spec (pure, no Plot/DOM). Lets the tool reject a bad spec
 * before paying for an MCP/SQL round-trip.
 * @throws if chart_type is unsupported or a required channel is missing
 */
export function validatePlotSpec(spec) {
    const type = spec.chart_type;
    if (!CHART_TYPES.includes(type)) {
        throw new Error(`Unsupported chart_type "${type}". Use one of: ${CHART_TYPES.join(', ')}.`);
    }
    if (!spec.x) throw new Error(`chart_type "${type}" requires an x column.`);
    if (type !== 'histogram' && !spec.y) throw new Error(`chart_type "${type}" requires a y column.`);
}

/**
 * Build the Observable Plot options object for a chart spec + rows.
 * Pure: the Plot namespace is passed in, so callers (and tests) control it.
 *
 * @param {Object} Plot — the Observable Plot namespace (barY, lineY, dot, …)
 * @param {Object} spec — { chart_type, x, y, series, x_label, y_label }
 * @param {Array<Object>} rows — result rows
 * @returns {Object} options for Plot.plot()
 * @throws if chart_type is unsupported or required channels are missing
 */
export function buildPlotOptions(Plot, spec, rows) {
    validatePlotSpec(spec);
    const type = spec.chart_type;
    const { x, y, series } = spec;

    // A single confident color when there's no `series`; a real grouping paints
    // marks from the categorical range. A string that is a valid CSS color is a
    // constant fill/stroke in Plot; a column name is a channel — so `series`
    // colors by category and `SERIES_1` is a flat bold color.
    const paint = series || SERIES_1;

    let mark;
    switch (type) {
        case 'bar':
            // Filled bars, a 2px surface gap between neighbors (never a stroke).
            mark = Plot.barY(rows, { x, y, fill: paint, insetLeft: 1, insetRight: 1, tip: true });
            break;
        case 'line':
            // A bold 2.5px line reads over the basemap; no per-point markers —
            // those are chart-junk. The tooltip and endpoints carry the points.
            mark = Plot.lineY(rows, { x, y, stroke: paint, strokeWidth: 2.5, strokeLinejoin: 'round', strokeLinecap: 'round', tip: true });
            break;
        case 'scatter':
            // Big FILLED dots with a white surface ring — not small open circles.
            mark = Plot.dot(rows, { x, y, fill: paint, r: 5, stroke: 'white', strokeWidth: 1.5, tip: true });
            break;
        case 'histogram':
            mark = Plot.rectY(rows, Plot.binX({ y: 'count' }, { x, fill: SERIES_1, insetLeft: 1, insetRight: 1, tip: true }));
            break;
    }

    const marks = [];
    // A baseline at y=0 reads more honestly for bars/lines/histograms.
    if (type !== 'scatter') marks.push(Plot.ruleY([0]));
    marks.push(mark);

    // --- de-crowd the x axis ---------------------------------------------
    // Categorical axes overcrowd and overprint the fastest. When there are many
    // bands or long labels, rotate the ticks and reserve room instead of letting
    // Plot stack them on top of each other; cap continuous ticks so numbers
    // don't collide.
    const xVals = rows.map(r => r && r[x]);
    const numericX = xVals.every(v => v == null || typeof v === 'number');
    const distinctX = new Set(xVals).size;
    const longestX = xVals.reduce((m, v) => Math.max(m, String(v ?? '').length), 0);
    const rotateX = !numericX && (distinctX > 6 || longestX > 8);

    const xAxis = { label: spec.x_label ?? x ?? null };
    let marginBottom = 48;
    if (rotateX) {
        xAxis.tickRotate = -35;
        marginBottom = Math.min(120, 48 + Math.round(longestX * 4.5));
    } else if (numericX) {
        xAxis.ticks = 6;
        // Whole-number x values, such as years, get whole-number ticks: no
        // 2021.5 between two years, and a year reads 2021, not 2,021.
        const nums = xVals.filter(v => v != null);
        if (type !== 'histogram' && nums.length && nums.every(Number.isInteger)) {
            const lo = nums.reduce((m, v) => Math.min(m, v), Infinity);
            const hi = nums.reduce((m, v) => Math.max(m, v), -Infinity);
            const step = Math.max(1, Math.ceil((hi - lo) / 6));
            xAxis.ticks = Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
            if (lo >= 1000 && hi <= 9999) xAxis.tickFormat = 'd';
        }
    }

    // Short SI tick labels (1k, 2.5M) keep the y axis readable and let the left
    // margin stay tight. Only when y is actually quantitative.
    const yVals = type === 'histogram' ? [] : rows.map(r => r && r[y]);
    const numericY = type === 'histogram' || yVals.every(v => v == null || typeof v === 'number');
    const yAxis = { label: spec.y_label ?? (type === 'histogram' ? 'count' : y) ?? null, grid: true };
    if (numericY) yAxis.tickFormat = '~s';

    return {
        marginLeft: 56,
        marginBottom,
        marginTop: 18,
        marginRight: 18,
        // Bigger, bolder type; the whole figure inherits it (axes + legend).
        style: { fontSize: '13px', fontFamily: CHART_FONT, color: INK, background: 'transparent' },
        x: xAxis,
        y: yAxis,
        // histogram bins ignore `series`, so a color legend there would be empty.
        ...(series && type !== 'histogram' && { color: { legend: true, range: CATEGORICAL } }),
        marks,
    };
}

/** Plot, once loaded (or put on the page by the app), else null. */
export function loadedPlot() {
    return isPlot(globalThis.Plot) ? globalThis.Plot : null;
}

/**
 * Load Observable Plot once (d3 first, then Plot). Reuses a valid preloaded
 * global if present; otherwise adds the SRI-pinned scripts.
 */
export async function loadPlot() {
    if (loadedPlot()) return globalThis.Plot;
    if (typeof document === 'undefined') {
        throw new Error('Charting requires a browser document to load Observable Plot.');
    }
    if (typeof globalThis.d3 === 'undefined') await loadScript(D3_JS, D3_JS_SRI);
    await loadScript(PLOT_JS, PLOT_JS_SRI);
    if (!isPlot(globalThis.Plot)) {
        throw new Error('Observable Plot loaded but its API was not found on window.Plot.');
    }
    return globalThis.Plot;
}

/**
 * A figure spec in the report card's names, as the chart names over long rows:
 * `{ chart_type, x, y, series, x_label, y_label }` and the rows to plot.
 *
 *   line, scatter  { category, series: [{ field, label?, color? }], group?,
 *                    category_label?, value_label? }
 *                  one series per field, or with `group` one field and a series
 *                  per value of the `group` column (long rows)
 *   histogram      { field, label? }
 */
export function plotSpec(spec, rows) {
    const type = spec.type;
    if (type === 'histogram') {
        return { chart: { chart_type: type, x: spec.field, x_label: spec.label ?? spec.field }, rows, colors: null };
    }
    const series = (spec.series || []).filter(s => s?.field);
    const one = series.length === 1 ? series[0] : null;
    const base = { chart_type: type, x: spec.category, x_label: spec.category_label ?? spec.category };
    if (spec.group) {
        return { chart: { ...base, y: series[0]?.field, series: spec.group, y_label: spec.value_label ?? series[0]?.label ?? series[0]?.field }, rows, colors: null };
    }
    if (one) {
        return { chart: { ...base, y: one.field, y_label: spec.value_label ?? one.label ?? one.field }, rows, colors: one.color ? [one.color] : null };
    }
    // several fields: one long row per row and field, coloured by the field's label
    const label = (s) => s.label || s.field;
    const long = [];
    for (const r of rows) for (const s of series) long.push({ [spec.category]: r[spec.category], __value: r[s.field], __series: label(s) });
    const colors = series.some(s => s.color) ? series.map((s, i) => s.color || CATEGORICAL[i % CATEGORICAL.length]) : null;
    return {
        chart: { ...base, y: '__value', series: '__series', y_label: spec.value_label ?? '' },
        rows: long,
        colors: colors && { domain: series.map(label), range: colors },
    };
}

/** A line, scatter or histogram figure's element, drawn with a loaded Plot. */
export function plotFigure(spec, rows, { width = 360, height, plot = loadedPlot() } = {}) {
    if (!plot) throw new Error('Observable Plot is not loaded.');
    const { chart, rows: data, colors } = plotSpec(spec, rows);
    let options = buildPlotOptions(plot, chart, data);
    if (colors?.domain) options.color = { legend: true, ...colors };
    else if (colors) options = recolour(plot, chart, data, options, colors[0]);
    const h = height || Math.round(Math.min(320, Math.max(200, width * 0.62)));
    return plot.plot({ ...options, width, height: h });
}

/** Draw a line, scatter or histogram figure into `body`. */
export function drawPlot(body, spec, { rows }, { width, height, plot } = {}) {
    body.appendChild(plotFigure(spec, rows, { width: width || body.clientWidth || 360, height, plot: plot || loadedPlot() }));
}

/** The options again with one series drawn in its own colour. */
function recolour(plot, chart, data, options, color) {
    const mark = { line: plot.lineY, scatter: plot.dot }[chart.chart_type];
    if (!mark) return options;
    const marks = options.marks.slice(0, -1);
    const opts = chart.chart_type === 'line'
        ? { x: chart.x, y: chart.y, stroke: color, strokeWidth: 2.5, strokeLinejoin: 'round', strokeLinecap: 'round', tip: true }
        : { x: chart.x, y: chart.y, fill: color, r: 5, stroke: 'white', strokeWidth: 1.5, tip: true };
    return { ...options, marks: [...marks, mark(data, opts)] };
}
