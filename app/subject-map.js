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
 */

export const BOUNDARY_SOURCE = 'report-subjects';
export const BOUNDARY_LAYERS = { fill: 'report-subjects-fill', line: 'report-subjects-line', selected: 'report-subjects-selected' };

const DEFAULT_STYLE = { line: '#7cc4f0', line_opacity: 0.5, selected: '#ff8a3d', selected_width: 1.6 };

/** The layers that draw a boundary, for MapLibre's addLayer. */
export function boundaryLayers(boundary) {
    const st = { ...DEFAULT_STYLE, ...(boundary.style || {}) };
    const base = { source: BOUNDARY_SOURCE, 'source-layer': boundary.source_layer };
    const none = ['==', ['to-string', ['get', boundary.id_prop]], ''];
    return [
        // Clicks land on the fill, which is all but invisible.
        { id: BOUNDARY_LAYERS.fill, type: 'fill', ...base, paint: { 'fill-color': st.line, 'fill-opacity': 0.01 } },
        { id: BOUNDARY_LAYERS.line, type: 'line', ...base, paint: { 'line-color': st.line, 'line-opacity': st.line_opacity, 'line-width': 0.8 } },
        { id: BOUNDARY_LAYERS.selected, type: 'line', ...base, filter: none, paint: { 'line-color': st.selected, 'line-width': st.selected_width } },
    ];
}

/** The filter that draws only the subject with this id. */
export function selectedFilter(boundary, id) {
    return ['==', ['to-string', ['get', boundary.id_prop]], id == null ? '' : String(id)];
}

/**
 * Draw the subjects' outlines and call `onPick(ids)` with the ids of every
 * outline under a click, since outlines may overlap.
 * @param {Object} map - a MapLibre map, loaded
 * @param {Object} boundary - subject.boundary
 * @param {Object} opts
 * @param {(ids: string[]) => void} [opts.onPick]
 * @returns {{select: (id: string|null) => void}}
 */
export function addSubjectBoundary(map, boundary, { onPick } = {}) {
    const url = String(boundary.url);
    map.addSource(BOUNDARY_SOURCE, { type: 'vector', url: url.startsWith('pmtiles://') ? url : `pmtiles://${url}` });
    for (const layer of boundaryLayers(boundary)) map.addLayer(layer);

    if (onPick) {
        map.on('click', BOUNDARY_LAYERS.fill, (e) => {
            const ids = [...new Set((e.features || []).map(f => f.properties?.[boundary.id_prop]).filter(v => v != null).map(String))];
            if (ids.length) onPick(ids);
        });
        map.on('mouseenter', BOUNDARY_LAYERS.fill, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', BOUNDARY_LAYERS.fill, () => { map.getCanvas().style.cursor = ''; });
    }
    return {
        select(id) {
            if (map.getLayer(BOUNDARY_LAYERS.selected)) map.setFilter(BOUNDARY_LAYERS.selected, selectedFilter(boundary, id));
        },
    };
}
