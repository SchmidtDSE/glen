import { describe, it, expect } from 'vitest';
import {
    readUpload, readUploadFile, attributeColumns, simplifyPolygon, toleranceForRes,
    vertexCount, uploadNote, toLonLat, READER_DEFAULTS,
    csvToGeoJSON, parseDelimited, isDelimitedText,
} from '../app/upload-reader.js';
import { polygonAoi, compactAoi, listBeatsFill, MAX_COMPACT_CELLS, featureColumns, filterFeatures, filterText, groupedAoi, compactGroups, MAX_GROUPS } from '../app/shape-area.js';

const R = 6378137;
const merc = ([lon, lat]) => [lon * Math.PI / 180 * R, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R];
const fc = features => ({ type: 'FeatureCollection', features });
const feature = (geometry, properties = {}) => ({ type: 'Feature', properties, geometry });
const SQUARE = { type: 'Polygon', coordinates: [[[-120, 37], [-119.9, 37], [-119.9, 37.1], [-120, 37.1], [-120, 37]]] };

/** A 1 km square at 37N with a vertex every metre and 5 m of noise on one side. */
function denseSquare() {
    const ring = [];
    const k = 1 / 111000;
    for (let i = 0; i < 1000; i++) ring.push([-120 + i * k, 37 + (i % 2) * 5 * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120 + 1000 * k, 37 + i * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120 + (1000 - i) * k, 37 + 1000 * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120, 37 + (1000 - i) * k]);
    ring.push(ring[0]);
    return { type: 'Polygon', coordinates: [ring] };
}

describe('readUpload', () => {
    it('keeps every attribute of a polygon file, with its column type', () => {
        const r = readUpload(JSON.stringify(fc([
            feature(SQUARE, { name: 'North', year: 2004, burned: true }),
            feature(SQUARE, { name: 'South', year: 2011, burned: false, agency: 'CAL FIRE' }),
        ])));
        expect(r.ok).toBe(true);
        expect(r.kind).toBe('polygon');
        expect(r.geojson.features.map(f => f.properties.name)).toEqual(['North', 'South']);
        expect(r.attributes).toEqual([
            { name: 'name', type: 'string' }, { name: 'year', type: 'number' },
            { name: 'burned', type: 'boolean' }, { name: 'agency', type: 'string' },
        ]);
    });

    it('keeps the attributes of points, splitting a MultiPoint', () => {
        const r = readUpload(JSON.stringify(fc([
            feature({ type: 'MultiPoint', coordinates: [[-120, 37], [-121, 38]] }, { species: 'Lynx rufus', presence: 1 }),
            feature({ type: 'Point', coordinates: [-119, 36] }, { species: 'Lynx rufus', presence: 0 }),
        ])));
        expect(r.kind).toBe('point');
        expect(r.features).toHaveLength(3);
        expect(r.features[1].properties).toEqual({ species: 'Lynx rufus', presence: 1 });
        expect(r.changed).toBe(true);
        expect(r.vertices).toBeNull();
    });

    it('simplifies polygons and says so', () => {
        const r = readUpload(JSON.stringify(fc([feature(denseSquare(), { id: 7 })])));
        expect(r.vertices.before).toBe(4001);
        expect(r.vertices.after).toBeLessThanOrEqual(8);
        expect(r.note).toBe(`simplified from 4,001 to ${r.vertices.after} vertices`);
        expect(r.geojson.features[0].properties).toEqual({ id: 7 });
    });

    it('converts Web Mercator', () => {
        const ring = [[-120, 37], [-119, 37], [-119, 38], [-120, 37]];
        const text = JSON.stringify({
            type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'EPSG:3857' } },
            features: [feature({ type: 'Polygon', coordinates: [ring.map(merc)] })],
        });
        const r = readUpload(text);
        expect(r.from).toBe('EPSG:3857');
        expect(r.note).toBe('converted from EPSG:3857');
        r.geojson.features[0].geometry.coordinates[0].forEach((p, i) => {
            expect(p[0]).toBeCloseTo(ring[i][0], 9);
            expect(p[1]).toBeCloseTo(ring[i][1], 9);
        });
    });

    it('leaves a file it does not change as it is', async () => {
        const text = JSON.stringify(fc([feature(SQUARE, { a: 1 })]));
        const r = await readUploadFile(new Blob([text]));
        expect(r.changed).toBe(false);
        expect(r.text).toBe(text);
        expect(r.note).toBe('');
    });

    it('refuses what it cannot read', async () => {
        expect(readUpload('nope').error).toMatch(/not valid JSON/);
        expect(readUpload(JSON.stringify({ type: 'Polygon', crs: { properties: { name: 'EPSG:3310' } }, coordinates: [] })).error)
            .toMatch(/EPSG:3310.*EPSG:4326/);
        expect(readUpload(JSON.stringify(fc([feature({ type: 'LineString', coordinates: [[0, 0], [1, 1]] })]))).ok).toBe(false);
        const big = await readUploadFile({ size: 30 * 1024 * 1024, text: async () => '' });
        expect(big.error).toMatch(/too large \(30\.0 MB > 20 MB/);
    });

    it('caps points but not polygons by default', () => {
        const many = fc(Array.from({ length: 2000 }, () => feature(SQUARE)));
        expect(readUpload(JSON.stringify(many)).ok).toBe(true);
        expect(READER_DEFAULTS.maxPointFeatures).toBe(50000);
        const pts = fc(Array.from({ length: 4 }, (_, i) => feature({ type: 'Point', coordinates: [i, i] })));
        expect(readUpload(JSON.stringify(pts), { maxPointFeatures: 3 }).error).toMatch(/too many points/i);
    });
});

describe('attributeColumns', () => {
    it('reads a column of mixed types as text, and ignores nulls', () => {
        expect(attributeColumns([
            { properties: { a: 1, b: null, c: { x: 1 }, d: 1 } },
            { properties: { a: 2, b: null, d: 'one' } },
            { properties: null },
        ])).toEqual([
            { name: 'a', type: 'number' }, { name: 'b', type: 'string' },
            { name: 'c', type: 'json' }, { name: 'd', type: 'string' },
        ]);
    });
});

describe('simplification', () => {
    it('uses a quarter of the hexagon edge', () => {
        expect(toleranceForRes(10)).toBeCloseTo(18.965, 2);
        expect(toleranceForRes(8)).toBeCloseTo(132.85, 2);
        expect(() => toleranceForRes(3)).toThrow();
    });

    it('drops only detail below the tolerance', () => {
        const g = denseSquare();
        const out = simplifyPolygon(g, 10);
        expect(vertexCount(out)).toBeLessThanOrEqual(8);
        expect(out.coordinates[0][0]).toBe(g.coordinates[0][0]);
        expect(vertexCount(simplifyPolygon(g, 12))).toBeGreaterThan(500);
    });

    it('simplifies a part of 1,000 km² or more at the res-8 tolerance', () => {
        // a 50 km square (2,500 km²) with a 60 m bump every 500 m on its south side
        const k = 1 / 111000, kx = 1 / (111320 * Math.cos(37 * Math.PI / 180));
        const ring = [];
        for (let i = 0; i < 100; i++) ring.push([-120 + i * 500 * kx, 37 + (i % 2) * 60 * k]);
        ring.push([-120 + 50000 * kx, 37], [-120 + 50000 * kx, 37 + 50000 * k], [-120, 37 + 50000 * k], ring[0]);
        const big = { type: 'Polygon', coordinates: [ring] };
        expect(vertexCount(simplifyPolygon(big, 10))).toBeLessThanOrEqual(6);
        // the same bumps on a small part are kept at 19 m
        const small = { type: 'Polygon', coordinates: [ring.map(([x, y]) => [-120 + (x + 120) / 100, 37 + (y - 37) / 1])] };
        expect(vertexCount(simplifyPolygon({ type: 'MultiPolygon', coordinates: [big.coordinates] }, 10))).toBeLessThanOrEqual(6);
        expect(vertexCount(simplifyPolygon(small, 10))).toBeGreaterThan(50);
    });

    it('keeps at least four positions per ring', () => {
        const tiny = [[-120, 37], [-120.00001, 37], [-120.00001, 37.00001], [-120, 37.00001], [-120, 37]];
        const out = simplifyPolygon({ type: 'MultiPolygon', coordinates: [[tiny], [tiny]] }, 10);
        out.coordinates.forEach(p => expect(p[0].length).toBeGreaterThanOrEqual(4));
    });

    it('puts original positions back where simplifying would make a ring cross itself', () => {
        // a baseline sagging 15 m below a spike whose tip is 5 m under the chord
        const kx = 1 / (111320 * Math.cos(37 * Math.PI / 180)), ky = 1 / 110540;
        const ring = [[0, 0], [250, -8], [500, -15], [750, -8], [1000, 0], [1000, 300], [520, 300], [500, -5], [480, 300], [0, 300], [0, 0]]
            .map(([x, y]) => [-120 + x * kx, 37 + y * ky]);
        const out = simplifyPolygon({ type: 'Polygon', coordinates: [ring] }, 10).coordinates[0];
        const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        for (let i = 0; i < out.length - 1; i++) for (let j = i + 2; j < out.length - 1; j++) {
            if (i === 0 && j === out.length - 2) continue;
            const [a, b, c, d] = [out[i], out[i + 1], out[j], out[j + 1]];
            expect(o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0).toBe(false);
        }
    });

    it('notes nothing when nothing was done', () => {
        expect(uploadNote({ from: null, vertices: { before: 5, after: 5 } })).toBe('');
        expect(toLonLat({ type: 'Polygon', coordinates: [] })).toEqual({ ok: true, geojson: { type: 'Polygon', coordinates: [] }, from: null });
    });
});

describe('a drawn or uploaded area as cells', () => {
    it('fills small parts at res 10 and large ones at res 8, with an interior point for tiny ones', () => {
        const aoi = polygonAoi([SQUARE], 'Square');
        expect(aoi.sql10).toMatch(/h3_polygon_wkt_to_cells\(wkt, 10\)/);
        expect(aoi.sql10).toMatch(/h3_latlng_to_cell\(lat, lng, 10\)/);
        expect(aoi.sql10).not.toMatch(/h3_cell_to_children/);
        const big = { type: 'Polygon', coordinates: [[[-120, 37], [-119, 37], [-119, 38], [-120, 38], [-120, 37]]] };
        expect(polygonAoi([big], 'Big').sql10).toMatch(/h3_cell_to_children\(c8, 10\)/);
        expect(polygonAoi([SQUARE], 'A').key).toBe(polygonAoi([SQUARE], 'B').key);
    });

    it('lists the compacted cells when that is shorter than the polygons', async () => {
        const aoi = polygonAoi([SQUARE], 'Square');
        aoi.sql10 += ' '.repeat(1000);
        const out = await compactAoi(async () => [{ c: '617733120275513343' }, { c: '613229523021856767' }], aoi);
        expect(out).toMatch(/\[617733120275513343, 613229523021856767\]::UBIGINT\[\]/);
        expect(out).not.toMatch(/h3_polygon_wkt_to_cells/);
    });

    it('keeps the polygons when the list is longer, and refuses what is not a cell', async () => {
        const aoi = polygonAoi([SQUARE], 'Square');
        const long = Array.from({ length: 200 }, (_, i) => ({ c: String(617733120275513343n + BigInt(i)) }));
        expect(await compactAoi(async () => long, aoi)).toBeNull();
        await expect(compactAoi(async () => [{ c: '1); DROP TABLE x; --' }], aoi)).rejects.toThrow(/not an H3 index/);
        expect(listBeatsFill(7111, 142e3, 401e3)).toBe(true);
        expect(listBeatsFill(464, 9e3, 600)).toBe(false);
        expect(listBeatsFill(MAX_COMPACT_CELLS + 1, 1, 2)).toBe(false);
    });
});

describe('an upload\'s columns (SchmidtDSE/glen#585)', () => {
    const sq = (x, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[[x, 37], [x + 0.1, 37], [x + 0.1, 37.1], [x, 37.1], [x, 37]]] } });
    const feats = [
        sq(-120, { year: 2019, kind: 'Burn', name: 'A', ok: true, tags: [1] }),
        sq(-119, { year: 2021, kind: "O'Neil", name: 'B', ok: false, tags: [2] }),
        sq(-118, { year: 2023, kind: 'Burn', name: 'C', ok: true, tags: [3] }),
        sq(-117, { year: null, kind: '', name: 'D' }),
    ];
    const attrs = [{ name: 'year', type: 'number' }, { name: 'kind', type: 'string' }, { name: 'name', type: 'string' },
        { name: 'ok', type: 'boolean' }, { name: 'tags', type: 'json' }];

    it('offers columns to filter and break down by, but not ids, lists or a single value', () => {
        const cols = featureColumns(feats, attrs);
        expect(cols.map(c => c.name)).toEqual(['year', 'kind', 'ok']);
        expect(cols[0]).toMatchObject({ type: 'number', min: 2019, max: 2023, values: ['2019', '2021', '2023'], groups: true });
        expect(cols[1]).toMatchObject({ values: ['Burn', "O'Neil"], groups: true });
        expect(cols[2].values).toEqual(['false', 'true']);
        const many = Array.from({ length: MAX_GROUPS + 1 }, (_, i) => sq(i, { year: 2000 + i, zone: `z${i % 2}` }));
        const [year, zone] = featureColumns(many, [{ name: 'year', type: 'number' }, { name: 'zone', type: 'string' }]);
        expect(year.groups).toBe(false);
        expect(zone.groups).toBe(true);
    });

    it('filters by values or a range, and says so in words', () => {
        expect(filterFeatures(feats, { column: 'kind', values: ['Burn'] }).map(f => f.properties.name)).toEqual(['A', 'C']);
        expect(filterFeatures(feats, { column: 'ok', values: ['true'] })).toHaveLength(2);
        expect(filterFeatures(feats, { column: 'year', min: 2020 }).map(f => f.properties.name)).toEqual(['B', 'C']);
        expect(filterFeatures(feats, { column: 'year', min: 2020, max: 2022 })).toHaveLength(1);
        expect(filterFeatures(feats, null)).toBe(feats);
        expect(filterText({ column: 'year', min: 2020, max: 2022 })).toBe('year 2020–2022');
        expect(filterText({ column: 'year', max: 2022 })).toBe('year ≤ 2022');
        expect(filterText({ column: 'k', values: ['a', 'b', 'c', 'd', 'e'] })).toBe('k: a, b, c and 2 more');
    });

    it('gives each group its cells, quoting values, and lists them compacted in one query', async () => {
        const g = groupedAoi(feats, 'kind');
        expect(g.groups).toEqual(['Burn', "O'Neil"]);
        expect(g.sql).toMatch(/'O''Neil' AS grp/);
        expect(g.sql.split('UNION ALL').length).toBeGreaterThanOrEqual(2);
        expect(groupedAoi(feats, 'nothing')).toBeNull();
        const calls = [];
        const out = await compactGroups(async (sql) => { calls.push(sql); return [{ grp: 'Burn', c: '617733120275513343' }, { grp: "O'Neil", c: '617733120275513344' }]; }, g);
        expect(calls).toHaveLength(1);
        expect(out).toMatch(/VALUES \('Burn', \[617733120275513343\]::UBIGINT\[\]\), \('O''Neil', \[617733120275513344\]::UBIGINT\[\]\)/);
        expect(out).toMatch(/AS h10, grp FROM/);
        await expect(compactGroups(async () => [{ grp: 'x', c: '1; DROP' }], g)).rejects.toThrow(/not an H3 index/);
    });
});

describe('a CSV of points (SchmidtDSE/glen#585)', () => {
    it('reads GBIF\'s tab-separated download, numbers as numbers and text as text', () => {
        const text = 'gbifID\tspecies\tdecimalLatitude\tdecimalLongitude\tyear\tbasisOfRecord\n'
            + '1\tLynx pardinus\t37.5\t-5.9\t2019\tHUMAN_OBSERVATION\n'
            + '2\tLynx pardinus\t38.1\t-3.6\t\tPRESERVED_SPECIMEN\n'
            + '3\tLynx pardinus\t\t\t2001\tHUMAN_OBSERVATION\n';
        const r = readUpload(text, { name: '0012345-occurrence.csv' });
        expect(r.ok).toBe(true);
        expect(r.kind).toBe('point');
        expect(r.features.map(f => f.geometry.coordinates)).toEqual([[-5.9, 37.5], [-3.6, 38.1]]);
        expect(r.features[0].properties).toEqual({ gbifID: 1, species: 'Lynx pardinus', year: 2019, basisOfRecord: 'HUMAN_OBSERVATION' });
        // an empty value is null, so the column stays numeric
        expect(r.features[1].properties.year).toBeNull();
        expect(r.attributes).toEqual([
            { name: 'gbifID', type: 'number' }, { name: 'species', type: 'string' },
            { name: 'year', type: 'number' }, { name: 'basisOfRecord', type: 'string' },
        ]);
        // what SQL reads is GeoJSON, and the note says what happened
        expect(r.changed).toBe(true);
        expect(r.geojson.type).toBe('FeatureCollection');
        expect(r.note).toBe('points from the decimalLongitude and decimalLatitude columns; 1 row without coordinates left out');
        expect(r.dropped).toBe(1);
    });

    it('finds the coordinate columns by their usual names, in any case', () => {
        for (const [lon, lat] of [['longitude', 'latitude'], ['Lon', 'Lat'], ['lng', 'lat'], ['X', 'Y'], ['LONG', 'LAT']]) {
            const r = csvToGeoJSON(`site,${lon},${lat}\nA,-120.5,37.25\n`);
            expect(r.ok, `${lon}/${lat}`).toBe(true);
            expect(r.geojson.features[0].geometry.coordinates).toEqual([-120.5, 37.25]);
            expect(r.geojson.features[0].properties).toEqual({ site: 'A' });
        }
        // decimalLongitude wins over a plain x column
        expect(csvToGeoJSON('x,decimalLongitude,decimalLatitude\n1,-120,37\n').geojson.features[0]).toMatchObject({ properties: { x: 1 }, geometry: { coordinates: [-120, 37] } });
    });

    it('takes commas, semicolons, quotes, CRLF and a byte-order mark', () => {
        const text = '﻿name;lat;lon;note\r\n"Smith; J.";37.1;-120.2;"said ""hi""\r\nthen left"\r\n';
        const r = csvToGeoJSON(text);
        expect(r.ok).toBe(true);
        expect(r.geojson.features[0].properties).toEqual({ name: 'Smith; J.', note: 'said "hi"\r\nthen left' });
        expect(parseDelimited('a,b\n\n1,2\n', ',')).toEqual([['a', 'b'], ['1', '2']]);
        expect(parseDelimited('a,"b,c"', ',')).toEqual([['a', 'b,c']]);
    });

    it('keeps a code with leading zeros or letters as text', () => {
        const r = csvToGeoJSON('fips,lat,lon\n06037,34,-118\nCA-1,35,-119\n');
        expect(r.geojson.features.map(f => f.properties.fips)).toEqual(['06037', 'CA-1']);
    });

    it('says what is wrong: no coordinate columns, coordinates that are not numbers, no rows', () => {
        expect(csvToGeoJSON('site,easting,northing\nA,1,2\n').error).toMatch(/needs a longitude and a latitude column.*Its columns are: site, easting, northing/);
        expect(csvToGeoJSON('lat,lon\n37,-120\n37°N,120°W\n').error).toMatch(/^Line 3 has coordinates that are not numbers/);
        expect(csvToGeoJSON('lat,lon\n').error).toMatch(/no rows/);
        expect(csvToGeoJSON('lat,lon\n,\n').error).toMatch(/No row has both/);
        // and the reader's own checks still apply
        expect(readUpload('lat,lon\n137,-120\n', { name: 'a.csv' }).error).toMatch(/outside longitude\/latitude range/);
        expect(readUpload('lat,lon\n' + '1,1\n'.repeat(3), { name: 'a.csv', maxPointFeatures: 2 }).error).toMatch(/Too many points \(3 > 2\)/);
    });

    it('tells a CSV from GeoJSON by name, else by its first character', () => {
        expect(isDelimitedText('{"type":"FeatureCollection"}', 'a.csv')).toBe(true);
        expect(isDelimitedText('lat,lon', 'a.geojson')).toBe(false);
        expect(isDelimitedText('  {"type":"Feature"}')).toBe(false);
        expect(isDelimitedText('lat,lon\n1,2')).toBe(true);
        expect(isDelimitedText('﻿[1]')).toBe(false);
        // a GeoJSON file read with no name is still GeoJSON
        expect(readUpload(JSON.stringify(fc([feature(SQUARE)]))).kind).toBe('polygon');
    });

    it('reads a CSV File, its GeoJSON as the text SQL gets', async () => {
        const file = new File(['species,lat,lon\nA,37,-120\n'], 'records.csv', { type: 'text/csv' });
        const r = await readUploadFile(file);
        expect(r.ok).toBe(true);
        expect(JSON.parse(r.text)).toEqual({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { species: 'A' }, geometry: { type: 'Point', coordinates: [-120, 37] } }] });
    });
});
