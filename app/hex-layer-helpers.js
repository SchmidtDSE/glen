/**
 * Pure helpers for dynamic H3 hex tile layers.
 *
 * These functions have no DOM / MapLibre dependencies so they're testable
 * without a browser. Consumed by map-manager.js and map-tools.js.
 */

/**
 * Extract the content-addressed hash from an MCP hex tile URL template.
 *
 * @param {string} url - A URL like ".../tiles/hex/<hash>/{z}/{x}/{y}.pbf"
 * @returns {string|null} The hash, or null if the URL doesn't match the pattern.
 */
export function extractHashFromUrl(url) {
    if (typeof url !== 'string' || url.length === 0) return null;
    const match = url.match(/\/tiles\/hex\/([^/]+)\//);
    return match ? match[1] : null;
}

/**
 * Derive a hex tileset's `metadata.json` URL from its tile-URL template (#276).
 *
 * The MCP tile host serves the color-scale sidecar (value_stats, bounds,
 * value_columns, layer_name, …) at the same path as the tiles, with the
 * `/{z}/{x}/{y}.pbf` suffix swapped for `metadata.json`
 * (mcp-data-server#316 `serve_metadata`). Fetching it by content hash means
 * those inputs never have to be transcribed through the LLM's tool-call
 * arguments, where large value_stats blobs get corrupted (see add_hex_tile_layer
 * and the GLM-5.2 incident that reopened #276).
 *
 * @param {string} url - a `.../tiles/hex/<hash>/{z}/{x}/{y}.pbf` template.
 * @returns {string|null} the `.../tiles/hex/<hash>/metadata.json` URL, or null
 *   if the input isn't a recognized hex tile template.
 */
export function metadataUrlFromTileUrl(url) {
    if (typeof url !== 'string') return null;
    const m = url.match(/^(.*\/tiles\/hex\/[^/]+\/)\{z\}\/\{x\}\/\{y\}\.pbf$/);
    return m ? `${m[1]}metadata.json` : null;
}

/** Stops in a ramp taken from a TiTiler colormap: enough to look the same as its 256 colours. */
export const RAMP_STOPS = 17;

/**
 * Named colour ramps for hex layers: evenly spaced stops, an odd number of
 * them so there is a middle one.
 *   viridis — sequential, perceptually uniform (default)
 *   ylorrd  — sequential, warm
 *   bluered — diverging (white midpoint)
 * viridis and ylorrd are TiTiler's, so a hex layer and a raster of the same
 * name, range and opacity show a value in the same colour
 * (SchmidtDSE/glen#540). A layer matched to a raster adds that raster's
 * colormap ({@link addPalette}).
 */
export const PALETTES = {
    viridis: ['#440154', '#47186a', '#472c7b', '#424085', '#3a528b', '#32628d', '#2c728e', '#26818e', '#20908c',
        '#1e9e88', '#27ad80', '#3dbb74', '#5bc862', '#81d34c', '#aadb32', '#d4e11a', '#fde724'],
    ylorrd: ['#ffffcc', '#fff5b5', '#feec9f', '#fee28a', '#fed875', '#fec560', '#fdb14b', '#fd9e43', '#fc8c3b',
        '#fc6e33', '#fc4e2a', '#ef3423', '#e31a1c', '#d00d20', '#bd0025', '#9e0026', '#800026'],
    bluered: ['#2166ac', '#f7f7f7', '#b2182b'],
};

/** A ramp's middle colour. */
export const middleColor = (colors) => colors[(colors.length - 1) / 2];

/** The most a ramp may stray from its colormap, in any channel of 255. */
const MAX_RAMP_ERROR = 25;

/**
 * Add a TiTiler colormap to {@link PALETTES} under its own name, read off its
 * 256 colours. A colormap that jumps between colours (tab10, flag) cannot be
 * drawn as a ramp and is left out.
 * @param {string} name
 * @param {Object<string, number[]>} table - `/colorMaps/{name}`: 0-255 → [r, g, b, a]
 * @returns {boolean} whether hex layers can now draw it
 */
export function addPalette(name, table) {
    if (Object.hasOwn(PALETTES, name)) return true;
    const at = (i) => table?.[i];
    for (let i = 0; i < 256; i++) if (!Array.isArray(at(i))) return false;
    const stops = Array.from({ length: RAMP_STOPS }, (_, i) => at(Math.round(i * 255 / (RAMP_STOPS - 1))));
    for (let i = 0; i < 256; i++) {
        const p = i / 255 * (RAMP_STOPS - 1);
        const k = Math.min(Math.floor(p), RAMP_STOPS - 2);
        for (let c = 0; c < 3; c++) {
            const drawn = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (p - k);
            if (Math.abs(drawn - at(i)[c]) > MAX_RAMP_ERROR) return false;
        }
    }
    PALETTES[name] = stops.map(s => '#' + s.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join(''));
    return true;
}

/**
 * The scales a hex ramp can spread over (SchmidtDSE/glen#481).
 *
 * `log` maps ln(1 + value), so counts and sums that include 0 stay finite, and
 * spreads the ramp evenly over that. The stops are still placed at each
 * resolution's real min and max, transformed, so the legend keeps labelling
 * original values. It needs every value above -1; {@link applicableScale}
 * falls back to linear when a domain reaches -1 or below.
 */
export const HEX_SCALES = ['linear', 'log'];

/**
 * The scale a hex layer can actually use over these stats: `log` only when
 * every resolution's min is above -1, so ln(1 + value) is defined for all of
 * them. Anything that isn't `log` is linear.
 *
 * @param {string} scale - requested scale
 * @param {{by_res: Object<string, {min: number, max: number}>}} valueStats
 * @returns {'linear'|'log'}
 */
export function applicableScale(scale, valueStats) {
    if (scale !== 'log') return 'linear';
    const mins = Object.values(valueStats?.by_res || {}).map(s => s?.min);
    return mins.length > 0 && mins.every(m => typeof m === 'number' && m > -1) ? 'log' : 'linear';
}

/**
 * The colour range a hex layer draws, for its tool result: one `[min, max]`
 * when every resolution shares it, else `[min, max]` per resolution.
 * @param {{by_res: Object<string, {min: number, max: number}>}} valueStats
 * @returns {{range: number[]} | {range_by_res: Object<string, number[]>}}
 */
export function describeHexRange(valueStats) {
    const entries = Object.entries(valueStats?.by_res || {}).map(([r, st]) => [r, [st?.min, st?.max]]);
    const same = entries.length > 0 && entries.every(([, v]) => v[0] === entries[0][1][0] && v[1] === entries[0][1][1]);
    return same ? { range: entries[0][1] } : { range_by_res: Object.fromEntries(entries) };
}

/** The ramp's input: the value, or ln(1 + value) on a log scale. */
function rampInput(valueColumn, scale) {
    return scale === 'log'
        ? ['ln', ['+', 1, ['get', valueColumn]]]
        : ['get', valueColumn];
}

/** A domain bound on the ramp's input axis: the value, or ln(1 + value). */
function rampStop(v, scale) {
    return scale === 'log' ? Math.log1p(v) : v;
}

/** The palette's colours over [min, max], evenly spaced on the input axis. */
function colorRamp(valueColumn, min, max, colors, scale) {
    const lo = rampStop(min, scale);
    const hi = rampStop(max, scale);
    const last = colors.length - 1;
    const stops = colors.flatMap((c, i) => [i === last ? hi : lo + (hi - lo) * i / last, c]);
    return ['interpolate', ['linear'], rampInput(valueColumn, scale), ...stops];
}

/** Height from 0 at min to maxHeight at max, on the input axis. */
function heightRamp(valueColumn, min, max, maxHeight, scale) {
    return ['interpolate', ['linear'], rampInput(valueColumn, scale),
        rampStop(min, scale), 0, rampStop(max, scale), maxHeight];
}

/**
 * Build a MapLibre `fill-color` paint expression for a hex layer.
 *
 * The MCP pyramid stores hexes at multiple H3 resolutions; aggregate magnitudes
 * scale ~7× per resolution step, so one [min,max] can't paint all levels well.
 * Each MVT feature carries a `res` property — this expression branches on it
 * via `match` to pick the right interpolate domain per resolution.
 *
 * Features with a null value column render transparent. Resolutions with a
 * collapsed range (min == max, e.g. COUNT at finest = 1) render as a flat
 * palette-midpoint color. Unknown resolutions fall back to transparent.
 *
 * @param {string} valueColumn - MVT feature property to color by.
 * @param {{by_res: Object<string, {min: number, max: number}>}} valueStats
 *   Per-resolution stats as returned by `register_hex_tiles.value_stats[column]`.
 * @param {string} palette - One of the keys in PALETTES.
 * @param {'linear'|'log'} [scale='linear'] - how the ramp spreads over each
 *   domain (#481); pass the result of {@link applicableScale}.
 * @returns {Array} MapLibre expression.
 */
export function buildFillColorExpression(valueColumn, valueStats, palette, scale = 'linear') {
    if (!(palette in PALETTES)) {
        throw new Error(`Unknown palette '${palette}'. Valid: ${Object.keys(PALETTES).join(', ')}`);
    }
    const byRes = valueStats && valueStats.by_res;
    if (!byRes || Object.keys(byRes).length === 0) {
        throw new Error('value_stats.by_res must contain at least one resolution');
    }

    const colors = PALETTES[palette];
    const resKeys = Object.keys(byRes).sort((a, b) => Number(a) - Number(b));

    const branches = [];
    for (const resStr of resKeys) {
        const { min, max } = byRes[resStr];
        const branch = (min < max) ? colorRamp(valueColumn, min, max, colors, scale) : middleColor(colors);
        branches.push(Number(resStr), branch);
    }

    return [
        'case',
        ['==', ['get', valueColumn], null],
        'rgba(0,0,0,0)',
        ['match', ['get', 'res'], ...branches, 'rgba(0,0,0,0)'],
    ];
}

/**
 * Rewrite the `["get", <prop>]` value references in a MapLibre expression to
 * target a hex layer's actual value column.
 *
 * The agent constructs `set_style` paint expressions without a reliable signal
 * of a dynamic hex layer's value column, so it defaults to `["get", "count"]`
 * (only correct for `agg="COUNT"` tilesets). On a layer whose property is e.g.
 * `species_richness`, that `get` resolves to null on every feature and the ramp
 * yields no color — a silent no-op (see issue #259). This pure walker repoints
 * any value-bearing `get` to `valueColumn` so the recolor takes effect.
 *
 * `res` is left untouched: it's the per-feature resolution key the per-res
 * `match` branches on (see {@link buildFillColorExpression}), not a value.
 *
 * @param {*} expr - A MapLibre paint value (expression array, literal, etc.).
 * @param {string} valueColumn - The layer's real value property.
 * @returns {{ value: *, replaced: string[] }} The rewritten value and the
 *   distinct original property names that were repointed (empty if none).
 */
export function rewriteValueColumn(expr, valueColumn) {
    const replaced = new Set();

    const walk = (node) => {
        if (!Array.isArray(node)) return node;
        // ["get", "<prop>"] — the only form we repoint. Longer get forms
        // (e.g. ["get", key, obj]) and other operators recurse normally.
        if (node.length === 2 && node[0] === 'get' && typeof node[1] === 'string') {
            const prop = node[1];
            if (prop !== valueColumn && prop !== 'res') {
                replaced.add(prop);
                return ['get', valueColumn];
            }
            return node;
        }
        return node.map(walk);
    };

    return { value: walk(expr), replaced: [...replaced] };
}

/**
 * Build a *flat* `fill-color` expression for a single-resolution hex layer.
 *
 * GeoJSON hex tilesets (server `format: "geojson"`) are materialized at one H3
 * resolution (finest_res) and their features carry only the value columns — no
 * `res` property — so the per-`res` `match` that {@link buildFillColorExpression}
 * emits would render every feature transparent (match fallback). This helper
 * interpolates directly over a single `{min, max}` instead.
 *
 * Null values render transparent; a collapsed range (min == max) renders the
 * palette's top color.
 *
 * @param {string} valueColumn - Feature property to color by.
 * @param {{min: number, max: number}} stats - Single-resolution value range.
 * @param {string} palette - One of the keys in PALETTES.
 * @param {'linear'|'log'} [scale='linear'] - see {@link buildFillColorExpression}
 * @returns {Array} MapLibre expression.
 */
export function buildFlatFillColorExpression(valueColumn, stats, palette, scale = 'linear') {
    if (!(palette in PALETTES)) {
        throw new Error(`Unknown palette '${palette}'. Valid: ${Object.keys(PALETTES).join(', ')}`);
    }
    if (!stats || stats.min == null || stats.max == null) {
        throw new Error('stats must contain numeric min and max');
    }

    const colors = PALETTES[palette];
    const { min, max } = stats;
    const branch = (min < max)
        ? colorRamp(valueColumn, min, max, colors, scale)
        // A single value over the whole layer is a mask (glen-sdm's modelled
        // range), not one zoom level of a varying layer as in
        // buildFillColorExpression, where the neutral midpoint stays. Paint it
        // the top stop: the middle can vanish (bluered's is near-white) or
        // blend into an overlay beneath.
        : colors.at(-1);

    return [
        'case',
        ['==', ['get', valueColumn], null],
        'rgba(0,0,0,0)',
        branch,
    ];
}

/**
 * Pick a sensible default max extrusion height (metres) for a hex layer from
 * its bounding box: ~8% of the smaller ground span, so full-value hexes read
 * as visible towers without dwarfing a regional map or vanishing on a global
 * one. Falls back to a fixed value when bounds are unusable.
 *
 * @param {number[]} bounds - [w, s, e, n] in degrees.
 * @returns {number} metres.
 */
export function defaultExtrusionMaxHeight(bounds) {
    const FALLBACK = 50000;
    if (!Array.isArray(bounds) || bounds.length !== 4) return FALLBACK;
    const [w, s, e, n] = bounds;
    if (![w, s, e, n].every(v => typeof v === 'number' && isFinite(v))) return FALLBACK;
    const midLatRad = ((s + n) / 2) * Math.PI / 180;
    const widthM = Math.abs(e - w) * 111320 * Math.cos(midLatRad);
    const heightM = Math.abs(n - s) * 110540;
    const span = Math.min(widthM, heightM);
    if (!(span > 0)) return FALLBACK;
    return Math.max(1000, span * 0.08);
}

/**
 * Build a MapLibre `fill-extrusion-height` expression mirroring
 * {@link buildFillColorExpression}: a per-`res` `match` whose branches
 * interpolate each resolution's value domain onto [0, maxHeight]. This encodes
 * the same value as height that the fill-color encodes as hue, over the same
 * domain, so colour and height stay in lockstep.
 *
 * Null values → height 0; a collapsed range (min == max) → half height;
 * unknown resolutions → 0.
 *
 * @param {string} valueColumn - MVT feature property to encode.
 * @param {{by_res: Object<string, {min: number, max: number}>}} valueStats
 * @param {number} maxHeight - metres at the top of each resolution's domain.
 * @param {'linear'|'log'} [scale='linear'] - the fill's scale, so height and
 *   colour stay in lockstep
 * @returns {Array} MapLibre expression.
 */
export function buildHeightExpression(valueColumn, valueStats, maxHeight, scale = 'linear') {
    const byRes = valueStats && valueStats.by_res;
    if (!byRes || Object.keys(byRes).length === 0) {
        throw new Error('value_stats.by_res must contain at least one resolution');
    }
    const resKeys = Object.keys(byRes).sort((a, b) => Number(a) - Number(b));

    const branches = [];
    for (const resStr of resKeys) {
        const { min, max } = byRes[resStr];
        const branch = (min < max) ? heightRamp(valueColumn, min, max, maxHeight, scale) : maxHeight / 2;
        branches.push(Number(resStr), branch);
    }

    return [
        'case',
        ['==', ['get', valueColumn], null],
        0,
        ['match', ['get', 'res'], ...branches, 0],
    ];
}

/**
 * Flat single-resolution `fill-extrusion-height` expression — the GeoJSON
 * analogue of {@link buildHeightExpression}, matching
 * {@link buildFlatFillColorExpression}. Features carry no `res`, so interpolate
 * directly over one `{min, max}`.
 *
 * @param {string} valueColumn - Feature property to encode.
 * @param {{min: number, max: number}} stats - Single-resolution value range.
 * @param {number} maxHeight - metres at the top of the domain.
 * @param {'linear'|'log'} [scale='linear'] - the fill's scale
 * @returns {Array} MapLibre expression.
 */
export function buildFlatHeightExpression(valueColumn, stats, maxHeight, scale = 'linear') {
    if (!stats || stats.min == null || stats.max == null) {
        throw new Error('stats must contain numeric min and max');
    }
    const { min, max } = stats;
    const branch = (min < max) ? heightRamp(valueColumn, min, max, maxHeight, scale) : maxHeight / 2;

    return [
        'case',
        ['==', ['get', valueColumn], null],
        0,
        branch,
    ];
}
