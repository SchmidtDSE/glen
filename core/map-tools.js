/**
 * map-tools.js — The local tools of glen core: visual control of the map.
 *
 * Every tool acts on the page; none reads or queries data on a server. The
 * map-control tools come from app/map-control-tools.js, shared with the full
 * app; this module adds the tools a Portolan catalog makes possible and the
 * description hints that point at them. Extensions add their own tools
 * through the plugin context (see main.js).
 */

import { describeColor } from './portolan.js';
import { styleTooltip } from './portolan-catalog.js';
import { legendForStyle } from '../app/legend-helpers.js';
import { parquetPath, isQueryableAsset } from '../app/stac-details.js';
import { resolveHref } from '../app/catalog-tree.js';
import { createBasemapTools } from '../app/basemap-tools.js';
import {
    createMapControlTools,
    createProjectionTool,
    createSetTimeTool,
    PICK_LAYER_NUDGE,
} from '../app/map-control-tools.js';

/**
 * Descriptions that point the agent at what a Portolan catalog provides:
 * the published styles and describe_layer, and no SQL.
 */
export const PORTOLAN_HINTS = Object.freeze({
    filterValues: 'IMPORTANT: Never guess property names or categorical values used in filters. Use the ones describe_layer returns for the layer (its properties, and the values its published styles colour by), or values the user gave.',
    styleValues: 'IMPORTANT: For categorical coloring (e.g., a "match" expression), never guess or assume property names or valid values. Use the ones describe_layer returns for the layer, or values the user gave. Prefer apply_style when one of the layer\'s published styles matches the request. Raster colors change with set_raster_colormap, not here.',
    tooltipFields: 'Property names must exactly match the feature properties in the vector tiles, as describe_layer lists them. Unknown names render nothing (no error).',
});

const json = (x) => JSON.stringify(x);

/**
 * glen's map-control tools, set up for a Portolan catalog, plus the three
 * tools only a Portolan catalog supports: apply_style, set_raster_colormap
 * and describe_layer.
 *
 * @param {import('../app/map-manager.js').MapManager} mapManager
 * @param {import('./portolan-catalog.js').PortolanCatalog} catalog
 * @param {Object} [options]
 * @param {{forwardGeocode: Function}|null} [options.geocoder]
 * @returns {Array<Object>} tool definitions for ToolRegistry.registerLocal
 */
export function createCoreMapTools(mapManager, catalog, { geocoder = null } = {}) {
    const unknown = (id) => ({ success: false, error: `Unknown layer: ${id}. Available: ${[...catalog.layers.keys()].join(', ')}` });

    return [
        ...createMapControlTools(mapManager, {
            geocoder,
            hints: PORTOLAN_HINTS,
            layerExtent: (id) => layerExtent(catalog, id),
            reportView: true,
            // Rasters are TiTiler tiles; their "style" is the colour map in the URL.
            resetStyle: (id) => {
                const l = catalog.layers.get(id);
                if (l) delete l.activeStyle;   // a published style is undone by MapManager
                if (l?.kind !== 'raster') return undefined;
                return setRasterColormap(mapManager, catalog, id, { colormap: l.defaultColormap, rescale: l.defaultRescale });
            },
        }),
        createProjectionTool(mapManager),
        ...createBasemapTools(mapManager),
        {
            name: 'apply_style',
            description: `Apply one of the styles the data publisher made for a vector layer. describe_layer lists a layer's published styles and what each colours by. Prefer a published style over writing your own paint when one matches the request.

${PICK_LAYER_NUDGE}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Vector layer' },
                    style: { type: 'string', description: 'Style name, e.g. "categorical" or "graduated"' },
                },
                required: ['layer_id', 'style'],
            },
            execute: (args) => json(applyPublishedStyle(mapManager, catalog, args.layer_id, args.style)),
        },
        {
            name: 'set_raster_colormap',
            description: `Recolour a raster (COG) layer: pick a colour map and the value range it spans. Values below the range take the first colour and values above take the last, so narrow the range to show detail in the bulk of the data. describe_layer gives a raster's minimum, maximum and mean.

Colour maps: viridis, magma, inferno, plasma, cividis, ylorrd, ylgnbu, blues, greens, reds, oranges, purples, greys, rdylgn, rdylbu, spectral, rdbu, brbg (append _r to reverse, e.g. viridis_r).`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Raster layer' },
                    colormap: { type: 'string', description: 'Colour map name' },
                    min: { type: 'number', description: 'Value at the first colour' },
                    max: { type: 'number', description: 'Value at the last colour' },
                },
                required: ['layer_id'],
            },
            execute: (args) => {
                const rescale = (args.min != null && args.max != null) ? `${args.min},${args.max}` : undefined;
                return json(setRasterColormap(mapManager, catalog, args.layer_id, { colormap: args.colormap, rescale }));
            },
        },
        {
            name: 'describe_layer',
            description: 'Full metadata for one layer: every feature property with its description and coded values, the published styles with the values or range each colours by, a raster\'s statistics, unit and classes, the layer\'s versions, its source and license, and links to the publisher\'s README and agent guide. The system prompt names layers only, so call this before you filter, style, recolour or set tooltips on a layer whose properties, styles or values you have not yet seen, and for the source and license to name when you first show a dataset.',
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string' },
                    codes: { type: 'array', items: { type: ['integer', 'string'] }, description: 'A categorical raster: the class codes whose names you want, when its classes are too many to list.' },
                },
                required: ['layer_id'],
            },
            execute: (args) => {
                const l = catalog.layers.get(args.layer_id);
                if (!l) return json(unknown(args.layer_id));
                return json({ success: true, ...describeLayer(catalog, l, { codes: Array.isArray(args.codes) ? args.codes : null }) });
            },
        },
        {
            // As in the full app, for an agent asked what data the app has.
            name: 'list_datasets',
            description: 'List the ids and titles of this app\'s datasets. Their layers are listed in your system prompt; call describe_layer for one layer\'s details.',
            inputSchema: { type: 'object', properties: {}, required: [] },
            execute: () => json({ success: true, datasets: catalog.getAll().map(ds => ({ id: ds.id, title: ds.title })) }),
        },
        // Only an app with a series of items, an animated trajectory layer or
        // an imagery layer (SchmidtDSE/glen#641) gets set_time (#462), so other
        // apps' tool lists are unchanged.
        ...([...catalog.layers.values()].some(l => l.series || l.frames || l.animation || l.kind === 'imagery') ? [createSetTimeTool(mapManager)] : []),
    ];
}

/** A layer's published extent as [w, s, e, n], or null. */
export function layerExtent(catalog, layerId) {
    const l = catalog.layers.get(layerId);
    const b = l && catalog.datasets.get(l.datasetId)?.bbox;
    if (!b) return null;
    return b.length === 6 ? [b[0], b[1], b[3], b[4]] : b;
}

/** Apply a named published style to a vector layer. */
export function applyPublishedStyle(mapManager, catalog, layerId, name) {
    const l = catalog.layers.get(layerId);
    if (!l) return { success: false, error: `Unknown layer: ${layerId}` };
    if (l.kind === 'imagery') return { success: false, error: `${layerId} is true-colour imagery; it has no published styles. set_style takes its raster paint, such as raster-opacity.` };
    if (l.kind !== 'vector') return { success: false, error: `${layerId} is a raster; use set_raster_colormap.` };
    const s = l.styles.get(name);
    if (!s) {
        return { success: false, error: `No style "${name}" for ${layerId}. Published styles: ${[...l.styles.keys()].join(', ') || 'none'}` };
    }
    if (s.renderType !== l.renderType) {
        return { success: false, error: `Style "${name}" draws ${s.renderType} layers but ${layerId} is drawn as ${l.renderType}.` };
    }
    // Paint, outline, filter, legend and hover fields together, which
    // reset_style undoes together.
    const result = mapManager.applyPublishedStyle(layerId, {
        paint: s.paint,
        outlinePaint: s.outlinePaint,
        filter: s.filter,
        ...legendForStyle(s),
        tooltipFields: l.tooltipFromApp ? null : styleTooltip(l.fields, l.fieldsFromTiles, s),
    });
    if (!result.success) return result;
    l.activeStyle = name;
    return { success: true, layer: layerId, style: name, colours_by: coloursBy(s) };
}

/** What a style colours by, with the publisher's names for its values. */
function coloursBy(style) {
    const by = describeColor(style.paint);
    const { legendPublished, legendClasses } = legendForStyle(style);
    if (by?.kind !== 'categorical' || !legendPublished) return by;
    const labels = {};
    for (const c of legendClasses) for (const v of [].concat(c.value ?? [])) if (String(v) !== c.name) labels[v] = c.name;
    return Object.keys(labels).length ? { ...by, labels } : by;
}

/** Rebuild a raster layer's tile URL with a new colour map or range. */
export function setRasterColormap(mapManager, catalog, layerId, { colormap, rescale } = {}) {
    const l = catalog.layers.get(layerId);
    if (!l) return { success: false, error: `Unknown layer: ${layerId}` };
    if (l.kind === 'imagery') return { success: false, error: `${layerId} is true-colour imagery; it has no colour map.` };
    if (l.kind !== 'raster') return { success: false, error: `${layerId} is a vector layer; use set_style or apply_style.` };
    if (l.band?.classes) return { success: false, error: `${layerId} is categorical; its colours come from the publisher's class list.` };
    if (l.band?.rgb) return { success: false, error: `${layerId} is a true-colour image of red, green and blue bands; it has no colour map.` };
    if (l.versions) return { success: false, error: `${layerId} has versions; each version's colour map and range are set in the app's config.` };
    if (l.series || l.frames) return { success: false, error: `${layerId} is a time series; its colour map and range are set in the app's config and stay the same on every date.` };
    if (colormap) l.colormap = String(colormap).toLowerCase();
    if (rescale) l.rescale = rescale;
    const state = mapManager.layers.get(layerId);
    if (!state || !mapManager.map.getSource(state.sourceId)) return { success: false, error: `Raster source for ${layerId} is missing.` };
    replaceRasterTiles(mapManager.map, state.sourceId, state.mapLayerId, catalog.rasterTileUrl(l));
    state.colormap = l.colormap;
    state.rescale = l.rescale;
    mapManager._refreshLegend?.(layerId);
    return { success: true, layer: layerId, colormap: l.colormap, range: l.rescale };
}

/**
 * Point a raster layer at a new tile URL. RasterTileSource#setTiles throws
 * inside the renderer in MapLibre 5.22 while tiles are in flight, so remove
 * the layer and source and add them back at the same place in the stack.
 */
function replaceRasterTiles(map, sourceId, mapLayerId, tileUrl) {
    const style = map.getStyle();
    const idx = style.layers.findIndex(x => x.id === mapLayerId);
    const def = style.layers[idx];
    const beforeId = style.layers[idx + 1]?.id;
    const src = style.sources[sourceId];
    map.removeLayer(mapLayerId);
    map.removeSource(sourceId);
    map.addSource(sourceId, { ...src, tiles: [tileUrl] });
    map.addLayer(def, beforeId);
}

/**
 * How long a raster's class list may be, as JSON, and still be given in
 * full in describe_layer's result. glen-harness cuts that result at 16k
 * characters, and the layer's other details need room beside it. A longer
 * list is given as its count, a legend table to join in SQL and a lookup by
 * code (SchmidtDSE/glen#673).
 */
export const INLINE_CLASSES_CHARS = 6000;

/** A class's code and name, without its colour: the colours are the legend's. */
function className(c) {
    return { value: c.value, name: c.title || c.description || c.name || String(c.value) };
}

/**
 * A collection's legend tables: parquet assets with the `metadata` role,
 * such as LANDFIRE's legend.parquet, one row per class code with its name,
 * to join in SQL (SchmidtDSE/geo-workflows#1198).
 */
export function legendTables(ds) {
    const out = [];
    for (const [key, a] of Object.entries(ds?.stac?.assets || {})) {
        if (!(a?.roles || []).includes('metadata') || !isQueryableAsset(a)) continue;
        const { path } = parquetPath(ds.url ? resolveHref(a.href || '', ds.url) : (a.href || ''));
        out.push({
            asset: key,
            ...(a.title && { title: a.title }),
            read_parquet: `read_parquet('${path}')`,
            ...(Array.isArray(a['table:columns']) && { columns: a['table:columns'].map(c => c?.name).filter(Boolean) }),
            ...(a.description && { description: a.description }),
        });
    }
    return out;
}

/**
 * A raster band for describe_layer (SchmidtDSE/glen#673). Its `classes` are
 * always the data's, from STAC, never an app's trimmed legend: in full when
 * short, else their count, the collection's legend table and the names of
 * the `codes` asked for. An app's legend that shows fewer is said so.
 */
export function describeBand(band, ds, codes = null) {
    if (!band) return band;
    const { classes: shown, dataClasses, ...rest } = band;
    const data = dataClasses || null;
    const out = { ...rest };
    const tables = legendTables(ds);
    if (data) {
        const all = data.map(className);
        out.class_count = all.length;
        if (Array.isArray(codes) && codes.length) {
            const byCode = new Map(all.map(c => [String(c.value), c]));
            const want = [...new Set(codes.map(String))];
            out.classes = want.filter(v => byCode.has(v)).map(v => byCode.get(v));
            const unknown = want.filter(v => !byCode.has(v));
            if (unknown.length) out.unknown_codes = unknown;
            out.classes_note = `The ${out.classes.length} class${out.classes.length === 1 ? '' : 'es'} asked for by code, of ${all.length}.`;
        } else if (JSON.stringify(all).length <= INLINE_CLASSES_CHARS) {
            out.classes = all;
        } else {
            out.classes = null;
            out.classes_note = `${all.length} classes, too many to list here. `
                + (tables.length ? 'Join the legend table below in SQL for every name, or ' : '')
                + 'call describe_layer again with `codes` for the names of the codes you have.';
        }
    }
    if (shown && (!data || shown.length !== data.length)) {
        // the legend on the map, which an app may trim to what it paints
        out.legend = data
            ? { shows: shown.length, of: data.length, note: `The map's legend shows ${shown.length} of the data's ${data.length} classes; the others are not painted.` }
            : { shows: shown.length, classes: shown.map(className) };
    }
    if (tables.length) out.legend_tables = tables;
    return out;
}

/** Everything the catalog knows about one layer, for describe_layer. */
export function describeLayer(catalog, l, { codes = null } = {}) {
    const ds = catalog.datasets.get(l.datasetId);
    const desc = new Map((ds?.columns || []).map(c => [c.name, c.description]));
    const base = {
        layer_id: l.layerId,
        title: l.title,
        collection: ds?.id,
        description: ds?.description,
        license: ds?.license,
        producers: ds?.producers,
        host: ds?.host,
        portolan_version: ds?.portolanVersion,
        collection_url: ds?.url,
        agents_guide: ds?.agentsUrl,
    };
    // The layer panel's controls: its versions and the group it toggles with.
    if (l.versions) {
        base.versions = l.versions.map(v => v.label);
        base.starting_version = l.versions[l.defaultVersionIndex]?.label ?? null;
    }
    if (l.toggleGroup) base.toggle_group = l.toggleGroup;
    if (l.kind === 'imagery') {
        // Its date window and scenes now on show come from get_map_state.
        const st = l.imagery.settings;
        return {
            ...base,
            kind: 'imagery',
            true_colour: true,
            stac_api: l.imagery.api,
            stac_collection: l.imagery.collection,
            asset: st.asset ?? 'visual',
            datetime: st.datetime ?? null,
            max_cloud: st.max_cloud ?? 20,
            min_zoom: st.min_zoom ?? 8,
            max_scenes: st.max_items ?? 48,
        };
    }
    if (l.kind === 'raster') {
        return {
            ...base,
            kind: 'raster',
            ...(l.itemId && { item: l.itemId, date: l.date }),
            ...(l.series && { time_series: { dates: l.series.frames.length, first: l.series.first, last: l.series.last } }),
            band: describeBand(l.band, ds, codes),
            ...(l.band?.rgb
                ? { true_colour: true }
                : { colormap: l.colormap, range: l.rescale }),
            ...(l.tileError && { error: l.tileError }),
        };
    }
    const values = new Map((ds?.columns || []).filter(c => Array.isArray(c.values) && c.values.length).map(c => [c.name, c.values]));
    return {
        ...base,
        kind: 'vector',
        geometry: l.geometryType,
        drawn_as: l.renderType,
        properties: Object.entries(l.fields).map(([name, type]) => ({
            name, type, description: desc.get(name) || null, ...(values.has(name) && { values: values.get(name) }),
        })),
        styles: [...l.styles.entries()].map(([name, s]) => ({ name, title: s.title, colours_by: coloursBy(s) })),
        active_style: l.activeStyle || l.defaultStyle,
    };
}
