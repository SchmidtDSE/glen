/**
 * cog-tiles.js — How a COG is drawn: its band settings and its TiTiler tile URL.
 *
 * Shared by the full app (dataset-catalog.js) and glen core
 * (core/portolan-catalog.js), so a raster is drawn the same way in both:
 * scaled bands are unscaled, a class whose value is the nodata value never
 * paints, and an overlong colormap is reported (#441).
 */

/**
 * Normalize a vector layer's `legend_classes` config into the internal
 * categorical-legend shape (`{ name, 'color-hint' }`) the legend renderer
 * expects. Accepts the documented `{ label, color }` form as well as the
 * STAC-style `{ name | value, 'color-hint' }` form so either author style
 * works. Rasters use it too, in place of STAC `classification:classes` (#350).
 * @param {Array<Object>} raw
 * @returns {Array<Object>|null}
 */
export function normalizeLegendClasses(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw.map(c => ({
        name: c.title ?? c.name ?? c.label ?? (c.value != null ? `Class ${c.value}` : ''),
        'color-hint': c['color-hint'] ?? c.color_hint ?? c.color ?? null,
        ...(c.value != null ? { value: c.value } : {}),
    }));
}

/**
 * The catalog's published look for a COG asset: the first of the
 * collection's renders (the STAC render extension) that names the asset.
 * `colormap_name`, the first `rescale` range and `nodata` become the config
 * keys of the same names; a categorical `colormap` (value → colour) is
 * returned as `classColours`. Null when no render names the asset.
 *
 * @param {Object} collection STAC collection
 * @param {string} assetKey   the COG asset's key in the collection
 * A render that lists three bands (`bidx: [1, 2, 3]`) is a colour image,
 * drawn as red, green and blue (SchmidtDSE/glen#635).
 *
 * @returns {{name:string, title:string|null, colormap:string|null,
 *   rescale:string|null, nodata:*, classColours:Object|null, rgb:number[]|null}|null}
 */
export function publishedRender(collection, assetKey) {
    const entry = Object.entries(collection?.renders || {})
        .find(([, r]) => Array.isArray(r?.assets) && r.assets.includes(assetKey));
    if (!entry) return null;
    const [name, r] = entry;
    const range = Array.isArray(r.rescale?.[0]) && r.rescale[0].length === 2
        && r.rescale[0].every(v => v !== null && v !== '' && Number.isFinite(Number(v)))
        ? r.rescale[0].map(Number).join(',') : null;
    return {
        name,
        title: r.title || null,
        colormap: typeof r.colormap_name === 'string' && r.colormap_name ? r.colormap_name : null,
        rescale: range,
        nodata: r.nodata ?? null,
        classColours: r.colormap && typeof r.colormap === 'object' && !Array.isArray(r.colormap) ? r.colormap : null,
        rgb: rgbBands(r.bidx),
    };
}

/** Three 1-based band numbers ([1, 2, 3]) from a `bidx` list, or null. */
export function rgbBands(bidx) {
    if (!Array.isArray(bidx) || bidx.length !== 3) return null;
    const n = bidx.map(Number);
    return n.every(v => Number.isInteger(v) && v >= 1) ? n : null;
}

/** The red, green and blue bands by their STAC names, as 1-based numbers, or null. */
function namedRgb(bands) {
    if (!Array.isArray(bands) || bands.length < 3) return null;
    const at = (colour) => bands.findIndex(b => [b?.name, b?.common_name, b?.['eo:common_name']].some(n => String(n ?? '').toLowerCase() === colour));
    const out = ['red', 'green', 'blue'].map(at);
    return out.every(i => i >= 0) ? out.map(i => i + 1) : null;
}

/** "RRGGBB" from "#RRGGBB", "RRGGBB" or [r, g, b(, a)]; null otherwise. */
function hexColour(c) {
    if (Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
        return c.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    const h = String(c ?? '').replace(/^#/, '');
    return /^[0-9a-fA-F]{6}$/.test(h) ? h : null;
}

/**
 * A band's `classification:classes`: its own, else the asset's, where the
 * raster extension v2 puts them (SchmidtDSE/glen#728).
 * @returns {Array|null}
 */
export function stacClasses(asset, band) {
    const list = [band, asset].map(o => o?.['classification:classes']).find(c => Array.isArray(c) && c.length);
    return list ?? null;
}

/**
 * Legend classes from a render's categorical colormap, in its order and
 * colours, named from the band's classes where they share a value. A value
 * the render leaves out is not drawn. A class's `title` is its label; in the
 * classification extension `name` is an identifier (SchmidtDSE/glen#528).
 */
export function renderClasses(classColours, bandClasses = null) {
    if (!classColours) return null;
    const names = new Map((bandClasses || []).map(c => [String(c.value), c.title ?? c.name]));
    const out = [];
    for (const [v, colour] of Object.entries(classColours)) {
        const hex = hexColour(colour);
        if (!hex) continue;
        const n = Number(v);
        out.push({ value: v !== '' && Number.isFinite(n) ? n : v, name: names.get(String(v)) ?? `Class ${v}`, 'color-hint': hex });
    }
    return out.length ? out : null;
}

/**
 * Resolve the band-dependent settings of a COG asset from its STAC
 * `bands` (STAC 1.1) or `raster:bands`, and the asset's config.
 *
 * - `bidx` (1-based) picks the band of a multi-band COG (#357); the band's own
 *   `nodata` and `classification:classes` are then read from that band.
 *   A COG whose STAC lists more than one band and whose config names none
 *   draws band 1, since TiTiler cannot apply a colour map to several bands.
 * - Config `legend_classes` overrides the STAC classes (#350). They also build
 *   the TiTiler colormap, so leaving a class out makes it transparent.
 * - A class whose value is the band's nodata is dropped, so fill codes such as
 *   NLCD 250 never paint.
 * - `unscale` asks TiTiler to apply the band's scale and offset, so `rescale`
 *   and the legend are in real units. It defaults to on when STAC gives a
 *   scale other than 1 or an offset other than 0; config `unscale` overrides.
 *
 * - A published render (`publishedRender`) comes between the two: its
 *   `nodata` and categorical colours win over the band's, and config wins
 *   over the render.
 * - A colour image (SchmidtDSE/glen#635) gives `rgb`, its red, green and
 *   blue bands: from config `bidx: [1, 2, 3]`, else a render that lists
 *   three bands, else three bands named red, green and blue when config
 *   names no band. It has no single band, classes or colour map.
 *
 * @param {Object} asset  STAC asset
 * @param {Object} config asset config from layers-input.json
 * @param {Object|null} render the asset's published render, if any
 * @returns {{bidx:number|null, rgb:number[]|null, nodata:*, legendClasses:Array|null, unscale:boolean}}
 */
export function resolveRasterBand(asset, config = {}, render = null) {
    const bands = asset?.bands || asset?.['raster:bands'];
    const rgb = rgbBands(config.bidx)
        ?? (config.bidx == null ? (render?.rgb ?? namedRgb(bands)) : null);
    if (rgb) {
        return {
            bidx: null, rgb,
            nodata: config.nodata ?? render?.nodata ?? null,
            legendClasses: null,
            unscale: config.unscale === true,
        };
    }
    // TiTiler colours one band only; a multi-band COG with no band named in
    // config draws band 1 rather than failing every tile.
    const bidx = Number.isInteger(Number(config.bidx)) && Number(config.bidx) >= 1 ? Number(config.bidx)
        : (Array.isArray(bands) && bands.length > 1 ? 1 : null);
    const band = bands?.[(bidx ?? 1) - 1];
    const nodata = config.nodata ?? render?.nodata ?? band?.nodata ?? null;
    const bandClasses = stacClasses(asset, band);
    let legendClasses = normalizeLegendClasses(config.legend_classes)
        ?? renderClasses(render?.classColours, bandClasses) ?? bandClasses;
    if (legendClasses && nodata != null) {
        legendClasses = legendClasses.filter(c => c.value == null || String(c.value) !== String(nodata));
    }
    const scale = band?.scale != null ? Number(band.scale) : 1;
    const offset = band?.offset != null ? Number(band.offset) : 0;
    const unscale = typeof config.unscale === 'boolean' ? config.unscale : (scale !== 1 || offset !== 0);
    return { bidx, rgb: null, nodata, legendClasses: legendClasses?.length ? legendClasses : null, unscale };
}

// Past this length a tile URL is at risk of being refused outright by the
// tile server or a proxy (an 832-class inline colormap made 47 kB, #350).
export const MAX_TILE_URL = 8000;

/** Classes' colours as TiTiler's `colormap` parameter takes them. */
export function classColours(classes) {
    const cmap = {};
    for (const cls of classes) {
        const h = String(cls['color-hint'] || cls.color_hint || '').replace(/^#/, '');
        if (/^[0-9a-fA-F]{6}$/.test(h) && cls.value != null) {
            cmap[String(cls.value)] = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255];
        }
    }
    return JSON.stringify(cmap);
}

/**
 * Build a TiTiler COG tile URL for a raster layer.
 * @param {string} titilerUrl
 * @param {string} cogUrl
 * A colour image (`rgb`, SchmidtDSE/glen#635) asks for its three bands and
 * no colour map, which TiTiler refuses for more than one band; `rescale` is
 * sent only when one is given, as 8-bit imagery needs none.
 * @param {Object} o { legendType, legendClasses, classColormap, colormap, rescale, nodata, bidx, rgb, unscale };
 *   `classColormap`, a categorical colormap TiTiler holds by name, is sent in
 *   place of the classes' colours
 * @returns {string}
 */
export function cogTileUrl(titilerUrl, cogUrl, o) {
    let url = `${titilerUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?url=${encodeURIComponent(cogUrl)}`;
    const rgb = rgbBands(o.rgb);
    if (rgb) {
        for (const b of rgb) url += `&bidx=${b}`;
    } else if (o.bidx != null) {
        url += `&bidx=${encodeURIComponent(o.bidx)}`;
    }
    if (o.unscale) url += '&unscale=true';
    if (rgb) {
        if (o.rescale) url += `&rescale=${o.rescale}`;
    } else if (o.legendType === 'categorical' && o.classColormap) {
        // a categorical colormap TiTiler holds by name (SchmidtDSE/glen#630):
        // the URL stays short however many classes there are
        url += `&colormap_name=${encodeURIComponent(o.classColormap)}`;
    } else if (o.legendType === 'categorical' && o.legendClasses?.length) {
        // Inline colormap from the classes' color hints (STAC "RRGGBB" or config "#RRGGBB").
        url += `&colormap=${encodeURIComponent(classColours(o.legendClasses))}`;
    } else {
        url += `&colormap_name=${o.colormap || 'reds'}`;
        if (o.rescale) url += `&rescale=${o.rescale}`;
    }
    if (o.nodata != null) url += `&nodata=${encodeURIComponent(o.nodata)}`;
    if (url.length > MAX_TILE_URL) {
        console.warn(`[catalog] Tile URL for ${cogUrl} is ${url.length} characters, so the tile server may refuse it. ` +
            'List only the classes you want in legend_classes to shorten the inline colormap.');
    }
    return url;
}
