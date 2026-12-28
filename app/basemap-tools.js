/**
 * basemap-tools.js — The agent's tools for the basemap (SchmidtDSE/glen#579):
 * switching it, and when the Satellite basemap's picture of a place was taken.
 * What the basemap is comes from get_map_state (MapManager#describeBasemap).
 */

/** Esri's World Imagery, whose "Citations" layer says what each place's image is. */
const WORLD_IMAGERY = /\/World_Imagery\/MapServer\/tile\//i;
const IDENTIFY_URL = 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/identify';
const CITATIONS_LAYER = 4;
const TIMEOUT_MS = 15000;

/** The basemap's tools; none for a map with no basemaps of ours. */
export function createBasemapTools(mapManager, { fetchJson = getJson } = {}) {
    const choices = mapManager.basemapChoices?.() ?? [];
    if (!choices.length) return [];
    const list = choices.map(c => `- ${c.name}: ${[c.label, c.shows].filter(Boolean).join(', ')}`).join('\n');
    return [
        {
            name: 'set_basemap',
            description: `Switch the basemap, the picture under the layers. Use when the user asks for another background, such as "show me the satellite view". get_map_state gives the one on show.\n\n${list}`,
            inputSchema: {
                type: 'object',
                properties: { basemap: { type: 'string', enum: choices.map(c => c.name), description: 'The basemap to show' } },
                required: ['basemap'],
            },
            execute: ({ basemap } = {}) => {
                if (!choices.some(c => c.name === basemap)) {
                    return JSON.stringify({ success: false, error: `Unknown basemap: ${basemap}. Available: ${choices.map(c => c.name).join(', ')}` });
                }
                mapManager.setBasemap(basemap);
                return JSON.stringify({ success: true, basemap: mapManager.describeBasemap() });
            },
        },
        ...(choices.some(c => isWorldImagery(c.tiles)) ? [{
            name: 'get_basemap_imagery_date',
            description: `When the satellite basemap's image of a place was taken, with its resolution and source. Use when the user asks how old or how detailed the satellite background is. It works while the satellite basemap is on show, and answers for one point at the map's current zoom, since other zooms may show another image and neighbouring places another date. For imagery that is a map layer, use get_map_state instead.`,
            inputSchema: {
                type: 'object',
                properties: {
                    // one value, as fly_to's center: a model once sent latitude alone, again and again
                    point: { type: 'array', items: { type: 'number' }, description: '[longitude, latitude] to ask about. Leave out for the centre of the view.' },
                },
                required: [],
            },
            execute: async (args) => JSON.stringify(await imageryAt(mapManager, args || {}, fetchJson)),
        }] : []),
    ];
}

const isWorldImagery = (tiles) => WORLD_IMAGERY.test(tiles || '');

async function imageryAt(mapManager, { point }, fetchJson) {
    const shown = mapManager.basemapChoices().find(c => c.on);
    if (!isWorldImagery(shown?.tiles)) {
        return { success: false, error: `The basemap on show is ${shown?.label ?? 'not known'}, not satellite imagery. Switch with set_basemap first.` };
    }
    const c = Array.isArray(point) && point.length ? { lng: point[0], lat: point[1] } : mapManager.map.getCenter();
    if (!Number.isFinite(c.lng) || !Number.isFinite(c.lat) || Math.abs(c.lng) > 180 || Math.abs(c.lat) > 90) {
        return { success: false, error: 'point must be [longitude, latitude] in degrees, or left out for the centre of the view.' };
    }
    const zoom = mapManager.map.getZoom();
    try {
        const body = await fetchJson(identifyUrl(c.lng, c.lat));
        if (body?.error) throw new Error(body.error.message || 'the service gave an error');
        return {
            success: true,
            point: [round(c.lng, 5), round(c.lat, 5)],
            zoom: round(zoom, 2),
            ...imageOnShow(body?.results, zoom, shown.maxzoom),
        };
    } catch (err) {
        return { success: false, error: `Esri's imagery metadata could not be read: ${err.message}` };
    }
}

/** The identify request for a point; its map extent only has to surround the point. */
export function identifyUrl(lng, lat) {
    const d = 0.0005;
    return `${IDENTIFY_URL}?${new URLSearchParams({
        geometry: `${lng},${lat}`, geometryType: 'esriGeometryPoint', sr: '4326',
        layers: `all:${CITATIONS_LAYER}`, tolerance: '0',
        mapExtent: [lng - d, lat - d, lng + d, lat + d].join(','),
        imageDisplay: '400,400,96', returnGeometry: 'false', f: 'json',
    })}`;
}

/**
 * The image drawn at a zoom, from the Citations layer's results. Each covers
 * a range of tile levels, the highest draw order on top. MapLibre draws a
 * 256-pixel tile of level z at map zoom z - 1.
 */
export function imageOnShow(results, zoom, maxLevel = 19) {
    const level = Math.max(0, Math.min(maxLevel, Math.round(zoom + 1)));
    const images = (results || []).map(r => r.attributes || {})
        .map(a => ({ a, from: Number(a.FROM_CACHE_LEVEL), to: Number(a.TO_CACHE_LEVEL), order: Number(a.DRAW_ORDER) || 0 }))
        .filter(i => Number.isFinite(i.from) && Number.isFinite(i.to) && i.from <= maxLevel)
        .sort((x, y) => y.order - x.order);
    const on = images.find(i => i.from <= level && level <= i.to);
    const describe = ({ a, from, to }) => ({
        date: isoDate(a['DATE (YYYYMMDD)']),
        resolution_m: number(a['RESOLUTION (M)']),
        source: text(a.SOURCE),
        product: text(a.SOURCE_INFO),
        description: text(a.DESCRIPTION),
        map_zooms: [Math.max(0, from - 1), Math.min(to, maxLevel) - 1],
    });
    const image = on ? describe(on) : null;
    const others = [...new Map(images.filter(i => i !== on).map(describe)
        .map(o => [JSON.stringify(o), o])).values()].filter(o => JSON.stringify(o) !== JSON.stringify(image));
    return {
        image,
        ...(!image && { note: 'Esri lists no image for this point at this zoom.' }),
        ...(image && !image.date && { note: 'Esri gives no date for the image at this zoom.' }),
        ...(others.length && { at_other_zooms: others }),
    };
}

/** Esri writes a missing value as the text "Null". */
function text(v) {
    const s = String(v ?? '').trim();
    return s && s.toLowerCase() !== 'null' ? s : null;
}

function number(v) {
    const s = text(v);
    return s !== null && Number.isFinite(Number(s)) ? Number(s) : null;
}

/** 20240320 as 2024-03-20; anything else as it is written. */
function isoDate(v) {
    const s = text(v);
    return s && s.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
}

function round(v, d) {
    return Math.round(v * 10 ** d) / 10 ** d;
}

async function getJson(url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
}
