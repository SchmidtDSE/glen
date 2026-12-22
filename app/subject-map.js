/**
 * subject-map.js — The subjects' outlines on the map (SchmidtDSE/glen#572):
 * the vector tiles a `map` pick clicks on, with the chosen subject drawn
 * over the rest.
 *
 * subject.boundary:
 *   url           PMTiles archive of the subjects' polygons or points (points are
 *                 drawn and clicked as circles, SchmidtDSE/glen#692)
 *   source_layer  its layer
 *   id_prop       the property holding the subject's id (the list's `id`)
 *   area_prop     optional property holding a feature's area: of overlapping
 *                 outlines under a click, the smallest is chosen (SchmidtDSE/glen#647)
 *   style         { line, line_opacity, selected, selected_width } colours and widths
 *   source        optional id of a source already on the map with these tiles
 *                 (a View layer's), used instead of adding another
 *   outline       false draws no outlines, only the chosen one, for tiles a
 *                 View layer already draws (SchmidtDSE/glen#648)
 *   filter        a MapLibre filter keeping some of the tile's features; it may
 *                 use the report's tokens, as ["<=", ["get", "dist_max_km"], "{{WIDTH}}"],
 *                 and follows them (SchmidtDSE/glen#600)
 */

// the report's tokens in a boundary filter: the same rules as a layer's (filter-tokens.js)
import { expandFilter, filterUsesTokens } from './filter-tokens.js';

export { expandFilter, filterUsesTokens };

export const BOUNDARY_SOURCE = 'report-subjects';
export const BOUNDARY_LAYERS = {
    fill: 'report-subjects-fill', line: 'report-subjects-line', selected: 'report-subjects-selected',
    point: 'report-subjects-point', selectedPoint: 'report-subjects-selected-point',
};

/**
 * Point features (SchmidtDSE/glen#692): MapLibre draws no fill or line for a
 * point, so a boundary of points, such as facilities, is drawn and clicked as
 * circles. Read from each feature, so the config names no geometry.
 */
export const POINTS = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];

/**
 * The source and layer ids of one kind's outlines. The first kind keeps the
 * plain ids, which the Table tab colours; another kind's carry its id.
 */
export function boundaryIds(key = null) {
    if (!key) return { source: BOUNDARY_SOURCE, layers: BOUNDARY_LAYERS };
    const p = `${BOUNDARY_SOURCE}-${key}`;
    return { source: p, layers: { fill: `${p}-fill`, line: `${p}-line`, selected: `${p}-selected`, point: `${p}-point`, selectedPoint: `${p}-selected-point` } };
}

const DEFAULT_STYLE = { line: '#7cc4f0', line_opacity: 0.5, selected: '#ff8a3d', selected_width: 1.6 };

/** The layers that draw a boundary, for MapLibre's addLayer. */
export function boundaryLayers(boundary, key = null, filter = boundary.filter, source = boundaryIds(key).source) {
    const { layers: ids } = boundaryIds(key);
    const st = { ...DEFAULT_STYLE, ...(boundary.style || {}) };
    const base = { source, 'source-layer': boundary.source_layer };
    const none = ['==', ['to-string', ['get', boundary.id_prop]], ''];
    // A boundary may keep only some of its tile's features, as a county
    // layer of the whole country keeps one state's.
    const keep = filter || null;
    const all = (f) => (keep ? (f ? ['all', keep, f] : keep) : f);
    return [
        // Clicks land on the fill, which is all but invisible.
        { id: ids.fill, type: 'fill', ...base, ...(keep && { filter: keep }), paint: { 'fill-color': st.line, 'fill-opacity': 0.01 } },
        ...(boundary.outline === false ? [] : [{ id: ids.line, type: 'line', ...base, ...(keep && { filter: keep }), paint: { 'line-color': st.line, 'line-opacity': st.line_opacity, 'line-width': 0.8 } }]),
        { id: ids.selected, type: 'line', ...base, filter: all(none), paint: { 'line-color': st.selected, 'line-width': st.selected_width } },
        // points: a circle each, all but invisible where a View layer already draws them, and a ring round the chosen one
        { id: ids.point, type: 'circle', ...base, filter: all(POINTS), paint: { 'circle-radius': 5, 'circle-color': st.line, 'circle-opacity': boundary.outline === false ? 0.01 : st.line_opacity, 'circle-stroke-width': 0 } },
        { id: ids.selectedPoint, type: 'circle', ...base, filter: all(['all', POINTS, none]), paint: { 'circle-radius': 7, 'circle-opacity': 0, 'circle-stroke-color': st.selected, 'circle-stroke-width': st.selected_width + 0.6 } },
    ];
}

/** The filter that draws only the subject with this id. */
export function selectedFilter(boundary, id, filter = boundary.filter) {
    const one = ['==', ['to-string', ['get', boundary.id_prop]], id == null ? '' : String(id)];
    return filter ? ['all', filter, one] : one;
}

/**
 * Draw the subjects' outlines and call `onPick(features)` with every outline
 * under a click, top first, as `{ id, properties }`, since outlines may
 * overlap.
 * @param {Object} map - a MapLibre map, loaded
 * @param {Object} boundary - subject.boundary
 * @param {Object} opts
 * @param {(features: {id: string, properties: Object}[]) => void} [opts.onPick]
 * @param {string|null} [opts.key] - the kind, for a subject with several (boundaryIds)
 * @param {Array|null} [opts.filter] - the boundary's filter with its tokens put in (expandFilter)
 * @returns {{select: (id: string|null) => void, show: (on: boolean) => void, setFilter: (filter: Array|null) => void}}
 */
export function addSubjectBoundary(map, boundary, { onPick, key = null, filter = boundary.filter } = {}) {
    let { source, layers: ids } = boundaryIds(key);
    if (boundary.source && map.getSource?.(boundary.source)) {
        source = boundary.source;
    } else {
        const url = String(boundary.url);
        map.addSource(source, { type: 'vector', url: url.startsWith('pmtiles://') ? url : `pmtiles://${url}` });
    }
    for (const layer of boundaryLayers(boundary, key, filter, source)) map.addLayer(layer);
    let keep = filter || null;
    let chosen = null;

    if (onPick) {
        const pick = (e) => {
            const found = [];
            const seen = new Set();
            for (const f of e.features || []) {
                const v = f.properties?.[boundary.id_prop];
                if (v == null || seen.has(String(v))) continue;
                seen.add(String(v));
                found.push({ id: String(v), properties: f.properties || {} });
            }
            if (found.length) onPick(found);
        };
        // polygons are clicked on their fill, points on their circle
        for (const layer of [ids.fill, ids.point]) {
            map.on('click', layer, pick);
            map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
        }
    }
    const pointsOf = (f) => (f ? ['all', f, POINTS] : POINTS);
    return {
        select(id) {
            chosen = id;
            if (map.getLayer(ids.selected)) map.setFilter(ids.selected, selectedFilter(boundary, id, keep));
            if (map.getLayer(ids.selectedPoint)) map.setFilter(ids.selectedPoint, pointsOf(selectedFilter(boundary, id, keep)));
        },
        /** Keep other features: the boundary's filter after a token it uses changed. */
        setFilter(next) {
            keep = next || null;
            for (const id of [ids.fill, ids.line]) if (map.getLayer(id)) map.setFilter(id, keep);
            if (map.getLayer(ids.point)) map.setFilter(ids.point, pointsOf(keep));
            if (map.getLayer(ids.selected)) map.setFilter(ids.selected, selectedFilter(boundary, chosen, keep));
            if (map.getLayer(ids.selectedPoint)) map.setFilter(ids.selectedPoint, pointsOf(selectedFilter(boundary, chosen, keep)));
        },
        show(on) {
            for (const id of Object.values(ids)) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
            }
        },
    };
}
