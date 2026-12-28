/**
 * param-filters.js — A map layer that follows the controls (SchmidtDSE/glen#572,
 * docs/design/v5-subjects.md), as glen-charts' overlay `param_filters` do: the
 * conserved-areas layer shows only the land of the manager the reader chose.
 *
 *   "param_filters": [
 *     { "param": "manager", "property": "MNG_AG_LEV", "values": "levels" },
 *     { "param": "agency",  "property": "MNG_AGENCY", "values": "agencies" }
 *   ]
 *
 * Each entry keeps the features whose tile property is among the chosen
 * options' values: each option's own value, or with `values` the named field of
 * each option (a value or a list). An entry does nothing where its control does
 * not apply (`when`), where its `any` option is chosen, or where a chosen option
 * has no `values` field, so an "All" option shows every feature. Entries that
 * apply are combined. The properties must be in the tiles.
 *
 * A layer's default_filter may also use the controls' tokens, for a filter
 * the entries cannot write, such as a threshold (SchmidtDSE/glen#604):
 *
 *   "default_filter": ["<=", ["get", "dist_max_km"], "{{WIDTH}}"]
 *
 * It is filled in with the controls' values (filter-tokens.js) and joins the
 * entries' filter, so it changes with the controls and combines with a filter
 * the agent or reader sets. Its tokens are the page's scope's (app/scope.js,
 * SchmidtDSE/glen#667): the report's, the subject's among them, in an app with
 * a report. A filter whose tokens are not all bound yet shows every feature.
 */

import { optionValue, matchesWhen } from './params.js';
import { expandFilter } from './filter-tokens.js';

/**
 * The MapLibre filter the controls give a layer, or null for every feature.
 * @param {Object[]} entries - the layer's param_filters
 * @param {Object[]} params - the controls (ParamBus.params)
 * @param {Object} values - their values (ParamBus.values)
 * @param {Object} [context] - the subject's kind and tab, for a control's `when`
 * @returns {Array|null}
 */
export function paramFilterExpr(entries, params, values, context = null) {
    const parts = [];
    for (const e of Array.isArray(entries) ? entries : []) {
        const p = params.find(x => x.id === e?.param);
        if (!p || !e.property) continue;
        if (!matchesWhen(p.when, params, values, context)) continue;
        const chosen = [].concat(values[p.id] ?? []);
        if (!chosen.length) continue;
        if (p.any != null && chosen.some(v => String(v) === String(p.any))) continue;
        const keep = [];
        let all = false;
        for (const v of chosen) {
            const o = p.options?.find(x => String(optionValue(x)) === String(v));
            if (e.values) {
                const field = o && typeof o === 'object' ? o[e.values] : undefined;
                if (field === undefined || field === null) { all = true; break; }
                keep.push(...[].concat(field));
            } else {
                keep.push(v);
            }
        }
        if (all || !keep.length) continue;
        parts.push(['in', ['get', String(e.property)], ['literal', keep]]);
    }
    if (!parts.length) return null;
    return parts.length === 1 ? parts[0] : ['all', ...parts];
}

/**
 * Keep every layer with param_filters, a default_filter with tokens or an
 * imagery date window in step with the scope.
 * @param {Object} map - MapManager
 * @param {Object} scope - the page's Scope (app/scope.js)
 */
export function bindParamFilters(map, scope) {
    const last = new Map();   // layer id → the filter it was given, as JSON
    const apply = () => {
        const tokens = scope.tokens();
        const bus = scope.params;
        // an imagery layer's date window may use the tokens (SchmidtDSE/glen#641);
        // one still loading takes them when it is ready
        map._pendingTokens = tokens;
        map._paramBus = bus;
        for (const [id, state] of map.layers || []) {
            state.imagery?.bindControls?.(bus);
            state.imagery?.setTokens?.(tokens);
            if (!state.paramFilters && !state.tokenFilter) continue;
            const parts = [
                state.paramFilters && bus ? paramFilterExpr(state.paramFilters, bus.params, bus.values, scope.context()) : null,
                state.tokenFilter && !scope.unbound(JSON.stringify(state.tokenFilter), tokens).length ? expandFilter(state.tokenFilter, tokens) : null,
            ].filter(Boolean);
            const expr = parts.length > 1 ? ['all', ...parts] : (parts[0] || null);
            // the subject changed but not this filter: leave the layer be
            const key = JSON.stringify(expr);
            if (last.get(id) === key) continue;
            last.set(id, key);
            map.applyParamFilter(id, expr);
        }
    };
    apply();
    return scope.subscribe(apply);
}
