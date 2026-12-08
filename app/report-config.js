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

    let subject = null;
    if (config.subject) {
        const s = config.subject;
        subject = {
            label: s.label || 'Subject',
            plural: s.plural || s.label || 'Subjects',
            pick: [].concat(s.pick || ['list']),
            list: await textOf(s.list, base, fetchText),
            cells: s.cells ? await textOf(s.cells, base, fetchText) : null,
            boundary: s.boundary || null,
            default: s.default ?? null,
            hint: s.hint || null,
        };
        if (!subject.list) throw new Error('subject needs a list query (id, name and a bounding box).');
    }

    const sections = [];
    for (const entry of config.sections || []) {
        let spec = entry, at = base;
        if (typeof entry === 'string') {
            at = new URL(entry, base).href;
            spec = JSON.parse(await fetchText(at));
        }
        sections.push(await loadSection(spec, at, fetchText));
    }
    return { tokens, subject, sections };
}

async function loadSection(spec, base, fetchText) {
    if (!spec?.id) throw new Error('Every section needs an id.');
    const queries = {};
    for (const [name, q] of Object.entries(spec.queries || {})) {
        const sql = await textOf(typeof q === 'string' || isFileRef(q) ? q : (q.file ? { file: q.file } : q.sql), base, fetchText);
        if (!sql) throw new Error(`Query "${name}" in section "${spec.id}" has no SQL.`);
        queries[name] = { name, sql, peers: Boolean(q?.peers), id: q?.id || 'id' };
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
 * The tokens a chosen subject gives: `ID`, `NAME`, `CELLS` (the subject's
 * cells query, when the app has one) and every other column of its list row
 * by its upper-cased name. Nothing when no subject is chosen.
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
    if (cells) out.CELLS = cells;
    return out;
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
