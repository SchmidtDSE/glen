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
import { validValue } from './params.js';

const DAY_MS = 24 * 3600 * 1000;

export const IMAGERY_DEFAULTS = {
    asset: 'visual',
    max_cloud: 20,
    min_zoom: 8,
    max_items: 48,
    search_limit: 100,
    window_days: 30,
    prefer: 'cloud',
};

/**
 * How long scenes a new search replaced may stay beneath the new ones while
 * their tiles load, at most: a map with an animated layer redraws every
 * frame and never goes idle (SchmidtDSE/glen#641).
 */
export const STALE_SCENES_MS = 4000;

/**
 * The same for a mosaic (SchmidtDSE/glen#658): the server reads every scene
 * under a tile before it answers, several seconds a tile the first time.
 */
export const STALE_MOSAIC_MS = 30000;

/** A mosaic tile of a low zoom reads many scenes, so it starts closer in. */
export const MOSAIC_MIN_ZOOM = 9;

/** Pixels across a mosaic tile: one search a tile, so fewer, larger tiles. */
const MOSAIC_TILE_SIZE = 512;

/**
 * The tile URL template of a mosaic (SchmidtDSE/glen#658): a titiler-stacapi
 * server searches the STAC API under each tile, by the collection, dates,
 * cloud limit and order here, and mosaics what it finds. `render` is that
 * server's own parameters, a list repeated, so its expressions and colormaps
 * need no code here.
 */
export function mosaicTileUrl({ url, collection, window, maxCloud, sortby, render }) {
    const q = new URLSearchParams({ datetime: window });
    if (maxCloud != null) q.set('filter', `eo:cloud_cover<${Number(maxCloud)}`);
    if (sortby) q.set('sortby', sortby);
    q.set('tilesize', MOSAIC_TILE_SIZE);
    for (const [k, v] of Object.entries(render)) {
        q.delete(k);
        for (const one of [v].flat()) if (one != null) q.append(k, one);
    }
    return `${String(url).replace(/\/$/, '')}/collections/${encodeURIComponent(collection)}/tiles/WebMercatorQuad/{z}/{x}/{y}.png?${q}`;
}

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

const YEAR = /^\d{4}$/;
const MONTH = /^\d{4}-\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const TOKEN = /\{\{(\w+)\}\}/g;

function iso(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

/** Whether YYYY-MM-DD is a day of the calendar: Date.parse takes 30 February as 2 March. */
function realDay(d) {
    const t = Date.parse(`${d}T00:00:00Z`);
    return !Number.isNaN(t) && iso(t) === d;
}

/** The first instant of a year, month, day or RFC 3339 time, ".." as it is, or null. */
function startOf(v) {
    if (v === '..') return v;
    if (YEAR.test(v)) return `${v}-01-01T00:00:00Z`;
    if (MONTH.test(v)) return realDay(`${v}-01`) ? `${v}-01T00:00:00Z` : null;
    if (DAY.test(v)) return realDay(v) ? `${v}T00:00:00Z` : null;
    // RFC 3339, as STAC takes it, has seconds: "12:00Z" is sent as "12:00:00Z"
    if (STAMP.test(v) && realDay(v.slice(0, 10)) && !Number.isNaN(Date.parse(v))) return v.replace(/T(\d{2}:\d{2})(?=Z|[+-])/, 'T$1:00');
    return null;
}

/** The last instant of a year, month, day or RFC 3339 time, ".." as it is, or null. */
function endOf(v) {
    if (v === '..') return v;
    if (YEAR.test(v)) return `${v}-12-31T23:59:59Z`;
    if (MONTH.test(v)) {
        if (!realDay(`${v}-01`)) return null;
        const [y, m] = v.split('-').map(Number);
        return `${iso(Date.UTC(y, m, 0))}T23:59:59Z`;
    }
    if (DAY.test(v)) return realDay(v) ? `${v}T23:59:59Z` : null;
    return startOf(v);
}

/**
 * A date window in the RFC 3339 form a STAC API takes. Each end is a year,
 * a month, a day or an RFC 3339 time, taken whole ("2018-05/2018-06" is
 * 1 May to 30 June), or open (".."). A year or a month alone is that year or
 * month; a day or a time alone is the `windowDays` centred on it. Returns null
 * for what it cannot read, a day the calendar does not have, or a window that
 * ends before it starts.
 */
export function dateWindow(datetime, windowDays = IMAGERY_DEFAULTS.window_days) {
    if (datetime == null) return null;
    const s = String(datetime).trim();
    if (!s) return null;
    if (s.includes('/')) {
        const parts = s.split('/').map(x => x.trim());
        if (parts.length !== 2) return null;
        const lo = startOf(parts[0]);
        const hi = endOf(parts[1]);
        if (!lo || !hi || (lo === '..' && hi === '..')) return null;
        if (lo !== '..' && hi !== '..' && Date.parse(lo) > Date.parse(hi)) return null;
        return `${lo}/${hi}`;
    }
    if (YEAR.test(s) || MONTH.test(s)) {
        const lo = startOf(s);
        return lo ? `${lo}/${endOf(s)}` : null;
    }
    const at = startOf(s);
    if (!at || at === '..') return null;
    const t = Date.parse(at);
    const half = Math.max(0, Number(windowDays) || 0) / 2 * DAY_MS;
    return `${iso(t - half)}T00:00:00Z/${iso(t + half)}T23:59:59Z`;
}

/**
 * A window moved to another year, keeping its season: what a bare year
 * given to set_time means ("2022" while May–June 2018 is on show is
 * May–June 2022). The window starts in that year, so a winter from
 * December runs into the next. With no window, the whole year. 29 February becomes the
 * 28th in a year without one.
 */
export function windowInYear(window, year) {
    if (!window) return String(year);
    const [a, b] = window.split('/');
    const from = a !== '..' ? a : b;
    const by = Number(year) - Number(from.slice(0, 4));
    const shift = (v) => {
        if (v === '..') return v;
        const out = `${String(Number(v.slice(0, 4)) + by).padStart(4, '0')}${v.slice(4)}`;
        return realDay(out.slice(0, 10)) ? out : `${out.slice(0, 8)}28${out.slice(10)}`;
    };
    return `${shift(a)}/${shift(b)}`;
}

/** The tokens a date window uses, each once. */
export function windowTokens(datetime) {
    return [...new Set([...String(datetime ?? '').matchAll(TOKEN)].map(m => m[1]))];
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

function itemTime(item) {
    const t = Date.parse(item.properties?.datetime || '');
    return Number.isFinite(t) ? t : null;
}

/**
 * The scenes to draw, best on top first. One scene a place a day (a catalog
 * may list a day's scene twice, processed twice); then the best scene of
 * every place before the second-best of any, so the view is covered before
 * its gaps are filled; at most `maxItems`. The best is the clearest, or
 * with a `target` time the nearest to it, then the clearest, so the places'
 * scenes are from close dates and their seams match.
 * @param {Array} items - the search's features
 * @param {string} asset - the asset key to draw
 * @param {number} [target] - a time in ms to prefer scenes near
 * @returns {Array<{id, href, bbox, date, cloud, place}>}
 */
export function pickScenes(items, { asset = IMAGERY_DEFAULTS.asset, maxItems = IMAGERY_DEFAULTS.max_items, target = null } = {}) {
    const byPlace = new Map();
    const seen = new Set();
    const far = (item) => {
        const t = itemTime(item);
        return t === null ? Infinity : Math.abs(t - target);
    };
    const sorted = [...(items || [])].sort((a, b) => (Number.isFinite(target) ? far(a) - far(b) : 0) || cloud(a) - cloud(b));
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

/** The middle of a date window, in ms, or null for an open one. */
export function windowCentre(window) {
    const [a, b] = String(window || '').split('/').map(v => Date.parse(v));
    return Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : null;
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
     * @param {{url: string, sortby?: string, render: Object}} [o.mosaic] - draw one
     *   mosaic from this tiler in place of a source per scene (SchmidtDSE/glen#658)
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
        this.mosaic = o.mosaic || null;
        this.s = { ...IMAGERY_DEFAULTS, ...(this.mosaic && { min_zoom: MOSAIC_MIN_ZOOM }), ...(o.settings || {}) };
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
        this._onError = (e) => this._mosaicError(e);
        if (this.mosaic) this.map.on?.('error', this._onError);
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

    /**
     * The controls' values, for `{{tokens}}` in the date window. When a
     * control the window uses changes, the window follows the controls
     * again, even after set_time gave it other dates; a change to any other
     * control leaves it be.
     */
    setTokens(tokens) {
        const before = this.window;
        const next = { ...(tokens || {}) };
        const used = windowTokens(this.template);
        // a control the window uses was removed: keep the window on screen
        const gone = used.some(k => k in this.tokens && !(k in next));
        const moved = used.some(k => k in next && String(this.tokens[k]) !== String(next[k]));
        this.tokens = next;
        if (gone) {
            if (before) this.datetime = before;
        } else if (moved) {
            this.datetime = this.template;
        }
        if (this.window !== before) this.refresh();
    }

    /** The Settings controls, so a year given to set_time can move the control the window follows. */
    bindControls(bus) {
        this.bus = bus || null;
    }

    /**
     * The control that sets the window's year: one control, of single
     * picks, whose token is the only one the window uses.
     */
    _yearControl() {
        const used = windowTokens(this.template);
        if (used.length !== 1 || !this.bus?.params) return null;
        return this.bus.params.find(p => !p.multiple && p.control !== 'range'
            && (p.token || String(p.id).toUpperCase()) === used[0]) || null;
    }

    /**
     * The agent's set_time: a year (the season now on show, starting in that year),
     * a month, a day (the window centred on it), or a "start/end" range.
     * It holds until a control the window uses changes. `play` and `speed`
     * do not apply.
     */
    setTime({ date } = {}) {
        const d = date == null ? '' : String(date).trim();
        if (d === 'controls') {
            if (!this._followsControls()) return { success: false, error: 'This layer\'s window does not follow a Settings control.' };
            this.datetime = this.template;
            this.refresh();
            return { success: true };
        }
        // A year the window's control offers, while the window follows the
        // controls: move the control, where the reader sees it. After
        // set_time gave another season, a year keeps that season instead.
        const following = this._followsControls() && this.datetime === this.template;
        const control = YEAR.test(d) && following ? this._yearControl() : null;
        const option = control ? validValue(control, d) : null;
        if (option !== null) {
            const r = this.bus.set(control.id, option);
            if (r.success) {
                // the control may already show this year, and then it sends no change
                this.datetime = this.template;
                this.refresh();
                return { success: true, control: control.id };
            }
        }
        if (d) {
            const next = YEAR.test(d) ? windowInYear(this.window, d) : d;
            if (!dateWindow(next, this.s.window_days)) {
                return { success: false, error: `Could not read the date "${date}". Give a year (YYYY), a month (YYYY-MM), a day (YYYY-MM-DD), or start and end as any of those.` };
            }
            this.datetime = next;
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
            // whether the Settings controls set the window now, or set_time did
            ...(this._followsControls() && { window_set_by: this.datetime === this.template ? 'controls' : 'set_time' }),
            max_cloud: this.s.max_cloud,
            min_zoom: this.s.min_zoom,
            ...(this.mosaic
                ? { mosaic: 'The server picks the scenes for each tile, so they are not listed.' }
                : { scenes: this.scenes.map(s => ({ id: s.id, date: s.date, cloud_cover: s.cloud })) }),
            // the scenes above are the last search's until this one is done
            ...(this._inflight && { searching: true }),
            ...(this.map.getZoom?.() < this.s.min_zoom && { note: `Imagery is searched from zoom ${this.s.min_zoom}; zoom in to see it.` }),
        };
    }

    /** Whether the configured window uses tokens the controls now give. */
    _followsControls() {
        const used = windowTokens(this.template);
        return used.length > 0 && used.every(k => k in this.tokens);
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
            this._cancel();
            this._apply([]);
            this.searched = null;
            this.onStatus({ note: `Zoom in to see imagery (from zoom ${this.s.min_zoom}).` });
            return;
        }
        const window = this.window;
        if (!window) {
            this._cancel();
            this._apply([]);
            this.searched = null;
            this.onStatus({ note: 'Choose dates to see imagery.' });
            return;
        }
        if (this.mosaic) {
            this._drawMosaic(window);
            return;
        }
        const b = this.map.getBounds();
        const view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        if (this.searched && this.searched.window === window && contains(this.searched.bbox, view)) return;
        // a search already under way for this view and window will draw it
        if (this._inflight && this._inflight.window === window && contains(this._inflight.bbox, view)) return;
        const bbox = searchBbox(view);
        const seq = ++this._seq;
        this._inflight = { bbox, window };
        this.onStatus({ busy: true });
        try {
            const items = await this._search(bbox, window);
            if (seq !== this._seq || this.destroyed) return;
            const scenes = pickScenes(items, {
                asset: this.s.asset, maxItems: this.s.max_items,
                target: this.s.prefer === 'date' ? windowCentre(window) : null,
            });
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
        } finally {
            if (seq === this._seq) this._inflight = null;
        }
    }

    /** One source for the window; the map then asks for the tiles of any view. */
    _drawMosaic(window) {
        const id = `mosaic-${window}`;
        if (this.scenes[0]?.id === id) {
            this.onStatus(this._mosaicStatus || {});   // shown again after being hidden
            return;
        }
        const tiles = mosaicTileUrl({
            ...this.mosaic, collection: this.collection, window, maxCloud: this.s.max_cloud,
        });
        this._sayMosaic({ busy: true });
        this._apply([{ id, tiles, tileSize: MOSAIC_TILE_SIZE }], () => {
            if (!this._mosaicStatus?.error) this._sayMosaic({ note: this._mosaicNote(window) });
        });
    }

    _sayMosaic(status) {
        this._mosaicStatus = status;
        if (this.visible) this.onStatus(status);
    }

    _mosaicNote(window) {
        const cloudy = this.s.max_cloud != null ? ` under ${this.s.max_cloud}% cloud` : '';
        return `Mosaic of scenes${cloudy}, ${windowLabel(window)}.`;
    }

    /** Say on the row when the mosaic server refuses or fails a tile of the window on show. */
    _mosaicError(e) {
        const drawn = this.scenes[0] && this.layers.get(this.scenes[0].id);
        if (!drawn || e?.sourceId !== drawn.sourceId) return;
        this._sayMosaic({ error: `Some of the imagery could not be drawn${e.error?.status ? ` (the server answered ${e.error.status})` : ''}.` });
    }

    /** Drop the result of a search under way: the view or the window it was for is gone. */
    _cancel() {
        this._seq++;
        this._inflight = null;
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
     * Keep a layer for each scene, best on top. Scenes no longer wanted
     * stay beneath the new ones until the new ones' tiles have loaded, so a
     * new window or a pan never shows the bare basemap while tiles load;
     * with no scenes to draw they go at once. `onLoaded` runs when they go.
     */
    _apply(scenes, onLoaded) {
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
            this.map.addSource(sourceId, s.tiles
                ? { type: 'raster', tiles: [s.tiles], tileSize: s.tileSize }
                : { type: 'raster', tiles: [this.tileUrl(s.href)], tileSize: 256, bounds: s.bbox });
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
        if (deferred) this._dropStaleWhenLoaded(scenes.map(s => this.layers.get(s.id).sourceId), onLoaded);
    }

    /**
     * Drop the scenes a search replaced once the map is idle, or once every
     * new scene's source has loaded, or after STALE_SCENES_MS, whichever
     * comes first. An animated layer repaints every frame and the map never
     * goes idle, so idle alone left every earlier window's scenes on the map
     * (SchmidtDSE/glen#641). A newer search replaces the wait.
     */
    _dropStaleWhenLoaded(sourceIds, onLoaded) {
        this._cancelStaleDrop();
        const map = this.map;
        const loaded = () => sourceIds.every(id => !map.getSource(id) || map.isSourceLoaded?.(id) !== false);
        const finish = () => {
            this._cancelStaleDrop();
            if (this.destroyed) return;
            this._dropStale();
            onLoaded?.();
        };
        // Only on a tile's event: a source counts as loaded once its metadata
        // arrives, before it has asked for tiles; by any tile's load, every
        // source has asked for the tiles of the view.
        const onData = (e) => { if (e?.tile && loaded()) finish(); };
        map.once('idle', finish);
        map.on?.('sourcedata', onData);
        const timer = setTimeout(finish, this.mosaic ? STALE_MOSAIC_MS : STALE_SCENES_MS);
        this._staleWait = () => {
            map.off?.('idle', finish);
            map.off?.('sourcedata', onData);
            clearTimeout(timer);
        };
    }

    _cancelStaleDrop() {
        const w = this._staleWait;
        this._staleWait = null;
        w?.();
    }

    destroy() {
        this.destroyed = true;
        clearTimeout(this._timer);
        this._cancelStaleDrop();
        this.map.off?.('moveend', this._onMove);
        this.map.off?.('error', this._onError);
        this.scenes = [];
        this._dropStale();
    }
}
