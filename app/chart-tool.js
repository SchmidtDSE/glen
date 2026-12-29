/**
 * chart-tool.js — The `render_chart` tool (#277), shared by the full app and
 * glen core's charts plugin (core/plugins/charts.js).
 *
 * The tool draws rows the agent passes, or runs a SELECT itself so the rows
 * never pass through the model. Only the SQL engine differs between the apps:
 * the full app's MCP client, or glen core's `query` tool from its MCP plugin.
 */

import { validateChartSpec } from './chart-renderer.js';
import { tokensIn, fillText } from './params.js';
import { RunStep } from './run-step.js';

const CHART_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Long enough to take two quick clicks (an area, then a module that hides
// the chart) as one change, so a chart the second click hides never sends
// a query that would hold up the SQL server for the charts still showing.
const DEBOUNCE_MS = 800;

/**
 * Parse a JSON array from DuckDB MCP query result text.
 * DuckDB may wrap the array in a markdown table or plain text — we extract
 * by finding the first '[' and last ']' in the response.
 *
 * @param {string} text
 * @returns {Array|null}
 */
export function extractJsonArray(text) {
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start === -1 || end === -1 || end <= start) return null;
    try {
        return JSON.parse(text.slice(start, end + 1));
    } catch {
        return null;
    }
}

/**
 * Whether a `to_json(array_agg(...))` answer holds no rows: array_agg over
 * none is NULL, which comes back as an empty cell, or as `null`. Only the
 * whole cell counts, as a row may hold a null of its own.
 * @param {string} text
 */
export function isEmptyCell(text) {
    const t = text.trim();
    const last = t.split('\n').pop().replace(/[|\s]/g, '');
    return last === '' || /^null$/i.test(last) || /^No results found/i.test(t);
}

/**
 * Run a SELECT (already wrapped to emit `to_json(array_agg(...))`) and
 * return its rows as a parsed array. Shared marshalling for the chart
 * tool: DuckDB's array_agg over zero rows yields SQL NULL (no brackets), so an
 * empty result is reported as `{ ok: true, rows: [] }`, not a parse failure.
 *
 * @returns {Promise<{ok:true, rows:Array}|{ok:false, error:string}>}
 */
async function runJsonArrayQuery(runQuery, wrappedSql) {
    let raw;
    try {
        raw = await runQuery(wrappedSql);
    } catch (err) {
        return { ok: false, error: `SQL execution failed: ${err.message}` };
    }
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    if (!text || isEmptyCell(text)) {
        return { ok: true, rows: [] };
    }
    const rows = extractJsonArray(text);
    if (!rows) {
        return { ok: false, error: `Could not parse rows from query result. Raw: ${text.substring(0, 300)}` };
    }
    return { ok: true, rows };
}

/**
 * Charts whose SQL uses tokens, re-run when their SQL or labels come out
 * different (SchmidtDSE/glen#426): after a control, or in an app with a
 * report, a new subject (SchmidtDSE/glen#667). Tokens, `when` and changes come
 * from the page's scope (app/scope.js). A change waits for the settings to
 * settle (`debounceMs`), the panel shows that it is updating, and a run that a
 * newer one overtook is dropped. A chart with `when`, or whose SQL needs a
 * token nothing binds yet, is hidden, and runs when it is shown again if its
 * SQL changed while it was hidden.
 */
export class LiveCharts {
    /**
     * @param {Object} opts
     * @param {Object} opts.renderer - a ChartRenderer
     * @param {(sql: string, args: Object) => Promise<{ok: boolean, rows?: Array, error?: string}>} opts.fetchRows
     * @param {Object} [opts.scope] - the page's Scope (app/scope.js), or null
     * @param {number} [opts.debounceMs]
     */
    constructor({ renderer, fetchRows, scope = null, debounceMs = DEBOUNCE_MS }) {
        this.renderer = renderer;
        this.fetchRows = fetchRows;
        this.scope = scope;
        this.debounceMs = debounceMs;
        this.charts = new Map();   // id → { args, used, when }
        this.step = new RunStep();   // id → the run behind the figure on screen (app/run-step.js)
        this._unsub = null;
        renderer.onRemove?.((id) => this.untrack(id));
    }

    /**
     * Follow a chart, drawn now at the current settings unless `stale`: then
     * it runs when it is next shown.
     */
    track(id, args, { when = null, stale = false } = {}) {
        const c = { args, used: new Set([...tokensIn(args.sql), ...labelTokens(args)]), when };
        this.charts.set(id, c);
        if (stale) this.step.forget(id);
        else this.step.mark(id, this.textOf(c));
        this._subscribe();
        this._applyWhen(id);
    }

    /**
     * A chart's SQL and labels at the current settings, as one string to
     * compare with the last run's, or null while its SQL needs a token
     * nothing binds.
     */
    textOf(c) {
        const sql = c.args.sql ? (tokensIn(c.args.sql).size ? this.scope?.fill(c.args.sql) ?? null : c.args.sql) : '';
        if (sql === null) return null;
        const tokens = this.scope?.tokens() || {};
        return JSON.stringify([sql, ...LABEL_FIELDS.map(k => fillText(c.args[k], tokens) ?? null)]);
    }

    untrack(id) {
        this.step.forget(id);
        this.charts.delete(id);
    }

    has(id) {
        return this.charts.has(id);
    }

    /** Whether a chart shows at the current settings: its `when` holds and every token its SQL uses is bound. */
    applies(id) {
        const c = this.charts.get(id);
        if (!c) return true;
        if (c.when && this.scope && !this.scope.applies(c.when)) return false;
        return !c.args.sql || !tokensIn(c.args.sql).size || this.textOf(c) !== null;
    }

    _subscribe() {
        if (this._unsub || !this.scope) return;
        this._unsub = this.scope.subscribe(() => this._onChange());
    }

    /** Settings changed: a chart on show whose SQL or labels now come out different runs again. */
    _onChange() {
        for (const id of this.charts.keys()) this._applyWhen(id);
    }

    _applyWhen(id) {
        if (!this.charts.has(id)) return;
        const shown = this.applies(id);
        this.renderer.setHidden?.(id, !shown);
        // once the settings settle, and only if it is still on show then
        if (shown) this._run(id, { delay: this.debounceMs });
    }

    /**
     * For the session export: a chart's SQL with the current settings filled
     * in, which is the query behind the figure on screen, those settings as
     * { label, value } pairs, and its title as shown. Null for a chart whose
     * SQL uses no token.
     *
     * @param {string} id
     * @returns {{sql: string, settings: {label: string, value: string}[], title?: string}|null}
     */
    exportQuery(id) {
        const c = this.charts.get(id);
        if (!c?.args?.sql || !this.scope) return null;
        const used = tokensIn(c.args.sql);
        if (!used.size) return null;
        let sql;
        try {
            sql = this.scope.fill(c.args.sql, `chart ${id}`);
        } catch {
            return null;
        }
        if (sql == null) return null;
        const settings = (this.scope.params?.describe?.() || [])
            .filter(p => p.tokens.some(t => used.has(t) || c.used.has(t)))
            .map(p => ({ label: String(p.label), value: String(p.value_label ?? p.value ?? '') }));
        const title = typeof c.args.title === 'string' ? fillText(c.args.title, this.scope.tokens()) : undefined;
        return { sql, settings, ...(title !== undefined && { title }) };
    }

    /** Re-run a chart's SQL at the current settings and redraw it in place. */
    run(id) {
        return this._run(id, { force: true });
    }

    async _run(id, { force = false, delay = 0 } = {}) {
        const c = this.charts.get(id);
        if (!c) return { success: false, error: `No chart ${id}.` };
        const { changed, entry, done } = this.step.run(id, {
            fill: () => this._fill(c, id),
            text: () => this.textOf(c),
            exec: (sql) => this._rows(c, id, sql),
            force,
            delay,
            ready: () => {
                if (this.applies(id)) return true;
                this.renderer.setStatus?.(id, {});   // hidden while it waited: it runs when next shown
                return false;
            },
        });
        if (!changed) return { success: true, unchanged: true };
        if (entry.sql === null) {
            this.renderer.setStatus?.(id, { error: entry.error });
            return { success: false, error: entry.error };
        }
        this.renderer.setStatus?.(id, { loading: true });
        const res = await done;
        if (res.superseded) return { success: true, superseded: true };   // removed, hidden, or a newer run started
        if (res.error !== null) {
            this.renderer.setStatus?.(id, { error: res.error });
            return { success: false, error: res.error };
        }
        try {
            await this.renderer.render(chartSpec(c.args, this.scope?.tokens() || {}), res.rows, { id });
            this.renderer.setStatus?.(id, { error: c.args.sql && !res.rows.length ? 'No rows at these settings.' : null });
            return { success: true, points: res.rows.length };
        } catch (err) {
            this.renderer.setStatus?.(id, { error: `Could not redraw: ${err.message}` });
            return { success: false, error: `Could not redraw: ${err.message}` };
        }
    }

    /** A chart's SQL at the current settings: empty for a chart with only labels to fill. */
    _fill(c, id) {
        if (!c.args.sql) return '';
        if (!tokensIn(c.args.sql).size) return c.args.sql;
        const sql = this.scope?.fill(c.args.sql, `chart ${id}`) ?? null;
        if (sql == null) throw new Error(this.scope ? this.scope.whyUnbound(c.args.sql, `chart ${id}`) : 'sql uses tokens, but this app has no controls or report to set them.');
        return sql;
    }

    /** A chart's rows: its query's, or with no SQL the rows already drawn. */
    async _rows(c, id, sql) {
        if (!c.args.sql) return this.renderer._charts?.get(id)?.rows || c.args.data || [];
        const res = await this.fetchRows(sql, c.args);
        if (!res.ok) throw new Error(res.error);
        return res.rows;
    }
}

// a configured chart may use the report card's names (SchmidtDSE/glen#669)
const LABEL_FIELDS = ['title', 'x_label', 'y_label', 'label', 'category_label', 'value_label'];


/** The text fields of a chart that may use tokens, as in a y label naming the unit. */
function labelTokens(args) {
    const out = new Set();
    for (const k of LABEL_FIELDS) for (const t of tokensIn(args[k])) out.add(t);
    return out;
}

/** The spec the renderer keeps: the call without its inline data, its labels filled. */
function chartSpec(args, tokens = null) {
    const { data, ...spec } = args;
    if (tokens) for (const k of LABEL_FIELDS) if (typeof spec[k] === 'string') spec[k] = fillText(spec[k], tokens);
    return spec;
}

/**
 * Build the opt-in `render_chart` tool (#277). Registered only when an app
 * sets `charts.enabled` — so apps that don't want charts pay no footprint and
 * the LLM never sees the tool.
 *
 * @param {{ render: Function }} chartRenderer — a ChartRenderer instance
 * @param {import('./mcp-client.js').MCPClient|Function} [query] — for the `sql`
 *   path: the full app's MCP client, whose `query` tool takes `sql_query`, or a
 *   function from SQL to the query tool's result text (glen core's charts
 *   plugin, which runs whichever `query` tool its MCP servers registered)
 * @param {Object} [options]
 * @param {boolean} [options.endpointArgs] - also offer `s3_endpoint` and
 *   `s3_scope`, passed on to the query function, for data on a host other
 *   than the SQL server's default (glen core, whose Portolan data is often on
 *   Google Cloud Storage). The full app leaves them off, so its tool is as before.
 * @param {Object} [options.scope] - the page's Scope (app/scope.js). With it,
 *   `sql` and the labels may use its {{TOKEN}}s (the controls', and the
 *   report's in an app with one), and the chart re-runs when its SQL changes.
 * @param {boolean} [options.tokens] - whether the app offers tokens, which
 *   the tool's description then mentions
 * @param {number} [options.debounceMs] - how long a live chart waits for the
 *   controls to settle before it re-runs
 * @returns {Object} a tool definition (name/description/inputSchema/execute),
 *   with `drawConfigured(args, {when})` for charts an app's config lists and
 *   `live`, the LiveCharts that re-runs them
 */
export function createRenderChartTool(chartRenderer, query, { endpointArgs = false, scope = null, tokens: offersTokens = Boolean(scope), debounceMs } = {}) {
    const runQuery = typeof query === 'function' ? query
        : query ? (sql) => query.callTool('query', { sql_query: sql }) : null;

    // Aggregate full rows to a JSON array via DuckDB. to_json() is required:
    // DuckDB's native list display is not valid JSON.
    const fetchRows = (sql, args) => {
        if (!runQuery) return Promise.resolve({ ok: false, error: 'No SQL engine available for the sql path — pass data instead.' });
        // A trailing `;` would end the statement inside the wrapper, and a
        // trailing `--` comment would swallow its close, hence the newline.
        const body = String(sql).replace(/[\s;]+$/, '');
        const wrappedSql = `SELECT to_json(array_agg(_chart_rows)) AS rows FROM (${body}\n) _chart_rows`;
        const endpoint = endpointArgs && args.s3_endpoint
            ? { s3_endpoint: args.s3_endpoint, ...(args.s3_scope ? { s3_scope: args.s3_scope } : {}) }
            : null;
        return runJsonArrayQuery((q) => (endpoint ? runQuery(q, endpoint) : runQuery(q)), wrappedSql);
    };
    const live = new LiveCharts({ renderer: chartRenderer, fetchRows, scope, debounceMs });
    // The session export asks the renderer for a live chart's query at the
    // settings its figure shows (ChartRenderer#exportQuery).
    if (chartRenderer) chartRenderer.queryForExport = (id) => live.exportQuery(id);

    /** Why a configured chart waits to run now: its `when`, or a token nothing binds yet; null when it runs. */
    const waitsFor = (args, when) => {
        if (when && scope && !scope.applies(when)) return 'when';
        if (scope && args.sql && scope.unbound(args.sql).length) return 'tokens';
        return null;
    };

    /**
     * Draw a chart the app's config lists. Its card opens before its query
     * runs and stays open if the query fails, with the error shown, so the
     * reader sees the chart is missing and why.
     */
    const drawConfigured = async (args, { when = null } = {}) => {
        if (!args.sql || args.chart_id == null) return draw(args, { when, removable: false });
        try {
            validateChartSpec(args);
        } catch (err) {
            return { success: false, error: err.message };
        }
        if (!CHART_ID_RE.test(String(args.chart_id))) {
            return { success: false, error: 'chart_id takes letters, digits, "_" and "-".' };
        }
        const id = String(args.chart_id);
        if (!chartRenderer.has(id)) {
            await chartRenderer.render(chartSpec(args, scope?.tokens() || null), [], { id, removable: false });
        }
        // Tracked before its query goes out, so a change of setting while the
        // query runs hides the card (its `when`) or runs it again (its tokens).
        // A chart hidden by its `when` waits to run until it is shown, so it
        // does not hold up the SQL engine for the charts on screen. A failed
        // query leaves the card open with its error, and the next change of a
        // control it uses tries again. One whose SQL needs a token nothing
        // binds yet, such as the report's subject, waits the same way.
        const shown = waitsFor(args, when) === null;
        live.track(id, args, { when, stale: !shown });
        if (!shown) return { success: true, chart_id: id, deferred: true };
        return { chart_id: id, ...(await live.run(id)) };
    };

    /**
     * Draw every chart the app's config lists. Each card opens at once, in
     * config order, then the queries run side by side, so a slow or stuck
     * chart holds up none of the others.
     * @param {Array<Object>} specs - render_chart arguments, each with an optional `when`
     */
    const drawConfiguredAll = async (specs) => {
        const items = (specs || []).map((s) => { const { when, ...args } = s || {}; return { args, when: when || null }; });
        for (const { args, when } of [...items].reverse()) {   // newest first, so the last opened goes on top
            if (!args.sql || args.chart_id == null || !CHART_ID_RE.test(String(args.chart_id))) continue;
            try {
                validateChartSpec(args);
                const { id } = await chartRenderer.render(chartSpec(args, scope?.tokens() || null), [], { id: String(args.chart_id), removable: false });
                if (waitsFor(args, when)) chartRenderer.setHidden?.(id, true);
                else chartRenderer.setStatus?.(id, { loading: true });
            } catch { /* drawConfigured reports a bad spec */ }
        }
        return Promise.all(items.map(({ args, when }) => drawConfigured(args, { when })
            .catch((err) => ({ success: false, error: err.message }))
            .then((res) => ({ chart_id: args.chart_id ?? null, title: args.title ?? null, ...res }))));
    };

    const draw = async (args, { when = null, removable = true } = {}) => {
        // Redrawing a chart by its id keeps the chart's `when`, so an app's
        // configured chart stays hidden at the settings its config hides it at.
        if (when == null && args.chart_id != null) when = live.charts.get(String(args.chart_id))?.when || null;
        // Reject a bad spec cheaply, before paying for any SQL round-trip.
        try {
            validateChartSpec(args);
        } catch (err) {
            return { success: false, error: err.message };
        }
        if (args.chart_id != null && !CHART_ID_RE.test(String(args.chart_id))) {
            return { success: false, error: 'chart_id takes letters, digits, "_" and "-".' };
        }

        let rows;
        const sqlTokens = args.sql ? tokensIn(args.sql) : new Set();
        const used = new Set([...sqlTokens, ...labelTokens(args)]);
        const bus = used.size ? scope : null;
        if (sqlTokens.size && !bus) {
            return { success: false, error: `sql uses ${[...sqlTokens].map(t => `{{${t}}}`).join(', ')}, but this app has no controls or report to set them.` };
        }
        const tokens = bus ? bus.tokens() : null;
        if (args.sql) {
            // sql is authoritative when both are supplied — never silently
            // chart a partial inline sample while ignoring the full query.
            let sql = args.sql;
            if (sqlTokens.size) {
                try {
                    sql = scope.fill(args.sql, 'sql');
                } catch (err) {
                    return { success: false, error: err.message };
                }
                if (sql == null) return { success: false, error: scope.whyUnbound(args.sql, 'sql') };
            }
            const res = await fetchRows(sql, args);
            if (!res.ok) return { success: false, error: res.error };
            rows = res.rows;
        } else if (Array.isArray(args.data)) {
            rows = args.data;
        }

        if (!rows || (rows.length === 0 && !sqlTokens.size)) {
            return {
                success: false,
                error: args.sql
                    ? 'Query returned no rows — nothing to chart.'
                    : 'No data to chart — provide a non-empty `data` array or a `sql` query that returns rows.',
            };
        }

        let id;
        try {
            ({ id } = await chartRenderer.render(chartSpec(args, tokens), rows, { ...(args.chart_id && { id: String(args.chart_id) }), removable }));
        } catch (err) {
            return { success: false, error: `Could not render chart: ${err.message}` };
        }
        if ((used.size && bus) || when) live.track(id, args, { when });
        else live.untrack(id);
        chartRenderer.setStatus?.(id, { error: rows.length ? null : 'No rows at these settings.' });
        return {
            success: true, chart_id: id, chart_type: args.chart_type ?? args.type, title: args.title || null, points: rows.length,
            ...(when && !live.applies(id) && { hidden: true, note: 'Drawn, but hidden at the current settings by the chart\'s `when`.' }),
            ...(used.size && bus && { live: true, tokens: [...used] }),
        };
    };

    const tool = {
        name: 'render_chart',
        description: `Render query results as a chart on a card in the side panel. Use when a table or map can't show the shape of the data — e.g. "plot the top 10 countries", "show the distribution", "chart the trend over years".

Chart types:
- bar: ranking / category comparison (x = category, y = value). Bars run across, one row per category, in the order of the rows (ORDER BY in sql), or largest first with sort "desc". With series, stacked: true stacks the series in each row.
- line: time series / trend (x = ordered field e.g. year, y = value)
- scatter: relationship / trade-off (x, y = two numerics)
- histogram: distribution of one numeric (x = the value; bars are counts — omit y)
- number: one value, large, from the first row (y = its column, y_label its label)
- table: the rows, every column, sortable by a column heading (no x or y)

Provide the data ONE of two ways (if you pass both, sql wins):
- data: an array of row objects you already have, e.g. [{"country":"Brazil","pct":31}, ...]. Best for small, already-aggregated results.
- sql: a SELECT the panel runs itself (rows never pass through the LLM). Best for larger results. Write a plain SELECT — do NOT wrap it in array_agg/to_json.

x / y name the columns to plot; series (optional) splits/colors by a column. Keep result sets small (≈ a few hundred rows max).

Pass the chart_id of a chart already drawn to change it in place instead of opening another.${offersTokens ? `

sql, title and the axis labels may use the {{TOKEN}}s get_map_state lists under tokens. The chart then re-runs whenever its sql comes out different, after the reader changes a control or the subject.` : ''}`,
        inputSchema: {
            type: 'object',
            properties: {
                chart_type: { type: 'string', enum: ['bar', 'line', 'scatter', 'histogram', 'number', 'table'], description: 'Chart type' },
                title: { type: 'string', description: 'Chart title shown on the panel' },
                data: { type: 'array', items: {}, description: 'Array of row objects to plot. Provide this OR sql.' },
                sql: { type: 'string', description: 'A plain SELECT the panel runs to get rows. Provide this OR data.' },
                x: { type: 'string', description: 'Column for the x axis (category for bar, the value for histogram). Not for number or table.' },
                y: { type: 'string', description: 'Column for the y axis (numeric), or a number chart\'s value. Omit for histogram and table.' },
                series: { type: 'string', description: 'Optional column to split/color multiple series' },
                x_label: { type: 'string', description: 'Optional x-axis label (defaults to the x column name)' },
                y_label: { type: 'string', description: 'Optional y-axis label' },
                stacked: { type: 'boolean', description: 'bar with series: stack the series in each row instead of grouping them' },
                sort: { type: 'string', enum: ['desc'], description: 'bar: largest first, instead of row order' },
                format: { type: 'string', enum: ['num', 'num1', 'num2', 'int', 'compact', 'pct', 'pct100', 'usd', 'km2', 'ha', 'acres'], description: 'bar and number: how values are written. pct takes 0–1, pct100 takes 0–100.' },
                chart_id: { type: 'string', description: 'Optional: the id of a chart to update in place (as a previous call returned), or an id for a new chart' },
            },
            required: ['chart_type'],
        },
        execute: async (args) => JSON.stringify(await draw(args)),
        draw,
        drawConfigured,
        drawConfiguredAll,
        live,
    };
    if (endpointArgs) {
        tool.description += '\n\nWhen get_schema gives a dataset\'s path with s3_endpoint and s3_scope, pass the same two here with sql.';
        tool.inputSchema.properties.s3_endpoint = { type: 'string', description: 'S3 endpoint for the sql path, as get_schema gives it for data on another host' };
        tool.inputSchema.properties.s3_scope = { type: 'string', description: 'S3 scope to go with s3_endpoint' };
    }
    return tool;
}
