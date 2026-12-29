/**
 * query-style-tool.js — `style_by_query` (SchmidtDSE/glen#159): colour a
 * vector layer's features by a value an SQL query computes for each, such as
 * counties by mean carbon, when the value is not in the tiles.
 *
 * The rows go from the SQL engine to the page (`ctx.query`), never through the
 * model. They become one `match` expression from feature id to colour rather
 * than MapLibre feature state: feature state needs ids the tiles may not have,
 * and a source's `promoteId` cannot be set once it is on the map. MapLibre
 * looks a `match` label up in a table, so many ids cost no more per feature.
 *
 * MapManager#applyQueryStyle draws the result; its legend and hover value come
 * from here too, since neither can be read back out of the expression.
 */

import { PALETTES, applicableScale } from './hex-layer-helpers.js';

/** The most features one call colours: the rows a download holds (query-download.js). */
export const STYLE_ROW_LIMIT = 100000;

/** Colours a ramp is cut into: finer than the eye tells apart on a map. */
const RAMP_BINS = 64;

/** Categories, in the order of Observable Plot's scheme, as glen's charts use, without its grey. */
export const CATEGORY_COLORS = ['#4269d0', '#efb118', '#ff725c', '#6cc5b0', '#3ca951', '#ff8ab7', '#a463f2', '#97bbf5', '#9c6b4e'];

/** Features the query gave no value. */
export const NO_VALUE_COLOR = '#d0d0d0';

const quoteId = (name) => `"${String(name).replace(/"/g, '""')}"`;

/**
 * The rows to colour by: ids as text, so a 64-bit id keeps its digits and a
 * number in the tiles meets the same number in SQL. A ratio's infinities and
 * NaN are left out: DuckDB writes them into JSON as bare words no parser takes.
 */
export function styleSql(sql, idProperty, valueColumn) {
    const id = quoteId(idProperty);
    const v = quoteId(valueColumn);
    return `SELECT CAST(${id} AS VARCHAR) AS k, ${v} AS v FROM (\n${String(sql).replace(/[\s;]+$/, '')}\n) _style_subquery `
        + `WHERE ${id} IS NOT NULL AND ${v} IS NOT NULL AND lower(CAST(${v} AS VARCHAR)) NOT IN ('inf', '-inf', 'nan') LIMIT ${STYLE_ROW_LIMIT + 1}`;
}

/** A DOUBLE id reaches text as "6001.0"; the tiles' number is "6001". */
const idText = (k) => String(k).replace(/^(-?\d+)\.0+$/, '$1');

/** The colour `t` (0 to 1) of the way along a ramp of #rrggbb stops. */
export function rampColor(colors, t) {
    const at = Math.max(0, Math.min(1, t)) * (colors.length - 1);
    const i = Math.min(Math.floor(at), colors.length - 2);
    const part = (hex, c) => parseInt(hex.slice(1 + 2 * c, 3 + 2 * c), 16);
    return '#' + [0, 1, 2].map((c) => {
        const a = part(colors[i], c);
        return Math.round(a + (part(colors[i + 1], c) - a) * (at - i)).toString(16).padStart(2, '0');
    }).join('');
}

/**
 * What to draw for the query's rows.
 *
 * @param {{k: string, v: any}[]} rows - from {@link styleSql}
 * @param {{idProperty: string, label: string, palette?: string,
 *          scale?: string, range?: number[]}} opts
 * @returns {{error: string} | {kind: 'continuous'|'categorical', label: string,
 *   color: Array, input: Array, values: Map<string, any>, colors?: string[],
 *   range?: number[], scale?: string, palette?: string, classes?: Array}}
 *   `color` is the MapLibre colour, `input` the feature's id as text
 */
export function buildQueryStyle(rows, { idProperty, label, palette = 'viridis', scale = 'linear', range = null }) {
    if (!Object.hasOwn(PALETTES, palette)) return { error: `Unknown palette "${palette}". Use one of: ${Object.keys(PALETTES).join(', ')}.` };
    if (range != null && !(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) && range[0] < range[1])) {
        return { error: 'range must be [min, max], two numbers with min below max.' };
    }
    const values = new Map();
    const repeated = new Set();
    for (const { k, v } of rows) {
        const key = idText(k);
        if (values.has(key)) repeated.add(key);
        values.set(key, v);
    }
    if (repeated.size) {
        return { error: `${repeated.size} ${idProperty} value(s) come back on more than one row, such as ${[...repeated].slice(0, 3).join(', ')}. Return one row per feature: GROUP BY ${idProperty}.` };
    }

    const input = ['to-string', ['get', idProperty]];
    const byColor = new Map();
    const paint = (key, color) => (byColor.get(color) || byColor.set(color, []).get(color)).push(key);
    const expression = () => ['match', input, ...[...byColor].flatMap(([color, keys]) => [keys, color]), NO_VALUE_COLOR];
    const base = { label, input, values };

    const numeric = [...values.values()].every(v => typeof v === 'number');
    let min = Infinity;
    let max = -Infinity;
    if (numeric) for (const v of values.values()) { min = Math.min(min, v); max = Math.max(max, v); }

    // One number everywhere has no ramp: one swatch, as a category.
    if (numeric && (min < max || range)) {
        const domain = range || [min, max];
        const drawn = applicableScale(scale, { by_res: { all: { min: domain[0] } } });
        const at = drawn === 'log' ? (v) => Math.log1p(Math.max(v, domain[0])) : (v) => v;
        const [lo, hi] = domain.map(at);
        const steps = Array.from({ length: RAMP_BINS }, (_, i) => rampColor(PALETTES[palette], i / (RAMP_BINS - 1)));
        for (const [key, v] of values) {
            const t = Math.max(0, Math.min(1, (at(v) - lo) / (hi - lo)));
            paint(key, steps[Math.round(t * (RAMP_BINS - 1))]);
        }
        return { ...base, kind: 'continuous', color: expression(), colors: PALETTES[palette], range: domain, scale: drawn, palette };
    }

    const counts = new Map();
    for (const v of values.values()) counts.set(String(v), (counts.get(String(v)) || 0) + 1);
    if (counts.size > CATEGORY_COLORS.length) {
        return { error: `The value column holds text with ${counts.size} different values, and a map can tell about ${CATEGORY_COLORS.length} apart. Return a number, or group the rarer values into one, such as 'Other'.` };
    }
    const classes = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([value, features], i) => ({ value, features, color: CATEGORY_COLORS[i] }));
    const colorOf = new Map(classes.map(c => [c.value, c.color]));
    for (const [key, v] of values) paint(key, colorOf.get(String(v)));
    return { ...base, kind: 'categorical', color: expression(), classes };
}

/** What the values look like, so the agent can report them and judge the range. */
function summary(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const q = (p) => sorted[Math.round(p * (sorted.length - 1))];
    return { min: q(0), p5: q(0.05), median: q(0.5), p95: q(0.95), max: q(1) };
}

/**
 * @param {import('./map-manager.js').MapManager} mapManager
 * @param {(sql: string) => Promise<Object[]>} query - ctx.query
 * @param {string} pickLayerNudge - the layer-choice hint appended to the description
 * @returns {Object} a tool definition
 */
export function createStyleByQueryTool(mapManager, query, pickLayerNudge) {
    const fail = (error) => JSON.stringify({ success: false, error });
    return {
        name: 'style_by_query',
        description: `Color the features of a vector layer already on the map by a value a SQL query computes for each one, such as counties by mean carbon or watersheds by their main land cover. The map gets a legend, and hovering a feature shows its value. The rows go straight to the map, not through you.

Use set_style instead when the value is already a property of the layer's features, and a hex layer to show values that have no feature of their own.

The SQL returns one row per feature, with the layer's feature id and the value. A number is drawn on a color ramp from its smallest value to its largest; text is drawn as categories, ${CATEGORY_COLORS.length} at most. Features with no row are grey. Call it again to recolor; reset_style undoes it.

The result has the values' spread. When a few extreme values flatten the rest into one color, call again with \`range\` or a log \`scale\`.

${pickLayerNudge}`,
        inputSchema: {
            type: 'object',
            properties: {
                layer_id: { type: 'string', description: 'Vector layer ID to color' },
                sql: { type: 'string', description: 'A plain SELECT returning one row per feature: the id column, named as id_property, and the value column. Example: SELECT GEOID, avg(carbon) AS mean_carbon FROM ... GROUP BY GEOID' },
                id_property: { type: 'string', description: 'The feature property that identifies a feature in the layer\'s tiles, and the name of the id column in the SQL. describe_layer lists the properties.' },
                value_column: { type: 'string', description: 'The SQL column to color by' },
                label: { type: 'string', description: 'What the value is, with its unit, for the legend, such as "Mean carbon (t/ha)". Default: the column\'s name' },
                palette: { type: 'string', enum: ['viridis', 'ylorrd', 'bluered'], description: 'Ramp for numbers: viridis (default), ylorrd (warm) or bluered (diverging; pass a range centered on the midpoint)' },
                scale: { type: 'string', enum: ['linear', 'log'], description: 'How the ramp spreads over the numbers. Default linear' },
                range: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'The [min, max] the ramp covers; values beyond it take the end colors. Default: the smallest and largest value' },
            },
            required: ['layer_id', 'sql', 'id_property', 'value_column'],
        },
        execute: async (args) => {
            const { layer_id: layerId, sql, id_property: idProperty, value_column: valueColumn } = args || {};
            for (const [name, v] of Object.entries({ sql, id_property: idProperty, value_column: valueColumn })) {
                if (typeof v !== 'string' || !v.trim()) return fail(`${name} is required.`);
            }
            // Before the query: a wrong layer or property should not cost one.
            const problem = mapManager.queryStyleProblem(layerId, idProperty);
            if (problem) return fail(problem);

            let rows;
            try {
                rows = await query(styleSql(sql, idProperty, valueColumn));
            } catch (err) {
                return fail(`SQL execution failed: ${err.message}`);
            }
            if (!rows.length) return fail('The query gave no feature a value, so the layer is unchanged.');
            if (rows.length > STYLE_ROW_LIMIT) {
                return fail(`The query returned more than ${STYLE_ROW_LIMIT.toLocaleString('en-US')} features, too many to color this way. Limit it to the area in question, or draw a hex layer.`);
            }
            const style = buildQueryStyle(rows, {
                idProperty,
                label: args.label?.trim() || valueColumn,
                palette: args.palette || undefined,
                scale: args.scale || undefined,
                range: args.range ?? null,
            });
            if (style.error) return fail(style.error);

            const result = mapManager.applyQueryStyle(layerId, style);
            if (!result.success) return JSON.stringify(result);
            return JSON.stringify({
                ...result,
                featuresWithValue: style.values.size,
                ...(style.kind === 'continuous'
                    ? {
                        range: style.range, scale: style.scale, palette: style.palette, values: summary(style.values.values()),
                        ...(args.scale === 'log' && style.scale !== 'log' ? { scale_note: 'A log scale needs every value above -1, so this is drawn on a linear one.' } : {}),
                    }
                    : { categories: style.classes }),
            });
        },
    };
}
