/**
 * Hill shading above raster layers (SchmidtDSE/glen#660).
 *
 * A flat-coloured raster (NDVI, land cover, any classified or continuous COG)
 * covers the relief the basemap carries in its pixels. MapLibre's own
 * `hillshade` layer, drawn from the keyless Terrain Tiles on AWS, puts the
 * relief back: it sits just above the topmost raster layer on show and below
 * the vector layers above it, so outlines and routes stay on top. With no
 * raster layer on show it is hidden, since the basemaps carry their own
 * shading.
 *
 * An app turns it on with `"hillshade": true`, or gives an object:
 * `{ "visible": false, "paint": { … } }` offers the toggle but starts off, and
 * `paint` overrides the default paint. The Basemap section's "Shading" button
 * switches it.
 */

export const HILLSHADE_SOURCE = 'hillshade-dem';
export const HILLSHADE_LAYER = 'hillshade';

/** Terrain Tiles on AWS (Mapzen's terrarium encoding): no key, CORS open. */
export const DEM_SOURCE = {
    type: 'raster-dem',
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    encoding: 'terrarium',
    tileSize: 256,
    maxzoom: 15,
    attribution: 'Terrain Tiles: Mapzen, AWS Open Data',
};

/** Soft shading that reads over light and dark layers alike. */
export const DEFAULT_PAINT = {
    'hillshade-exaggeration': 0.6,
    'hillshade-shadow-color': 'rgba(40,30,20,0.55)',
    'hillshade-highlight-color': 'rgba(255,255,255,0.25)',
    'hillshade-accent-color': 'rgba(0,0,0,0)',
    'hillshade-illumination-direction': 315,
};

/**
 * The app's `hillshade` setting as `{ visible, paint }`, or null when the app
 * doesn't offer shading.
 * @param {boolean|{visible?: boolean, paint?: Object}|undefined} setting
 */
export function hillshadeOptions(setting) {
    if (setting === true) return { visible: true, paint: { ...DEFAULT_PAINT } };
    if (!setting || typeof setting !== 'object') return null;
    const paint = setting.paint && typeof setting.paint === 'object' ? setting.paint : {};
    return { visible: setting.visible !== false, paint: { ...DEFAULT_PAINT, ...paint } };
}

/** A basemap layer (`<name>-base`, `<name>-overlay`), which carries its own shading. */
const isBasemap = (id) => /-(base|overlay)$/.test(id);

/**
 * Where the shading goes in the map's style: just above the topmost raster
 * layer on show, or hidden when none is.
 *
 * @param {{id: string, type: string, layout?: Object}[]} layers - the style's layers, bottom first
 * @returns {{visible: boolean, before?: string|undefined, move: boolean}}
 */
export function hillshadePlace(layers) {
    let top = -1;
    layers.forEach((l, i) => {
        if (l.type === 'raster' && !isBasemap(l.id) && l.layout?.visibility !== 'none') top = i;
    });
    if (top < 0) return { visible: false, move: false };
    const next = layers.slice(top + 1).find(l => l.id !== HILLSHADE_LAYER);
    // already right above it
    const inPlace = layers[top + 1]?.id === HILLSHADE_LAYER;
    return { visible: true, before: next?.id, move: !inPlace };
}

/**
 * Add the shading to a map and keep it in place as layers come and go.
 * Returns the switch, or null when the app doesn't offer shading.
 *
 * @param {Object} map - a MapLibre map, its style loaded
 * @param {ReturnType<typeof hillshadeOptions>} opts
 * @returns {{on: () => boolean, set: (on: boolean) => void, place: () => void}|null}
 */
export function addHillshade(map, opts) {
    if (!opts) return null;
    let on = opts.visible;
    map.addSource(HILLSHADE_SOURCE, structuredClone(DEM_SOURCE));
    map.addLayer({ id: HILLSHADE_LAYER, type: 'hillshade', source: HILLSHADE_SOURCE, layout: { visibility: 'none' }, paint: opts.paint });
    const place = () => {
        if (!map.getLayer(HILLSHADE_LAYER)) return;
        const p = hillshadePlace(map.getStyle()?.layers || []);
        const visibility = on && p.visible ? 'visible' : 'none';
        // moving or showing fires another styledata: only act on a change
        if (p.visible && p.move) map.moveLayer(HILLSHADE_LAYER, p.before);
        if (map.getLayoutProperty(HILLSHADE_LAYER, 'visibility') !== visibility) {
            map.setLayoutProperty(HILLSHADE_LAYER, 'visibility', visibility);
        }
    };
    map.on('styledata', place);
    place();
    return {
        on: () => on,
        set(v) { on = !!v; place(); },
        place,
    };
}
