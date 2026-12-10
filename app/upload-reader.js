/**
 * upload-reader.js — One reader for a file the visitor brings to the map
 * (SchmidtDSE/glen#585): polygons or points, each with its attribute columns.
 * The uploads plugin, the report's drawn or uploaded area and, later, the SDM
 * tab all read files through it, so they accept the same files and give the
 * same messages.
 *
 * Reading a file:
 *   1. size cap, then parse: GeoJSON, or a CSV of points with longitude and
 *      latitude columns (an occurrence download, say), made into Point features;
 *   2. Web Mercator converted to longitude/latitude, another projection refused;
 *   3. polygons or points, not a mix; coordinates in longitude/latitude range;
 *      a MultiPoint split into Points, each keeping its feature's properties;
 *   4. polygons simplified at a quarter of the H3 fill resolution's cell edge
 *      (about 19 m at resolution 10; 133 m for a part of 1,000 km² or more,
 *      which is filled at resolution 8), with rings that would cross themselves
 *      repaired. H3's fill time grows with cells x vertices: the 8.4 Mha
 *      Central California task-force boundary (303,481 vertices) took 92.5 s
 *      to fill at res 8 as uploaded and 1.2 s simplified (glen-charts#50, #51);
 *   5. every property kept, and its column type found.
 *
 * Ported in part from glen-charts v0.23.1 (geojson-prep.js), not imported, so
 * the two may change separately.
 */

export const READER_DEFAULTS = {
    maxBytes: 20 * 1024 * 1024,   // parsed and drawn on the main thread
    maxFeatures: null,            // polygons: no cap; simplification keeps the fill fast
    maxPointFeatures: 50000,      // points: occurrence records come in quantity (#435)
};

/** A polygon part of at least this many km² is filled at res 8 (shape-area.js). */
export const COARSE_FILL_KM2 = 1000;

const POLYGON_TYPES = new Set(['Polygon', 'MultiPolygon']);
const POINT_TYPES = new Set(['Point', 'MultiPoint']);

/**
 * Validate an upload: polygons (boundaries) or points (records such as
 * occurrences), not a mix, within the feature cap for that kind.
 *
 * @returns {{ok: boolean, error?: string, kind?: 'polygon'|'point',
 *            features?: Array, geometryTypes?: string[]}}
 */
export function validateUploadGeoJSON(obj, {
    maxFeatures = READER_DEFAULTS.maxFeatures,
    maxPointFeatures = READER_DEFAULTS.maxPointFeatures,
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
        if (maxFeatures && features.length > maxFeatures) {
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


/**
 * Each property's column type across the features, in first-seen order:
 * 'number', 'boolean', 'string', or 'json' for objects and arrays; a column
 * holding more than one type is 'string'. Nulls and missing values are
 * ignored; a column with no values at all is 'string'.
 * @returns {Array<{name: string, type: string}>}
 */
export function attributeColumns(features) {
    const types = new Map();
    for (const f of features) {
        const props = f?.properties;
        if (!props || typeof props !== 'object') continue;
        for (const [k, v] of Object.entries(props)) {
            if (!types.has(k)) types.set(k, null);
            if (v === null || v === undefined) continue;
            const t = typeof v === 'number' ? (Number.isFinite(v) ? 'number' : 'string')
                : typeof v === 'boolean' ? 'boolean'
                : typeof v === 'object' ? 'json' : 'string';
            const was = types.get(k);
            types.set(k, was === null || was === t ? t : 'string');
        }
    }
    return [...types].map(([name, type]) => ({ name, type: type ?? 'string' }));
}

/** H3 average hexagon edge length in metres, by resolution. */
const H3_EDGE_M = { 5: 9854.09, 6: 3724.53, 7: 1406.48, 8: 531.41, 9: 200.79, 10: 75.86, 11: 28.66, 12: 10.83 };

/** The simplification tolerance for polygons filled at res, in metres. */
export const toleranceForRes = res => {
    const edge = H3_EDGE_M[Number(res)];
    if (!edge) throw new Error(`toleranceForRes: no edge length for H3 resolution ${res}`);
    return edge / 4;
};

/** Number of positions in a geometry's coordinates. */
export function vertexCount(g) {
    let n = 0;
    const walk = c => (typeof c[0] === 'number' ? n++ : c.forEach(walk));
    walk(g.coordinates);
    return n;
}

/** Douglas-Peucker on a ring of [x, y] metres; returns the kept indices' flags. */
function keep(pts, tol2) {
    const n = pts.length;
    const kept = new Uint8Array(n);
    kept[0] = kept[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
        const [a, b] = stack.pop();
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        let max = -1, at = -1;
        for (let i = a + 1; i < b; i++) {
            const [px, py] = pts[i];
            let d2;
            if (len2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
            else {
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
            }
            if (d2 > max) { max = d2; at = i; }
        }
        if (at >= 0 && max > tol2) {
            kept[at] = 1;
            stack.push([a, at], [at, b]);
        }
    }
    return kept;
}

/** Orientation of c relative to a→b: 1, -1, or 0 when collinear. */
const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const onSeg = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);

function crosses(p1, p2, p3, p4) {
    const o1 = orient(p1, p2, p3), o2 = orient(p1, p2, p4), o3 = orient(p3, p4, p1), o4 = orient(p3, p4, p2);
    if (o1 !== o2 && o3 !== o4) return true;
    return (o1 === 0 && onSeg(p1, p2, p3)) || (o2 === 0 && onSeg(p1, p2, p4))
        || (o3 === 0 && onSeg(p3, p4, p1)) || (o4 === 0 && onSeg(p3, p4, p2));
}

/**
 * Segments of a closed ring (idx: indices into pts, first === last position)
 * that cross a non-adjacent segment, found through a grid of buckets.
 * Returns the set of segment numbers j (segment j runs idx[j] → idx[j+1]).
 */
function crossingSegments(pts, idx) {
    const m = idx.length - 1;                       // segments
    let len = 0;
    for (let j = 0; j < m; j++) len += Math.hypot(pts[idx[j + 1]][0] - pts[idx[j]][0], pts[idx[j + 1]][1] - pts[idx[j]][1]);
    const size = Math.max(len / m, 1e-6) * 2;
    const grid = new Map();
    const bad = new Set();
    for (let j = 0; j < m; j++) {
        const a = pts[idx[j]], b = pts[idx[j + 1]];
        const x0 = Math.floor(Math.min(a[0], b[0]) / size), x1 = Math.floor(Math.max(a[0], b[0]) / size);
        const y0 = Math.floor(Math.min(a[1], b[1]) / size), y1 = Math.floor(Math.max(a[1], b[1]) / size);
        const seen = new Set();
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
            const key = x * 1e7 + y;
            let cell = grid.get(key);
            if (!cell) grid.set(key, cell = []);
            for (const k of cell) {
                if (seen.has(k)) continue;
                seen.add(k);
                if (j - k === 1 || (k === 0 && j === m - 1)) continue;   // neighbours share a vertex
                if (crosses(a, b, pts[idx[k]], pts[idx[k + 1]])) { bad.add(j); bad.add(k); }
            }
            cell.push(j);
        }
    }
    return bad;
}

/**
 * One ring simplified at tol metres. Where simplifying makes the ring cross
 * itself, the original positions between the two ends of each crossing
 * segment are put back, until no segment crosses another; the ring as given
 * is assumed valid. A ring left with under 4 positions is returned as given.
 */
function simplifyRing(ring, tol) {
    if (ring.length <= 4) return ring;
    const lat0 = ring[0][1] * Math.PI / 180;
    const kx = 111320 * Math.cos(lat0), ky = 110540;
    const pts = ring.map(([x, y]) => [x * kx, y * ky]);
    // Split the closed ring at its farthest point from the start so neither
    // half is a degenerate first-equals-last line.
    let far = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) {
        const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
        if (d > fd) { fd = d; far = i; }
    }
    const tol2 = tol * tol;
    const kept = new Uint8Array(pts.length);
    keep(pts.slice(0, far + 1), tol2).forEach((k, i) => { if (k) kept[i] = 1; });
    keep(pts.slice(far), tol2).forEach((k, i) => { if (k) kept[far + i] = 1; });
    for (let pass = 0; pass < 50; pass++) {
        const idx = [];
        for (let i = 0; i < pts.length; i++) if (kept[i]) idx.push(i);
        if (idx.length < 4) return ring;
        const bad = crossingSegments(pts, idx);
        if (!bad.size) return idx.map(i => ring[i]);
        for (const j of bad) for (let i = idx[j]; i <= idx[j + 1]; i++) kept[i] = 1;
    }
    return ring;
}

function simplifyGeometry(g, tol) {
    if (g.type === 'Polygon') return { ...g, coordinates: g.coordinates.map(r => simplifyRing(r, tol)) };
    if (g.type === 'MultiPolygon') return { ...g, coordinates: g.coordinates.map(p => p.map(r => simplifyRing(r, tol))) };
    return g;
}

/** Spherical polygon area in hectares (outer rings minus holes). */
export function areaHa(g) {
    const R = 6371008.8, rad = Math.PI / 180;
    const ring = r => {
        let s = 0;
        for (let i = 0; i < r.length - 1; i++) {
            const [x1, y1] = r[i], [x2, y2] = r[i + 1];
            s += (x2 - x1) * rad * (2 + Math.sin(y1 * rad) + Math.sin(y2 * rad));
        }
        return Math.abs(s * R * R / 2);
    };
    const poly = p => ring(p[0]) - p.slice(1).reduce((a, h) => a + ring(h), 0);
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    return polys.reduce((a, p) => a + poly(p), 0) / 1e4;
}


/**
 * A polygon simplified for its fill: each part at the tolerance of the
 * resolution it is filled at (res 8 for a part of COARSE_FILL_KM2 or more,
 * else res), so a large part loses the vertices no res-8 cell can show.
 */
export function simplifyPolygon(g, res = 10) {
    const tol = area => toleranceForRes(area / 100 >= COARSE_FILL_KM2 ? Math.min(8, res) : res);
    if (g.type === 'Polygon') return simplifyGeometry(g, tol(areaHa(g)));
    if (g.type === 'MultiPolygon') {
        return { ...g, coordinates: g.coordinates.map(p => simplifyGeometry({ type: 'Polygon', coordinates: p }, tol(areaHa({ type: 'Polygon', coordinates: p }))).coordinates) };
    }
    return g;
}

/** A short note on what reading did to a file, or '' when nothing. */
export function uploadNote({ from, vertices }) {
    const parts = [];
    if (from) parts.push(`converted from ${from}`);
    if (vertices && vertices.after < vertices.before) {
        parts.push(`simplified from ${vertices.before.toLocaleString('en-US')} to ${vertices.after.toLocaleString('en-US')} vertices`);
    }
    return parts.join('; ');
}

/** Longitude and latitude column names, as GBIF, OBIS, GIS tools and spreadsheets write them, most specific first. */
const LON_NAMES = ['decimallongitude', 'longitude', 'lon', 'lng', 'long', 'x'];
const LAT_NAMES = ['decimallatitude', 'latitude', 'lat', 'y'];

/**
 * Whether a file looks like delimited text rather than JSON: by its name,
 * else by its first line, which holds a tab, comma or semicolon and does not
 * open a JSON object or array.
 */
export function isDelimitedText(text, name = '') {
    if (/\.(csv|tsv|txt)$/i.test(name)) return true;
    if (/\.(geo)?json$/i.test(name)) return false;
    const first = String(text).replace(/^\uFEFF/, '').trimStart().split(/\r?\n/, 1)[0];
    return !/^[{[]/.test(first) && /[\t,;]/.test(first);
}

/** The delimiter of a header line: tab, comma or semicolon, whichever it has most of. */
function delimiterOf(header) {
    const count = ch => header.split(ch).length - 1;
    return ['\t', ',', ';'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
}

/**
 * Rows of delimited text (RFC 4180: fields in double quotes may hold the
 * delimiter, line breaks and doubled quotes). Blank lines are skipped.
 * @returns {string[][]}
 */
export function parseDelimited(text, delimiter) {
    const rows = [];
    let row = [], field = '', quoted = false, i = 0;
    const t = String(text).replace(/^\uFEFF/, '');
    const endRow = () => {
        row.push(field);
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = []; field = '';
    };
    while (i < t.length) {
        const c = t[i];
        if (quoted) {
            if (c === '"' && t[i + 1] === '"') { field += '"'; i += 2; continue; }
            if (c === '"') { quoted = false; i++; continue; }
            field += c; i++; continue;
        }
        if (c === '"' && field === '') { quoted = true; i++; continue; }
        if (c === delimiter) { row.push(field); field = ''; i++; continue; }
        if (c === '\r') { i++; continue; }
        if (c === '\n') { endRow(); i++; continue; }
        field += c; i++;
    }
    if (field !== '' || row.length) endRow();
    return rows;
}

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Points from a CSV (or tab- or semicolon-separated) text with longitude and
 * latitude columns, every other column kept as a property: as numbers where
 * every value in it is one, else as text; an empty value is null. A row with
 * no coordinates is left out and counted; one whose coordinates are not
 * numbers is an error naming its line.
 *
 * @returns {{ok: true, geojson: Object, dropped: number, columns: {lon: string, lat: string}} | {ok: false, error: string}}
 */
export function csvToGeoJSON(text) {
    const firstLine = String(text).replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || '';
    const rows = parseDelimited(text, delimiterOf(firstLine));
    if (rows.length < 2) return { ok: false, error: 'The file has no rows below its header.' };
    const header = rows[0].map(h => h.trim());
    const find = names => {
        for (const n of names) {
            const i = header.findIndex(h => h.toLowerCase() === n);
            if (i >= 0) return i;
        }
        return -1;
    };
    const xi = find(LON_NAMES), yi = find(LAT_NAMES);
    if (xi < 0 || yi < 0) {
        return { ok: false, error: `The file needs a longitude and a latitude column (such as decimalLongitude and decimalLatitude, or longitude and latitude). Its columns are: ${header.slice(0, 12).join(', ')}${header.length > 12 ? ', …' : ''}.` };
    }
    const body = rows.slice(1);
    // a column is numeric when every value in it that is not empty is a number
    const numeric = header.map((_, j) => body.every(r => (r[j] ?? '').trim() === '' || NUMERIC.test(r[j].trim())));
    const features = [];
    let dropped = 0;
    for (const [n, r] of body.entries()) {
        const xs = (r[xi] ?? '').trim(), ys = (r[yi] ?? '').trim();
        if (xs === '' || ys === '') { dropped++; continue; }
        const x = Number(xs), y = Number(ys);
        if (!NUMERIC.test(xs) || !NUMERIC.test(ys)) {
            return { ok: false, error: `Line ${n + 2} has coordinates that are not numbers (${header[xi]} "${xs}", ${header[yi]} "${ys}"). Use decimal degrees.` };
        }
        const properties = {};
        header.forEach((h, j) => {
            if (j === xi || j === yi || !h) return;
            const v = (r[j] ?? '').trim();
            properties[h] = v === '' ? null : numeric[j] ? Number(v) : r[j];
        });
        features.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [x, y] } });
    }
    if (!features.length) return { ok: false, error: `No row has both a ${header[xi]} and a ${header[yi]}.` };
    return { ok: true, geojson: { type: 'FeatureCollection', features }, dropped, columns: { lon: header[xi], lat: header[yi] } };
}

/**
 * Read a GeoJSON, or a CSV of points, into what every consumer uses.
 *
 * @param {string} text
 * @param {{maxFeatures?: number|null, maxPointFeatures?: number, res?: number, name?: string}} [opts]
 *   `name`, the file's name, tells a CSV from GeoJSON when given
 * @returns {{ok: false, error: string} | {ok: true, kind: 'polygon'|'point',
 *   geojson: Object, features: Array, geometryTypes: string[],
 *   attributes: Array<{name: string, type: string}>, from: string|null,
 *   vertices: {before: number, after: number}|null, note: string,
 *   changed: boolean}}
 *   `geojson` is a FeatureCollection in longitude/latitude, polygons
 *   simplified, every property kept; `changed` says whether it differs from
 *   the text given (always, for a CSV).
 */
export function readUpload(text, { maxFeatures, maxPointFeatures, res = 10, name = '' } = {}) {
    if (isDelimitedText(text, name)) {
        const csv = csvToGeoJSON(text);
        if (!csv.ok) return csv;
        const r = readParsed(csv.geojson, { maxFeatures, maxPointFeatures, res });
        if (!r.ok) return r;
        const from = `${csv.columns.lon} and ${csv.columns.lat} columns`;
        const left = csv.dropped ? `; ${csv.dropped.toLocaleString('en-US')} ${csv.dropped === 1 ? 'row' : 'rows'} without coordinates left out` : '';
        return { ...r, changed: true, note: `points from the ${from}${left}`, dropped: csv.dropped };
    }
    let parsed;
    try { parsed = JSON.parse(text); } catch { return { ok: false, error: 'File is not valid JSON/GeoJSON.' }; }
    return readParsed(parsed, { maxFeatures, maxPointFeatures, res });
}

function readParsed(parsed, { maxFeatures, maxPointFeatures, res }) {
    const projected = toLonLat(parsed);
    if (!projected.ok) return projected;
    const v = validateUploadGeoJSON(projected.geojson, { maxFeatures, maxPointFeatures });
    if (!v.ok) return v;

    let features = v.features;
    let vertices = null;
    if (v.kind === 'polygon') {
        const before = features.reduce((n, f) => n + vertexCount(f.geometry), 0);
        features = features.map(f => ({ ...f, geometry: simplifyPolygon(f.geometry, res) }));
        const after = features.reduce((n, f) => n + vertexCount(f.geometry), 0);
        vertices = { before, after };
    }
    const changed = Boolean(projected.from) || (vertices && vertices.after < vertices.before)
        || (v.kind === 'point' && v.geometryTypes.includes('MultiPoint')) || parsed.type !== 'FeatureCollection';
    const geojson = changed ? { type: 'FeatureCollection', features } : parsed;
    return {
        ok: true, kind: v.kind, geojson, features, geometryTypes: v.geometryTypes,
        attributes: attributeColumns(features), from: projected.from, vertices,
        note: uploadNote({ from: projected.from, vertices }), changed,
    };
}

/**
 * Read a File: the size cap, then readUpload. `text` is the file as SQL
 * should read it: the original bytes when reading changed nothing.
 * @param {File|Blob} file
 * @param {{maxBytes?: number, ingestUrl?: string, maxFeatures?: number|null, maxPointFeatures?: number, res?: number}} [opts]
 */
export async function readUploadFile(file, { maxBytes = READER_DEFAULTS.maxBytes, ingestUrl = null, ...opts } = {}) {
    if (file.size > maxBytes) {
        const mb = (maxBytes / 1024 / 1024).toFixed(0);
        return {
            ok: false,
            error: `File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB > ${mb} MB limit). ` +
                (ingestUrl ? `Please file a data-ingest request: ${ingestUrl}` : 'Please file a data-ingest request for large datasets.'),
        };
    }
    let text;
    try { text = await file.text(); } catch { return { ok: false, error: 'Could not read the file.' }; }
    const r = readUpload(text, { name: file.name || '', ...opts });
    if (!r.ok) return r;
    return { ...r, text: r.changed ? JSON.stringify(r.geojson) : text };
}
