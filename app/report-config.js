/**
 * report-config.js — Reading an app's report from its config: the `tokens`
 * map, the `subject` and the `sections` of cards (SchmidtDSE/glen#572,
 * docs/design/v5-blocks.md). Pure functions, so they run under Node for tests.
 *
 * Anywhere the config takes SQL or text it also takes `{ "file": "…" }`, a
 * path relative to the file that names it: the config itself, or a section
 * kept in its own file (`"sections": ["sections/protection.json"]`), whose
 * own files are relative to it.
 */

import { tokensIn } from './params.js';

const TOKEN = /\{\{(\w+)\}\}/g;

/** Whether a config value names a file rather than giving its text. */
export const isFileRef = v => Boolean(v && typeof v === 'object' && typeof v.file === 'string');

/**
 * The text of a value that is either text or `{ file }`.
 * @param {string|{file: string}} value
 * @param {string} base - the URL the file path is relative to
 * @param {(url: string) => Promise<string>} fetchText
 */
export async function textOf(value, base, fetchText) {
    if (isFileRef(value)) return fetchText(new URL(value.file, base).href);
    return value == null ? value : String(value);
}

/**
 * The app's report, with every file read: `{ tokens, subject, sections }`.
 * `subject` is null when the app has none; `sections` is empty when it has no
 * cards. A section given as a path is read as JSON, and its query files are
 * relative to it.
 *
 * @param {Object} config - the app's config
 * @param {Object} opts
 * @param {string} opts.base - the config's URL
 * @param {(url: string) => Promise<string>} opts.fetchText
 */
export async function loadReport(config, { base, fetchText }) {
    const tokens = {};
    for (const [k, v] of Object.entries(config.tokens || {})) {
        if (!/^\w+$/.test(k)) throw new Error(`Token name "${k}" must be letters, digits and _.`);
        tokens[k] = await textOf(v, base, fetchText);
    }

    const subject = config.subject ? await loadSubject(config.subject, base, fetchText) : null;

    const sections = [];
    for (const entry of config.sections || []) {
        let spec = entry, at = base;
        if (typeof entry === 'string') {
            at = new URL(entry, base).href;
            spec = JSON.parse(await fetchText(at));
        }
        sections.push(await loadSection(spec, at, fetchText));
    }
    const references = await loadReferences(config.references, subject, base, fetchText);
    const report = config.report && typeof config.report === 'object' ? { ...config.report } : null;
    const ids = sections.map(s => s.id);
    for (const sec of sections) {
        checkWhen(sec.when, subject, `Section "${sec.id}"`, ids);
        sec.cards.forEach((c, i) => {
            checkWhen(c.when, subject, `Card ${i + 1} in section "${sec.id}"`, ids);
            for (const [j, ser] of (Array.isArray(c.series) ? c.series : []).entries()) checkWhen(ser?.when, subject, `Series ${j + 1} of card ${i + 1} in section "${sec.id}"`, ids);
        });
    }
    for (const r of references) checkWhen(r.when, subject, `Reference "${r.id}"`, ids);
    return { tokens, subject, sections, references, report };
}

/**
 * Check a `when`'s `tab`, `section` and `not` (SchmidtDSE/glen#648,
 * SchmidtDSE/glen#651): a tab must be one of the subject's tabs, a section
 * one of the report's (when they are given), and `not` a `when` of its own.
 */
export function checkWhen(when, subject, who, sectionIds = null) {
    if (!when || typeof when !== 'object') return;
    if (when.section !== undefined && sectionIds) {
        for (const id of [].concat(when.section).map(String)) {
            if (!sectionIds.includes(id)) throw new Error(`${who} names the section "${id}" in its "when", which is not one of the report's sections (${sectionIds.map(x => `"${x}"`).join(', ')}).`);
        }
    }
    if (when.tab !== undefined) {
        const tabs = subject?.tabs;
        if (!tabs) throw new Error(`${who} names the tab ${JSON.stringify(when.tab)} in its "when", but the subject has no tabs.`);
        for (const t of [].concat(when.tab).map(String)) {
            if (!tabs.some(x => x.id === t)) throw new Error(`${who} names the tab "${t}" in its "when", which is not one of the subject's tabs (${tabs.map(x => `"${x.id}"`).join(', ')}).`);
        }
    }
    if (when.not !== undefined) {
        if (!when.not || typeof when.not !== 'object' || Array.isArray(when.not)) throw new Error(`${who} has a "not" in its "when" that is not an object of what to leave out.`);
        checkWhen(when.not, subject, who, sectionIds);
    }
}

/**
 * What the subject's numbers are shown beside (docs/design/v5-subjects.md).
 * A subject reference (`"subject": "region"`) runs the sections' queries
 * over the region; a values reference reads published numbers from a JSON
 * file (`"values": "data/report.json"` or `{ "file": … }`), which cards pick
 * by a path.
 */
async function loadReferences(list, subject, base, fetchText) {
    const out = [];
    for (const r of [].concat(list || [])) {
        if (!r || !/^\w+$/.test(String(r.id ?? ''))) throw new Error('Every reference needs an id of letters, digits and _.');
        if (out.some(x => x.id === r.id)) throw new Error(`Two references have the id "${r.id}".`);
        const ref = {
            id: String(r.id),
            label: r.label || String(r.id),
            chart_label: r.chart_label || null,
            title: r.title || null,
            citation: r.citation || null,
            url: r.url || null,
            when: r.when || null,
        };
        if (r.subject != null) {
            if (r.subject !== REGION) throw new Error(`Reference "${r.id}" names subject "${r.subject}"; a subject reference is the region ("region").`);
            if (!subject?.region) throw new Error(`Reference "${r.id}" is the region, and the subject has no region.`);
            out.push({ ...ref, kind: 'subject', subject: REGION });
        } else if (r.values != null) {
            const file = typeof r.values === 'string' ? r.values : r.values.file;
            if (typeof file !== 'string') throw new Error(`Reference "${r.id}" needs "values" as a file.`);
            const values = JSON.parse(await fetchText(new URL(file, base).href));
            out.push({ ...ref, kind: 'values', values, url: ref.url || values.url || null, citation: ref.citation || values.source || null });
        } else {
            throw new Error(`Reference "${r.id}" needs "subject" or "values".`);
        }
    }
    return out;
}

/**
 * A value at a path in a values reference: "land.frac_gap12", with {field}
 * filled from the subject's row ("features.{feature}.pct"). Undefined where
 * the path leads nowhere.
 */
export function valueAt(values, path, row = {}) {
    let missing = false;
    const filled = String(path).replace(/\{(\w+)\}/g, (m, k) => {
        if (row?.[k] == null) { missing = true; return m; }
        return String(row[k]);
    });
    if (missing) return undefined;
    let v = values;
    for (const part of filled.split('.')) {
        if (v == null || typeof v !== 'object' || !Object.prototype.hasOwnProperty.call(v, part)) return undefined;
        v = v[part];
    }
    return v;
}

/**
 * Whether a kind is an area the reader draws or uploads (`"pick": ["draw",
 * "upload"]`) rather than one chosen from a list (SchmidtDSE/glen#585). Such a
 * kind needs no list; its subject's `{{SHAPE}}` token is the area's cells
 * (h0, h8, h10), and its `cells` query defaults to just that.
 */
export function isShapePick(pick) {
    return [].concat(pick || []).some(p => p === 'draw' || p === 'upload');
}

/** The kind id the region has, in links, tokens and `when`. */
export const REGION = 'region';

/**
 * A subject's kinds and its region (SchmidtDSE/glen#572,
 * docs/design/v5-subjects.md). A subject written as one kind (a `list` and no
 * `kinds`) is a subject with that one kind and no region. The subject's own
 * label, plural, list, cells and boundary are its first kind's, for what reads
 * one list (the Table tab, the peers queries).
 */
async function loadSubject(s, base, fetchText) {
    const one = !Array.isArray(s.kinds);
    const entries = one ? [{ ...s, id: s.id || 'subject', singular: s.label, label: s.plural || s.label }] : s.kinds;
    const kinds = [];
    for (const [i, k] of entries.entries()) {
        const id = String(k?.id || '');
        if (!/^[\w-]+$/.test(id) || id === REGION) throw new Error(`Subject kind ${i + 1} needs an id of letters, digits, - and _, other than "${REGION}".`);
        if (kinds.some(x => x.id === id)) throw new Error(`Two subject kinds have the id "${id}".`);
        const singular = k.singular || k.label || 'Subject';
        // a View layer's features as subjects, chosen by a click (SchmidtDSE/glen#648)
        const layer = k.layer != null && String(k.layer).trim() ? String(k.layer).trim() : null;
        const pick = [].concat(k.pick || s.pick || (k.search ? ['search'] : layer ? ['map'] : ['list']));
        const shape = isShapePick(pick);
        const fromAsset = Boolean(k.cells && typeof k.cells === 'object' && k.cells.asset);
        const kind = {
            id,
            label: k.label || singular,
            singular,
            plural: k.plural || k.label || singular,
            pick,
            shape,
            list: k.list ? await textOf(k.list, base, fetchText) : null,
            // too many to list (98,000 species): found by a query as the reader types
            search: k.search ? await textOf(k.search, base, fetchText) : null,
            lookup: k.lookup ? await textOf(k.lookup, base, fetchText) : null,
            // a drawn or uploaded area's cells are its own unless the kind says how to use them
            cells: fromAsset ? null : k.cells ? await textOf(k.cells, base, fetchText) : (shape ? '{{SHAPE}}' : null),
            boundary: k.boundary || null,
            hint: k.hint || null,
            // the resolution of the subject's cells, as {{RES}}
            res: resolutionOf(k.res, `Subject kind "${id}"`),
            layer,
            id_prop: k.id_prop != null ? String(k.id_prop) : null,
            area_prop: k.area_prop != null ? String(k.area_prop) : null,
            // the subject's name from the clicked feature's properties: "Basin {HYBAS_ID}"
            name: typeof k.name === 'string' && k.name.trim() ? k.name : null,
            // cells from the layer's collection's hex asset, filtered by the feature's id
            cells_asset: fromAsset ? { asset: String(k.cells.asset), column: String(k.cells.column || k.id_prop || '') } : null,
        };
        if (layer && !pick.includes('map')) pick.push('map');
        if (fromAsset && !layer) throw new Error(`Subject kind "${id}" takes its cells from an asset, which needs a layer.`);
        if (fromAsset && !s.layer_cells) throw new Error(`Subject kind "${id}" takes its cells from an asset: give subject.layer_cells, the query that reads them.`);
        if (!kind.list && !kind.search && !shape && !layer) throw new Error(one ? 'subject needs a list query (id, name and a bounding box).' : `Subject kind "${id}" needs a list query (id, name and a bounding box).`);
        if (kind.search && !kind.lookup) throw new Error(`Subject kind "${id}" has a search query but no lookup query to find one by {{ID}} (for links and the agent).`);
        if (kind.search && !pick.includes('search')) pick.push('search');
        kinds.push(kind);
    }
    if (!kinds.length) throw new Error('subject needs a list query, or kinds.');
    let region = null;
    if (s.region) {
        const r = s.region;
        if (!r.cells) throw new Error('The subject\'s region needs a cells query.');
        region = {
            id: String(r.id || REGION),
            name: String(r.label || r.name || 'All'),
            kind_label: r.kind_label || null,
            cells: await textOf(r.cells, base, fetchText),
            // a click on the map with the region on show chooses in this kind (SchmidtDSE/glen#647)
            map_kind: r.pick?.map != null ? String(r.pick.map) : null,
            res: resolutionOf(r.res, 'The region'),
        };
        const mk = region.map_kind && kinds.find(k => k.id === region.map_kind);
        if (region.map_kind && !mk) throw new Error(`The region's map pick names the kind "${region.map_kind}", which the subject does not have.`);
        if (mk && !mk.boundary && !mk.layer) throw new Error(`The region's map pick names the kind "${mk.id}", which has no boundary to click.`);
    }
    const first = kinds[0];
    return {
        tabs: subjectTabs(s.tabs, kinds, region),
        label: one ? first.singular : (s.label || 'Area'),
        plural: one ? first.plural : (s.plural || s.label || 'Areas'),
        kinds,
        region,
        pick: first.pick,
        list: first.list,
        cells: first.cells,
        boundary: first.boundary,
        default: s.default ?? null,
        hint: s.hint || null,
        // the cells query of every kind whose cells come from a hex asset (SchmidtDSE/glen#648)
        layer_cells: s.layer_cells ? await textOf(s.layer_cells, base, fetchText) : null,
    };
}

/** An H3 resolution, 0 to 15, from config; null when not given. */
function resolutionOf(v, who) {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 15) throw new Error(`${who} gives res ${JSON.stringify(v)}; an H3 resolution is a whole number from 0 to 15.`);
    return n;
}

/** Ids a subject tab cannot take: the sidebar's own tabs (sidebar-tabs.js). */
const RESERVED_TABS = new Set(['layers', 'report', 'table', 'chat']);

/**
 * A subject's tabs (SchmidtDSE/glen#627, docs/design/v5-subject-tabs.md):
 * its kinds grouped into sidebar tabs that take Explore's place, or null.
 * Every kind is in exactly one tab, and the region, when there is one, in
 * the tab marked `region: true`.
 * @returns {{id: string, label: string, kinds: string[], region: boolean}[]|null}
 */
function subjectTabs(tabs, kinds, region) {
    if (tabs == null) return null;
    if (!Array.isArray(tabs) || tabs.length < 2) throw new Error('subject.tabs needs a list of two or more tabs.');
    const out = [];
    const owner = new Map();   // kind id → tab id
    for (const [i, t] of tabs.entries()) {
        const id = String(t?.id || '');
        if (!/^[\w-]+$/.test(id)) throw new Error(`Subject tab ${i + 1} needs an id of letters, digits, - and _.`);
        if (RESERVED_TABS.has(id)) throw new Error(`Subject tab "${id}" takes the id of one of the sidebar's own tabs; choose another.`);
        if (out.some(x => x.id === id)) throw new Error(`Two subject tabs have the id "${id}".`);
        const ids = [].concat(t.kinds || []).map(String);
        for (const k of ids) {
            if (!kinds.some(x => x.id === k)) throw new Error(`Subject tab "${id}" names the kind "${k}", which the subject does not have.`);
            if (owner.has(k)) throw new Error(`The kind "${k}" is in two subject tabs, "${owner.get(k)}" and "${id}".`);
            owner.set(k, id);
        }
        const hasRegion = t.region === true || t.region === 'true';
        if (!ids.length && !hasRegion) throw new Error(`Subject tab "${id}" has no kinds.`);
        out.push({ id, label: String(t.label || id), kinds: ids, region: hasRegion });
    }
    const lost = kinds.filter(k => !owner.has(k.id)).map(k => k.id);
    if (lost.length) throw new Error(`The kinds ${lost.map(k => `"${k}"`).join(', ')} are in no subject tab.`);
    const regionTabs = out.filter(t => t.region);
    if (regionTabs.length > 1) throw new Error('Only one subject tab may hold the region.');
    if (region && !regionTabs.length) throw new Error('The subject has a region: mark the tab that holds it with "region": true.');
    if (!region && regionTabs.length) throw new Error(`Subject tab "${regionTabs[0].id}" holds the region, but the subject has none.`);
    if (region?.map_kind && !regionTabs[0].kinds.includes(region.map_kind)) throw new Error(`The region's map pick names the kind "${region.map_kind}", which is not in the region's tab "${regionTabs[0].id}".`);
    return out;
}

/**
 * A subject's row for its region: what the report shows when no area is
 * chosen.
 */
export function regionRow(region) {
    return region ? { id: region.id, name: region.name, kind: REGION } : null;
}

/**
 * A link's or a tool's subject, as `kind:id`, `region`, or a bare id or name.
 * @returns {{kind: string|null, text: string}}
 */
export function parseSubjectRef(value, kinds = []) {
    const v = String(value ?? '').trim();
    if (v === REGION) return { kind: REGION, text: '' };
    const i = v.indexOf(':');
    if (i > 0 && kinds.some(k => k.id === v.slice(0, i))) return { kind: v.slice(0, i), text: v.slice(i + 1) };
    return { kind: null, text: v };
}

async function loadSection(spec, base, fetchText) {
    if (!spec?.id) throw new Error('Every section needs an id.');
    const queries = {};
    for (const [name, q] of Object.entries(spec.queries || {})) {
        const sql = await textOf(typeof q === 'string' || isFileRef(q) ? q : (q.file ? { file: q.file } : q.sql), base, fetchText);
        if (!sql) throw new Error(`Query "${name}" in section "${spec.id}" has no SQL.`);
        queries[name] = {
            name, sql, peers: Boolean(q?.peers), id: q?.id || 'id',
            // a subject that is not one of the peers (a drawn or uploaded area)
            // takes its rows from this query and is ranked among the peers (SchmidtDSE/glen#599)
            subject_rows: typeof q?.subject_rows === 'string' ? q.subject_rows : null,
            // variables such an outsider is not ranked on, as totals that grow with its size
            not_comparable: Array.isArray(q?.not_comparable) ? q.not_comparable.map(String) : [],
        };
    }
    for (const q of Object.values(queries)) {
        if (!q.subject_rows) continue;
        if (!q.peers) throw new Error(`Query "${q.name}" in section "${spec.id}" has subject_rows but is not a peers query.`);
        if (!queries[q.subject_rows]) throw new Error(`Query "${q.name}" in section "${spec.id}" takes an outside subject's rows from "${q.subject_rows}", which the section does not define.`);
    }
    const cards = (spec.cards || []).map((c, i) => {
        if (!c?.type) throw new Error(`Card ${i + 1} in section "${spec.id}" has no type.`);
        if (c.query && !queries[c.query]) throw new Error(`Card ${i + 1} in section "${spec.id}" reads query "${c.query}", which the section does not define.`);
        return { ...c };
    });
    return {
        id: String(spec.id),
        label: spec.label ?? null,
        color: spec.color || null,
        blurb: spec.blurb || null,
        method: spec.method || null,
        when: spec.when || null,
        // with report.section_menu, false keeps the section out of the menu and always shown
        in_menu: spec.in_menu !== false,
        // true: its queries wait until it comes into view; report.lazy sets it for every section
        lazy: typeof spec.lazy === 'boolean' ? spec.lazy : null,
        queries,
        cards,
    };
}

/**
 * Expand tokens inside token values: `{{CELLS}}` may use `{{ID}}`, and
 * `{{UNITS}}` the controls' tokens. Tokens a value names that are not bound
 * are left as written, so the SQL that uses them fails with expand()'s
 * message. A token that uses itself, directly or not, throws.
 *
 * @param {Object<string, string>} tokens
 * @returns {Object<string, string>}
 */
export function resolveTokens(tokens) {
    const out = {};
    const visiting = new Set();
    const get = (k) => {
        if (k in out) return out[k];
        if (visiting.has(k)) throw new Error(`Token {{${k}}} uses itself.`);
        visiting.add(k);
        out[k] = String(tokens[k]).replace(TOKEN, (m, n) => (Object.prototype.hasOwnProperty.call(tokens, n) ? get(n) : m));
        visiting.delete(k);
        return out[k];
    };
    for (const k of Object.keys(tokens)) get(k);
    return out;
}

/**
 * Every token a template uses, through the token values it names: a query
 * that uses `{{CELLS}}` uses `{{ID}}` too.
 *
 * @param {string} template
 * @param {Object<string, string>} tokens - unexpanded token values
 * @returns {Set<string>}
 */
export function tokensUsed(template, tokens) {
    const seen = new Set();
    const walk = (text) => {
        for (const k of tokensIn(text)) {
            if (seen.has(k)) continue;
            seen.add(k);
            if (Object.prototype.hasOwnProperty.call(tokens, k)) walk(tokens[k]);
        }
    };
    walk(template);
    return seen;
}

/**
 * The tokens a chosen subject gives: `ID`, `NAME`, `KIND` (its kind's id, or
 * `region`), `CELLS` (its kind's cells query, or the region's) and every other
 * column of its list row by its upper-cased name. Nothing when no subject is
 * chosen.
 *
 * @param {Object|null} row - the subject's list row
 * @param {string|null} cells - the cells query
 */
export function subjectTokens(row, cells) {
    if (!row) return {};
    const out = {};
    for (const [k, v] of Object.entries(row)) {
        if (/^\w+$/.test(k) && v != null) out[k.toUpperCase()] = String(v);
    }
    out.ID = String(row.id);
    out.NAME = String(row.name ?? row.id);
    if (row.kind != null) out.KIND = String(row.kind);
    if (cells) out.CELLS = cells;
    return out;
}

/**
 * What a reader typed, as `{{QUERY}}` in a kind's search query: letters,
 * digits, spaces and . ' - only, at most 80 characters, with quotes doubled
 * for use inside an SQL string ('%{{QUERY}}%').
 */
export function searchText(text) {
    return String(text ?? '').replace(/[^\p{L}\p{N} .'-]/gu, ' ').trim().replace(/\s+/g, ' ').slice(0, 80).replace(/'/g, "''");
}

/**
 * A layer kind's subject from its feature's id and, after a click, the
 * feature's properties (SchmidtDSE/glen#648). Its name fills the kind's
 * `name` template ("Basin {HYBAS_ID}"); with a property the feature lacks,
 * or no feature (a link, the agent), the name is the kind's singular and the id.
 */
export function layerRow(kind, id, properties = null) {
    const sid = String(id);
    const fallback = `${kind.singular} ${sid}`;
    let name = fallback;
    if (kind.name) {
        let missing = false;
        // any property name between the braces, spaces too ("{Site name}")
        const filled = kind.name.replace(/\{([^{}]+)\}/g, (_, p) => {
            const v = p === 'id' ? sid : properties?.[p];
            if (v == null || v === '') { missing = true; return ''; }
            return String(v);
        });
        if (!missing && filled.trim()) name = filled.trim();
    }
    return { id: sid, name, kind: kind.id };
}

/**
 * `{{ID_FILTER}}` for a layer kind: its id column equal to the subject's id,
 * typed from the asset's table:columns so Parquet statistics still prune the
 * scan, and safe for an id from a link (SchmidtDSE/glen#648).
 * @param {string} id
 * @param {{column: string, type?: string|null}} col
 */
export function idFilter(id, { column, type = null }) {
    const name = `"${String(column).replace(/"/g, '""')}"`;
    const lit = `'${String(id).replace(/'/g, "''")}'`;
    const t = String(type || '').toLowerCase();
    if (/^(u?int|integer|bigint|smallint|tinyint|hugeint|long|short|byte)/.test(t)) return `${name} = TRY_CAST(${lit} AS BIGINT)`;
    if (/^(float|double|real|decimal|number|numeric)/.test(t)) return `${name} = TRY_CAST(${lit} AS DOUBLE)`;
    return `${name} = ${lit}`;
}

const STRING_TYPES = /^(string|varchar|text|utf8|large_string)$/i;
const ident = (c) => `"${String(c).replace(/"/g, '""')}"`;

/**
 * A layer kind's lookup and search queries, from its collection's table of
 * features (SchmidtDSE/glen#678): the id column cast to text as `id`, the
 * columns the kind's `name` template uses, and for a search every text
 * column matched, case ignored, with `_exact` true where one equals what was
 * typed. Null when the table has no text column and nothing to name from.
 *
 * @param {{name?: string, id_prop: string}} kind
 * @param {{path: string, columns: {name: string, type?: string}[]}} table
 * @returns {{lookup: string, search: string|null}|null}
 */
export function layerFindQueries(kind, table) {
    const cols = (table?.columns || []).filter(c => c?.name && c.type !== 'geometry');
    const names = new Set(cols.map(c => c.name));
    if (!table?.path || !names.has(kind.id_prop)) return null;
    const used = [...String(kind.name || '').matchAll(/\{([^{}]+)\}/g)].map(m => m[1]).filter(c => c !== kind.id_prop && names.has(c));
    const text = cols.filter(c => STRING_TYPES.test(String(c.type || '')) && c.name !== kind.id_prop).map(c => c.name).slice(0, 16);
    const from = `FROM read_parquet('${table.path.replace(/'/g, "''")}')`;
    // a float id that is whole reads as the tiles give it: 3, not 3.0
    const idType = String(cols.find(c => c.name === kind.id_prop)?.type || '');
    const id = /float|double|real|decimal/i.test(idType)
        ? `CASE WHEN ${ident(kind.id_prop)} = round(${ident(kind.id_prop)}) THEN CAST(CAST(${ident(kind.id_prop)} AS BIGINT) AS VARCHAR) ELSE CAST(${ident(kind.id_prop)} AS VARCHAR) END`
        : `CAST(${ident(kind.id_prop)} AS VARCHAR)`;
    const select = [`${id} AS id`, ...[...new Set(used)].map(ident)].join(', ');
    const lookup = `SELECT ${select} ${from} WHERE ${id} = '{{ID}}' LIMIT 1`;
    if (!text.length) return { lookup, search: null };
    const like = text.map(c => `lower(${ident(c)}) LIKE '%' || lower('{{QUERY}}') || '%'`).join(' OR ');
    const exact = text.map(c => `lower(${ident(c)}) = lower('{{QUERY}}')`).join(' OR ');
    const search = `SELECT ${select}, (${exact}) AS _exact ${from} WHERE ${like} ORDER BY _exact DESC LIMIT 12`;
    return { lookup, search };
}

/** A subject's id as `{{ID}}` in a kind's lookup query, quotes doubled. */
export function lookupId(id) {
    return String(id ?? '').trim().slice(0, 120).replace(/'/g, "''");
}

/**
 * Find a subject in its list by id, then by name (case ignored), then by a
 * part of its name when only one name has it.
 *
 * @param {Object[]} rows - the list rows, each with `id` and `name`
 * @param {string} text
 * @returns {{row: Object|null, matches: Object[]}} the row, or the candidates
 *   when the text names several (up to 8) or none
 */
export function findSubject(rows, text) {
    const t = String(text ?? '').trim();
    if (!t) return { row: null, matches: [] };
    const byId = rows.find(r => String(r.id) === t);
    if (byId) return { row: byId, matches: [byId] };
    const low = t.toLowerCase();
    const exact = rows.filter(r => String(r.name ?? '').toLowerCase() === low);
    if (exact.length === 1) return { row: exact[0], matches: exact };
    const part = exact.length ? exact : rows.filter(r => String(r.name ?? '').toLowerCase().includes(low));
    return { row: part.length === 1 ? part[0] : null, matches: part.slice(0, 8) };
}

/**
 * The bounds to show a subject at, from its list row's box, as
 * [[west, south], [east, north]]. A box across the antimeridian (east less
 * than west) runs east past 180°. Null without a box.
 */
export function subjectBounds(row) {
    const n = k => (row?.[k] == null || row[k] === '' ? NaN : Number(row[k]));
    const [w, s, e, nn] = [n('xmin'), n('ymin'), n('xmax'), n('ymax')];
    if (![w, s, e, nn].every(Number.isFinite)) return null;
    return [[w, s], [e < w ? e + 360 : e, nn]];
}
