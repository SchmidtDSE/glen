/**
 * subject-map.js — The subjects' outlines on the map (SchmidtDSE/glen#572):
 * the vector tiles a `map` pick clicks on, with the chosen subject drawn
 * over the rest.
 *
 * subject.boundary:
 *   url           PMTiles archive of the subjects' polygons
 *   source_layer  its layer
 *   id_prop       the property holding the subject's id (the list's `id`)
 *   style         { line, line_opacity, selected, selected_width } colours and widths
 *   filter        a MapLibre filter keeping some of the tile's features; it may
 *                 use the report's tokens, as ["<=", ["get", "dist_max_km"], "{{WIDTH}}"],
 *                 and follows them (SchmidtDSE/glen#600)
 */

const TOKEN = /\{\{(\w+)\}\}/g;
const WHOLE = /^\{\{(\w+)\}\}$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * A boundary filter with the report's tokens put in. A string that is just
 * one token takes the token's value, as a number when it reads as one, since
 * MapLibre compares a number with a string as unequal. A token inside a
 * longer string is put in as text. Tokens it does not know stay as written.
 */
export function expandFilter(filter, tokens = {}) {
    if (typeof filter === 'string') {
        const whole = filter.match(WHOLE);
        if (whole) {
            if (!(whole[1] in tokens)) return filter;
            const v = String(tokens[whole[1]]).trim();
            return NUMBER.test(v) ? Number(v) : v;
        }
        return filter.replace(TOKEN, (m, k) => (k in tokens ? String(tokens[k]) : m));
    }
    if (Array.isArray(filter)) return filter.map(x => expandFilter(x, tokens));
    if (filter && typeof filter === 'object') return Object.fromEntries(Object.entries(filter).map(([k, v]) => [k, expandFilter(v, tokens)]));
    return filter;
}

/** Whether a boundary filter uses any token, so it must follow them. */
export function filterUsesTokens(filter) {
    return JSON.stringify(filter ?? null).includes('{{');
}

export const BOUNDARY_SOURCE = 'report-subjects';
export const BOUNDARY_LAYERS = { fill: 'report-subjects-fill', line: 'report-subjects-line', selected: 'report-subjects-selected' };

/**
 * The source and layer ids of one kind's outlines. The first kind keeps the
 * plain ids, which the Table tab colours; another kind's carry its id.
 */
export function boundaryIds(key = null) {
    if (!key) return { source: BOUNDARY_SOURCE, layers: BOUNDARY_LAYERS };
    const p = `${BOUNDARY_SOURCE}-${key}`;
    return { source: p, layers: { fill: `${p}-fill`, line: `${p}-line`, selected: `${p}-selected` } };
}

const DEFAULT_STYLE = { line: '#7cc4f0', line_opacity: 0.5, selected: '#ff8a3d', selected_width: 1.6 };

/** The layers that draw a boundary, for MapLibre's addLayer. */
export function boundaryLayers(boundary, key = null, filter = boundary.filter) {
    const { source, layers: ids } = boundaryIds(key);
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
        { id: ids.line, type: 'line', ...base, ...(keep && { filter: keep }), paint: { 'line-color': st.line, 'line-opacity': st.line_opacity, 'line-width': 0.8 } },
        { id: ids.selected, type: 'line', ...base, filter: all(none), paint: { 'line-color': st.selected, 'line-width': st.selected_width } },
    ];
}

/** The filter that draws only the subject with this id. */
export function selectedFilter(boundary, id, filter = boundary.filter) {
    const one = ['==', ['to-string', ['get', boundary.id_prop]], id == null ? '' : String(id)];
    return filter ? ['all', filter, one] : one;
}

/**
 * Draw the subjects' outlines and call `onPick(ids)` with the ids of every
 * outline under a click, since outlines may overlap.
 * @param {Object} map - a MapLibre map, loaded
 * @param {Object} boundary - subject.boundary
 * @param {Object} opts
 * @param {(ids: string[]) => void} [opts.onPick]
 * @param {string|null} [opts.key] - the kind, for a subject with several (boundaryIds)
 * @param {Array|null} [opts.filter] - the boundary's filter with its tokens put in (expandFilter)
 * @returns {{select: (id: string|null) => void, show: (on: boolean) => void, setFilter: (filter: Array|null) => void}}
 */
export function addSubjectBoundary(map, boundary, { onPick, key = null, filter = boundary.filter } = {}) {
    const { source, layers: ids } = boundaryIds(key);
    const url = String(boundary.url);
    map.addSource(source, { type: 'vector', url: url.startsWith('pmtiles://') ? url : `pmtiles://${url}` });
    for (const layer of boundaryLayers(boundary, key, filter)) map.addLayer(layer);
    let keep = filter || null;
    let chosen = null;

    if (onPick) {
        map.on('click', ids.fill, (e) => {
            const found = [...new Set((e.features || []).map(f => f.properties?.[boundary.id_prop]).filter(v => v != null).map(String))];
            if (found.length) onPick(found);
        });
        map.on('mouseenter', ids.fill, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', ids.fill, () => { map.getCanvas().style.cursor = ''; });
    }
    return {
        select(id) {
            chosen = id;
            if (map.getLayer(ids.selected)) map.setFilter(ids.selected, selectedFilter(boundary, id, keep));
        },
        /** Keep other features: the boundary's filter after a token it uses changed. */
        setFilter(next) {
            keep = next || null;
            for (const id of [ids.fill, ids.line]) if (map.getLayer(id)) map.setFilter(id, keep);
            if (map.getLayer(ids.selected)) map.setFilter(ids.selected, selectedFilter(boundary, chosen, keep));
        },
        show(on) {
            for (const id of Object.values(ids)) {
                if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
            }
        },
    };
}
