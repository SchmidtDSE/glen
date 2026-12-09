/**
 * shape-area.js — An area the reader draws on the map or uploads as GeoJSON,
 * as a report subject (SchmidtDSE/glen#572). Ported from glen-charts v0.23.1
 * (sources/polygon.js, geojson-prep.js, draw.js and units.js), not imported,
 * so the two may now change separately.
 *
 * A polygon becomes H3 resolution-10 cells by a fill on the query server
 * (polygonAoi), so every section's SQL runs over it unchanged through the
 * kind's `{{SHAPE}}` token. Once chosen, the cells are listed compacted
 * (compactAoi), so later queries read the list instead of filling again.
 *
 * Files are read, converted and simplified by upload-reader.js, shared with
 * the uploads plugin (SchmidtDSE/glen#585).
 */

import { areaHa, COARSE_FILL_KM2 } from './upload-reader.js';

export { COARSE_FILL_KM2 };

/** GeoJSON Polygon/MultiPolygon → list of WKT POLYGON strings (holes kept). */
export function geometryToWktPolygons(geom) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
        : geom.type === 'MultiPolygon' ? geom.coordinates
        : [];
    return polys.map(rings => 'POLYGON(' + rings.map(r =>
        '(' + closeRing(r).map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).join(', ') + ')').join(', ') + ')');
}

function closeRing(r) {
    const [a, b] = [r[0], r[r.length - 1]];
    return a[0] === b[0] && a[1] === b[1] ? r : [...r, a];
}

/**
 * A point inside a Polygon or MultiPolygon, for polygons smaller than one
 * polyfill cell: the area centroid of the largest outer ring when it lies
 * inside that ring, else the midpoint of the widest horizontal span through
 * the ring at the centroid's latitude.
 */
export function interiorPoint(geom) {
    const rings = geom.type === 'Polygon' ? [geom.coordinates[0]] : geom.coordinates.map(p => p[0]);
    let best = rings[0], bestA = -1;
    for (const r of rings) { const a = Math.abs(signedArea(r)); if (a > bestA) { bestA = a; best = r; } }
    const c = centroid(best);
    if (inside(c, best)) return c;
    const xs = [];
    for (let i = 0, j = best.length - 1; i < best.length; j = i++) {
        const [xi, yi] = best[i], [xj, yj] = best[j];
        if ((yi > c[1]) !== (yj > c[1])) xs.push(xi + (c[1] - yi) / (yj - yi) * (xj - xi));
    }
    xs.sort((a, b) => a - b);
    let span = null;
    for (let i = 0; i + 1 < xs.length; i += 2) if (!span || xs[i + 1] - xs[i] > span[1] - span[0]) span = [xs[i], xs[i + 1]];
    return span ? [(span[0] + span[1]) / 2, c[1]] : best[0];
}

function signedArea(r) {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    return a / 2;
}

function centroid(r) {
    // relative to the first vertex: with raw lon/lat the products cancel and a
    // parcel-sized ring loses its area to rounding
    const [ox, oy] = r[0];
    let a = 0, x = 0, y = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const xi = r[i][0] - ox, yi = r[i][1] - oy, xj = r[j][0] - ox, yj = r[j][1] - oy;
        const f = xj * yi - xi * yj;
        a += f; x += (xj + xi) * f; y += (yj + yi) * f;
    }
    if (a === 0) return r[0];
    return [ox + x / (3 * a), oy + y / (3 * a)];
}

function inside([px, py], r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
}


/**
 * AOI from arbitrary polygons (drawn / uploaded GeoJSON). A polygon smaller
 * than one res-10 cell (about 1.5 ha, so many parcels) covers no cell centre;
 * it gets the cell under an interior point instead.
 */
export function polygonAoi(geometries, label) {
    const parts = geometries.flatMap(g => (g.type === 'MultiPolygon' ? g.coordinates.map(c => ({ type: 'Polygon', coordinates: c })) : [g]))
        .flatMap(g => geometryToWktPolygons(g).map(w => {
            const [x, y] = interiorPoint(g);
            return { row: `('${w}', ${y.toFixed(6)}, ${x.toFixed(6)})`, wkt: w, km2: areaHa(g) / 100 };
        }));
    const ws = parts.map(p => p.row);
    const fill = (r, rows) => `SELECT unnest(CASE WHEN len(cs) = 0 THEN [h3_latlng_to_cell(lat, lng, ${r})] ELSE cs END) AS c FROM (SELECT h3_polygon_wkt_to_cells(wkt, ${r}) AS cs, lat, lng FROM (VALUES ${rows.join(', ')}) t(wkt, lat, lng))`;
    const fine = parts.filter(p => p.km2 < COARSE_FILL_KM2).map(p => p.row);
    const coarse = parts.filter(p => p.km2 >= COARSE_FILL_KM2).map(p => `('${p.wkt}')`);
    const cells = [
        fine.length && fill(10, fine),
        coarse.length && `SELECT unnest(h3_cell_to_children(c8, 10)) AS c FROM (SELECT DISTINCT unnest(h3_polygon_wkt_to_cells(wkt, 8)) AS c8 FROM (VALUES ${coarse.join(', ')}) t(wkt))`,
    ].filter(Boolean).join(' UNION ALL ');
    const sql10 = `SELECT DISTINCT h3_cell_to_parent(c, 0) AS h0, h3_cell_to_parent(c, 8) AS h8, c AS h10 FROM (${cells})`;
    return { key: `poly:${hash(ws.join())}`, label, sql10 };
}

/**
 * Most cells compactAoi will list in a query, about 20 MB of SQL at 20 bytes
 * a cell; the query servers take request bodies up to 32 MB.
 */
export const MAX_COMPACT_CELLS = 1000000;

/**
 * Whether queries should list an area's compacted cells rather than fill its
 * polygons: when the list is the shorter SQL, up to MAX_COMPACT_CELLS. A
 * compact area lists far shorter than its polygons (the 8.4 Mha Central
 * California task-force boundary: 142 kB against 401 kB); a scatter of small
 * polygons compacts poorly but still lists shorter (23,188 Sierra fire and
 * treatment polygons: 3.8 MB against 9.5 MB, so a page of 11 queries sent
 * 47.5 MB rather than 104 MB); a small drawn polygon fills fast and its
 * polygon is the shorter SQL, so it keeps filling.
 */
export const listBeatsFill = (cells, listBytes, fillBytes) => cells > 0 && cells <= MAX_COMPACT_CELLS && listBytes < fillBytes;

/**
 * The area's cells as a list of compacted H3 cells, when that is the shorter
 * SQL: run once when the area is chosen, so every query reads the list
 * instead of filling the polygons again. `query(sql)` gives rows. Returns the
 * listing SQL (h0, h8, h10), or null to keep filling.
 */
export async function compactAoi(query, aoi) {
    const rows = await query(`SELECT c::VARCHAR AS c FROM (SELECT unnest(h3_compact_cells(list(h10))) AS c FROM (${aoi.sql10}))`);
    const ids = rows.map(r => String(r.c));
    if (!ids.every(c => /^\d+$/.test(c))) throw new Error('compactAoi: the server returned a cell that is not an H3 index');
    const list = ids.join(', ');
    if (!listBeatsFill(ids.length, list.length, aoi.sql10.length)) return null;
    const cells = `SELECT unnest(h3_cell_to_children(p, 10)) AS c FROM (SELECT unnest([${list}]::UBIGINT[]) AS p)`;
    // compacted cells do not overlap, so their children need no DISTINCT
    return `SELECT h3_cell_to_parent(c, 0) AS h0, h3_cell_to_parent(c, 8) AS h8, c AS h10 FROM (${cells})`;
}

function hash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
}

/** [west, south, east, north] over some geometries' positions, or null. */
export function geometryBounds(geometries) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    const walk = c => {
        if (typeof c[0] === 'number') {
            if (c[0] < w) w = c[0]; if (c[0] > e) e = c[0];
            if (c[1] < s) s = c[1]; if (c[1] > n) n = c[1];
        } else c.forEach(walk);
    };
    for (const g of geometries) if (Array.isArray(g?.coordinates)) walk(g.coordinates);
    return Number.isFinite(w) ? [w, s, e, n] : null;
}
