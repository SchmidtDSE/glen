/**
 * tile-servers.js — The TiTiler servers behind an app's rasters
 * (SchmidtDSE/glen#449): the first one, and the backups used when it is down.
 *
 * Every raster's tile URL is written for the first server and stays so. While
 * a backup is in use, MapLibre's `transformRequest` sends each request there
 * instead (`rewrite`), so layers, legends and the catalog need not know.
 *
 * A server is down when its `/healthz` does not answer, or answers with a 5xx.
 * It is asked at the first raster tile and whenever a tile fails for a reason
 * that could be the server's, so a single broken file moves nothing.
 */

import { classColours, MAX_TILE_URL } from './cog-tiles.js';

export const DEFAULT_TITILER = 'https://titiler.nrp-nautilus.io';

/** The backup for apps on the default server that name none themselves. */
export const DEFAULT_BACKUP = 'https://titiler.carlboettiger.info';

/**
 * `titiler_url` in config as a list of servers, with no trailing slashes. A
 * list is taken as given, so a list of one has no backup. The default server,
 * named or not, gets the default backup.
 */
export function titilerUrls(value) {
    const urls = [].concat(value ?? []).filter(u => typeof u === 'string' && u.trim()).map(u => u.trim().replace(/\/+$/, ''));
    if (Array.isArray(value) && urls.length) return [...new Set(urls)];
    const url = urls[0] || DEFAULT_TITILER;
    return url === DEFAULT_TITILER ? [url, DEFAULT_BACKUP] : [url];
}

/** How long a server has to answer the health check. */
export const HEALTH_TIMEOUT_MS = 8000;

/** Least time between checks that failing tiles ask for. */
export const HEALTH_FRESH_MS = 10000;

export class TileServers {
    /**
     * @param {string[]} urls - the first server, then its backups
     * @param {Object} [o]
     * @param {Function} [o.fetch]
     * @param {Function} [o.now]
     */
    constructor(urls, { fetch: get = (...a) => fetch(...a), now = () => Date.now() } = {}) {
        this.urls = urls;
        this.active = urls[0];
        this._fetch = get;
        this._now = now;
        this._checking = null;
        this._checkedAt = null;     // when the last check ended
        this._later = null;
        this._inline = new Map();   // `${url}|${colormap_name}`, both encoded → the colormap parameter
        /** Called once the active server has changed. */
        this.onSwitch = null;
    }

    get hasBackup() { return this.urls.length > 1; }

    /** Whether a URL is for these servers, as it is written (for the first). */
    owns(url) {
        return typeof url === 'string' && url.startsWith(`${this.urls[0]}/`);
    }

    /**
     * Note a categorical raster's colours, for backups that do not hold its
     * colormap by name (SchmidtDSE/glen#630). The name stands for every class
     * in the data, so those are sent when the URL stays short enough for a tile
     * server, else the classes the app lists.
     * @param {string} tileUrl - with `colormap_name`
     * @param {Array} classes - the layer's classes
     * @param {Array|null} [dataClasses] - the data's, where the app lists fewer
     */
    addInline(tileUrl, classes, dataClasses = null) {
        const key = this.hasBackup && colormapKey(tileUrl);
        if (!key) return;
        const [all, listed] = [dataClasses || classes, classes].map(c => `colormap=${encodeURIComponent(classColours(c))}`);
        this._inline.set(key, tileUrl.length + all.length > MAX_TILE_URL ? listed : all);
    }

    /** A request's URL at the server in use. */
    rewrite(url) {
        if (this.active === this.urls[0] || !this.owns(url)) return url;
        const param = this._inline.get(colormapKey(url));
        const out = this.active + url.slice(this.urls[0].length);
        return param ? out.replace(/colormap_name=[^&]*/, () => param) : out;
    }

    /** MapLibre's `transformRequest`. */
    transformRequest(url) {
        if (!this.owns(url)) return undefined;
        if (this._checkedAt === null && !this._checking) this.check();
        return { url: this.rewrite(url) };
    }

    /** Tell the servers a tile failed; `status` is undefined when nothing answered. */
    tileFailed(status) {
        if (status >= 400 && status < 500) return;   // the request's fault, not the server's
        if (this._checking || this._later) return;
        // A screen of tiles fails together, and may do so just after a check that passed.
        const wait = this._checkedAt === null ? 0 : this._checkedAt + HEALTH_FRESH_MS - this._now();
        if (wait <= 0) this.check();
        else this._later = setTimeout(() => { this._later = null; this.check(); }, wait);
    }

    /**
     * Find the server to use: the one in use while it answers, else the first
     * that does. Nothing changes when none answers.
     * @returns {Promise<boolean>} whether the server in use changed
     */
    check() {
        if (this._checking) return this._checking;
        if (!this.hasBackup) return Promise.resolve(false);
        this._checking = this._pick().finally(() => {
            this._checkedAt = this._now();
            this._checking = null;
        });
        return this._checking;
    }

    async _pick() {
        const from = this.active;
        if (await this._up(from)) return false;
        const others = this.urls.filter(u => u !== from);
        const up = await Promise.all(others.map(u => this._up(u)));
        const next = others[up.indexOf(true)];
        if (!next) {
            console.warn(`[tiles] ${from} is not answering, and neither is any backup.`);
            return false;
        }
        console.warn(`[tiles] ${from} is not answering; rasters now come from ${next}.`);
        this.active = next;
        this.onSwitch?.(next);
        return true;
    }

    async _up(server) {
        try {
            const r = await this._fetch(`${server}/healthz`, { cache: 'no-store', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
            return r.status < 500;
        } catch {
            return false;
        }
    }

    /** Fetch a path from the server in use, and again from a backup if that one is down. */
    async fetch(path) {
        const from = this.active;
        const get = async () => {
            const r = await this._fetch(this.active + path);
            if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
            return r;
        };
        try {
            return await get();
        } catch (err) {
            await this.check();
            if (this.active === from) throw err;
            return get();
        }
    }
}

function colormapKey(url) {
    const file = /[?&]url=([^&]*)/.exec(url)?.[1];
    const name = /[?&]colormap_name=([^&]*)/.exec(url)?.[1];
    return file && name ? `${file}|${name}` : null;
}

/**
 * Load a raster source's tiles again, from new URLs if any are given. MapLibre
 * 5.22 throws inside the renderer when `setTiles` or `refreshTiles` asks again
 * for a tile that has not loaded, so the source and its layers are removed and
 * added back at the same place in the stack.
 * @param {Object} map
 * @param {string} sourceId
 * @param {string[]} [tiles]
 */
export function redrawRaster(map, sourceId, tiles) {
    const { layers, sources } = map.getStyle();
    const source = sources[sourceId];
    const mine = layers.map((def, i) => ({ def, before: layers.slice(i + 1).find(l => l.source !== sourceId)?.id })).filter(l => l.def.source === sourceId);
    for (const { def } of mine) map.removeLayer(def.id);
    map.removeSource(sourceId);
    map.addSource(sourceId, tiles ? { ...source, tiles } : source);
    for (const { def, before } of mine) map.addLayer(def, before);
}

/**
 * Keep a map's rasters on a server that answers: failed tiles ask for a check,
 * and after a switch every raster from these servers is drawn again.
 * @param {Object} map - MapLibre map, made with `servers.transformRequest`
 * @param {TileServers} servers
 */
export function followTileServers(map, servers) {
    map.on('error', (e) => {
        if (servers.owns(e?.source?.tiles?.[0] ?? map.getSource?.(e?.sourceId)?.tiles?.[0])) servers.tileFailed(e.error?.status);
    });
    servers.onSwitch = () => {
        for (const [id, s] of Object.entries(map.getStyle()?.sources || {})) {
            if (s.type === 'raster' && servers.owns(s.tiles?.[0])) redrawRaster(map, id);
        }
    };
}
