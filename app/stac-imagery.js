/**
 * stac-imagery.js — True-colour imagery found by a STAC API search
 * (SchmidtDSE/glen#641): the scenes of a collection, such as Sentinel-2's
 * `visual` assets on Element84's Earth Search, over the visible extent and a
 * date window, under a cloud limit, each drawn through TiTiler as a raster
 * source bounded to its own footprint, the clearest on top. Nothing is
 * imported into the catalog, and no library is added: the search is one
 * POST from the browser, and the scenes are ordinary MapLibre raster layers.
 *
 * Ideas taken from opengeos/maplibre-gl-raster (MIT): a cap on the scenes
 * drawn at once with a minimum zoom below which none are, culling to the
 * view, and sorting the search by `eo:cloud_cover`.
 *
 * The rules are plain functions, tested in test/stac-imagery.test.js; the
 * StacImagery class owns the scenes' sources and layers on the map.
 */

import { expandFilter } from './filter-tokens.js';

const DAY_MS = 24 * 3600 * 1000;

export const IMAGERY_DEFAULTS = {
    asset: 'visual',
    max_cloud: 20,
    min_zoom: 8,
    max_items: 48,
    search_limit: 100,
    window_days: 30,
};

/**
 * The STAC API that serves a collection: the entry's own `api`, else the
 * collection's `root` link, else its URL less `/collections/<id>`.
 */
export function searchApi(collection, url, api) {
    if (api) return String(api).replace(/\/$/, '');
    const root = (collection?.links || []).find(l => l.rel === 'root')?.href;
    if (root) return new URL(root, url).href.replace(/\/(catalog\.json)?$/, '');
    return String(url).replace(/\/collections\/[^/]+\/?$/, '');
}

function isDate(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function iso(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

/**
 * A date window in the RFC 3339 form a STAC API takes. "2018-05-01/2018-05-31"
 * covers both days whole; a single date is the `windowDays` centred on it;
 * an end may be open (".."). Returns null for what it cannot read.
 */
export function dateWindow(datetime, windowDays = IMAGERY_DEFAULTS.window_days) {
    if (datetime == null || datetime === '') return null;
    const s = String(datetime).trim();
    const end = (v) => (isDate(v) ? `${v}T23:59:59Z` : v);
    const start = (v) => (isDate(v) ? `${v}T00:00:00Z` : v);
    const ok = (v) => v === '..' || !Number.isNaN(Date.parse(v));
    if (s.includes('/')) {
        const [a, b] = s.split('/').map(x => x.trim());
        if (!a || !b || !ok(a) || !ok(b) || (a === '..' && b === '..')) return null;
        return `${start(a)}/${end(b)}`;
    }
    const t = Date.parse(s);
    if (Number.isNaN(t)) return null;
    const half = Math.max(0, Number(windowDays) || 0) / 2 * DAY_MS;
    return `${start(iso(t - half))}/${end(iso(t + half))}`;
}

/** The window as the reader reads it: "1 May – 31 May 2018". */
export function windowLabel(window) {
    if (!window) return '';
    const fmt = (v, year) => (v === '..' ? '…' : new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }), timeZone: 'UTC' }));
    const [a, b] = window.split('/');
    const sameYear = a !== '..' && b !== '..' && a.slice(0, 4) === b.slice(0, 4);
    return `${fmt(a, !sameYear)} – ${fmt(b, true)}`;
}

/**
 * The search request: the collection over `bbox` in the window, under the
 * cloud limit, clearest first.
 */
export function searchBody({ collection, bbox, datetime, maxCloud, limit }) {
    const body = {
        collections: [collection],
        bbox: bbox.map(v => Math.round(v * 1e5) / 1e5),
        limit,
        sortby: [{ field: 'properties.eo:cloud_cover', direction: 'asc' }],
    };
    if (datetime) body.datetime = datetime;
    if (maxCloud != null) body.query = { 'eo:cloud_cover': { lt: Number(maxCloud) } };
    return body;
}

/**
 * Where a scene lies, so the scenes of one place can be told apart from
 * other places': its grid cell (Sentinel-2's MGRS tile, Landsat's path and
 * row), else its rounded footprint.
 */
export function footprintKey(item) {
    const p = item.properties || {};
    if (p['grid:code']) return p['grid:code'];
    if (p['s2:mgrs_tile']) return `MGRS-${p['s2:mgrs_tile']}`;
    if (p['mgrs:utm_zone'] != null) return `MGRS-${p['mgrs:utm_zone']}${p['mgrs:latitude_band'] || ''}${p['mgrs:grid_square'] || ''}`;
    if (p['landsat:wrs_path'] != null) return `WRS-${p['landsat:wrs_path']}-${p['landsat:wrs_row']}`;
    return (item.bbox || []).map(v => Number(v).toFixed(2)).join(',') || item.id;
}

function cloud(item) {
    const c = Number(item.properties?.['eo:cloud_cover']);
    return Number.isFinite(c) ? c : 101;
}

/**
 * The scenes to draw, clearest on top first. One scene a place a day (a
 * catalog may list a day's scene twice, processed twice); then the clearest
 * scene of every place before the second-clearest of any, so the view is
 * covered before its gaps are filled; at most `maxItems`.
 * @param {Array} items - the search's features
 * @param {string} asset - the asset key to draw
 * @returns {Array<{id, href, bbox, date, cloud, place}>}
 */
export function pickScenes(items, { asset = IMAGERY_DEFAULTS.asset, maxItems = IMAGERY_DEFAULTS.max_items } = {}) {
    const byPlace = new Map();
    const seen = new Set();
    const sorted = [...(items || [])].sort((a, b) => cloud(a) - cloud(b));
    for (const item of sorted) {
        const href = item.assets?.[asset]?.href;
        if (!href || !/^https?:/.test(href) || !Array.isArray(item.bbox) || item.bbox.length < 4) continue;
        const place = footprintKey(item);
        const date = String(item.properties?.datetime || '').slice(0, 10);
        const key = `${place}|${date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!byPlace.has(place)) byPlace.set(place, []);
        const bb = item.bbox.length === 6 ? [item.bbox[0], item.bbox[1], item.bbox[3], item.bbox[4]] : item.bbox.slice(0, 4);
        byPlace.get(place).push({ id: String(item.id), href, bbox: bb, date, cloud: cloud(item) > 100 ? null : cloud(item), place });
    }
    const out = [];
    const lists = [...byPlace.values()];
    for (let round = 0; out.length < maxItems; round++) {
        let any = false;
        for (const list of lists) {
            if (list[round]) {
                any = true;
                out.push(list[round]);
                if (out.length >= maxItems) break;
            }
        }
        if (!any) break;
    }
    return out;
}

/**
 * The area to search for a view: the view's bounds padded by a quarter on
 * each side, so a small pan stays inside it, held to the globe.
 */
export function searchBbox([w, s, e, n], pad = 0.25) {
    const dx = (e - w) * pad;
    const dy = (n - s) * pad;
    return [Math.max(-180, w - dx), Math.max(-85, s - dy), Math.min(180, e + dx), Math.min(85, n + dy)];
}

/** Whether `inner` lies within `outer`. */
export function contains(outer, inner) {
    return !!outer && inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

/**
 * One imagery layer on the map: searches as the view settles, and keeps a
 * raster source per scene beneath an anchor layer that holds the layer's
 * place in the draw order.
 */
export class StacImagery {
    /**
     * @param {Object} map - MapLibre map
     * @param {Object} o
     * @param {string} o.layerId
     * @param {string} o.anchorId - the layer the scenes are drawn beneath
     * @param {string} o.api - STAC API root
     * @param {string} o.collection - the collection's id in the API
     * @param {Function} o.tileUrl - a scene's COG URL to its tile URL template
     * @param {Object} [o.settings] - asset, datetime, max_cloud, min_zoom, max_items, search_limit, window_days, opacity
     * @param {Function} [o.onStatus] - ({ busy, note, error }) for the layer's row
     * @param {Function} [o.fetch]
     */
    constructor(map, o) {
        this.map = map;
        this.layerId = o.layerId;
        this.anchorId = o.anchorId;
        this.api = o.api;
        this.collection = o.collection;
        this.tileUrl = o.tileUrl;
        this.s = { ...IMAGERY_DEFAULTS, ...(o.settings || {}) };
        this.template = this.s.datetime ?? null;
        this.datetime = this.template;
        this.tokens = {};
        this.onStatus = o.onStatus || (() => {});
        this.fetch = o.fetch || ((...a) => fetch(...a));
        this.opacity = this.s.opacity ?? 1;
        this.visible = false;
        this.scenes = [];         // drawn, clearest first
        this.layers = new Map();  // scene id → { sourceId, mapLayerId }
        this.searched = null;     // { bbox, window } of the scenes now drawn
        this._seq = 0;
        this._timer = null;
        this._onMove = () => this._schedule();
        this.map.on?.('moveend', this._onMove);
    }

    get safe() {
        return this.layerId.replace(/[^\w-]/g, '-');
    }

    /** The window searched now, in RFC 3339, or null when it has none. */
    get window() {
        const v = this.datetime == null ? null : expandFilter(String(this.datetime), this.tokens);
        if (typeof v === 'string' && v.includes('{{')) return null;
        return dateWindow(v, this.s.window_days);
    }

    setVisible(on) {
        this.visible = !!on;
        for (const { mapLayerId } of this.layers.values()) {
            if (this.map.getLayer(mapLayerId)) this.map.setLayoutProperty(mapLayerId, 'visibility', on ? 'visible' : 'none');
        }
        if (on) this.refresh();
        else this.onStatus({});
    }

    /** The controls' values, for `{{tokens}}` in the date window. */
    setTokens(tokens) {
        const before = this.window;
        this.tokens = { ...(tokens || {}) };
        if (this.window !== before) this.refresh();
    }

    /**
     * The agent's set_time: a date (the window centred on it) or a
     * "start/end" range. `play` and `speed` do not apply.
     */
    setTime({ date } = {}) {
        if (date) {
            if (!dateWindow(date, this.s.window_days)) return { success: false, error: `Could not read the date "${date}". Give YYYY-MM-DD, or a range YYYY-MM-DD/YYYY-MM-DD.` };
            this.datetime = date;
            this.refresh();
        }
        return { success: true };
    }

    /** raster-* paint for every scene, from set_style. */
    setPaint(props) {
        const ok = Object.fromEntries(Object.entries(props || {}).filter(([k]) => k.startsWith('raster-')));
        if ('raster-opacity' in ok) this.opacity = ok['raster-opacity'];
        this.paint = { ...(this.paint || {}), ...ok };
        for (const { mapLayerId } of this.layers.values()) {
            for (const [k, v] of Object.entries(ok)) this.map.setPaintProperty(mapLayerId, k, v);
        }
        return Object.keys(ok);
    }

    describe() {
        const w = this.window;
        return {
            date_window: w ? windowLabel(w) : null,
            datetime: w,
            max_cloud: this.s.max_cloud,
            min_zoom: this.s.min_zoom,
            scenes: this.scenes.map(s => ({ id: s.id, date: s.date, cloud_cover: s.cloud })),
            ...(this.map.getZoom?.() < this.s.min_zoom && { note: `Imagery is searched from zoom ${this.s.min_zoom}; zoom in to see it.` }),
        };
    }

    _schedule() {
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.refresh(), 300);
    }

    /** Search the view, if it is not already covered, and draw what it finds. */
    async refresh() {
        if (!this.visible || this.destroyed) return;
        const zoom = this.map.getZoom();
        if (zoom < this.s.min_zoom) {
            this._apply([]);
            this.searched = null;
            this.onStatus({ note: `Zoom in to see imagery (from zoom ${this.s.min_zoom}).` });
            return;
        }
        const window = this.window;
        if (!window) {
            this._apply([]);
            this.onStatus({ note: 'Choose dates to see imagery.' });
            return;
        }
        const b = this.map.getBounds();
        const view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        if (this.searched && this.searched.window === window && contains(this.searched.bbox, view)) return;
        const bbox = searchBbox(view);
        const seq = ++this._seq;
        this.onStatus({ busy: true });
        try {
            const items = await this._search(bbox, window);
            if (seq !== this._seq || this.destroyed) return;
            const scenes = pickScenes(items, { asset: this.s.asset, maxItems: this.s.max_items });
            this.searched = { bbox, window };
            this._apply(scenes);
            const cloudy = this.s.max_cloud != null ? ` under ${this.s.max_cloud}% cloud` : '';
            this.onStatus(scenes.length
                ? { note: `${scenes.length} scene${scenes.length === 1 ? '' : 's'}${cloudy}, ${windowLabel(window)}.` }
                : { note: `No scenes${cloudy} here, ${windowLabel(window)}.` });
        } catch (err) {
            if (seq !== this._seq) return;
            console.warn(`[imagery] ${this.layerId}: search failed:`, err);
            this.onStatus({ error: `The imagery search failed: ${err.message}` });
        }
    }

    async _search(bbox, datetime) {
        const body = searchBody({ collection: this.collection, bbox, datetime, maxCloud: this.s.max_cloud, limit: this.s.search_limit });
        const post = (b) => this.fetch(`${this.api}/search`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/geo+json' },
            body: JSON.stringify(b),
        });
        let r = await post(body);
        // An API without the sort or query extension refuses them: ask
        // without, and sort and filter here.
        if (r.status === 400 || r.status === 422) {
            const { sortby, query, ...plain } = body;
            r = await post(plain);
        }
        if (!r.ok) throw new Error(`${r.status} from ${this.api}`);
        const data = await r.json();
        const max = this.s.max_cloud;
        return (data.features || []).filter(f => max == null || !(Number(f.properties?.['eo:cloud_cover']) >= max));
    }

    /** Remove the layers of scenes no longer drawn. */
    _dropStale() {
        const want = new Set(this.scenes.map(s => s.id));
        for (const [id, l] of this.layers) {
            if (want.has(id)) continue;
            if (this.map.getLayer(l.mapLayerId)) this.map.removeLayer(l.mapLayerId);
            if (this.map.getSource(l.sourceId)) this.map.removeSource(l.sourceId);
            this.layers.delete(id);
        }
    }

    /**
     * Keep a layer for each scene, clearest on top. Scenes no longer wanted
     * stay beneath the new ones until the map has drawn them, so a new
     * window or a pan never shows the bare basemap while tiles load; with no
     * scenes to draw they go at once.
     */
    _apply(scenes) {
        const deferred = scenes.length > 0 && typeof this.map.once === 'function';
        if (!deferred) {
            this.scenes = scenes;
            this._dropStale();
        }
        for (const s of scenes) {
            if (this.layers.has(s.id)) continue;
            const key = `${this.safe}-${s.id.replace(/[^\w-]/g, '-')}`;
            const sourceId = `src-imagery-${key}`;
            const mapLayerId = `layer-imagery-${key}`;
            this.map.addSource(sourceId, { type: 'raster', tiles: [this.tileUrl(s.href)], tileSize: 256, bounds: s.bbox });
            this.map.addLayer({
                id: mapLayerId, type: 'raster', source: sourceId,
                layout: { visibility: this.visible ? 'visible' : 'none' },
                paint: { 'raster-opacity': this.opacity, 'raster-fade-duration': 300, ...(this.paint || {}) },
            }, this.map.getLayer(this.anchorId) ? this.anchorId : undefined);
            this.layers.set(s.id, { sourceId, mapLayerId });
        }
        // Each moved just beneath the anchor in turn, so the clearest ends on
        // top, and every scene kept from before ends below them.
        if (this.map.getLayer(this.anchorId)) {
            for (const s of [...scenes].reverse()) this.map.moveLayer(this.layers.get(s.id).mapLayerId, this.anchorId);
        }
        this.scenes = scenes;
        if (deferred) this.map.once('idle', () => { if (!this.destroyed) this._dropStale(); });
    }

    destroy() {
        this.destroyed = true;
        clearTimeout(this._timer);
        this.map.off?.('moveend', this._onMove);
        this.scenes = [];
        this._dropStale();
    }
}
