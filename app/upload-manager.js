import { ensurePanelActions } from './panel-actions.js';
/**
 * UploadManager — user-uploaded GeoJSON polygons or points as agent-addressable layers
 *
 * Opt-in only (never loaded unless `upload_enabled` is set in config). Lets a
 * user drop a small polygon or point GeoJSON on the map. The file is:
 *   1. parsed + validated + size/feature-capped entirely in the browser,
 *   2. handed to a store, which puts it where the SQL can read it:
 *      - s3UploadStore PUTs it to the public-output S3 bucket (browser → S3,
 *        a plain fetch PUT — NOT an SDK chunked upload, which the anonymous
 *        endpoint corrupts), for SQL that runs on a server;
 *      - workerUploadStore gives it to the geo-query-wasm worker the page's
 *        SQL runs in, under /upload/ (SchmidtDSE/glen#463). Nothing is stored
 *        anywhere and the file never leaves the visitor's browser.
 *   3. drawn inline on the map.
 *
 * The upload payload never passes through the LLM — only where it is (a URL,
 * or a path under /upload/) is exposed to the agent (via the
 * `get_uploaded_dataset` tool), which reads it with DuckDB `ST_Read(...)` in
 * the existing `query` tool. See geo-agent#325. Large/complex/non-polygon data
 * is out of scope by design; the size cap steers those users to a data-ingest
 * request.
 */

const DEFAULTS = {
    bucketUrl: 'https://s3-west.nrp-nautilus.io/public-output',
    prefix: 'uploads',
    maxBytes: 20 * 1024 * 1024, // 20 MB; parsed and drawn on the main thread, so keep it modest
    maxFeatures: 1000,
    // Points are small and come in quantity (occurrence records), so they get
    // their own cap; the byte cap above still applies (#435).
    maxPointFeatures: 50000,
    ingestUrl: null,
};

/**
 * The H3 resolution a point is indexed at, and the coarser resolutions derived
 * from it. Matches cng-datasets, which builds the catalog's hex parquet: h10
 * native for points, parents by `h3_cell_to_parent` (#435).
 */
export const POINT_RESOLUTION = 10;
export const POINT_CELL_COLUMNS = Array.from({ length: POINT_RESOLUTION + 1 }, (_, i) => `h${POINT_RESOLUTION - i}`);

const POLYGON_TYPES = new Set(['Polygon', 'MultiPolygon']);
const POINT_TYPES = new Set(['Point', 'MultiPoint']);

/* ── Pure helpers (unit-tested in test/upload-manager.test.js) ─────────────── */

/**
 * Validate an upload: polygons (boundaries) or points (records such as
 * occurrences), not a mix, within the feature cap for that kind.
 *
 * @returns {{ok: boolean, error?: string, kind?: 'polygon'|'point',
 *            features?: Array, geometryTypes?: string[]}}
 */
export function validateUploadGeoJSON(obj, {
    maxFeatures = DEFAULTS.maxFeatures,
    maxPointFeatures = DEFAULTS.maxPointFeatures,
} = {}) {
    if (!obj || typeof obj !== 'object') return { ok: false, error: 'Not valid JSON.' };
    let features;
    if (obj.type === 'FeatureCollection') features = Array.isArray(obj.features) ? obj.features : [];
    else if (obj.type === 'Feature') features = [obj];
    else return { ok: false, error: 'Expected a GeoJSON Feature or FeatureCollection.' };
    if (features.length === 0) return { ok: false, error: 'GeoJSON contains no features.' };

    const geometryTypes = [];
    for (const f of features) {
        const t = f?.geometry?.type;
        if (!t) return { ok: false, error: 'A feature is missing geometry.' };
        if (!POLYGON_TYPES.has(t) && !POINT_TYPES.has(t)) {
            return { ok: false, error: `Only polygons or points are supported here (found ${t}). File a data-ingest request for other data.` };
        }
        if (!geometryTypes.includes(t)) geometryTypes.push(t);
    }
    const hasPoints = geometryTypes.some(t => POINT_TYPES.has(t));
    const hasPolygons = geometryTypes.some(t => POLYGON_TYPES.has(t));
    if (hasPoints && hasPolygons) {
        return { ok: false, error: 'The file mixes points and polygons. Upload them as separate files.' };
    }

    if (hasPolygons) {
        if (features.length > maxFeatures) {
            return { ok: false, error: `Too many features (${features.length} > ${maxFeatures}). Please file a data-ingest request for large datasets.` };
        }
        for (const f of features) {
            const bad = outOfRange(f.geometry.coordinates);
            if (bad) {
                return { ok: false, error: `A polygon lies outside longitude/latitude range (${bad[0]}, ${bad[1]}). GeoJSON coordinates are [longitude, latitude] in WGS84 (EPSG:4326); the file may be in a projected coordinate system. Export it in WGS84 and upload it again.` };
            }
        }
        return { ok: true, kind: 'polygon', features, geometryTypes };
    }

    const points = explodeMultiPoints(features);
    if (points.length === 0) return { ok: false, error: 'GeoJSON contains no points.' };
    if (points.length > maxPointFeatures) {
        return { ok: false, error: `Too many points (${points.length} > ${maxPointFeatures}). Please file a data-ingest request for large datasets.` };
    }
    for (const f of points) {
        const [lon, lat] = f.geometry.coordinates || [];
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
            return { ok: false, error: 'A point has no valid coordinates.' };
        }
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            return { ok: false, error: `A point lies outside longitude/latitude range (${lon}, ${lat}). GeoJSON coordinates are [longitude, latitude] in WGS84; check they are not swapped or projected.` };
        }
    }
    return { ok: true, kind: 'point', features: points, geometryTypes };
}

/** The first position outside longitude/latitude range in some coordinates, or null. */
function outOfRange(coords) {
    if (!Array.isArray(coords)) return null;
    if (typeof coords[0] === 'number') {
        const [lon, lat] = coords;
        return Math.abs(lat) > 90 || Math.abs(lon) > 180 ? coords : null;
    }
    for (const c of coords) {
        const bad = outOfRange(c);
        if (bad) return bad;
    }
    return null;
}

// A GeoJSON `crs` naming longitude/latitude, or Web Mercator (EPSG:3857 and
// the older codes for it), in any of its spellings: "EPSG:3857",
// "urn:ogc:def:crs:EPSG::3857", "urn:ogc:def:crs:OGC:1.3:CRS84".
const LONLAT_CRS = /(^|:)(CRS84|4326)$/i;
const WEB_MERCATOR_CRS = /(^|:)(3857|900913|102100|102113)$/;
const EARTH_RADIUS = 6378137;

function mercatorToLonLat([x, y, ...rest]) {
    const lon = (x / EARTH_RADIUS) * 180 / Math.PI;
    const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2) * 180 / Math.PI;
    return [lon, lat, ...rest];
}

function mapPositions(coords, fn) {
    return typeof coords[0] === 'number' ? fn(coords) : coords.map(c => mapPositions(c, fn));
}

/**
 * Bring a GeoJSON to longitude/latitude, the only coordinates GeoJSON allows
 * (RFC 7946) and the only ones the map and the H3 SQL read. A file in Web
 * Mercator, as ArcGIS often exports it, is converted in place and its `crs`
 * removed. A file naming any other projection is refused with a message
 * saying how to export it; one naming none is left as it is.
 *
 * @returns {{ok: true, geojson: Object, from: string|null} | {ok: false, error: string}}
 */
export function toLonLat(obj) {
    const name = obj?.crs?.properties?.name;
    if (typeof name !== 'string' || LONLAT_CRS.test(name.trim())) return { ok: true, geojson: obj, from: null };
    if (!WEB_MERCATOR_CRS.test(name.trim())) {
        return { ok: false, error: `The file's coordinates are in ${name}. Export it in longitude/latitude (WGS84, EPSG:4326) and upload it again.` };
    }
    const features = obj.type === 'FeatureCollection' ? (obj.features || []) : [obj];
    for (const f of features) {
        const g = f?.geometry;
        if (Array.isArray(g?.coordinates)) g.coordinates = mapPositions(g.coordinates, mercatorToLonLat);
    }
    delete obj.crs;
    return { ok: true, geojson: obj, from: name };
}

/**
 * Split each MultiPoint into one Point feature per point, keeping its
 * properties, so every row in the uploaded file has one coordinate — the
 * shape `ST_X`/`ST_Y` and the cell columns need. Points pass through.
 */
export function explodeMultiPoints(features) {
    const out = [];
    for (const f of features) {
        if (f?.geometry?.type !== 'MultiPoint') { out.push(f); continue; }
        for (const c of f.geometry.coordinates || []) {
            out.push({ type: 'Feature', properties: f.properties ?? {}, geometry: { type: 'Point', coordinates: c } });
        }
    }
    return out;
}

/** Every property key across the features, uncapped, in first-seen order. */
export function allPropertyKeys(features) {
    const keys = new Set();
    for (const f of features) {
        const props = f?.properties;
        if (props && typeof props === 'object') for (const k of Object.keys(props)) keys.add(k);
    }
    return [...keys];
}

/** A string as a single-quoted SQL literal. */
function sqlString(s) {
    return `'${String(s).replace(/'/g, "''")}'`;
}

/** A name as a double-quoted SQL identifier. */
function sqlIdent(s) {
    return `"${String(s).replace(/"/g, '""')}"`;
}

/**
 * A SQL source for an uploaded point file with its H3 cells, for the agent to
 * put in `FROM` or a CTE. Built here, not by the model, so the cells are
 * computed the way cng-datasets computes the catalog's: each point to its
 * h10 cell, then every coarser resolution derived from that cell with
 * `h3_cell_to_parent` — never recomputed from the coordinate, which makes the
 * parents disagree with the true parent for some rows (data-workflows #697).
 *
 * Hexed at query time rather than stored in the file: parsing the GeoJSON
 * dominates, and the cell columns made the file up to 2.8x larger and slower
 * to read (benchmark in #435). The cells come out UBIGINT, the type the
 * catalog's hex columns use, so a join on `h8` needs no cast.
 *
 * A property already named like a cell column (`h8`) is dropped in favour of
 * the computed one, so the output has one column of each name.
 *
 * @param {string} url - the uploaded file
 * @param {string[]} [propertyKeys] - every property key in the file
 * @returns {string}
 */
export function pointHexSql(url, propertyKeys = []) {
    const clash = POINT_CELL_COLUMNS.filter(c => propertyKeys.includes(c));
    const star = clash.length ? `* EXCLUDE (${clash.map(sqlIdent).join(', ')})` : '*';
    const native = `h${POINT_RESOLUTION}`;
    const parents = POINT_CELL_COLUMNS.slice(1).map(c => `h3_cell_to_parent(${native}, ${c.slice(1)}) AS ${c}`);
    return `(SELECT *, ${parents.join(', ')} FROM (` +
        `SELECT ${star}, h3_latlng_to_cell(ST_Y(geom), ST_X(geom), ${POINT_RESOLUTION}) AS ${native} ` +
        `FROM ST_Read(${sqlString(url)})))`;
}

/**
 * Compute [w, s, e, n] bounds over all coordinates of a GeoJSON (polygons or points).
 * @returns {[number,number,number,number]|null}
 */
export function computeBounds(geojson) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    const visit = (coords) => {
        if (typeof coords[0] === 'number') {
            const [lon, lat] = coords;
            if (lon < w) w = lon; if (lon > e) e = lon;
            if (lat < s) s = lat; if (lat > n) n = lat;
        } else {
            for (const c of coords) visit(c);
        }
    };
    const features = geojson.type === 'FeatureCollection' ? geojson.features : [geojson];
    for (const f of features) {
        if (f?.geometry?.coordinates) visit(f.geometry.coordinates);
    }
    return Number.isFinite(w) ? [w, s, e, n] : null;
}

/**
 * Union of property keys across features, capped, for hover tooltips.
 * @returns {string[]}
 */
export function pickTooltipFields(features, max = 8) {
    const keys = [];
    for (const f of features) {
        const props = f?.properties;
        if (!props || typeof props !== 'object') continue;
        for (const k of Object.keys(props)) {
            if (!keys.includes(k)) keys.push(k);
            if (keys.length >= max) return keys;
        }
    }
    return keys;
}

/** Public object URL for an uploaded file. */
export function buildObjectUrl(bucketUrl, prefix, hash) {
    return `${bucketUrl.replace(/\/$/, '')}/${prefix}/${hash}/data.geojson`;
}

/** SHA-256 → first 16 hex chars, a short content-addressed id. */
export async function contentHash(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 16);
}

/* ── Stores: where an upload goes so the SQL can read it ────────────────────── */

/**
 * The full app's store: a plain PUT to a public bucket, read back over https
 * by SQL that runs on a server.
 * @param {{bucketUrl: string, prefix: string}} cfg
 * @param {typeof fetch} [fetchImpl]
 */
export function s3UploadStore(cfg, fetchImpl = (...a) => fetch(...a)) {
    return {
        verb: 'Uploading',
        async put({ text, hash }) {
            const url = buildObjectUrl(cfg.bucketUrl, cfg.prefix, hash);
            const res = await fetchImpl(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/geo+json' },
                body: text, // plain PUT — anonymous endpoint corrupts SDK-chunked bodies
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return { url };
        },
    };
}

/**
 * A store for SQL that runs in the page, in a geo-query-wasm worker
 * (SchmidtDSE/glen#463). The file goes to the worker with geo-query-wasm's
 * addFile, and SQL reads it at /upload/<hash>.geojson. The worker holds it
 * only as long as it runs, so the store keeps each file it has given and
 * gives them all again to a worker that replaces it.
 *
 * @param {{get(): Worker, onStart(fn: (w: Worker) => void): Function}} sqlWorker
 *   plugins/mcp.js's handle on the worker (`ctx.sqlWorker`)
 * @param {() => Promise<{addFile: Function}>} loadFiles - geo-query-wasm's src/files.js
 */
export function workerUploadStore(sqlWorker, loadFiles) {
    const held = new Map();   // file name → GeoJSON text
    let files = null;
    const lib = () => (files ??= loadFiles());
    const blob = (text) => new Blob([text], { type: 'application/geo+json' });
    sqlWorker.onStart(async (worker) => {
        if (!held.size) return;
        const { addFile } = await lib();
        for (const [name, text] of held) {
            try {
                await addFile(worker, blob(text), name);
            } catch (err) {
                console.warn(`[upload] Could not give ${name} to the new SQL worker:`, err.message);
            }
        }
    });
    return {
        verb: 'Adding',
        held,
        async put({ text, hash }) {
            const { addFile } = await lib();
            const name = `${hash}.geojson`;
            const added = await addFile(sqlWorker.get(), blob(text), name);
            held.set(name, text);
            return { url: added.path, columns: added.columns };
        },
    };
}

/* ── DOM / network glue (browser-only, verified manually) ──────────────────── */

export class UploadManager {
    /**
     * @param {import('./map-manager.js').MapManager} mapManager
     * @param {Object} [config] - options object (or {} for defaults)
     * @param {{store?: {verb: string, put: Function}}} [deps] - where files
     *   go; the S3 bucket in `config` by default
     */
    constructor(mapManager, config = {}, { store } = {}) {
        this.mapManager = mapManager;
        this.map = mapManager.map;
        this.cfg = {
            bucketUrl: config.bucket_url || DEFAULTS.bucketUrl,
            prefix: config.prefix || DEFAULTS.prefix,
            maxBytes: config.max_bytes || DEFAULTS.maxBytes,
            maxFeatures: config.max_features || DEFAULTS.maxFeatures,
            maxPointFeatures: config.max_point_features || DEFAULTS.maxPointFeatures,
            ingestUrl: config.ingest_url || DEFAULTS.ingestUrl,
        };
        this.store = store || s3UploadStore(this.cfg);
        /** @type {Array<{url,layerId,displayName,kind,geometryType,propertyKeys,featureCount,sqlSource?,columns?}>} */
        this.uploads = [];
        this._input = null;
    }

    /** Inject the upload button + hidden file input, and wire map drag-drop. */
    init() {
        const controls = document.getElementById('layer-controls-container');
        if (!controls || !controls.parentNode) {
            console.warn('[upload] layer panel not found — upload UI not mounted');
            return;
        }

        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.geojson,.json,application/geo+json,application/json';
        input.style.display = 'none';
        input.addEventListener('change', () => {
            if (input.files && input.files[0]) this.handleFile(input.files[0]);
            input.value = ''; // allow re-selecting the same file
        });
        this._input = input;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'upload-btn';
        btn.textContent = '+ Upload GeoJSON';
        btn.title = 'Upload a GeoJSON of polygons or points to show on the map and query';
        btn.addEventListener('click', () => input.click());

        this._status = document.createElement('div');
        this._status.className = 'upload-status';

        // The button joins the shared actions row above the layer list;
        // uploaded rows append into the list itself. The status line goes
        // straight under the row, so a message appears beside the button
        // that caused it rather than below a long list.
        const row = ensurePanelActions(controls);
        row.appendChild(btn);
        row.after(input, this._status);

        this._wireDragDrop();
        console.log('[upload] ready');
    }

    _wireDragDrop() {
        const el = this.map.getContainer();
        const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
        el.addEventListener('dragover', (e) => {
            if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { stop(e); el.classList.add('upload-dragover'); }
        });
        el.addEventListener('dragleave', () => el.classList.remove('upload-dragover'));
        el.addEventListener('drop', (e) => {
            if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
            stop(e);
            el.classList.remove('upload-dragover');
            this.handleFile(e.dataTransfer.files[0]);
        });
    }

    _setStatus(msg, isError = false) {
        if (this._status) {
            this._status.textContent = msg;
            this._status.classList.toggle('is-error', isError);
        }
        if (isError) console.warn('[upload]', msg); else console.log('[upload]', msg);
    }

    _fail(msg) {
        this._setStatus(msg, true);
        window.dispatchEvent(new CustomEvent('geojson-upload-error', { detail: { message: msg } }));
        return { success: false, error: msg };
    }

    /**
     * Parse → validate → hash → store (S3 or the SQL worker) → draw → announce.
     * @param {File} file
     */
    async handleFile(file) {
        try {
            return await this._handleFile(file);
        } catch (err) {
            // Anything unforeseen (the map refusing the data, say) still
            // reaches the visitor rather than only the console.
            return this._fail(`Could not add the file: ${err?.message || err}`);
        }
    }

    async _handleFile(file) {
        if (file.size > this.cfg.maxBytes) {
            const mb = (this.cfg.maxBytes / 1024 / 1024).toFixed(0);
            return this._fail(
                `File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB > ${mb} MB limit). ` +
                (this.cfg.ingestUrl ? `Please file a data-ingest request: ${this.cfg.ingestUrl}` : 'Please file a data-ingest request for large datasets.'),
            );
        }

        let text;
        try { text = await file.text(); } catch { return this._fail('Could not read the file.'); }

        let parsed;
        try { parsed = JSON.parse(text); } catch { return this._fail('File is not valid JSON/GeoJSON.'); }

        const projected = toLonLat(parsed);
        if (!projected.ok) return this._fail(projected.error);
        if (projected.from) {
            parsed = projected.geojson;
            text = JSON.stringify(parsed);
        }

        const v = validateUploadGeoJSON(parsed, {
            maxFeatures: this.cfg.maxFeatures, maxPointFeatures: this.cfg.maxPointFeatures,
        });
        if (!v.ok) return this._fail(v.error);

        // A MultiPoint is split into Points so every row has one coordinate;
        // the split file is what gets uploaded. Otherwise the file goes up
        // byte for byte as the user gave it.
        if (v.kind === 'point' && v.geometryTypes.includes('MultiPoint')) {
            parsed = { type: 'FeatureCollection', features: v.features };
            text = JSON.stringify(parsed);
        }

        this._setStatus(`${this.store.verb} "${file.name}"…`);
        const hash = await contentHash(text);
        let stored;
        try {
            stored = await this.store.put({ text, hash });
        } catch (err) {
            return this._fail(`Upload failed: ${err.message}`);
        }
        const { url } = stored;

        const displayName = file.name.replace(/\.(geo)?json$/i, '') || 'Uploaded layer';
        const bounds = computeBounds(parsed);
        const propertyKeys = pickTooltipFields(v.features);

        const added = this.mapManager.addUploadedLayer({
            id: hash, geojson: parsed, displayName, tooltipFields: propertyKeys, bounds,
            geometryKind: v.kind,
        });
        if (!added.success) return this._fail(added.error || 'Could not add layer to map.');

        const record = {
            url, layerId: added.layer_id, displayName,
            kind: v.kind,
            geometryType: v.kind === 'point' ? 'Point' : v.geometryTypes.join('+'),
            propertyKeys, featureCount: v.features.length,
        };
        if (stored.columns) record.columns = stored.columns;
        if (v.kind === 'point') record.sqlSource = pointHexSql(url, allPropertyKeys(v.features));
        // Keep one record per url (idempotent re-upload).
        this.uploads = this.uploads.filter(u => u.url !== url);
        this.uploads.push(record);

        const noun = v.kind === 'point' ? 'point' : 'feature';
        const from = projected.from ? `, converted from ${projected.from}` : '';
        this._setStatus(`Added "${displayName}" (${record.featureCount} ${noun}${record.featureCount === 1 ? '' : 's'}${from}).`);
        window.dispatchEvent(new CustomEvent('geojson-uploaded', { detail: record }));
        return { success: true, ...record };
    }

    /** All uploaded datasets, most recent last. */
    getUploads() { return this.uploads.slice(); }

    /** Most recently uploaded dataset, or null. */
    getLatest() { return this.uploads.length ? this.uploads[this.uploads.length - 1] : null; }
}
