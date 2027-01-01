/**
 * portolan-catalog.js — Load Portolan collections into map layer configs.
 *
 * Config (layers-input.json):
 *
 *   "catalog": "https://…/catalog.json",        // optional root
 *   "collections": [
 *     "https://…/parishes/collection.json",      // a collection by URL
 *     "road-blockages",                          // or by id, found under `catalog`
 *     { "url": "https://…/children-0-19/collection.json",
 *       "display_name": "Children 0–19", "visible": true,
 *       "style": "graduated",                    // a named Portolan style
 *       "colormap": "viridis", "rescale": "0,20",// rasters
 *       "tooltip": ["adm1_name", "share_damaged"],
 *       "group": "Population" }
 *   ]
 *
 * With `catalog` and no `collections`, every collection under the root is
 * loaded, up to `max_collections` (default 25).
 *
 * Each renderable thing in a collection becomes one layer: a PMTiles archive
 * (vector) or a COG (raster). A collection with one becomes a layer whose id is
 * the collection id; a collection with several gets `<collection>/<key>` ids.
 */

import {
    resolveHref, findVectorSources, findStyleAssets, findRasterAssets,
    defaultRescale, styleToLayer, describeColor, pmtilesLayerInfo, stylesForFile,
    agentsLink, providerSummary, portolanVersion, collectionColumns,
    rasterBand, selectAssets, layerSettings, itemHref, itemDate, itemMirrorUrl, framesFromItems, withAbsoluteHrefs,
} from './portolan.js';
import { findCollections } from '../app/catalog-tree.js';
import { cogTileUrl, normalizeLegendClasses, MAX_TILE_URL } from '../app/cog-tiles.js';
import { DEFAULT_TITILER, titilerUrls } from '../app/tile-servers.js';
import { searchApi, IMAGERY_DEFAULTS, MOSAIC_MIN_ZOOM } from '../app/stac-imagery.js';
import { legendForStyle } from '../app/legend-helpers.js';
import { resolveFrameSource } from '../app/raster-frames.js';

const DEFAULT_FILL = { 'fill-color': '#2E7D32', 'fill-opacity': 0.5 };
const DEFAULT_LINE = { 'line-color': '#1565C0', 'line-width': 1.5 };
const DEFAULT_CIRCLE = { 'circle-color': '#C62828', 'circle-radius': 4, 'circle-opacity': 0.8 };
const TOOLTIP_FIELDS = 4;
// Without an items.parquet mirror a series reads one JSON file per item; past
// this many it reads only the most recent, and says so.
const MAX_SERIES_ITEMS = 400;
const ITEM_FETCHES_AT_ONCE = 8;
/**
 * How long loading waits for the PMTiles archives' own metadata, all of them
 * together. One stalled server held every layer of a map back for as long as
 * it stalled; now its layers start from the catalog record and are corrected
 * when the archive answers.
 */
export const TILE_WAIT_MS = 5000;

/**
 * TiTiler tile URL for a single-band COG, built by the full app's
 * `cogTileUrl` (app/cog-tiles.js) so both apps draw a raster the same way.
 */
export function titilerTileUrl(titilerUrl, cogUrl, { colormap, rescale, nodata, classes, classColormap, unscale, bidx, rgb } = {}) {
    return cogTileUrl(titilerUrl, cogUrl, {
        rgb: rgb || null,
        legendType: classes?.length ? 'categorical' : null,
        legendClasses: classes || null,
        classColormap: classColormap || null,
        colormap: colormap || 'viridis',
        rescale,
        nodata,
        unscale,
        bidx: bidx ?? null,
    });
}

/** What the wait for the archives gives when it runs out. */
const LATE = Symbol('late');

/** Read a PMTiles archive's metadata through the page's pmtiles global. */
async function browserPmtilesMetadata(url) {
    if (typeof pmtiles === 'undefined') return null;
    // eslint-disable-next-line no-undef
    const p = new pmtiles.PMTiles(url);
    return p.getMetadata();
}

export class PortolanCatalog {
    /**
     * @param {Object} [deps] - injectable for tests
     * @param {(url: string) => Promise<Object>} [deps.fetchJson]
     * @param {(url: string) => Promise<Object|null>} [deps.pmtilesMetadata]
     * @param {number} [deps.tileWaitMs] - see TILE_WAIT_MS
     */
    constructor(deps = {}) {
        this.fetchJson = deps.fetchJson || defaultFetchJson;
        this.pmtilesMetadata = deps.pmtilesMetadata || browserPmtilesMetadata;
        this.readItemMirror = deps.readItemMirror || defaultReadItemMirror;
        this.tileWaitMs = deps.tileWaitMs ?? TILE_WAIT_MS;
        /** @type {Map<string, Promise<Object|null>>} archive URL → its metadata, null when unreadable */
        this._archives = new Map();
        /** Called with a layer's id when its archive answered after loading and changed its record. */
        this.onLayerRefined = null;
        /** @type {Map<string, Object>} collection id → dataset record */
        this.datasets = new Map();
        /** @type {Map<string, Object>} layer id → layer record */
        this.layers = new Map();
        this.titilerUrl = DEFAULT_TITILER;
        /** The same server with its backups (app/tile-servers.js), shared with the map. */
        this.tileServers = null;
    }

    async load(appConfig = {}) {
        this.appConfig = appConfig;
        this._tileDeadline = null;
        this.titilerUrl = titilerUrls(appConfig.titiler_url)[0];
        const specs = (appConfig.collections || []).map(c => (typeof c === 'string' ? { ref: c } : { ...c, ref: c.url || c.collection_url || c.id || c.collection_id }));

        // Ids (not URLs) are resolved by walking the root catalog once.
        const needWalk = !specs.length || specs.some(s => !isUrl(s.ref));
        let found = new Map();
        if (needWalk && appConfig.catalog) {
            found = await this._walk(appConfig.catalog, appConfig.max_collections ?? 25, !specs.length ? null : new Set(specs.filter(s => !isUrl(s.ref)).map(s => s.ref)));
        }
        const targets = specs.length
            ? specs.map(s => ({ spec: s, url: isUrl(s.ref) ? s.ref : found.get(s.ref) }))
            : [...found.values()].map(url => ({ spec: {}, url }));

        // Fetch in parallel, then settle ids in config order, so which
        // collection keeps a shared id never depends on network timing.
        const fetched = await Promise.allSettled(targets.map(async ({ spec, url }) => {
            if (!url) {
                console.warn(`[Portolan] Collection "${spec.ref}" not found under ${appConfig.catalog || '(no catalog configured)'}`);
                return null;
            }
            return { spec, ...await this._namedCollection(url, spec.collection_id || spec.id) };
        }));
        const urlOf = new Map();   // dataset id → collection URL
        const jobs = fetched.map((r) => {
            if (r.status === 'rejected') {
                console.warn('[Portolan] Failed to load a collection:', r.reason?.message || r.reason);
                return null;
            }
            if (!r.value) return null;
            const { spec, collection, url } = r.value;
            const id = uniqueDatasetId(String(spec.id || collection.id), url, urlOf);
            urlOf.set(id, url);
            return { spec, collection, url, id };
        });
        const results = await Promise.allSettled(jobs.map(j => (j ? this.addCollection(j.collection, j.url, j.spec, { id: j.id }) : null)));
        for (const r of results) {
            if (r.status === 'rejected') console.warn('[Portolan] Failed to load a collection:', r.reason?.message || r.reason);
        }
        // Keep config order, which is also map draw order. Entries, not URLs:
        // one collection can be listed twice (a series and some single days),
        // and then its entries' layers are one dataset's.
        this.datasets = new Map();
        for (const r of results) {
            const d = r.status === 'fulfilled' ? r.value : null;
            if (!d) continue;
            const prev = this.datasets.get(d.id);
            if (prev) prev.layerIds.push(...d.layerIds.filter(l => !prev.layerIds.includes(l)));
            else this.datasets.set(d.id, d);
        }
        console.log(`[Portolan] ${this.datasets.size} collections, ${this.layers.size} layers`);
    }

    /**
     * Start reading an archive's metadata, once per URL. A collection asks for
     * all of its archives before adding its layers one by one, so they are
     * read side by side. The wait for them starts with the first.
     * @returns {Promise<Object|null>} null when it cannot be read
     */
    _readArchive(url) {
        this._tileDeadline ??= new Promise(r => setTimeout(r, this.tileWaitMs, LATE));
        if (!this._archives.has(url)) {
            this._archives.set(url, Promise.resolve().then(() => this.pmtilesMetadata(url)).catch(e => {
                console.warn(`[Portolan] PMTiles metadata for ${url} unreadable: ${e.message}`);
                return null;
            }));
        }
        return this._archives.get(url);
    }

    /**
     * An archive's metadata, or null once loading has waited long enough. Then
     * `whenLate` gets it if it comes after all.
     */
    async _archiveMetadata(url, whenLate) {
        const read = this._readArchive(url);
        const meta = await Promise.race([read, this._tileDeadline]);
        if (meta !== LATE) return meta;
        console.warn(`[Portolan] ${url} has not answered; its layer starts from the catalog record`);
        read.then(late => { if (late) whenLate(late); });
        return null;
    }

    /** Start reading the archives of these picks (selectAssets). */
    _readArchives(picks) {
        for (const { kind, src, vkind, members } of picks) {
            if (kind === 'vector' && !src.geojson) this._readArchive(src.url);
            if (kind === 'versioned' && vkind === 'vector') {
                for (const m of members) if (!m.src.geojson && !m.src.layers[0]) this._readArchive(m.src.url);
            }
        }
    }

    /** Warn when a layer id is already taken: the later layer replaces it. */
    _claimLayerId(layerId, dataset) {
        const prev = this.layers.get(layerId);
        if (prev) console.warn(`[Portolan] Layer id "${layerId}" is used twice (${prev.datasetId} and ${dataset.id}); the later one replaces the earlier. Give an entry an "id" in layers-input.json to tell them apart.`);
    }

    /**
     * The collection at `url`, or, when that is a parent and the entry names
     * one of its descendants by id, that descendant. v3 apps wrote the parent
     * as `collection_url` and the collection they meant as `collection_id`,
     * and the full app looked below the parent for it.
     */
    async _namedCollection(url, wantedId) {
        const collection = await this.fetchJson(url);
        if (!wantedId || collection.id === wantedId || !(collection.links || []).some(l => l.rel === 'child')) return { collection, url };
        const hit = (await findCollections(url, [String(wantedId)], { fetchJson: this.fetchJson })).get(String(wantedId));
        return hit ? { collection: hit.doc, url: hit.url } : { collection, url };
    }

    /**
     * Walk a catalog (and its sub-catalogs) for collection URLs.
     * @param {Set<string>|null} wanted - ids to find, or null for all
     * @returns {Promise<Map<string, string>>} id → collection URL
     */
    async _walk(rootUrl, limit, wanted) {
        // Ids are found at any depth, through Catalogs and Collections alike,
        // so they resolve under our bucket-level Collections as well as the
        // Portolan layout (#441).
        if (wanted) {
            try {
                const found = await findCollections(rootUrl, wanted, {
                    fetchJson: this.fetchJson,
                    onError: (u, e) => console.warn(`[Portolan] Could not read ${u}: ${e.message}`),
                });
                return new Map([...found].map(([id, hit]) => [id, hit.url]));
            } catch (e) {
                console.warn(`[Portolan] Could not read ${rootUrl}: ${e.message}`);
                return new Map();
            }
        }
        const out = new Map();
        const queue = [rootUrl];
        const seen = new Set();
        while (queue.length && out.size < limit) {
            const url = queue.shift();
            if (seen.has(url)) continue;
            seen.add(url);
            let doc;
            try { doc = await this.fetchJson(url); } catch (e) {
                console.warn(`[Portolan] Could not read ${url}: ${e.message}`);
                continue;
            }
            if (doc.type === 'Collection') {
                out.set(doc.id, url);
                continue;
            }
            for (const l of doc.links || []) {
                if (l.rel === 'child') queue.push(resolveHref(l.href, url));
            }
        }
        return out;
    }

    /**
     * Register one collection and its layers.
     * @param {Object} collection - STAC collection JSON
     * @param {string} url - where it was fetched from (hrefs resolve against it)
     * @param {Object} [spec] - the collection's entry in config
     */
    async addCollection(collection, url, spec = {}, { id: settledId } = {}) {
        const id = settledId || spec.id || collection.id;
        const vectors = findVectorSources(collection, url);
        const rasters = findRasterAssets(collection, url);
        const styles = findStyleAssets(collection, url);
        const many = vectors.length + rasters.length > 1;
        const providers = providerSummary(collection);

        const dataset = {
            id,
            url,
            title: spec.display_name || collection.title || id,
            description: collection.description || '',
            license: collection.license || null,
            portolanVersion: portolanVersion(collection),
            producers: providers.producers,
            host: providers.host,
            agentsUrl: agentsLink(collection, url),
            bbox: collection.extent?.spatial?.bbox?.[0] || null,
            columns: collectionColumns(collection),
            // The full app's `"group": { "name", "collapsed" }` starts the group folded.
            groupCollapsed: !!(spec.group && typeof spec.group === 'object' && spec.group.collapsed),
            layerIds: [],
            stac: collection,
            // glen's data page and citations read the raw record under this name.
            _rawStac: collection,
        };

        // Styles are small JSON documents; read all of them so the agent can
        // switch between them without a round trip.
        const styleDocs = await Promise.all(styles.map(async s => {
            try { return { ...s, doc: await this.fetchJson(s.url) }; } catch (e) {
                console.warn(`[Portolan] Style ${s.url} unreadable: ${e.message}`);
                return null;
            }
        }));
        const usableStyles = styleDocs.filter(Boolean);

        const { picks, missing } = selectAssets(spec.assets, vectors, rasters);
        if (missing.length) console.warn(`[Portolan] ${id}: no drawable asset ${missing.map(m => `"${m}"`).join(', ')}`);
        this._readArchives(picks);
        for (const pick of picks) {
            const { kind, src, entry } = pick;
            const settings = layerSettings(spec, entry);
            delete settings.items;
            delete settings.assets;
            if (kind === 'versioned') {
                // A logical layer named by its entry, as in the full app.
                await this._addVersioned(dataset, `${id}/${entry.id}`, entry.display_name || dataset.title, pick, settings, usableStyles);
                continue;
            }
            // The full app's `alias` draws one asset as several layers (other
            // filters or styles of one file), each named by its alias.
            const alias = typeof entry.alias === 'string' && entry.alias.trim() ? entry.alias.trim() : null;
            // A config naming another key of the same file (two STAC assets
            // with one href, drawn twice) gets a layer of its own under that key.
            const key = entry.id != null && String(entry.id) !== src.key ? String(entry.id) : src.key;
            const layerId = alias ? `${id}/${alias}` : (many || key !== src.key ? `${id}/${key}` : id);
            const title = entry.display_name || (many || alias ? (src.title || `${dataset.title} (${key})`) : dataset.title);
            if (kind === 'vector') await this._addVector(dataset, layerId, title, src, settings, usableStyles);
            else this._addRaster(dataset, layerId, title, src, settings);
        }

        if (Array.isArray(spec.items)) await this._addItems(dataset, collection, url, spec, usableStyles);

        // Scenes found by a STAC API search as the view moves (SchmidtDSE/glen#641).
        // A list draws one collection several ways, such as true colour and NDVI.
        for (const im of [spec.imagery].flat()) if (im) this._addImagery(dataset, collection, url, spec, im);

        if (spec.control?.bind === 'frame' && spec.control.frames === 'items') {
            const seriesId = vectors.length + rasters.length > 0 || Array.isArray(spec.items) ? `${id}/series` : id;
            await this._addSeries(dataset, collection, url, spec, seriesId);
        }

        if (!dataset.layerIds.length) {
            const hasItems = (collection.links || []).some(l => l.rel === 'item');
            console.warn(`[Portolan] ${id}: nothing to draw (no PMTiles link or visual asset, no COG data asset)${hasItems && !spec.items ? '; its data is in items, so list the ones to draw under "items"' : ''}`);
        }
        this.datasets.set(id, dataset);
        return dataset;
    }

    /**
     * Register an imagery layer: a collection served by a STAC API, its
     * scenes searched for the view and a date window and drawn as true
     * colour (SchmidtDSE/glen#641). The entry's `imagery` block gives the
     * asset, dates, cloud limit, minimum zoom and how many scenes at once,
     * or with `mosaic_url` the server that mosaics them (SchmidtDSE/glen#658).
     */
    _addImagery(dataset, collection, url, spec, entry) {
        const im = typeof entry === 'object' ? entry : {};
        const layerId = dataset.layerIds.length || im.id ? `${dataset.id}/${im.id || 'imagery'}` : dataset.id;
        if (this._taken(layerId)) return;
        const settings = Object.fromEntries(Object.entries({
            asset: im.asset, datetime: im.datetime, max_cloud: im.max_cloud, min_zoom: im.min_zoom,
            max_items: im.max_items, search_limit: im.search_limit, window_days: im.window_days,
            prefer: im.prefer === 'date' ? 'date' : undefined,
        }).filter(([, v]) => v !== undefined));
        const mosaic = im.mosaic_url ? {
            url: im.mosaic_url,
            ...(im.sortby && { sortby: im.sortby }),
            render: im.render || { assets: [im.asset || IMAGERY_DEFAULTS.asset] },
        } : null;
        if (mosaic) settings.min_zoom ??= MOSAIC_MIN_ZOOM;
        const bidx = Array.isArray(im.bidx) && im.bidx.length === 3 ? im.bidx : [1, 2, 3];
        const s = layerSettings(spec, {});
        this._claimLayerId(layerId, dataset);
        this.layers.set(layerId, {
            layerId,
            datasetId: dataset.id,
            kind: 'imagery',
            title: im.display_name || spec.display_name || dataset.title,
            visible: (im.visible ?? s.visible) === true,
            opacity: s.opacity ?? 1,
            ...panelFields(dataset, s),
            imagery: {
                api: searchApi(collection, url, im.api),
                collection: im.collection || collection.id,
                settings,
                bidx,
                ...(mosaic && { mosaic }),
            },
        });
        dataset.layerIds.push(layerId);
    }

    /**
     * Register one PMTiles layer.
     * @param {Object} dataset - the collection's record
     * @param {Object} v - from findVectorSources
     * @param {Object} s - the collection's config with this asset's entry over it
     * @param {Array} usableStyles - the collection's styles, with their documents
     */
    async _addVector(dataset, layerId, title, v, s, usableStyles) {
        if (this._taken(layerId)) return;
        const record = (meta) => this._vectorRecord(dataset, layerId, title, v, s, usableStyles, meta);
        const meta = v.geojson ? null : await this._archiveMetadata(v.url, (late) => {
            const l = this.layers.get(layerId);
            if (l !== added) return;
            // the same record, which others hold; its versions stay
            Object.assign(l, record(late));
            this.onLayerRefined?.(layerId);
        });
        const added = record(meta);
        this._claimLayerId(layerId, dataset);
        this.layers.set(layerId, added);
        dataset.layerIds.push(layerId);
        return layerId;
    }

    /** A PMTiles or GeoJSON layer's record, from its catalog entry and what its archive says (null: nothing). */
    _vectorRecord(dataset, layerId, title, v, s, usableStyles, meta) {
        // The style names the source layer too; prefer the catalog's
        // pmtiles:layers, then the style, then the archive itself. A GeoJSON
        // file takes no published style, as in the full app.
        const ownStyles = v.geojson ? [] : stylesForFile(usableStyles, v.url);
        const defaultStyleDoc = ownStyles.find(st => st.isDefault)?.doc;
        const styleSourceLayer = defaultStyleDoc?.layers?.find(l => l['source-layer'])?.['source-layer'];
        const info = pmtilesLayerInfo(meta, v.layers[0] || styleSourceLayer || null);
        // Only the archive's own list is the truth about what features carry;
        // set_filter refuses a field missing from it (SchmidtDSE/glen#527).
        const fieldsFromTiles = Object.keys(info.fields).length > 0;
        // Without the archive's own field list, the asset's table:columns
        // name the feature properties (our current STAC carries them).
        if (!Object.keys(info.fields).length && v.columns.length) {
            info.fields = Object.fromEntries(v.columns
                .filter(c => !/^(geometry|geom|bbox)$/i.test(c.name))
                .map(c => [c.name, c.type || 'unknown']));
        }
        const sourceLayer = v.layers[0] || styleSourceLayer || info.layerName || v.key;

        // Every style converted for this geometry, keyed by name. A render
        // type set in config (the full app's `layer_type`) picks the geometry.
        const forced = ['fill', 'line', 'circle'].includes(s.render_type) ? s.render_type : null;
        const geometry = { fill: 'Polygon', line: 'LineString', circle: 'Point' }[forced] || info.geometryType;
        const namedStyles = new Map();
        for (const st of ownStyles) {
            const converted = styleToLayer(st.doc, geometry);
            if (converted) namedStyles.set(st.name, { ...converted, title: st.title || st.doc?.name || st.name, isDefault: st.isDefault });
        }
        const chosenName = s.style && namedStyles.has(s.style) ? s.style : [...namedStyles.keys()][0];
        const chosen = chosenName ? namedStyles.get(chosenName) : null;
        const renderType = forced || chosen?.renderType || ({ Polygon: 'fill', LineString: 'line', Point: 'circle' }[info.geometryType] || 'fill');
        const paint = s.paint || chosen?.paint || { fill: DEFAULT_FILL, line: DEFAULT_LINE, circle: DEFAULT_CIRCLE }[renderType];

        return {
            layerId,
            datasetId: dataset.id,
            kind: 'vector',
            title,
            visible: s.visible === true,
            url: v.url,
            // the STAC asset, whose table:primary_key and glen:hex a subject kind reads (SchmidtDSE/glen#648)
            // (a `pmtiles` link is named after its file, so the asset is the one of the same file)
            assetKey: [v.key, ...(v.aliases || [])].find(k => {
                const a = dataset.stac?.assets?.[k];
                return a?.href && resolveHref(a.href, dataset.url) === v.url;
            }) || null,
            sourceLayer,
            // Layers drawn from one file share its source, as the full app's aliases do.
            sourceId: `src-${v.url}`,
            geometryType: info.geometryType,
            fields: info.fields,
            fieldsFromTiles,
            renderType,
            paint,
            outlinePaint: s.outline_paint || chosen?.outlinePaint || null,
            filter: s.default_filter || chosen?.filter || null,
            paramFilters: Array.isArray(s.param_filters) ? s.param_filters : null,
            ...panelFields(dataset, s),
            ...vectorLegend(s, s.paint ? null : chosen),
            geojson: !!v.geojson,
            control: s.control && s.control.bind !== 'frame' ? s.control : null,
            animation: animationFor(s.animation, dataset),
            // The app's fields win, whichever style is drawn (SchmidtDSE/glen#573);
            // an app's own paint is no published style, so takes no style's fields.
            tooltip: s.tooltip || styleTooltip(info.fields, fieldsFromTiles, s.paint ? { paint } : { ...chosen, paint }),
            tooltipFromApp: !!s.tooltip,
            // the filter on the map is the style's own, so another style replaces it
            styleFilter: s.default_filter ? null : chosen?.filter || null,
            styles: namedStyles,
            defaultStyle: chosenName || null,
        };
    }

    /**
     * Register one COG layer. A `bidx` in config draws that band, and the
     * layer id gains `/band-<n>` so one COG can be listed once per band. The
     * catalog's render describes band 1, so it is set aside for another band.
     * @param {Object} r - from findRasterAssets
     * @param {Object} s - the collection's config with this asset's entry over it
     */
    _addRaster(dataset, layerId, title, r, s) {
        if (oneBand(s.bidx)) layerId = `${layerId}/band-${Number(s.bidx)}`;
        if (this._taken(layerId)) return;
        const otherBand = oneBand(s.bidx) && Number(s.bidx) !== 1;
        const render = otherBand ? null : r.render;
        const band = bandFor(r, render, s);
        const colormap = s.colormap || render?.colormap || 'viridis';
        // a colour image is drawn as it is: no range unless one is given (SchmidtDSE/glen#635)
        const rescale = s.rescale || render?.rescale || (band?.rgb ? null : defaultRescale(band));
        this._claimLayerId(layerId, dataset);
        this.layers.set(layerId, {
            layerId,
            datasetId: dataset.id,
            kind: 'raster',
            title,
            visible: s.visible === true,
            url: r.url,
            band,
            colormap,
            rescale,
            defaultColormap: colormap,
            defaultRescale: rescale,
            // The full app's default, and its `paint: { "raster-opacity" }` on a raster asset.
            opacity: s.opacity ?? s.paint?.['raster-opacity'] ?? 0.7,
            ...panelFields(dataset, s),
            legendLabel: s.legend_label || null,
            legendType: s.legend_type || null,
            // The full app's raster time series (#421): dates from a frame-list
            // asset, or from a listing of the COG's folder. A series of items
            // is built separately (_addSeries).
            frames: s.control?.bind === 'frame' && s.control.frames !== 'items'
                ? framesFor(s.control, r, dataset) : null,
        });
        dataset.layerIds.push(layerId);
        return layerId;
    }

    /**
     * Register a collection's items as one raster time series (#462): a
     * collection entry with `control: { bind: "frame", frames: "items" }`.
     * The dates come from the collection's items.parquet mirror when it has
     * one, else from its item links. The layer starts on the latest date and
     * the full app's frame player steps through the rest.
     */
    async _addSeries(dataset, collection, url, spec, layerId) {
        const items = await this._readSeriesItems(collection, url, dataset.id);
        const control = { ...spec.control };
        const frames = framesFromItems(items, control.asset || null);
        if (!frames.length) {
            console.warn(`[Portolan] ${dataset.id}: no dated COG among ${items.length} items, so no time series`);
            return;
        }
        const latest = frames[frames.length - 1];
        const [r] = findRasterAssets({ assets: { [latest.key]: latest.asset }, renders: collection.renders || {} }, latest.href);
        const base = r || { key: latest.key, url: latest.href, title: null, band: rasterBand(latest.asset), render: null, asset: latest.asset };
        base.url = latest.href;
        const settings = layerSettings(spec);
        delete settings.items;
        delete settings.assets;
        const title = spec.display_name || dataset.title;
        const added = this._addRaster(dataset, layerId, title, base, settings);
        const rec = added && this.layers.get(added);
        if (!rec) return;
        rec.series = {
            control,
            frames: frames.map(f => ({ datetime: f.datetime, href: f.href })),
            first: frames[0].datetime,
            last: latest.datetime,
        };
    }

    /**
     * A series' items as `{ id, url, item }`, from the item mirror or the
     * item links. Mirror rows are stac-geoparquet: the properties sit at top
     * level and the asset hrefs are relative to the item's own JSON.
     */
    async _readSeriesItems(collection, url, datasetId) {
        const mirror = itemMirrorUrl(collection, url);
        if (mirror) {
            try {
                const rows = await this.readItemMirror(mirror);
                const items = rows.filter(row => row?.id != null).map(row => ({ id: String(row.id), url: itemHref(collection, url, row.id), item: row }));
                if (items.length) return items;
            } catch (e) {
                console.warn(`[Portolan] ${datasetId}: item mirror ${mirror} unreadable (${e.message}); reading the items one by one`);
            }
        }
        let links = (collection.links || []).filter(l => l.rel === 'item' && typeof l.href === 'string');
        if (links.length > MAX_SERIES_ITEMS) {
            console.warn(`[Portolan] ${datasetId}: ${links.length} items and no item mirror, so only the last ${MAX_SERIES_ITEMS} are read`);
            links = links.slice(-MAX_SERIES_ITEMS);
        }
        const out = new Array(links.length);
        let next = 0;
        const worker = async () => {
            while (next < links.length) {
                const i = next++;
                const itemUrl = resolveHref(links[i].href, url);
                try {
                    const item = await this.fetchJson(itemUrl);
                    out[i] = { id: String(item?.id ?? ''), url: itemUrl, item };
                } catch (e) {
                    console.warn(`[Portolan] ${datasetId}: item ${itemUrl} unreadable: ${e.message}`);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(ITEM_FETCHES_AT_ONCE, links.length) }, worker));
        return out.filter(Boolean);
    }

    /**
     * Register a versioned layer (the full app's `versions`): one panel row
     * with a dropdown over several assets of one kind. The starting version
     * (`default_version`, by label) sets the layer's style; each version keeps
     * its own source, and a raster version its own band and render.
     */
    async _addVersioned(dataset, layerId, title, pick, s, usableStyles) {
        const idx = Math.max(0, pick.members.findIndex(m => m.label === s.default_version));
        const start = pick.members[idx];
        const added = pick.vkind === 'vector'
            ? await this._addVector(dataset, layerId, title, start.src, s, usableStyles)
            : this._addRaster(dataset, layerId, title, start.src, s);
        const rec = added && this.layers.get(added);
        if (!rec) return;
        const versions = [];
        for (const m of pick.members) {
            if (pick.vkind === 'vector') {
                if (m.src.geojson) { versions.push({ label: m.label, url: m.src.url, geojson: true }); continue; }
                const version = { label: m.label, url: m.src.url, sourceLayer: m.src.layers[0] || null };
                versions.push(version);
                if (version.sourceLayer) continue;
                const meta = await this._archiveMetadata(m.src.url, (late) => {
                    const name = pmtilesLayerInfo(late, null).layerName;
                    if (!name || name === version.sourceLayer || this.layers.get(added) !== rec) return;
                    version.sourceLayer = name;
                    this.onLayerRefined?.(added);
                });
                // unread: the starting version's layer name
                version.sourceLayer = pmtilesLayerInfo(meta, null).layerName || rec.sourceLayer;
            } else {
                const otherBand = oneBand(s.bidx) && Number(s.bidx) !== 1;
                const render = otherBand ? null : m.src.render;
                const band = bandFor(m.src, render, s);
                versions.push({
                    label: m.label, url: m.src.url, band,
                    colormap: s.colormap || render?.colormap || null,
                    rescale: s.rescale || render?.rescale || (band?.rgb ? null : defaultRescale(band)),
                });
            }
        }
        rec.versions = versions;
        rec.defaultVersionIndex = idx;
    }

    /** True, with a warning, when a layer id is already registered. */
    _taken(layerId) {
        if (!this.layers.has(layerId)) return false;
        console.warn(`[Portolan] ${layerId} is listed twice; the second is skipped`);
        return true;
    }

    /**
     * Register the items a collection entry lists under `items`: ids, or
     * objects with an `id` and that item's settings. Each item's JSON is read
     * once; its COGs and PMTiles are drawn as layers `<collection>/<item>`, or
     * `<collection>/<item>/<asset>` when the item has more than one. An item
     * entry may take `assets` to pick among them, as a collection entry does.
     */
    async _addItems(dataset, collection, url, spec, usableStyles) {
        const entries = spec.items.map(e => (typeof e === 'string' ? { id: e } : { ...(e || {}) })).filter(e => e.id != null);
        const fetched = await Promise.all(entries.map(async (entry) => {
            const itemUrl = itemHref(collection, url, entry.id);
            try {
                return { entry, itemUrl, item: await this.fetchJson(itemUrl) };
            } catch (e) {
                console.warn(`[Portolan] ${dataset.id}: item "${entry.id}" unreadable at ${itemUrl}: ${e.message}`);
                return null;
            }
        }));
        const collectionSettings = { ...spec };
        delete collectionSettings.items;
        delete collectionSettings.assets;
        for (const got of fetched) {
            if (!got?.item) continue;
            const { entry, itemUrl, item } = got;
            // Renders may sit on the collection or on the item itself.
            const withRenders = { ...item, renders: { ...(collection.renders || {}), ...(item.renders || {}) } };
            const vectors = findVectorSources(item, itemUrl);
            const rasters = findRasterAssets(withRenders, itemUrl);
            const itemMany = vectors.length + rasters.length > 1;
            const { picks, missing } = selectAssets(entry.assets, vectors, rasters);
            if (missing.length) console.warn(`[Portolan] ${dataset.id}/${entry.id}: no drawable asset ${missing.map(m => `"${m}"`).join(', ')}`);
            if (!picks.length) console.warn(`[Portolan] ${dataset.id}/${entry.id}: nothing to draw in this item`);
            this._readArchives(picks);
            const date = itemDate(item);
            const itemTitle = entry.display_name || item.properties?.title || (date ? `${dataset.title}, ${date}` : `${dataset.title} (${entry.id})`);
            for (const { kind, src, entry: assetEntry } of picks) {
                const layerId = itemMany ? `${dataset.id}/${entry.id}/${src.key}` : `${dataset.id}/${entry.id}`;
                const title = assetEntry.display_name || (itemMany ? `${itemTitle} (${src.title || src.key})` : itemTitle);
                const itemSettings = { ...entry };
                delete itemSettings.assets;
                const settings = layerSettings(collectionSettings, itemSettings, assetEntry);
                const added = kind === 'vector'
                    ? await this._addVector(dataset, layerId, title, src, settings, usableStyles)
                    : this._addRaster(dataset, layerId, title, src, settings);
                const rec = added && this.layers.get(added);
                if (rec) { rec.itemId = String(entry.id); rec.date = date; }
            }
        }
    }

    /** The tile URL for a raster layer at its current colormap and range. */
    rasterTileUrl(layer, overrides = {}) {
        const url = titilerTileUrl(this.titilerUrl, layer.url, {
            colormap: overrides.colormap ?? layer.colormap,
            rescale: overrides.rescale ?? layer.rescale,
            nodata: layer.band?.nodata,
            classes: layer.band?.classes,
            classColormap: layer.band?.classColormap,
            unscale: layer.band?.unscale,
            bidx: layer.band?.bidx,
            rgb: layer.band?.rgb,
        });
        if (layer.band?.classColormap) this.tileServers?.addInline(url, layer.band.classes, layer.band.dataClasses);
        return url;
    }

    /** Configs in the shape MapManager.registerLayer takes, in config order. */
    getMapLayerConfigs() {
        const configs = [];
        for (const ds of this.datasets.values()) {
            for (const layerId of ds.layerIds) {
                const l = this.layers.get(layerId);
                if (l.sidebar === false && l.visible) {
                    console.warn(`[Portolan] ${layerId} has "sidebar": false and "visible": true: it draws on load with no panel checkbox, so only the assistant can turn it off.`);
                }
                const base = {
                    layerId,
                    datasetId: ds.id,
                    group: l.group,
                    groupCollapsed: l.groupCollapsed || false,
                    displayName: l.title,
                    defaultVisible: l.visible,
                    sidebar: l.sidebar !== false,
                    toggleGroup: l.toggleGroup || null,
                };
                if (l.kind === 'imagery') {
                    const { api, collection, settings, bidx, mosaic } = l.imagery;
                    configs.push({
                        ...base,
                        type: 'imagery',
                        paint: { 'raster-opacity': l.opacity },
                        imagery: {
                            api, collection, settings, mosaic,
                            tileUrl: (href) => titilerTileUrl(this.titilerUrl, href, { rgb: bidx }),
                        },
                    });
                    continue;
                }
                if (l.kind === 'vector') {
                    configs.push({
                        ...base,
                        type: 'vector',
                        source: l.geojson ? { type: 'geojson', data: l.url } : { type: 'vector', url: `pmtiles://${l.url}` },
                        ...(l.sourceId ? { sourceId: l.sourceId } : {}),
                        ...(l.geojson ? {} : { sourceLayer: l.sourceLayer }),
                        legendLabel: l.legendLabel,
                        legendType: l.legendType,
                        legendClasses: l.legendClasses,
                        legendRange: l.legendRange,
                        legendGradient: l.legendGradient,
                        control: l.control,
                        animation: l.animation,
                        tracksUrl: l.geojson ? l.url : null,
                        renderType: l.renderType === 'fill' ? null : l.renderType,
                        paint: l.paint,
                        outlinePaint: l.outlinePaint,
                        defaultFilter: l.filter,
                        styleFilter: l.styleFilter || null,
                        paramFilters: l.paramFilters || null,
                        columns: Object.entries(l.fields).map(([name, type]) => ({ name, type })),
                        columnsFromTiles: l.fieldsFromTiles === true,
                        tooltipFields: l.tooltip,
                    });
                } else {
                    configs.push({
                        ...base,
                        type: 'raster',
                        source: { type: 'raster', tiles: [this.rasterTileUrl(l)], tileSize: 256 },
                        paint: { 'raster-opacity': l.opacity },
                        colormap: l.colormap,
                        rescale: l.rescale,
                        legendLabel: l.legendLabel || l.band?.unit || null,
                        // a colour image has no colour ramp to show (SchmidtDSE/glen#635)
                        ...(l.band?.rgb && { rgb: true }),
                        // `legend_type: "stepped"` draws the classes as one bar of
                        // colour steps, and "categorical" keeps a row each (#602)
                        legendType: l.legendType === 'stepped'
                            ? (l.band?.classes ? 'categorical' : null)
                            : l.legendType || (l.band?.classes ? 'categorical' : null),
                        legendStepped: l.legendType === 'stepped' ? true : l.legendType === 'categorical' ? false : null,
                        legendClasses: l.band?.classes
                            ? l.band.classes.map(c => ({ value: c.value, name: c.title || c.description || c.name || String(c.value), 'color-hint': c.color_hint || c['color-hint'] }))
                            : null,
                        // The full app's time series, from a frame list or a listing.
                        ...(l.frames && {
                            control: l.frames.control,
                            frameSource: l.frames.source,
                            frameTileUrl: (href) => this.rasterTileUrl({ ...l, url: href }),
                        }),
                        // A series of items plays in the full app's frame player.
                        ...(l.series && {
                            control: l.series.control,
                            frameSource: { frames: l.series.frames },
                            frameTileUrl: (href) => this.rasterTileUrl({ ...l, url: href }),
                        }),
                    });
                }
                // A versioned layer: one source per version, the style shared.
                if (l.versions) {
                    const cfg = configs[configs.length - 1];
                    cfg.versions = l.versions.map((v, i) => (l.kind === 'vector'
                        ? (v.geojson
                            ? { label: v.label, type: 'vector', sourceId: `src-${layerId}-v${i}`, source: { type: 'geojson', data: v.url } }
                            : { label: v.label, type: 'vector', sourceId: `src-${layerId}-v${i}`, source: { type: 'vector', url: `pmtiles://${v.url}` }, sourceLayer: v.sourceLayer })
                        : {
                            label: v.label, type: 'raster', colormap: v.colormap, rescale: v.rescale, sourceId: `src-${layerId}-v${i}`,
                            source: { type: 'raster', tiles: [this.rasterTileUrl({ ...l, url: v.url, band: v.band, colormap: v.colormap || l.colormap, rescale: v.rescale || l.rescale })], tileSize: 256 },
                        }));
                    cfg.defaultVersionIndex = l.defaultVersionIndex;
                    delete cfg.source;
                }
                if (l.kind !== 'vector') this._checkTileUrls(l, configs[configs.length - 1]);
            }
        }
        return configs;
    }

    /**
     * A raster whose tile URL is too long for the tile server, as an inline
     * colormap of hundreds of classes makes it, draws nothing; its row says so
     * and it has no legend (SchmidtDSE/glen#630).
     */
    _checkTileUrls(l, cfg) {
        const urls = [cfg.source, ...(cfg.versions || []).map(v => v.source)].map(s => s?.tiles?.[0]).filter(Boolean);
        if (!urls.some(u => u.length > MAX_TILE_URL)) return;
        const n = l.band?.classes?.length;
        l.tileError = n
            ? `Not drawn: its ${n} classes are too many to colour in a tile request.`
            : 'Not drawn: its tile requests are too long for the tile server.';
        Object.assign(cfg, { tileError: l.tileError, legendType: null, legendClasses: null, legendStepped: null });
    }

    getAll() {
        return [...this.datasets.values()];
    }

    /** The ids of the loaded collections, in config order. */
    getIds() {
        return [...this.datasets.keys()];
    }

    /**
     * A loaded collection's STAC by id, for the catalog tools
     * (app/catalog-tools.js). Only collections the app lists resolve: an app
     * sees its own data and nothing else (#441, docs/design/data-scope.md).
     * Portolan has no nested collections, so there are no children to list.
     * The id match ignores case.
     *
     * @returns {Promise<{doc: Object, url: string, children: Array}|null>}
     */
    async resolveStac(id) {
        const want = String(id ?? '').trim();
        const ds = this.datasets.get(want)
            || [...this.datasets.values()].find(d => d.id.toLowerCase() === want.toLowerCase());
        return ds ? { doc: ds.stac, url: ds.url, children: [] } : null;
    }

    /**
     * The catalog section of the system prompt: what the agent needs to pick
     * a collection and a layer, and no more. Each collection's id, title and
     * one-sentence summary, then each layer's id and name. Properties,
     * published styles, raster statistics and classes, source and license
     * are describe_layer's; columns and data files are get_schema's. So a
     * collection whose layers share columns and styles costs a line per
     * layer, not a page of repeats. v3 printed the same kind of index above
     * `catalog_index_threshold`; core prints it for every app.
     *
     * Static for a deployment, so it can sit in the cached prompt prefix
     * (docs/design/prompt-prefix-stability.md).
     */
    generatePrompt() {
        const lines = ['## Layers'];
        for (const ds of this.datasets.values()) {
            const title = oneLine(ds.title, 160);
            lines.push('', `### \`${ds.id}\`: ${title}`);
            const summary = firstSentence(ds.description, 200);
            if (summary && summary !== title) lines.push(summary);
            for (const layerId of ds.layerIds) {
                const l = this.layers.get(layerId);
                const notes = [
                    l.kind === 'vector' ? `vector ${(l.geometryType || '').toLowerCase()}`.trim()
                        : l.kind === 'imagery' ? `${l.imagery.mosaic ? 'satellite imagery mosaic' : 'true-colour imagery'}, searched by date from zoom ${l.imagery.settings.min_zoom ?? IMAGERY_DEFAULTS.min_zoom}`
                            : 'raster',
                    l.series ? `time series of ${l.series.frames.length} dates from ${l.series.first} to ${l.series.last}` : l.date,
                    l.band?.bidx ? `band ${l.band.bidx}` : null,
                    l.visible ? 'on at start' : null,
                ].filter(Boolean).join(', ');
                // A layer named as its collection is not named twice.
                const name = l.title && l.title !== ds.title ? ` ${oneLine(l.title, 120)}` : '';
                lines.push(`- \`${layerId}\`${name} (${notes})`);
            }
        }
        return lines.join('\n');
    }
}

/**
 * The catalog as the session export reads it: the same object, but each
 * collection's raw STAC with absolute asset hrefs, so the report can cite the
 * collections a session queried (Portolan hrefs are relative).
 */
export function exportCatalogView(catalog) {
    return Object.create(catalog, {
        getAll: {
            value: () => catalog.getAll().map(d => ({ ...d, _rawStac: withAbsoluteHrefs(d._rawStac, d.url) })),
        },
    });
}

/**
 * A vector layer's legend, by the full app's rules: `legend_*` in config win;
 * else a legend read from the catalog style's colours (swatches for a
 * `match`, a colorbar for a ramp). Paint set in config gets a legend only
 * when config asks for one, as in the full app.
 */
function vectorLegend(s, style) {
    const fromConfig = s.legend_type || s.legend_classes;
    const derived = !fromConfig && style ? legendForStyle(style) : { legendType: null, legendClasses: null };
    return {
        legendType: s.legend_type || (s.legend_classes ? 'categorical' : null) || derived.legendType,
        legendClasses: normalizeLegendClasses(s.legend_classes) || derived.legendClasses,
        legendLabel: s.legend_label || null,
        legendRange: Array.isArray(s.legend_range) ? s.legend_range : null,
        legendGradient: Array.isArray(s.legend_gradient) ? s.legend_gradient : null,
    };
}

/**
 * The full app's trajectory `animation` block, with `static_positions_asset`
 * (another asset of the collection) resolved to its URL.
 */
function animationFor(animation, dataset) {
    if (!animation || typeof animation !== 'object') return null;
    const out = { ...animation };
    const key = animation.static_positions_asset;
    const href = key && dataset.stac?.assets?.[key]?.href;
    if (href) out.static_positions_url = resolveHref(href, dataset.url);
    return out;
}

/** A raster's frame source for the full app's `control.frames`, or null. */
function framesFor(control, r, dataset) {
    const source = resolveFrameSource(control, { ...r.asset, href: r.url }, dataset.stac?.assets || {}, dataset.url);
    return source ? { control: { ...control }, source } : null;
}

/** Whether a config `bidx` names one band, rather than a colour image's three. */
function oneBand(bidx) {
    return bidx != null && !Array.isArray(bidx);
}

/** A COG's band, with the layer's band settings applied when it has any. */
function bandFor(src, render, s) {
    const custom = s.bidx != null || s.nodata != null || s.legend_classes || typeof s.unscale === 'boolean';
    return custom ? rasterBand(src.asset, render, s) : src.band;
}

/**
 * A layer's place in the panel: its group (and whether that group starts
 * folded), whether it has a panel row at all (`sidebar`), and the toggle
 * group whose one row it shares, as in the full app.
 */
function panelFields(dataset, s) {
    return {
        group: s.group || null,
        groupCollapsed: dataset.groupCollapsed || s.group_collapsed || false,
        sidebar: s.sidebar !== false,
        toggleGroup: typeof s.toggle_group === 'string' && s.toggle_group.trim() ? s.toggle_group.trim() : null,
    };
}

/**
 * The hover fields a layer takes with a style: the ones its publisher names
 * (SchmidtDSE/glen#573), less any its tiles do not carry, else a guess. A
 * style that names only the property it colours by says no more than its paint
 * does, and most such lists were written from the paint: the guess has that
 * property too, after the feature's name.
 */
export function styleTooltip(fields, fieldsFromTiles, style) {
    const named = (style?.tooltipFields || []).filter(f => !fieldsFromTiles || f in (fields || {}));
    const colourOnly = named.length === 1 && colourReads(style.paint, named[0]);
    return named.length && !colourOnly ? named : defaultTooltip(fields, style?.paint, named[0]);
}

/** Whether a paint's colour, in any form of expression, reads a property. */
function colourReads(paint, name) {
    const reads = (x) => Array.isArray(x) && ((x[0] === 'get' && x[1] === name) || x.some(reads));
    return ['fill-color', 'circle-color', 'line-color'].some(k => reads(paint?.[k]));
}

/**
 * Hover fields when neither config nor the style names any: a name-like field to say which
 * feature this is, then the property the style colours by, then other text
 * fields, up to four. `coloured` is that property for a colour
 * describeColor cannot read, such as a `case`.
 */
export function defaultTooltip(fields, paint, coloured = null) {
    const names = Object.keys(fields || {});
    const isText = (n) => /string/i.test(String(fields[n]));
    const out = [];
    const push = (n) => { if (n && !out.includes(n) && out.length < TOOLTIP_FIELDS) out.push(n); };
    // The finest admin level wins: adm1_name says more than adm0_name.
    const level = (n) => Number(/adm(\d)/i.exec(n)?.[1] ?? -1);
    push(names.filter(n => isText(n) && /(^|_)(name|title|label)(_|$)|name$/i.test(n))
        .sort((a, b) => level(b) - level(a))[0]);
    push(describeColor(paint)?.property ?? coloured);
    for (const n of names.filter(isText)) push(n);
    for (const n of names) push(n);
    return out;
}

function isUrl(s) {
    return typeof s === 'string' && /^https?:\/\//.test(s);
}

function oneLine(text, cap) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > cap ? `${t.slice(0, cap - 1)}…` : t;
}

/**
 * A description's first sentence, for the catalog index: whitespace and
 * Markdown emphasis removed, cut at the first full stop that ends a sentence
 * (not the one in "et al." or "e.g."), and capped at `cap` characters.
 */
export function firstSentence(text, cap) {
    const t = String(text || '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
    const end = /[.!?](?=\s+[A-Z0-9("'])/g;
    let m;
    while ((m = end.exec(t))) {
        const word = t.slice(0, m.index).split(' ').pop();
        if (/^(al|e\.g|i\.e|etc|vs|approx|no|st|[a-z])$/i.test(word)) continue;
        return oneLine(t.slice(0, m.index + 1), cap);
    }
    return oneLine(t, cap);
}

/**
 * Read a stac-geoparquet item mirror with the vendored hyparquet, loaded only
 * now. Only the columns a series needs are read, of those the file has.
 * Byte ranges first; a host that refuses them gets one plain download.
 */
async function defaultReadItemMirror(url) {
    const { parquetReadObjects, parquetMetadataAsync, asyncBufferFromUrl } = await import('../app/vendor/hyparquet.js');
    let file;
    try {
        file = await asyncBufferFromUrl({ url });
    } catch {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${res.status} for ${url}`);
        file = await res.arrayBuffer();
    }
    const metadata = await parquetMetadataAsync(file);
    const have = new Set(topLevelColumns(metadata.schema));
    const columns = ['id', 'datetime', 'start_datetime', 'assets'].filter(c => have.has(c));
    return parquetReadObjects({ file, metadata, columns });
}

/** The top-level column names of a Parquet schema (a flattened tree). */
export function topLevelColumns(schema) {
    const names = [];
    const skip = (i) => {
        const n = schema[i]?.num_children || 0;
        let j = i + 1;
        for (let k = 0; k < n; k++) j = skip(j);
        return j;
    };
    let i = 1;
    const roots = schema?.[0]?.num_children || 0;
    for (let k = 0; k < roots && i < schema.length; k++) {
        names.push(schema[i].name);
        i = skip(i);
    }
    return names;
}

/** Waits, in ms, before the second and third tries of a catalog read. */
export const FETCH_RETRY_DELAYS_MS = [500, 1000];

/**
 * Read a catalog document, trying again after a network error or a server
 * error (5xx, 408, 429). A missing file (404) or another refusal fails at
 * once, as does a document that is not JSON: another try gets the same
 * answer, and the map waits on every catalog read (SchmidtDSE/glen#512).
 * @param {string} url
 * @param {Object} [opts]
 * @param {Function} [opts.fetchFn]
 * @param {number[]} [opts.delays] - waits between tries; one more try than waits
 * @param {(ms: number) => Promise<void>} [opts.wait]
 * @returns {Promise<Object>}
 */
export async function defaultFetchJson(url, { fetchFn = (...a) => globalThis.fetch(...a), delays = FETCH_RETRY_DELAYS_MS, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    for (let i = 0; ; i++) {
        let res;
        try {
            res = await fetchFn(url);
        } catch (e) {
            if (i >= delays.length) throw e;
            await wait(delays[i]);
            continue;
        }
        if (res.ok) return res.json();
        const err = new Error(`${res.status} ${res.statusText} for ${url}`);
        const transient = res.status >= 500 || res.status === 408 || res.status === 429;
        if (!transient || i >= delays.length) throw err;
        await wait(delays[i]);
    }
}

/**
 * A dataset id for a collection: its own, unless an earlier entry with a
 * different collection already took it. The same collection listed twice
 * keeps its id. The later one gets a numbered id, with a warning.
 * @param {string} id
 * @param {string} url
 * @param {Map<string, string>} taken - id → collection URL, in config order
 */
export function uniqueDatasetId(id, url, taken) {
    if (!taken.has(id) || taken.get(id) === url) return id;
    let n = 2;
    while (taken.has(`${id}-${n}`)) n++;
    const next = `${id}-${n}`;
    console.warn(`[Portolan] Two collections are both "${id}" (${taken.get(id)} and ${url}); the second is "${next}". Give one an "id" in layers-input.json to name it.`);
    return next;
}
