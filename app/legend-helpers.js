/**
 * Pure helpers for building vector-layer legends.
 *
 * No DOM / MapLibre dependencies, so they're unit-testable without a browser.
 * Consumed by map-manager.js (the continuous-vector legend branch, #258).
 */

import { normalizeLegendClasses } from './cog-tiles.js';
import { valueColour } from './published-styles.js';

/**
 * The paint keys that carry a layer's primary data-driven color, in priority
 * order. A fill layer colors via `fill-color`, an extruded fill via
 * `fill-extrusion-color` (3D hex layers, #317), a line via `line-color`, a
 * circle via `circle-color`.
 */
export const COLOR_PAINT_KEYS = ['fill-color', 'fill-extrusion-color', 'line-color', 'circle-color'];

/**
 * The paint object's primary color value — expression *or* literal — so callers
 * can tell whether a restyle replaced the color a legend was derived from
 * (#333). Unlike {@link deriveContinuousLegend} this doesn't skip past a flat
 * color to find an expression: "the color this layer paints with" is the first
 * color key present, whatever its form.
 *
 * @param {Object} paint - A MapLibre paint object.
 * @returns {*} The color value, or undefined when the paint carries none.
 */
export function primaryColorValue(paint) {
    if (!paint || typeof paint !== 'object') return undefined;
    for (const key of COLOR_PAINT_KEYS) {
        if (paint[key] !== undefined) return paint[key];
    }
    return undefined;
}

/**
 * Derive a discrete legend (one swatch per category) from a vector layer's
 * paint, by parsing a data-driven `match` color expression.
 *
 * The categorical counterpart to {@link deriveContinuousLegend}. An agent that
 * codes categories as integers in SQL and recolors with `match` produces a map
 * whose colors are discrete, and a continuous colorbar over the code range
 * describes it wrongly (#334). The value→color pairs are already in the paint;
 * this reads them back out so the legend mirrors the map.
 *
 * Only `match` qualifies. `step` is a numeric ramp binned into classes and is
 * already handled as continuous, and `case` carries arbitrary predicates with
 * no value to label a swatch with, unless it only gives features with no value
 * a grey ({@link valueColour}).
 *
 * @param {Object} paint - A MapLibre paint object.
 * @returns {{ classes: Array<{ value: *, color: string }> } | null}
 *   One entry per `match` label, in expression order. Returns null when the
 *   primary color is not a flat `match` over scalar labels — including the
 *   `case`-wrapped per-resolution expression hex layers register with, whose
 *   `match` arms are nested expressions rather than colors.
 */
export function deriveCategoricalLegend(paint) {
    if (!paint || typeof paint !== 'object') return null;

    let expr = null;
    for (const key of COLOR_PAINT_KEYS) {
        if (Array.isArray(paint[key])) { expr = paint[key]; break; }
    }
    expr = valueColour(expr)?.expr;
    if (!expr || expr[0] !== 'match') return null;

    // ["match", <input>, label0, color0, label1, color1, ..., <fallback>]
    // Pairs start at index 2; the trailing lone element is the fallback color,
    // which the loop bound excludes. The fallback gets no swatch on purpose —
    // it stands for "everything not enumerated", which commonly matches no
    // feature at all, and a legend row for it would claim a category the map
    // may not contain.
    const classes = [];
    const isScalar = v => typeof v === 'number' || typeof v === 'string';
    for (let i = 2; i + 1 < expr.length; i += 2) {
        const value = expr[i];
        const color = expr[i + 1];
        // Bail on the whole expression rather than skipping arms: a partial
        // swatch list is a legend that silently omits colors that are on screen.
        if (typeof color !== 'string') return null;
        // A label may be one value or an array of values sharing a color.
        if (Array.isArray(value) ? value.length > 0 && value.every(isScalar) : isScalar(value)) {
            classes.push({ value, color });
        } else {
            return null;
        }
    }
    if (classes.length === 0) return null;

    return { classes };
}

/**
 * Derive a continuous legend (gradient + value range) from a vector layer's
 * paint, by parsing a data-driven `interpolate` or `step` color expression.
 *
 * Rasters get their colorbar from TiTiler `colormap` + `rescale`; vector layers
 * have neither, but a graduated choropleth already encodes the same information
 * in its paint expression — e.g.
 *   ["interpolate", ["linear"], ["get", "species"], 0, "#edf8e9", 242, "#005a32"]
 * This reads the numeric stops (value axis) and their colors (gradient) back out
 * so the legend can mirror the map without duplicate config.
 *
 * @param {Object} paint - A MapLibre paint object (e.g. layer state `defaultPaint`).
 * @returns {{ gradient: string[], range: [number, number] } | null}
 *   `gradient` is ≥2 CSS color strings low→high; `range` is [min, max] of the
 *   numeric stops. Returns null when no parseable continuous color expression
 *   is present (e.g. a flat color, a `match`/categorical expression, or no paint).
 */
export function deriveContinuousLegend(paint) {
    if (!paint || typeof paint !== 'object') return null;

    let expr = null;
    for (const key of COLOR_PAINT_KEYS) {
        if (Array.isArray(paint[key])) { expr = paint[key]; break; }
    }
    expr = valueColour(expr)?.expr;
    if (!expr) return null;

    const op = expr[0];
    const stops = [];   // { value, color }

    if (op === 'interpolate' || op === 'interpolate-hcl' || op === 'interpolate-lab') {
        // ["interpolate", <interpolation>, <input>, v0, c0, v1, c1, ...]
        for (let i = 3; i + 1 < expr.length; i += 2) {
            const value = expr[i];
            const color = expr[i + 1];
            if (typeof value === 'number' && typeof color === 'string') {
                stops.push({ value, color });
            }
        }
    } else if (op === 'step') {
        // ["step", <input>, c0, v1, c1, v2, c2, ...]
        // c0 is the color below the first threshold; subsequent pairs are
        // (threshold, color). Use the thresholds as the value axis.
        if (typeof expr[2] === 'string') stops.push({ value: null, color: expr[2] });
        for (let i = 3; i + 1 < expr.length; i += 2) {
            const value = expr[i];
            const color = expr[i + 1];
            if (typeof value === 'number' && typeof color === 'string') {
                stops.push({ value, color });
            }
        }
    } else {
        return null;
    }

    const colors = stops.map(s => s.color);
    const values = stops.map(s => s.value).filter(v => typeof v === 'number');
    if (colors.length < 2 || values.length < 1) return null;

    return {
        gradient: colors,
        range: [Math.min(...values), Math.max(...values)],
    };
}

/**
 * The legend a published style's paint implies: swatches for a `match`, a
 * colorbar for a ramp, or none. Shared by the starting style and apply_style.
 *
 * @returns {{legendType: string|null, legendClasses: Array|null}}
 */
export function legendFromPaint(paint) {
    const cat = deriveCategoricalLegend(paint);
    if (cat) {
        return {
            legendType: 'categorical',
            legendClasses: normalizeLegendClasses(cat.classes.map(c => ({
                value: Array.isArray(c.value) ? c.value[0] : c.value,
                name: Array.isArray(c.value) ? c.value.join(', ') : String(c.value),
                color: c.color,
            }))),
        };
    }
    if (deriveContinuousLegend(paint)) return { legendType: 'continuous', legendClasses: null };
    return { legendType: null, legendClasses: null };
}

/**
 * A published style's legend: the class names its publisher gives in
 * `glen:legend`, else what its paint implies ({@link legendFromPaint}).
 *
 * The names are used only when every colour they name is in the paint (the
 * outline's, when the fill is clear), so the legend cannot disagree with the
 * map. Each class gets the value it stands for
 * where the paint's `match` tells: set_legend names a class by its value, and
 * the agent filters on it.
 *
 * @param {{paint: Object, publishedClasses?: Array|null}|null} style - from styleToLayer
 * @returns {{legendType: string|null, legendClasses: Array|null, legendPublished: boolean}}
 */
export function legendForStyle(style) {
    const classes = publishedClasses(style);
    return classes
        ? { legendType: 'categorical', legendClasses: classes, legendPublished: true }
        : { ...legendFromPaint(style?.paint), legendPublished: false };
}

function publishedClasses(style) {
    const given = (style?.publishedClasses || []).filter(c => typeof c?.label === 'string' && c.label && typeof c.color === 'string');
    if (!given.length || given.length !== style.publishedClasses.length) return null;
    const key = (c) => c.trim().toLowerCase();
    // A clear fill shows only its outline (SchmidtDSE/glen#573).
    const clear = style.outlinePaint && style.paint?.['fill-opacity'] === 0;
    const drawn = JSON.stringify(primaryColorValue(clear ? style.outlinePaint : style.paint) ?? '').toLowerCase();
    if (!given.every(c => drawn.includes(`"${key(c.color)}"`))) return null;
    const byColour = new Map();
    for (const { value, color } of deriveCategoricalLegend(style.paint)?.classes || []) {
        byColour.set(key(color), [...(byColour.get(key(color)) || []), ...[].concat(value)]);
    }
    const valueOf = (c) => {
        const values = byColour.get(key(c.color));
        if (!values || given.filter(o => key(o.color) === key(c.color)).length > 1) return undefined;
        return values.length === 1 ? values[0] : values;
    };
    return normalizeLegendClasses(given.map(c => ({ label: c.label, color: c.color, value: valueOf(c) })));
}

/** Fewest classes that turn into a stepped colour bar without config asking (SchmidtDSE/glen#602). */
export const STEPPED_MIN_CLASSES = 9;

/** An "RRGGBB" or "#RRGGBB" colour as [r, g, b], or null. */
function rgb(hint) {
    const h = String(hint ?? '').replace(/^#/, '');
    return /^[0-9a-fA-F]{6}$/.test(h) ? [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) : null;
}

/** Relative luminance (WCAG) of [r, g, b]. */
function luminance([r, g, b]) {
    const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * A raster's classes as one stepped colour bar, in value order, or null when
 * they stay one row each (SchmidtDSE/glen#602). The tiles are not affected:
 * they keep the classes' own colours either way.
 *
 * Every class needs a numeric value; a class with no colour is left out, as
 * the tiles leave it clear. With `mode` true (config `legend_type: "stepped"`)
 * that is all. With `mode` false (`legend_type: "categorical"`) the rows stay.
 * Otherwise the bar is drawn only for an ordered variable, such as a year:
 * at least {@link STEPPED_MIN_CLASSES} classes whose values are consecutive
 * integers and whose colours get steadily lighter or darker along one ramp.
 * Numbered land-cover codes fail one test or the other and keep their rows.
 *
 * @param {Array<Object>} classes - legend classes (`value`, `name`, `color-hint`)
 * @param {boolean|null} [mode]
 * @returns {Array<{value: number, name: string, color: string}>|null}
 */
export function steppedLegend(classes, mode = null) {
    if (mode === false || !Array.isArray(classes)) return null;
    const steps = [];
    for (const c of classes) {
        const value = c?.value === '' || c?.value == null ? NaN : Number(c.value);
        if (!Number.isFinite(value)) return null;
        const colour = rgb(c['color-hint'] ?? c.color_hint);
        if (!colour) continue;
        steps.push({ value, name: c.name ?? c.title ?? String(c.value), color: `#${String(c['color-hint'] ?? c.color_hint).replace(/^#/, '')}`, colour });
    }
    if (steps.length < 2) return null;
    steps.sort((a, b) => a.value - b.value);
    if (mode !== true) {
        if (steps.length < STEPPED_MIN_CLASSES) return null;
        if (steps.some((s, i) => i && (!Number.isInteger(s.value) || s.value !== steps[i - 1].value + 1))) return null;
        const lum = steps.map(s => luminance(s.colour));
        const rising = lum.every((l, i) => !i || l >= lum[i - 1] - 0.005);
        const falling = lum.every((l, i) => !i || l <= lum[i - 1] + 0.005);
        if (!rising && !falling) return null;
    }
    return steps.map(({ value, name, color }) => ({ value, name, color }));
}
