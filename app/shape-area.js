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
 * AOI from points (an uploaded file of records): the res-10 cell under each
 * point, once however many points share it. Same shape as polygonAoi.
 */
export function pointAoi(geometries, label) {
    const rows = geometries.filter(g => g?.type === 'Point' && Array.isArray(g.coordinates))
        .map(g => `(${Number(g.coordinates[1]).toFixed(6)}, ${Number(g.coordinates[0]).toFixed(6)})`);
    const sql10 = `SELECT DISTINCT h3_cell_to_parent(c, 0) AS h0, h3_cell_to_parent(c, 8) AS h8, c AS h10 FROM (SELECT h3_latlng_to_cell(lat, lng, 10) AS c FROM (VALUES ${rows.join(', ')}) t(lat, lng))`;
    return { key: `pts:${hash(rows.join())}`, label, sql10 };
}

const isPolygon = g => g && (g.type === 'Polygon' || g.type === 'MultiPolygon');

/** Whether a geometry can be part of an area subject: a polygon or a point. */
export const isShapeGeometry = g => isPolygon(g) || (g?.type === 'Point' && Array.isArray(g.coordinates));

/**
 * AOI from an upload's geometries, polygons or points (a file holds one or
 * the other): polygonAoi or pointAoi.
 */
export function shapeAoi(geometries, label) {
    return geometries.some(isPolygon) ? polygonAoi(geometries.filter(isPolygon), label) : pointAoi(geometries, label);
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

// ── An upload's attribute columns (SchmidtDSE/glen#585, stage 3) ────────

/** Most groups a breakdown has: each group's cells are listed in every query that reads them. */
export const MAX_GROUPS = 12;

/** Most values a column lists to choose from; a number column with more is filtered by a range. */
export const MAX_CHOICES = 50;

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const valueKey = v => (v === null || v === undefined || v === '' ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * What a reader can filter or break an upload down by: each column with its
 * distinct values (up to MAX_CHOICES), and for a number column its range.
 * A column whose values are all different and not numbers (an id, a name)
 * offers nothing and is left out.
 *
 * @param {Object[]} features - GeoJSON features
 * @param {{name: string, type: string}[]} attributes - from upload-reader's attributeColumns
 * @returns {{name, type, values: string[]|null, min?: number, max?: number, groups: boolean}[]}
 */
export function featureColumns(features, attributes = []) {
    const out = [];
    for (const a of attributes) {
        if (a.type === 'json') continue;
        const seen = new Set();
        let min = Infinity, max = -Infinity, many = false, n = 0;
        for (const f of features) {
            const v = f?.properties?.[a.name];
            if (isNum(v)) { if (v < min) min = v; if (v > max) max = v; }
            const k = valueKey(v);
            if (k !== null) n++;
            if (k === null || many) continue;
            seen.add(k);
            if (seen.size > MAX_CHOICES) many = true;
        }
        if (!seen.size) continue;
        const number = a.type === 'number' && Number.isFinite(min);
        // a value for every feature, each different, names the features (an id)
        if (!number && (many || (n >= 3 && seen.size === n))) continue;
        if (seen.size < 2 && !number) continue;
        const values = many ? null : [...seen].sort(number ? (x, y) => Number(x) - Number(y) : (x, y) => x.localeCompare(y));
        out.push({
            name: a.name, type: number ? 'number' : a.type, values,
            ...(number ? { min, max } : {}),
            groups: Boolean(values && values.length >= 2 && values.length <= MAX_GROUPS),
        });
    }
    return out;
}

/**
 * The features a filter keeps: `{ column, values }` keeps those whose value
 * is one of the values (compared as text), `{ column, min, max }` those whose
 * number lies in the range (either end may be left out). No filter keeps all.
 */
export function filterFeatures(features, filter) {
    if (!filter?.column) return features;
    const { column } = filter;
    if (Array.isArray(filter.values)) {
        const keep = new Set(filter.values.map(String));
        return features.filter(f => keep.has(valueKey(f?.properties?.[column])));
    }
    const lo = isNum(filter.min) ? filter.min : -Infinity;
    const hi = isNum(filter.max) ? filter.max : Infinity;
    return features.filter(f => {
        const v = f?.properties?.[column];
        return isNum(v) && v >= lo && v <= hi;
    });
}

/** A filter in words, for the subject's name: "year 2020–2024", "treatment: Burn, Thin". */
export function filterText(filter) {
    if (!filter?.column) return '';
    if (Array.isArray(filter.values)) {
        const vs = filter.values.map(String);
        return `${filter.column}: ${vs.length > 3 ? `${vs.slice(0, 3).join(', ')} and ${vs.length - 3} more` : vs.join(', ')}`;
    }
    const lo = isNum(filter.min), hi = isNum(filter.max);
    if (lo && hi) return `${filter.column} ${filter.min}–${filter.max}`;
    if (lo) return `${filter.column} ≥ ${filter.min}`;
    if (hi) return `${filter.column} ≤ ${filter.max}`;
    return '';
}

/**
 * The same filter as a MapLibre expression, so the upload's layer on the map
 * shows the features the report keeps; null for no filter.
 */
export function filterExpression(filter) {
    if (!filter?.column) return null;
    const get = ['get', filter.column];
    if (Array.isArray(filter.values)) return ['in', ['to-string', get], ['literal', filter.values.map(String)]];
    const parts = [['==', ['typeof', get], 'number']];
    if (isNum(filter.min)) parts.push(['>=', get, filter.min]);
    if (isNum(filter.max)) parts.push(['<=', get, filter.max]);
    return ['all', ...parts];
}

const sqlText = s => `'${String(s).replace(/'/g, "''")}'`;

/**
 * The cells of each group of features by a column's value, as SQL with h0,
 * h8, h10 and `grp` (the value as text): `{{SHAPE_GROUPS}}`. A cell under
 * features of two groups is in both. Features are polygons or points. Features with no value are left out.
 *
 * @returns {{sql: string, groups: string[]}|null} null when no feature has a value
 */
export function groupedAoi(features, column) {
    const by = new Map();
    for (const f of features) {
        const k = valueKey(f?.properties?.[column]);
        const g = f?.geometry;
        if (k === null || !isShapeGeometry(g)) continue;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(g);
    }
    if (!by.size) return null;
    const groups = [...by.keys()];
    const parts = groups.map(k => `SELECT h0, h8, h10, ${sqlText(k)} AS grp FROM (${shapeAoi(by.get(k), k).sql10})`);
    return { sql: parts.join(' UNION ALL '), groups };
}

/**
 * Each group's cells listed compacted, run once as compactAoi does for the
 * whole area: one query gives every group's list. Returns the listing SQL
 * (h0, h8, h10, grp), or null to keep filling.
 */
export async function compactGroups(query, grouped) {
    const rows = await query(`SELECT grp, c::VARCHAR AS c FROM (SELECT grp, unnest(h3_compact_cells(list(h10))) AS c FROM (${grouped.sql}) GROUP BY grp)`);
    const by = new Map();
    for (const r of rows) {
        const c = String(r.c);
        if (!/^\d+$/.test(c)) throw new Error('compactGroups: the server returned a cell that is not an H3 index');
        const k = String(r.grp);
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(c);
    }
    const n = rows.length;
    const values = [...by].map(([k, cs]) => `(${sqlText(k)}, [${cs.join(', ')}]::UBIGINT[])`).join(', ');
    if (!values || !listBeatsFill(n, values.length, grouped.sql.length)) return null;
    const cells = `SELECT grp, unnest(h3_cell_to_children(p, 10)) AS c FROM (SELECT grp, unnest(ps) AS p FROM (VALUES ${values}) t(grp, ps))`;
    return `SELECT h3_cell_to_parent(c, 0) AS h0, h3_cell_to_parent(c, 8) AS h8, c AS h10, grp FROM (${cells})`;
}

// ── An upload stored on the query server (SchmidtDSE/geo-query#586) ─────

const sqlIdent = s => `"${String(s).replace(/"/g, '""')}"`;

/**
 * A column's value as the text the browser gives it (valueKey): a whole
 * number without a decimal point ("2020", not "2020.0"), so filters and
 * groups name values the same way whether the cells come from the browser
 * or from a stored file.
 */
function textOf(column, type) {
    const c = sqlIdent(column);
    return type === 'number'
        ? `CASE WHEN ${c} = trunc(${c}) AND abs(${c}) < 1e15 THEN CAST(CAST(${c} AS BIGINT) AS VARCHAR) ELSE CAST(${c} AS VARCHAR) END`
        : `CAST(${c} AS VARCHAR)`;
}

/** The filter of filterFeatures as a SQL condition on a stored file's columns, or null for none. */
export function storedFilterSql(filter, type) {
    if (!filter?.column) return null;
    if (Array.isArray(filter.values)) {
        return filter.values.length ? `${textOf(filter.column, type)} IN (${filter.values.map(v => sqlText(String(v))).join(', ')})` : 'false';
    }
    const v = `TRY_CAST(${sqlIdent(filter.column)} AS DOUBLE)`;
    const parts = [`${v} IS NOT NULL`];
    if (isNum(filter.min)) parts.push(`${v} >= ${filter.min}`);
    if (isNum(filter.max)) parts.push(`${v} <= ${filter.max}`);
    return parts.join(' AND ');
}

/**
 * The area's SQL over a file stored on the query server: `{{SHAPE}}` (h0, h8,
 * h10) and, broken down by a column, `{{SHAPE_GROUPS}}` (with `grp`), both
 * read from the file with the filter applied there. The stored rows already
 * hold each feature's res-10 cells, so nothing is filled or listed. Null when
 * the file lacks a column this needs, so the caller fills in the browser.
 *
 * @param {{path: string, columns: {name: string}[]}} stored - from upload-table.js
 * @param {{filter?: Object, groupBy?: string|null, types?: Object<string,string>}} [opts]
 *   types: each column's type, from featureColumns
 * @returns {{key: string, shape: string, groups: string|null}|null}
 */
export function storedAoi(stored, { filter = null, groupBy = null, types = {} } = {}) {
    const have = new Set((stored?.columns || []).map(c => c.name));
    const needs = ['h0', 'h8', 'h10', ...(filter?.column ? [filter.column] : []), ...(groupBy ? [groupBy] : [])];
    if (!needs.every(c => have.has(c))) return null;
    const where = ['h10 IS NOT NULL', storedFilterSql(filter, types[filter?.column])].filter(Boolean);
    const cells = 'h0::UBIGINT AS h0, h8::UBIGINT AS h8, h10::UBIGINT AS h10';
    const from = `FROM read_parquet(${sqlText(stored.path)})`;
    const shape = `SELECT DISTINCT ${cells} ${from} WHERE ${where.join(' AND ')}`;
    let groups = null;
    if (groupBy) {
        const grp = textOf(groupBy, types[groupBy]);
        groups = `SELECT DISTINCT ${cells}, ${grp} AS grp ${from} WHERE ${[...where, `NULLIF(${grp}, '') IS NOT NULL`].join(' AND ')}`;
    }
    return { key: `up:${hash(stored.path + JSON.stringify(filter || null))}`, shape, groups };
}
