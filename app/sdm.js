/**
 * sdm.js — The SDM tab's rules, with no DOM (SchmidtDSE/glen#585): the
 * fit_sdm request, the records from an upload, and the SQL for the record
 * preview, the IUCN comparison and the protected share. Ported from
 * global-30x30's /sdm/ page (sdm/app.js), not imported, so the two may now
 * change separately.
 *
 * Nothing here names an app's data: every dataset path comes from the
 * plugin's options (core/plugins/sdm.js). See docs/design/v5-extensions.md.
 */

export const sqlStr = s => `'${String(s).replace(/'/g, "''")}'`;

/** GBIF issue flags whose records the SDM server drops. */
export const GBIF_BAD_ISSUES = "['ZERO_COORDINATE','COORDINATE_INVALID','COORDINATE_OUT_OF_RANGE','COUNTRY_COORDINATE_MISMATCH']";

/** Most points an uploaded file sends to fit_sdm (the server's own limit). */
export const MAX_SDM_POINTS = 50000;

/** Fewest presences a model takes. */
export const MIN_PRESENCES = 5;

export const DOMAIN_TYPES = [
    { id: 'buffer', label: 'Around the records' },
    { id: 'country', label: 'Country' },
    { id: 'region', label: 'State / province' },
    { id: 'bbox', label: 'Current map view' },
];

/** "ssp585-2041-2070" → "SSP5-8.5, 2041–2070". */
export function scenarioLabel(s) {
    const m = /ssp(\d)(\d)(\d)-(\d{4})-(\d{4})/.exec(s || '');
    return m ? `SSP${m[1]}-${m[2]}.${m[3]}, ${m[4]}–${m[5]}` : (s || '');
}

/** ISO 3166-1 countries by name, from the browser's own region names. */
export function countries(locale = 'en') {
    let names;
    try { names = new Intl.DisplayNames([locale], { type: 'region' }); } catch { return []; }
    const out = [];
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const a of A) for (const b of A) {
        const code = a + b;
        let name;
        try { name = names.of(code); } catch { continue; }
        if (name && name !== code && !['EU', 'EZ', 'UN', 'ZZ', 'QO'].includes(code) && !/Unknown/.test(name)) out.push({ code, name });
    }
    return out.sort((x, y) => x.name.localeCompare(y.name));
}

/** A map view's bounds as a fit_sdm box, held to valid coordinates. */
export function viewBox([w, s, e, n]) {
    const r = v => Math.round(v * 100) / 100;
    const lng = v => r(Math.max(-180, Math.min(180, v)));
    const lat = v => r(Math.max(-85, Math.min(85, v)));
    return [lng(w), lat(s), lng(e), lat(n)];
}

// ── Records from an upload ─────────────────────────────────────────────────

/**
 * Presences and absences from an uploaded file's point features (the uploads
 * plugin's `geojson-read`), rounded to about 1 m. `presence` names a column
 * whose 0 (or "0", false, "absent") marks a true absence; `only` keeps the
 * features whose `only.column` is `only.value`, as one species of several.
 *
 * @returns {{points: number[][], absences: number[][]}}
 * @throws when there are too many points or too few presences
 */
export function uploadOccurrences(features, { presence = null, only = null } = {}) {
    const points = [], absences = [];
    const r5 = v => Math.round(v * 1e5) / 1e5;
    for (const f of features || []) {
        const g = f?.geometry;
        if (g?.type !== 'Point' || !Array.isArray(g.coordinates)) continue;
        if (only?.column && String(f.properties?.[only.column] ?? '') !== String(only.value)) continue;
        const [lng, lat] = g.coordinates;
        if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) continue;
        (presence && isAbsent(f.properties?.[presence]) ? absences : points).push([r5(lng), r5(lat)]);
    }
    if (points.length + absences.length > MAX_SDM_POINTS) throw new Error(`more than ${MAX_SDM_POINTS.toLocaleString('en')} points`);
    if (points.length < MIN_PRESENCES) throw new Error(`a model needs at least ${MIN_PRESENCES} presence points (found ${points.length})`);
    return { points, absences };
}

const isAbsent = v => v === 0 || v === false || (typeof v === 'string' && /^(0|false|absent|absence)$/i.test(v.trim()));

/** The column of an upload that most likely marks presence: `presence` if there is one. */
export function presenceColumn(attributes = []) {
    const names = attributes.map(a => a.name);
    return names.find(n => /^presence$/i.test(n)) || names.find(n => /^(occurrence_?status|present|pa)$/i.test(n)) || null;
}

// ── The request ─────────────────────────────────────────────────────────────

/**
 * fit_sdm's arguments from the tab's settings. Only settings that differ
 * from the server's defaults are sent, so a link to the same model stays the
 * same request and the server returns its stored run.
 *
 * @param {Object} s
 * @param {'gbif'|'obis'|'upload'} s.source
 * @param {'land'|'marine'} s.realm
 * @param {{name: string, aphiaid?: number}} [s.species]
 * @param {{points, absences}} [s.upload]
 * @param {Object} s.domain - from the study-area settings
 */
export function buildSpec(s) {
    let occurrences;
    if (s.source === 'upload') {
        occurrences = { points: s.upload.points };
        if (s.upload.absences?.length) occurrences.absences = s.upload.absences;
    } else {
        const q = s.source === 'obis' ? { aphiaid: s.species.aphiaid, species: s.species.name } : { species: s.species.name };
        if (s.maxUncertainty && s.maxUncertainty !== 1000) q.max_uncertainty_m = s.maxUncertainty;
        if (s.minYear) q.min_year = s.minYear;
        occurrences = { [s.source]: q };
    }
    const spec = { occurrences, algorithms: [...s.algorithms], covariates: [...s.covariates], domain: s.domain };
    if (spec.algorithms.length > 1) spec.ensemble = s.ensemble !== false;
    const n = s.backgroundN || 20000;
    if (s.bias || n !== 20000) {
        spec.background = { n };
        if (s.bias) spec.background.bias = s.bias;
    }
    if (s.resolution) spec.resolution = s.resolution;
    if (s.threshold && s.threshold !== 'maxSSS') spec.threshold = s.threshold;
    if (s.realm === 'marine') spec.realm = 'marine';
    else if (s.scenario) spec.project_to = s.scenario;
    if (s.allowOff) spec[s.realm === 'marine' ? 'allow_onshore' : 'allow_offshore'] = true;
    return spec;
}

/** The study area's part of the request. */
export function domainSpec({ type, bufferKm, country, region, bbox, depth }) {
    const d = type === 'country' ? { type, country }
        : type === 'region' ? { type, region: String(region || '').trim().toUpperCase() }
        : type === 'bbox' ? { type, bbox }
        : { type: 'buffer', buffer_km: Number(bufferKm) || 100 };
    if (depth && (depth[0] || depth[1])) d.depth_range = [Number(depth[0]) || 0, depth[1] ? Number(depth[1]) : 11000];
    return d;
}

/** A request from a link: only a GBIF or OBIS request is kept in one (an upload is too large). */
export function linkSpec(spec) {
    return spec && !spec.occurrences?.points ? JSON.stringify(spec) : null;
}

/** A request read back from a link, or null. */
export function parseLinkSpec(text) {
    try {
        const spec = JSON.parse(text);
        const o = spec?.occurrences;
        if (!o || !(o.gbif?.species || o.obis?.species) || !Array.isArray(spec.algorithms) || !Array.isArray(spec.covariates)) return null;
        return spec;
    } catch {
        return null;
    }
}

// ── SQL ─────────────────────────────────────────────────────────────────────

/** Which of some candidate names (and names starting with what was typed) are in the GBIF snapshot, most widespread first. */
export function speciesLookupSql(gbif, names, typed) {
    const inList = names.map(sqlStr).join(', ') || "''";
    const prefix = String(typed || '').trim().replace(/\s+/g, ' ');
    const prefixCond = /^[A-Za-z]+( [a-z-]*)?$/.test(prefix) && prefix.length >= 3
        ? ` OR starts_with(species, ${sqlStr(prefix[0].toUpperCase() + prefix.slice(1))})` : '';
    return `SELECT species, count(*) AS n_h0 FROM read_parquet('${gbif.index}')
        WHERE species IN (${inList})${prefixCond}
        GROUP BY species ORDER BY (species IN (${inList})) DESC, n_h0 DESC LIMIT 12`;
}

/**
 * The records the server will fit, counted per H3 resolution 6 cell
 * (resolution 4 for a species in over 20,000 cells), with those the
 * coordinate-uncertainty filter drops.
 */
export function previewSql({ gbif, obis }, { source, name, aphiaid, maxUncertainty = 1000, minYear = null }) {
    const unc = Number(maxUncertainty) || 1000;
    const records = source === 'obis'
        ? `SELECT h3_cell_to_parent(h8, 6) AS h6, coordinateuncertaintyinmeters AS u
           FROM read_parquet('${obis.hex}', hive_partitioning=true)
           WHERE aphiaid = ${Number(aphiaid)}${minYear ? ` AND date_year >= ${Number(minYear)}` : ''}`
        : `SELECT h6, coordinateuncertaintyinmeters AS u
           FROM read_parquet('${gbif.hex}', hive_partitioning=true)
           WHERE h0 IN (SELECT h0 FROM read_parquet('${gbif.index}') WHERE species = ${sqlStr(name)})
             AND species = ${sqlStr(name)}
             AND NOT list_has_any(issue, ${GBIF_BAD_ISSUES})
             AND coalesce(occurrencestatus, 'PRESENT') <> 'ABSENT'
             AND basisofrecord NOT IN ('FOSSIL_SPECIMEN', 'LIVING_SPECIMEN')${minYear ? ` AND year >= ${Number(minYear)}` : ''}`;
    return `WITH r AS (${records}),
        c AS (SELECT h6, count(*) FILTER (u IS NULL OR u <= ${unc}) AS n, count(*) FILTER (u > ${unc}) AS n_drop FROM r GROUP BY h6),
        k AS (SELECT count(*) AS cells FROM c)
        SELECT h3_h3_to_string(CASE WHEN (SELECT cells FROM k) > 20000 THEN h3_cell_to_parent(h6, 4) ELSE h6 END) AS cell,
               sum(n)::INT AS n, sum(n_drop)::INT AS n_drop
        FROM c GROUP BY 1`;
}

/**
 * The share of a land species' occupied cells that are on land, from up to
 * 4,000 of them: the server refuses a fit below half, since every land
 * predictor is terrestrial. `land` is a hex dataset with an `h8` per land cell.
 */
export function landCheckSql({ gbif, land }, { name, maxUncertainty = 1000, minYear = null }) {
    const unc = Number(maxUncertainty) || 1000;
    return `WITH occ AS (
            SELECT DISTINCT h0, h8 FROM read_parquet('${gbif.hex}', hive_partitioning=true)
            WHERE h0 IN (SELECT h0 FROM read_parquet('${gbif.index}') WHERE species = ${sqlStr(name)})
              AND species = ${sqlStr(name)} AND NOT list_has_any(issue, ${GBIF_BAD_ISSUES})
              AND (coordinateuncertaintyinmeters IS NULL OR coordinateuncertaintyinmeters <= ${unc})${minYear ? ` AND year >= ${Number(minYear)}` : ''}),
        s AS (SELECT * FROM occ USING SAMPLE 4000 ROWS),
        land AS (SELECT h8 FROM read_parquet('${land}', hive_partitioning=true)
                 WHERE h0 IN (SELECT DISTINCT h0 FROM s) AND h8 IN (SELECT h8 FROM s))
        SELECT count(*) AS cells, count(*) FILTER (h8 IN (SELECT h8 FROM land)) AS land FROM s`;
}

/**
 * A species' IUCN range maps: the exact name, or the same epithet under
 * another genus. Only ids that are current Red List taxa are kept, since some
 * names also carry an older, superseded range.
 */
export function iucnFindSql(iucn, name) {
    const epithet = String(name || '').trim().split(/\s+/)[1] || '';
    return `WITH idx AS (SELECT DISTINCT id_no, sci_name FROM read_parquet('${iucn.index}')
                         WHERE sci_name = ${sqlStr(name)} OR split_part(sci_name, ' ', 2) = ${sqlStr(epithet)})
        SELECT i.id_no, i.sci_name, i.sci_name = ${sqlStr(name)} AS exact,
               any_value(t.common_name_en) AS common, any_value(t.latest_category_code) AS cat
        FROM idx i
        JOIN (SELECT sis_taxon_id AS id_no, common_name_en, latest_category_code FROM read_parquet('${iucn.taxonomy}')) t USING (id_no)
        GROUP BY ALL ORDER BY exact DESC LIMIT 5`;
}

/** The IUCN match to use: the exact name, else an epithet match only when it is the only one. */
export function pickIucn(rows, name) {
    return rows.find(r => r.sci_name === name) || (rows.length === 1 ? rows[0] : null);
}

/** The cells of an IUCN range (native, extant), coarsened to resolution 4 above 40,000 cells. */
export function iucnCellsSql(iucn, id) {
    const n = Number(id);
    return `WITH src AS (
            SELECT h6, h5, h4 FROM read_parquet('${iucn.hex}', hive_partitioning=true)
            WHERE h0 IN (SELECT h0 FROM read_parquet('${iucn.index}') WHERE id_no = ${n})
              AND id_no = ${n} AND presence IN (1, 2, 3) AND origin IN (1, 2)),
        c AS (SELECT DISTINCT coalesce(h6, h5) AS cell, h4 FROM src),
        k AS (SELECT count(*) AS n FROM c)
        SELECT DISTINCT h3_h3_to_string(CASE WHEN (SELECT n FROM k) > 40000 THEN h4 ELSE cell END) AS cell FROM c`;
}

/** An https artifact URL on the S3 host, as the s3:// path SQL reads. */
export const toS3 = url => String(url).replace(/^https:\/\/[^/]+\//, 's3://');

/**
 * Agreement of the modelled range with the IUCN range inside the study area:
 * the cells of each and of both, and the AUC of suitability for IUCN
 * membership (ties take their average rank).
 */
export function iucnAgreementSql(iucn, result, id) {
    const res = Number(result.resolution), n = Number(id);
    return `WITH pred AS (SELECT h${res} AS cell, suitability AS s, suitable FROM read_parquet('${toS3(result.artifacts.predictions_parquet)}')),
        src AS (SELECT h8, h6, h5, native_res FROM read_parquet('${iucn.hex}', hive_partitioning=true)
                WHERE h0 IN (SELECT h0 FROM read_parquet('${iucn.index}') WHERE id_no = ${n})
                  AND id_no = ${n} AND presence IN (1, 2, 3) AND origin IN (1, 2)),
        iu AS (SELECT h3_cell_to_parent(coalesce(h8, h6, h5), ${res}) AS cell FROM src WHERE native_res >= ${res}
               UNION SELECT unnest(h3_cell_to_children(coalesce(h6, h5), ${res})) FROM src WHERE native_res < ${res}),
        j AS (SELECT p.s, p.suitable, i.cell IS NOT NULL AS y FROM pred p LEFT JOIN (SELECT DISTINCT cell FROM iu) i USING (cell)),
        rk AS (SELECT y, rank() OVER (ORDER BY s) + (count(*) OVER (PARTITION BY s) - 1) / 2.0 AS rk FROM j)
        SELECT (SELECT count(*) FILTER (suitable) FROM j) AS model_cells,
               (SELECT count(*) FILTER (y) FROM j) AS iucn_cells,
               (SELECT count(*) FILTER (suitable AND y) FROM j) AS both_cells,
               (sum(rk) FILTER (y) - count(*) FILTER (y) * (count(*) FILTER (y) + 1) / 2.0)
                 / nullif(count(*) FILTER (y) * count(*) FILTER (NOT y), 0) AS auc
        FROM rk`;
}

/**
 * The share of the modelled range (and its future one) in any of the
 * protected-area datasets: each model cell is credited by the fraction of its
 * resolution-8 children in one, so the share is exact at resolution 8 and
 * approximate coarser.
 *
 * @param {{hex: string}[]} areas - hex datasets with `h0` and `h8`
 */
export function protectedShareSql(areas, result) {
    const res = Number(result.resolution);
    const h = `h${res}`;
    const k = 7 ** (8 - res);
    const pa = areas.map(p => `SELECT h8 FROM read_parquet('${p.hex}', hive_partitioning=true) WHERE h0 IN (SELECT h0 FROM h0s)`).join(' UNION ');
    const one = (label, url) => `SELECT '${label}' AS scenario, count(*) AS cells, sum(coalesce(c.n, 0)) / ${k} AS protected_cells
        FROM (SELECT ${h} AS cell FROM read_parquet('${toS3(url)}') WHERE suitable) s
        LEFT JOIN cov c ON c.cell = s.cell`;
    const urls = [['current', result.artifacts.predictions_parquet]];
    if (result.artifacts.projection_parquet) urls.push(['future', result.artifacts.projection_parquet]);
    return `WITH h0s AS (SELECT DISTINCT h3_cell_to_parent(${h}, 0)::BIGINT AS h0 FROM read_parquet('${toS3(result.artifacts.predictions_parquet)}')),
        pa AS (${pa}),
        cov AS (SELECT h3_cell_to_parent(h8, ${res}) AS cell, count(DISTINCT h8) AS n FROM pa GROUP BY 1)
        ${urls.map(([l, u]) => one(l, u)).join(' UNION ALL ')}`;
}

// ── Code to refit the model elsewhere ──────────────────────────────────────

/** Python that sends the same request to the server and reads the predictions. */
export function pythonCode(spec, url) {
    return `# Refit (or fetch the stored result of) this SDM from the hexsdm MCP server,
# then read its per-cell predictions. Requires: pip install requests duckdb
import json
import duckdb
import requests

URL = "${url}"
SPEC = json.loads(r'''${JSON.stringify(spec)}''')


def call(name, args):
    """One stateless MCP tools/call; returns the tool's JSON result."""
    r = requests.post(URL, timeout=300,
                      headers={"Content-Type": "application/json",
                               "Accept": "application/json, text/event-stream"},
                      json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": {"name": name, "arguments": args}})
    r.raise_for_status()
    text = r.text.strip()
    if not text.startswith("{"):  # streamable HTTP may answer as an SSE event
        text = [line[5:] for line in text.splitlines() if line.startswith("data:")][-1]
    return json.loads(json.loads(text)["result"]["content"][0]["text"])


res = call("fit_sdm", SPEC)
while res["status"] == "running":
    res = call("get_sdm_result", {"run_id": res["run_id"], "wait_seconds": 60})
if res["status"] != "done":
    raise RuntimeError(res.get("error", res["status"]))

print("run", res["run_id"], "| final model", res["final_model"],
      "| CV AUC", res["cv_metrics"][res["final_model"]]["auc"],
      "| suitable km2", res["suitable_area_km2"])

con = duckdb.connect()
con.sql("INSTALL httpfs; LOAD httpfs;")
pred = con.sql(f"SELECT * FROM read_parquet('{res['artifacts']['predictions_parquet']}')").df()
print(pred.head())
`;
}

/** R that sends the same request to the server and reads the predictions. */
export function rCode(spec, url) {
    const json = JSON.stringify(spec).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return `# Refit (or fetch the stored result of) this SDM from the hexsdm MCP server,
# then read its per-cell predictions. Requires: install.packages(c("httr2", "jsonlite", "duckdb"))
library(httr2)
library(jsonlite)
library(duckdb)

url <- "${url}"
spec_json <- '${json}'

# One stateless MCP tools/call. Arguments are passed as JSON text so that
# one-element arrays (e.g. "algorithms": ["rf"]) stay arrays.
call_tool <- function(name, args_json) {
  body <- sprintf('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"%s","arguments":%s}}',
                  name, args_json)
  resp <- request(url) |>
    req_headers(Accept = "application/json, text/event-stream") |>
    req_body_raw(body, type = "application/json") |>
    req_timeout(300) |>
    req_perform()
  txt <- trimws(resp_body_string(resp))
  if (!startsWith(txt, "{")) {  # streamable HTTP may answer as an SSE event
    lines <- grep("^data:", strsplit(txt, "\\n")[[1]], value = TRUE)
    txt <- sub("^data: ?", "", tail(lines, 1))
  }
  fromJSON(fromJSON(txt, simplifyVector = FALSE)$result$content[[1]]$text, simplifyVector = FALSE)
}

res <- call_tool("fit_sdm", spec_json)
while (res$status == "running") {
  res <- call_tool("get_sdm_result", sprintf('{"run_id":"%s","wait_seconds":60}', res$run_id))
}
if (res$status != "done") stop(if (is.null(res$error)) res$status else res$error)

cat("run", res$run_id, "| final model", res$final_model,
    "| CV AUC", res$cv_metrics[[res$final_model]]$auc,
    "| suitable km2", res$suitable_area_km2, "\\n")

con <- dbConnect(duckdb())
invisible(dbExecute(con, "INSTALL httpfs; LOAD httpfs;"))
# H3 cell ids are 64-bit integers, which R would round to doubles; read them as text.
h <- paste0("h", res$resolution)
pred <- dbGetQuery(con, sprintf("SELECT * REPLACE (CAST(%s AS VARCHAR) AS %s) FROM read_parquet('%s')",
                                h, h, res$artifacts$predictions_parquet))
print(head(pred))
`;
}
