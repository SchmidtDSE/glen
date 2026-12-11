/**
 * filter-tokens.js — A MapLibre filter that follows the controls: the
 * `{{TOKEN}}`s in it filled in with the controls' or the report's values.
 * A subject kind's boundary (subject-map.js, SchmidtDSE/glen#600) and a
 * catalog layer's default_filter (param-filters.js, SchmidtDSE/glen#604)
 * use the same rules.
 */

const TOKEN = /\{\{(\w+)\}\}/g;
const WHOLE = /^\{\{(\w+)\}\}$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * A boundary filter with the report's tokens put in. A string that is just
 * one token takes the token's value, as a number when it reads as one, since
 * MapLibre compares a number with a string as unequal. A token inside a
 * longer string is put in as text. Tokens it does not know stay as written.
 */
export function expandFilter(filter, tokens = {}) {
    if (typeof filter === 'string') {
        const whole = filter.match(WHOLE);
        if (whole) {
            if (!(whole[1] in tokens)) return filter;
            const v = String(tokens[whole[1]]).trim();
            return NUMBER.test(v) ? Number(v) : v;
        }
        return filter.replace(TOKEN, (m, k) => (k in tokens ? String(tokens[k]) : m));
    }
    if (Array.isArray(filter)) return filter.map(x => expandFilter(x, tokens));
    if (filter && typeof filter === 'object') return Object.fromEntries(Object.entries(filter).map(([k, v]) => [k, expandFilter(v, tokens)]));
    return filter;
}

/** Whether a boundary filter uses any token, so it must follow them. */
export function filterUsesTokens(filter) {
    return JSON.stringify(filter ?? null).includes('{{');
}
