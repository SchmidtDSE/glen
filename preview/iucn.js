/**
 * iucn.js — What global-30x30's IUCN species explorer (/iucn/) adds to glen
 * v5's report, as a plugin the preview's iucn variant lists
 * (SchmidtDSE/glen#585): the species card, whose photo and description come
 * from web APIs rather than SQL, and the species' IUCN range and GBIF records
 * on the map. Everything else in the explorer is the variant's config.
 *
 * This is app code (docs/design/v5-extensions.md): it moves to global-30x30's
 * repository when /iucn/ runs on v5, as preview/ca-30x30.js will to ca-30x30.
 * Ported from global-30x30's iucn/species.js.
 *
 * Options (from the variant's plugin entry): `paths` with the IUCN index and
 * hex, and the GBIF index and hex, as the variant's tokens give them.
 */

const H3_JS = 'https://unpkg.com/h3-js@4.1.0/dist/h3-js.umd.js';

// IUCN Red List category names and colours (IUCN's own palette).
const CATEGORIES = {
    EX: ['Extinct', '#000000', '#fff'],
    EW: ['Extinct in the Wild', '#542344', '#fff'],
    CR: ['Critically Endangered', '#d81e05', '#fff'],
    EN: ['Endangered', '#fc7f3f', '#1a1a1a'],
    VU: ['Vulnerable', '#f9e814', '#1a1a1a'],
    NT: ['Near Threatened', '#cce226', '#1a1a1a'],
    LC: ['Least Concern', '#60c659', '#1a1a1a'],
    DD: ['Data Deficient', '#d1d1c6', '#1a1a1a'],
};
const GBIF_FILTER = `NOT list_has_any(issue, ['ZERO_COORDINATE', 'COORDINATE_INVALID', 'COORDINATE_OUT_OF_RANGE', 'COUNTRY_COORDINATE_MISMATCH'])
  AND coalesce(occurrencestatus, 'PRESENT') <> 'ABSENT' AND basisofrecord NOT IN ('FOSSIL_SPECIMEN', 'LIVING_SPECIMEN')`;
const SAFE_NAME = /^[A-Z][a-z]+( [a-z][a-z-]*){1,2}$/;
const RANGE = 'iucn-range';
const RECORDS = 'gbif-records';

let h3Promise = null;
function loadH3() {
    if (globalThis.h3) return Promise.resolve(globalThis.h3);
    h3Promise ??= new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = H3_JS;
        s.onload = () => resolve(globalThis.h3);
        s.onerror = () => { h3Promise = null; reject(new Error(`could not load ${H3_JS}`)); };
        document.head.appendChild(s);
    });
    return h3Promise;
}

async function wikipedia(name) {
    try {
        const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, '_'))}`);
        if (!res.ok) return null;
        const d = await res.json();
        if (d.type !== 'standard' || !d.extract) return null;
        return { text: d.extract, url: d.content_urls?.desktop?.page, image: d.thumbnail?.source || null };
    } catch { return null; }
}

async function inatPhoto(name) {
    try {
        const res = await fetch(`https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(name)}&rank=species&per_page=5`);
        if (!res.ok) return null;
        const hit = (await res.json()).results?.find(r => r.name === name && r.default_photo);
        return hit ? { src: hit.default_photo.medium_url, credit: hit.default_photo.attribution, url: `https://www.inaturalist.org/taxa/${hit.id}` } : null;
    } catch { return null; }
}

const CSS = `
.iucn-card { display: grid; grid-template-columns: 112px 1fr; gap: 10px 12px; align-items: start; }
.iucn-photo img { width: 112px; height: 112px; object-fit: cover; border-radius: 6px; display: block; }
.iucn-photo .iucn-credit { font-size: 10px; color: var(--text-3, #888); margin-top: 2px; overflow-wrap: anywhere; }
.iucn-nophoto { width: 112px; height: 112px; border-radius: 6px; background: var(--surface, #eee); display: grid; place-items: center; font-size: 11px; color: var(--text-3, #888); }
.iucn-common { font-size: 17px; font-weight: 600; }
.iucn-sci { font-style: italic; color: var(--text-2, #555); margin-bottom: 6px; }
.iucn-cat { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 12px; font-weight: 600; }
.iucn-about { grid-column: 1 / -1; font-size: 13px; line-height: 1.45; }
.iucn-about .iucn-source { font-size: 11px; color: var(--text-3, #888); }
`;

export default {
    name: 'iucn-species',

    setup(ctx, options = {}) {
        const paths = options.paths || {};

        // The species' photo, names, Red List category and Wikipedia summary.
        ctx.cardType('species-card', {
            async load({ subject }) {
                if (!subject?.name) return null;
                const [wiki, photo] = await Promise.all([wikipedia(subject.name), inatPhoto(subject.name)]);
                return { wiki, photo };
            },
            render(el, card, data, { subject, escapeHtml: esc }) {
                const cat = CATEGORIES[subject?.cat];
                const w = data?.wiki, p = data?.photo;
                const img = w?.image ? { src: w.image, credit: 'Wikipedia', url: w.url } : p;
                el.innerHTML = `<div class="iucn-card">
                    <div class="iucn-photo">${img
                        ? `<a href="${esc(img.url || '#')}" target="_blank" rel="noopener"><img src="${esc(img.src)}" alt="${esc(subject.common || subject.name)}"></a><div class="iucn-credit">${esc(img.credit || '')}</div>`
                        : '<div class="iucn-nophoto">No photo</div>'}</div>
                    <div>
                        <div class="iucn-common">${esc(subject.common || subject.name)}</div>
                        <div class="iucn-sci">${esc(subject.name)}</div>
                        ${cat ? `<span class="iucn-cat" style="background:${cat[1]};color:${cat[2]}">${esc(cat[0])} on the IUCN Red List</span>` : '<span class="iucn-cat">Not evaluated</span>'}
                    </div>
                    ${w ? `<div class="iucn-about">${esc(w.text)} <span class="iucn-source">Source: <a href="${esc(w.url)}" target="_blank" rel="noopener">Wikipedia</a></span></div>` : ''}
                </div>`;
            },
            describe(card, data) {
                return data?.wiki ? [{ label: 'Wikipedia summary', value: data.wiki.text }] : [];
            },
            css: CSS,
        });

        // The range and the records on the map, for the species chosen.
        ctx.onReady(() => {
            const report = ctx.report, mm = ctx.map, ml = mm?.map;
            if (!report || !ml || !paths.iucn_hex) return;
            let seq = 0;
            const setLayer = (id, geojson, opts) => {
                const lid = `upload-${id}`;
                if (mm.layers.has(lid) && ml.getSource(lid)) ml.getSource(lid).setData(geojson);
                else mm.addUploadedLayer({ id, geojson, fitBounds: false, ...opts });
            };
            const draw = async (row) => {
                const n = ++seq;
                if (!row || row.kind !== 'species') return;
                const id = Number(row.id);
                const tokens = ctx.params?.tokens?.() || {};
                const presence = /^[\d, ]+$/.test(tokens.PRESENCE || '') ? tokens.PRESENCE : '1, 2, 3';
                const since = Number(tokens.SINCE) || 0;
                const h3 = await loadH3();
                const cells = await ctx.query(`
                    WITH src AS (SELECT native_res, h7, h6, h5, h4 FROM read_parquet('${paths.iucn_hex}', hive_partitioning = true)
                                 WHERE h0 IN (SELECT DISTINCT h0 FROM read_parquet('${paths.iucn_index}') WHERE id_no = ${id})
                                   AND id_no = ${id} AND presence IN (${presence}) AND origin IN (1, 2)),
                    k AS (SELECT min(native_res) AS m, count(DISTINCT h6) AS n6 FROM src)
                    SELECT DISTINCT h3_h3_to_string(CASE
                        WHEN (SELECT m FROM k) >= 8 AND (SELECT n6 FROM k) < 3000 THEN h7
                        WHEN (SELECT m FROM k) >= 6 AND (SELECT n6 FROM k) < 20000 THEN h6
                        WHEN (SELECT n6 FROM k) < 140000 THEN h5 ELSE h4 END) AS cell FROM src`);
                if (n !== seq) return;
                const coords = h3.cellsToMultiPolygon(cells.map(c => c.cell).filter(Boolean), true);
                const range = { type: 'FeatureCollection', features: coords.length ? [{ type: 'Feature', properties: { layer: 'IUCN range' }, geometry: { type: 'MultiPolygon', coordinates: coords } }] : [] };
                setLayer(RANGE, range, { displayName: 'IUCN range', fillColor: '#7cb342', outlineColor: '#33691e', opacity: 0.35, tooltipFields: ['layer'] });
                fitTo(ml, range);
                if (!SAFE_NAME.test(row.name || '') || !paths.gbif_hex) return;
                const name = row.name.replace(/'/g, "''");
                const recs = await ctx.query(`
                    WITH r AS (SELECT h6, h5, h4 FROM read_parquet('${paths.gbif_hex}', hive_partitioning = true)
                               WHERE h0 IN (SELECT h0 FROM read_parquet('${paths.gbif_index}') WHERE species = '${name}')
                                 AND species = '${name}' AND ${GBIF_FILTER} AND (${since} = 0 OR "year" >= ${since})),
                    k AS (SELECT count(DISTINCT h6) AS n6, count(DISTINCT h5) AS n5 FROM r)
                    SELECT h3_h3_to_string(CASE WHEN (SELECT n6 FROM k) <= 1500 THEN h6 WHEN (SELECT n5 FROM k) <= 1500 THEN h5 ELSE h4 END) AS cell,
                           count(*)::INT AS records
                    FROM r GROUP BY 1`);
                if (n !== seq) return;
                setLayer(RECORDS, { type: 'FeatureCollection', features: recs.map(r => ({
                    type: 'Feature', properties: { records: r.records },
                    geometry: { type: 'Polygon', coordinates: [h3.cellToBoundary(r.cell, true)] },
                })) }, { displayName: 'GBIF records', fillColor: '#7b4fc9', outlineColor: '#7b4fc9', opacity: 0.6, tooltipFields: ['records'] });
            };
            const redraw = () => draw(report.current).catch(err => console.warn('[iucn] Could not draw the range:', err?.message || err));
            report.subscribe(redraw);
            ctx.params?.subscribe?.(redraw);
            redraw();
        });
    },
};

function fitTo(ml, fc) {
    let w = 180, s = 90, e = -180, n = -90;
    const visit = c => { if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(visit); };
    fc.features.forEach(f => visit(f.geometry.coordinates));
    if (w > e) return;
    // a range across the antimeridian spans the globe; show it whole
    if (e - w > 300) { ml.fitBounds([[-180, -60], [180, 75]], { padding: 20, duration: 800 }); return; }
    ml.fitBounds([[w, s], [e, n]], { padding: 50, duration: 800, maxZoom: 7 });
}
