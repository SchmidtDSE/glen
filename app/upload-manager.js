import { ensurePanelActions } from './panel-actions.js';
import { putFile } from './upload-table.js';
import { READER_DEFAULTS, readUploadFile, allPropertyKeys } from './upload-reader.js';

// The reader's checks, kept importable from here for the plugin and its tests.
export { validateUploadGeoJSON, explodeMultiPoints, allPropertyKeys, toLonLat } from './upload-reader.js';
/**
 * UploadManager — user-uploaded GeoJSON polygons or points as agent-addressable layers
 *
 * Opt-in only (never loaded unless `upload_enabled` is set in config). Lets a
 * user drop a small polygon or point GeoJSON on the map. The file is:
 *   1. read in the browser by upload-reader.js, shared with the report's
 *      uploaded area (SchmidtDSE/glen#585): size cap, projection, polygons or
 *      points, polygons simplified, attribute columns kept,
 *   2. handed to a store, which puts it where the SQL can read it:
 *      - serverUploadStore stores it on the query server (geo-query's
 *        PUT /uploads, SchmidtDSE/geo-query#586), private to the app's token,
 *        as a parquet file whose rows already carry H3 cells;
 *      - s3UploadStore PUTs it to a public S3 bucket, for an app whose
 *        options ask for it (browser → S3,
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
    ...READER_DEFAULTS,
    ingestUrl: null,
};

/**
 * The H3 resolution a point is indexed at, and the coarser resolutions derived
 * from it. Matches cng-datasets, which builds the catalog's hex parquet: h10
 * native for points, parents by `h3_cell_to_parent` (#435).
 */
export const POINT_RESOLUTION = 10;
export const POINT_CELL_COLUMNS = Array.from({ length: POINT_RESOLUTION + 1 }, (_, i) => `h${POINT_RESOLUTION - i}`);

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
            const res = await putFile(fetchImpl, url, {
                headers: { 'Content-Type': 'application/geo+json' },
                body: text, // plain PUT — anonymous endpoint corrupts SDK-chunked bodies
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return { url };
        },
    };
}

/**
 * A SQL source for a file stored on the query server: its rows with every
 * H3 resolution from h10 to h0, as the point uploads' `pointHexSql` gives.
 * The stored rows carry h0, h8 and h10; the rest are derived from h10, never
 * from a coordinate. A polygon file has one row per res-10 cell per feature
 * part; a point file one row per point. Rows of other geometries have no cell
 * and are left out.
 * @param {string} path - the stored file, an s3:// path (upload-table.js checks it)
 * @returns {string}
 */
export function storedTableSql(path) {
    const native = `h${POINT_RESOLUTION}`;
    const parents = POINT_CELL_COLUMNS.slice(1).map(c => `h3_cell_to_parent(${native}::UBIGINT, ${c.slice(1)}) AS ${c}`);
    return `(SELECT * EXCLUDE (h0, h8, ${native}), ${native}::UBIGINT AS ${native}, ${parents.join(', ')} ` +
        `FROM read_parquet(${sqlString(path)}) WHERE ${native} IS NOT NULL)`;
}

/**
 * Store the file on the query server (ctx.uploadTable, app/upload-table.js).
 * A server without the store, or one that fails, hands the file to
 * `fallback` when there is one: the bucket an app's options name, and only
 * then, because files there are public.
 * @param {(text: string) => Promise<{path: string, rows: number, columns: Object[]}>} uploadTable
 * @param {{verb: string, put: Function}|null} [fallback]
 */
export function serverUploadStore(uploadTable, fallback = null) {
    return {
        verb: 'Uploading',
        async put(args) {
            try {
                const table = await uploadTable(args.text);
                return { url: table.path, table };
            } catch (err) {
                if (!fallback) throw err;
                if (err?.name !== 'UploadUnsupported') console.warn('[upload] The query server could not store the file; using the bucket in the options:', err?.message || err);
                return fallback.put(args);
            }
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
        /** Files on the map that the SQL cannot read: being stored, or refused. By content hash. */
        this._unstored = new Map();
        this._input = null;
        this._storeNext = true;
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
        input.accept = '.geojson,.json,.csv,.tsv,application/geo+json,application/json,text/csv,text/tab-separated-values';
        input.style.display = 'none';
        input.addEventListener('change', () => {
            this._picked(input.files?.[0] || null);
            input.value = ''; // allow re-selecting the same file
        });
        input.addEventListener('cancel', () => this._picked(null));
        this._input = input;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'upload-btn';
        btn.textContent = '+ Upload a file';
        btn.title = 'Upload a GeoJSON file of polygons or points, or a CSV file of points with longitude and latitude columns, to show on the map and query';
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
     * @param {{store?: boolean}} [opts] - store: false reads and draws the
     *   file for the page and stores it nowhere, so the chat does not get it
     */
    async handleFile(file, { store = true } = {}) {
        try {
            return await this._handleFile(file, { store });
        } catch (err) {
            // Anything unforeseen (the map refusing the data, say) still
            // reaches the visitor rather than only the console.
            return this._fail(`Could not add the file: ${err?.message || err}`);
        }
    }

    async _handleFile(file, { store: keep = true } = {}) {
        const r = await readUploadFile(file, {
            maxBytes: this.cfg.maxBytes, ingestUrl: this.cfg.ingestUrl,
            maxFeatures: this.cfg.maxFeatures, maxPointFeatures: this.cfg.maxPointFeatures,
        });
        if (!r.ok) return this._fail(r.error);
        // The file goes up byte for byte as the user gave it, unless reading
        // changed it: converted from Web Mercator, polygons simplified, or
        // MultiPoints split so every row has one coordinate.
        const { text, geojson: parsed } = r;
        const v = r;

        const hash = await contentHash(text);
        const displayName = file.name.replace(/\.((geo)?json|csv|tsv|txt)$/i, '') || 'Uploaded layer';
        const bounds = computeBounds(parsed);
        const propertyKeys = pickTooltipFields(v.features);

        // Drawn and handed to the page before it is stored: the map and the
        // report's uploaded area need only the features, so a store that
        // fails costs the chat its copy and nothing else (SchmidtDSE/glen#585).
        const added = this.mapManager.addUploadedLayer({
            id: hash, geojson: parsed, displayName, tooltipFields: propertyKeys, bounds,
            geometryKind: v.kind,
        });
        if (!added.success) return this._fail(added.error || 'Could not add layer to map.');
        window.dispatchEvent(new CustomEvent('geojson-read', {
            detail: { id: hash, displayName, kind: v.kind, geojson: parsed, text, attributes: r.attributes, layerId: added.layer_id },
        }));
        if (!keep) {
            // for the page alone (the Table's area, SchmidtDSE/glen#687): it never leaves the browser
            this._setStatus(`Added "${displayName}" to the map. It stays in this browser.`);
            return { success: true, local: true, layerId: added.layer_id, displayName, kind: v.kind };
        }

        this._setStatus(`${this.store.verb} "${file.name}"…`);
        // The agent hears of the file from now on, not only once it is stored
        // (SchmidtDSE/glen#734).
        const entry = {
            displayName, kind: v.kind, featureCount: v.features.length,
            attributes: r.attributes, layerId: added.layer_id, status: 'storing',
        };
        this._unstored.set(hash, entry);
        let stored;
        try {
            const put = this.store.put({ text, hash });
            entry.done = put.then(() => {}, () => {});
            stored = await put;
            this._unstored.delete(hash);
        } catch (err) {
            Object.assign(entry, { status: 'failed', error: err.message });
            return this._fail(`"${displayName}" is on the map, but the chat cannot read it: upload failed (${err.message}).`);
        }
        const { url } = stored;

        const record = {
            url, layerId: added.layer_id, displayName,
            kind: v.kind,
            geometryType: v.kind === 'point' ? 'Point' : v.geometryTypes.join('+'),
            propertyKeys, featureCount: v.features.length,
            attributes: r.attributes,
        };
        if (stored.table) {
            // on the query server: rows with H3 cells, polygons as their cells
            record.stored = true;
            record.columns = stored.table.columns;
            record.sqlSource = storedTableSql(url);
        } else {
            if (stored.columns) record.columns = stored.columns;
            if (v.kind === 'point') record.sqlSource = pointHexSql(url, allPropertyKeys(v.features));
        }
        // Keep one record per url (idempotent re-upload).
        this.uploads = this.uploads.filter(u => u.url !== url);
        this.uploads.push(record);

        const noun = v.kind === 'point' ? 'point' : 'feature';
        const from = r.note ? `; ${r.note}` : '';
        this._setStatus(`Added "${displayName}" (${record.featureCount} ${noun}${record.featureCount === 1 ? '' : 's'}${from}).`);
        window.dispatchEvent(new CustomEvent('geojson-uploaded', { detail: record }));
        return { success: true, ...record };
    }

    /**
     * Open the file chooser, as the upload button does (the report's Upload
     * button). With `store: false` the file chosen is read and drawn for the
     * page and stored nowhere (the Table's area, SchmidtDSE/glen#687).
     */
    open({ store = true } = {}) {
        this._storeNext = store !== false;
        this._input?.click();
    }

    /** A file chosen in the picker, or null when it closed without one: the next upload is stored as usual. */
    _picked(file) {
        const store = this._storeNext;
        this._storeNext = true;
        return file ? this.handleFile(file, { store }) : null;
    }

    /** All uploaded datasets, most recent last. */
    getUploads() { return this.uploads.slice(); }

    /** Files on the map that the SQL cannot read (yet): `status` is "storing" or "failed". */
    getUnstored() { return [...this._unstored.values()]; }

    /** Resolves when no file is being stored, or after `ms`. */
    async whenStored(ms) {
        const waits = this.getUnstored().filter(u => u.status === 'storing').map(u => u.done);
        if (!waits.length) return;
        let timer;
        await Promise.race([Promise.all(waits), new Promise((r) => { timer = setTimeout(r, ms); })]);
        clearTimeout(timer);
    }

    /** Most recently uploaded dataset, or null. */
    getLatest() { return this.uploads.length ? this.uploads[this.uploads.length - 1] : null; }
}
