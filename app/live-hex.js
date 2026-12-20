/**
 * live-hex.js — Hex layers whose SQL uses the controls' {{TOKEN}}s and is
 * rebuilt when the reader changes one (SchmidtDSE/glen#426), so the map and
 * the charts change together.
 *
 * A live hex layer is the SQL and styling of a `register_hex_tiles` +
 * `add_hex_tile_layer` pair. glen runs `register_hex_tiles` itself, at the
 * current settings, and draws the tiles; when a control the SQL uses changes,
 * it builds the tiles again and points the same layer at them, so the layer
 * keeps its id, its row in the layer panel and whether it is shown. Its colour
 * scale follows the new values.
 *
 * Changes are debounced, and a build a newer one overtook is dropped. A layer
 * the reader removed stops updating.
 *
 * A layer an app's config lists may carry `when`, as a chart does: at other
 * settings its row is hidden and its hexes are off the map, and its tiles are
 * not built until it applies again.
 *
 * In an app with a report, the SQL takes the report's tokens as a section's
 * queries do (SchmidtDSE/glen#626): the subject's `{{ID}}`, `{{NAME}}`,
 * `{{KIND}}`, `{{CELLS}}` and `{{RES}}`, the app's own `tokens` and the
 * controls'. The layer is built again whenever its SQL comes out different,
 * after a new subject or a control, and its `when` may name the subject's
 * `kind` and `tab`. A layer whose SQL needs a subject waits, row hidden,
 * until one is chosen.
 */

import { tokensIn, expand, matchesWhen } from './params.js';
import { chooseHexScale, hexColourStats } from './hex-tools.js';

export const DEBOUNCE_MS = 800;

/** The id a live hex layer is drawn under: `hex-<id>`. */
export function liveHexId(id) {
    const s = String(id ?? '');
    return s.startsWith('hex-') ? s : `hex-${s}`;
}

/** The first JSON object in a tool's text result, or the object itself. */
export function parseToolObject(raw) {
    if (raw && typeof raw === 'object') return raw;
    const text = String(raw ?? '');
    const i = text.indexOf('{');
    const j = text.lastIndexOf('}');
    if (i < 0 || j < i) return null;
    try { return JSON.parse(text.slice(i, j + 1)); } catch { return null; }
}

export class LiveHexLayers {
    /**
     * @param {Object} opts
     * @param {Object} opts.map - MapManager (addHexTileLayer, updateHexTileLayer, setLayerStatus, layers)
     * @param {(sql: string, agg: string) => Promise<Object>} opts.register - runs register_hex_tiles, returns its result object
     * @param {(args: Object) => Promise<Object>} opts.resolve - resolveHexMetadata: value column, stats and bounds for a tile URL
     * @param {() => Object|null} [opts.params] - the controls' ParamBus
     * @param {() => Object|null} [opts.report] - the report, whose tokens the SQL may use
     * @param {number} [opts.debounceMs]
     */
    constructor({ map, register, resolve, params = null, report = null, debounceMs = DEBOUNCE_MS }) {
        this.map = map;
        this.register = register;
        this.resolve = resolve;
        this.params = params;
        this.report = report || (() => null);
        this.debounceMs = debounceMs;
        this.layers = new Map();   // layer id → { spec, used, seq, timer, added }
        this._unsub = null;
        this._reportUnsub = null;
    }

    /** The tokens the SQL may use: the report's, which hold the controls', else the controls'. */
    tokens() {
        const report = this.report();
        if (report) {
            try { return report.tokens(); } catch (err) { console.warn('[hex] report tokens:', err.message); }
        }
        return this.params?.()?.tokens() || {};
    }

    /** The layer's SQL at the current settings, or null while a token it needs is unbound. */
    sqlOf(e, tokens = this.tokens()) {
        return e.used.size && this.unbound(e, tokens).length ? null : (e.used.size ? expand(e.spec.sql, tokens, 'sql') : e.spec.sql);
    }

    /**
     * The tokens the layer's SQL uses that nothing binds now, directly or in
     * a token's value (the report leaves `{{CELLS}}` as written in the app's
     * tokens until a subject is chosen).
     */
    unbound(e, tokens = this.tokens()) {
        const has = (t) => Object.prototype.hasOwnProperty.call(tokens, t);
        const out = new Set([...e.used].filter(t => !has(t)));
        for (const t of e.used) if (has(t)) for (const inner of tokensIn(String(tokens[t]))) if (!has(inner)) out.add(inner);
        return [...out];
    }

    /**
     * Draw a live hex layer, or redraw one with the same id from a new spec.
     * @param {Object} spec - add_hex_tile_layer's styling arguments, with `sql`,
     *   optional `agg` (register_hex_tiles' aggregation) and `layer_id`
     * @returns {Promise<Object>} add_hex_tile_layer's result, with `live` and `tokens`
     */
    async add(spec) {
        if (!spec?.sql) return { success: false, error: 'A live hex layer needs sql.' };
        if (spec.layer_id == null || !/^[A-Za-z0-9_-]+$/.test(String(spec.layer_id))) {
            return { success: false, error: 'layer_id takes letters, digits, "_" and "-".' };
        }
        const id = liveHexId(spec.layer_id);
        const used = tokensIn(spec.sql);
        const bus = used.size ? this.params?.() : null;
        if (used.size && !bus && !this.report()) {
            return { success: false, error: `sql uses ${[...used].map(t => `{{${t}}}`).join(', ')}, but this app has no controls or report to set them.` };
        }
        const prev = this.layers.get(id);
        if (prev?.timer) clearTimeout(prev.timer);
        const when = spec.when && typeof spec.when === 'object' ? spec.when : null;
        const entry = { spec, used, when, seq: prev?.seq || 0, timer: null, added: !!this.map.layers?.has(id), stale: false, hiddenByWhen: prev?.hiddenByWhen || false, wasVisible: prev?.wasVisible ?? true };
        this.layers.set(id, entry);
        if (used.size || when) this._subscribe();
        if (!used.size && !when) entry.lastSql = spec.sql;
        if (!this.applies(id)) {
            // built when it is next shown
            entry.stale = true;
            this._applyWhen(id);
            const missing = this.unbound(entry);
            if (this._whenHolds(entry) && !this.report()) {
                this.layers.delete(id);
                return { success: false, error: `sql uses ${missing.map(t => `{{${t}}}`).join(', ')}, which no control binds.` };
            }
            const note = this._whenHolds(entry)
                ? `Not drawn yet: its sql uses ${missing.map(t => `{{${t}}}`).join(', ')}, which nothing binds now. The report binds its subject's tokens once a subject is chosen; the layer is built then.`
                : 'Not drawn at the current settings, because of the layer\'s `when`; it is built when they match.';
            return { success: true, layer_id: id, deferred: true, note };
        }
        this._applyWhen(id);
        // A first build has no row to mark busy: a placeholder stands in the
        // layer list until the layer is drawn, so the reader sees it coming.
        const first = !entry.added;
        if (first) this.map.showPendingLayer?.(id, spec.display_name || spec.layer_id);
        const res = await this.build(id);
        if (first) this.map.clearPendingLayer?.(id, res.success ? null : res.error);
        if (!res.success && !entry.added) this.layers.delete(id);
        return { ...res, ...(used.size && res.success && { live: true, tokens: [...used] }) };
    }

    has(id) {
        return this.layers.has(liveHexId(id));
    }

    /** Whether a layer is drawn at the current settings: its `when` holds and every token its SQL uses is bound. */
    applies(id) {
        const e = this.layers.get(id);
        if (!e) return true;
        return this._whenHolds(e) && this.sqlOf(e) !== null;
    }

    _whenHolds(e) {
        if (!e.when) return true;
        const bus = this.params?.();
        const report = this.report();
        // the report's `when`, for a section: the controls, the subject's kind and tab
        if (report) return report.applies({ when: e.when }, { menu: false });
        return !bus || matchesWhen(e.when, bus.params, bus.values, bus.context);
    }

    /**
     * Hide a layer whose `when` stopped holding, row and hexes, or bring it
     * back as it was, building it if a change it missed made it stale.
     */
    _applyWhen(id) {
        const e = this.layers.get(id);
        if (!e) return;
        const shown = this.applies(id);
        const onMap = e.added && this.map.layers?.has(id);
        if (!shown && !e.hiddenByWhen && onMap) {
            e.wasVisible = this.map.layers.get(id)?.visible !== false;
            if (e.wasVisible) this.map.hideLayer?.(id);
            this.map.setLayerRowHidden?.(id, true);
            e.hiddenByWhen = true;
        } else if (shown && e.hiddenByWhen) {
            e.hiddenByWhen = false;
            if (onMap) {
                this.map.setLayerRowHidden?.(id, false);
                if (e.wasVisible) this.map.showLayer?.(id, { raise: false });
            }
        }
        if (shown && e.stale) this._schedule(id);
    }

    untrack(id) {
        const e = this.layers.get(liveHexId(id));
        if (e?.timer) clearTimeout(e.timer);
        this.layers.delete(liveHexId(id));
    }

    /** The live layers, for get_map_state. */
    describe() {
        return [...this.layers].map(([id, e]) => ({ layer_id: id, tokens: [...e.used], ...(e.when && { when: e.when, shown: this.applies(id) }) }));
    }

    _subscribe() {
        const bus = this.params?.();
        if (!this._unsub && bus) {
            const offTokens = bus.subscribe(() => this._changed());
            const offContext = bus.onContext?.(() => this._changed());
            this._unsub = () => { offTokens?.(); offContext?.(); };
        }
        const report = this.report();
        if (!this._reportUnsub && report) {
            const offs = [report.subscribe(() => this._changed()), report.onKind?.(() => this._changed()), report.onTab?.(() => this._changed())];
            this._reportUnsub = () => offs.forEach(f => f?.());
        }
    }

    /** Settings changed: a layer whose SQL now comes out different is built again. */
    _changed() {
        const tokens = this.tokens();
        for (const [id, e] of this.layers) {
            const sql = this.sqlOf(e, tokens);
            if (sql !== null && sql !== e.lastSql) e.stale = true;
            this._applyWhen(id);
        }
    }

    _schedule(id) {
        const e = this.layers.get(id);
        if (!e) return;
        // the reader removed it: stop updating
        if (e.added && !this.map.layers?.has(id)) { this.untrack(id); return; }
        if (e.timer) clearTimeout(e.timer);
        e.stale = false;
        if (e.added) this.map.setLayerStatus?.(id, { busy: true });
        e.timer = setTimeout(() => {
            e.timer = null;
            // hidden while it waited: build when it is next shown
            if (!this.applies(id)) { e.stale = true; this.map.setLayerStatus?.(id, {}); return; }
            this.build(id);
        }, this.debounceMs);
    }

    /** Build the layer's tiles at the current settings and draw them. */
    async build(id) {
        const e = this.layers.get(id);
        if (!e) return { success: false, error: `No live hex layer ${id}.` };
        const seq = ++e.seq;
        const stale = () => this.layers.get(id) !== e || e.seq !== seq;
        const fail = (error) => {
            if (!stale()) this.map.setLayerStatus?.(id, { error });
            return { success: false, error };
        };
        if (e.added) this.map.setLayerStatus?.(id, { busy: true });
        const { spec } = e;
        let sql;
        try {
            sql = e.used.size ? expand(spec.sql, this.tokens(), 'sql') : spec.sql;
        } catch (err) {
            return fail(err.message);
        }
        e.lastSql = sql;
        let reg;
        try {
            reg = await this.register(sql, spec.agg || 'COUNT');
        } catch (err) {
            return fail(`register_hex_tiles failed: ${err.message}`);
        }
        if (stale()) return { success: true, superseded: true };
        if (!reg || reg.status === 'failed' || reg.error) return fail(`register_hex_tiles failed: ${reg?.error || 'no result'}`);
        const tileUrl = reg.tile_url_template || reg.tile_url;
        if (!tileUrl) return fail('register_hex_tiles returned no tile URL.');
        const meta = await this.resolve({
            tile_url: tileUrl,
            value_column: spec.value_column,
            ...(reg.value_stats && spec.value_column && reg.value_stats[spec.value_column] && { value_stats: reg.value_stats[spec.value_column] }),
            ...(Array.isArray(reg.bounds) && { bounds: reg.bounds }),
        });
        if (stale()) return { success: true, superseded: true };
        if (meta.error) return fail(meta.error);
        const colour = hexColourStats(meta.valueStats, { range: spec.range, agg: spec.agg || meta.agg || 'COUNT' });
        if (colour.error) return fail(colour.error);
        const valueStats = colour.valueStats;
        let res;
        if (e.added && this.map.layers?.has(id)) {
            res = this.map.updateHexTileLayer(id, { tileUrl, valueColumn: meta.valueColumn, valueStats, scale: chooseHexScale(spec.scale, meta.valueStats) });
        } else if (e.added) {
            // removed by the reader while it was being built
            this.untrack(id);
            return { success: false, error: `Hex layer ${id} was removed.` };
        } else {
            res = this.map.addHexTileLayer({
                layerId: id,
                tileUrl,
                valueColumn: meta.valueColumn,
                valueStats,
                bounds: meta.bounds,
                layerName: meta.layerName,
                palette: spec.palette || 'viridis',
                opacity: spec.opacity ?? 0.7,
                displayName: spec.display_name || `Hex: ${meta.valueColumn}`,
                fitBounds: spec.fit_bounds !== false,
                extrude: spec.extrude === true,
                extrudeMaxHeight: spec.extrude_max_height,
                scale: chooseHexScale(spec.scale, meta.valueStats),
            });
            if (res?.success) {
                e.added = true;
                this._applyWhen(id);   // its `when` may have stopped holding while it was built
            }
        }
        if (!res?.success) return fail(res?.error || 'Could not draw the hex layer.');
        this.map.setLayerStatus?.(id, {});
        return res;
    }
}

