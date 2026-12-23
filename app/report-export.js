/**
 * report-export.js — The report in the export (SchmidtDSE/glen#572): the
 * chosen subject's sections, and the ranking, as sections of the app's own
 * ahead of the chat's questions (glen-harness's export, `origin: 'app'`).
 *
 * Each section brings its blurb and method, its cards as the page shows them,
 * and each query its cards read, with the subject's rows as output. A peers
 * query ran once for every subject, so its code here is that query filtered
 * to the subject, which gives exactly the rows shown. Nothing re-runs: the
 * rows are the ones the page already has.
 *
 * The figures keep glen's own card styles: the rules whose classes all appear
 * in them, from glen's stylesheet, over a light palette, since the export is
 * a light document whatever the app's theme.
 */

import { escapeHtml } from './chart-format.js';
import { paramDefault, paramValueLabel } from './params.js';

/** Rows in a query's output, as many as the export shows. */
const OUTPUT_ROWS = 20;

/** The ranking's rows in the export. */
const TABLE_ROWS = 25;

/** The card styles' tokens, in the export's light colours. */
export const LIGHT_TOKENS = `.report-app-figure {
  --primary: #2c5282; --control-bg: #2c5282; --card-bg: #fff; --chrome-bg-raised: #fff;
  --text: #212529; --panel-fg: #212529; --text-2: #495057; --panel-fg-muted: #495057;
  --text-3: #868e96; --panel-fg-faint: #868e96; --line: #dee2e6; --chrome-line: #dee2e6;
  --line-strong: #adb5bd; --panel-line: #adb5bd; --grid: #e9ecef;
  color: var(--text);
}
.report-app-figure .report-numbers { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.report-app-figure .report-card { margin: 0 0 12px; }
.report-app-figure table { border-collapse: collapse; font-size: 0.85rem; }
.report-app-figure th, .report-app-figure td { border-bottom: 1px solid var(--line); padding: 0.25rem 0.6rem; text-align: left; }
.report-app-figure td.num, .report-app-figure th.num { text-align: right; }
`;

const cell = v => (v == null ? '' : String(v).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' '));

/**
 * Rows as a markdown table, the shape the export renders a query's output in.
 * @param {Object[]} rows
 * @returns {string}
 */
export function rowsMarkdown(rows) {
    if (!rows?.length) return 'The query returned no rows.';
    const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
    return [
        `| ${cols.map(cell).join(' | ')} |`,
        `|${cols.map(() => '---').join('|')}|`,
        ...rows.map(r => `| ${cols.map(c => cell(r[c])).join(' | ')} |`),
    ].join('\n');
}

/**
 * A peers query filtered to one subject: the rows a subject's cards show.
 * @param {string} sql - the query as it ran
 * @param {string} idField - its id column
 * @param {string} id
 */
export function subjectSql(sql, idField, id) {
    const col = /^[A-Za-z_]\w*$/.test(idField) ? idField : `"${String(idField).replace(/"/g, '""')}"`;
    return `SELECT * FROM (\n${String(sql).replace(/;\s*$/, '')}\n) WHERE ${col} = '${String(id).replace(/'/g, "''")}'`;
}

/** An area's SQL longer than this is named in each query rather than written out. */
const AREA_INLINE = 2000;

/** An area's SQL longer than this is left out of the saved report altogether. */
const AREA_SQL_MAX = 200000;

/** A query step, recorded as the chat records the agent's. */
function queryStep(sql, rows) {
    return {
        name: 'query', source: 'remote', success: true,
        args: { sql_query: sql }, sqlQuery: sql,
        result: rowsMarkdown(rows),
    };
}

/**
 * The report's sections for the export. Empty when the app has a subject and
 * none is chosen. A section whose queries are still running is left out.
 *
 * @param {import('./report.js').Report} report
 * @param {Object} [opts]
 * @param {Object} [opts.table] - the Table tab (peers-table.js)
 * @param {Date} [opts.now]
 * @param {Object} [opts.opening] - { appTitle, url }: open with reportOpening()
 * @returns {Object[]} turns with `origin: 'app'`
 */
export function reportTurns(report, { table = null, now = new Date(), opening = null } = {}) {
    const subject = report.current;
    if (report.spec.subject && !subject) return [];
    const startedAt = now.toISOString();
    const turns = [];
    // the title, filters, byline and citation, when the caller asks for them
    if (opening) {
        const first = reportOpening(report, { ...opening, now });
        if (first) turns.push(first);
    }
    // A drawn or uploaded area's cells run to megabytes of SQL: each query
    // names them {{SHAPE}}, and the area's SQL is given once, when it is short.
    const area = [['{{SHAPE}}', subject?.shape], ['{{SHAPE_GROUPS}}', subject?.shape_groups]]
        .filter(([, text]) => typeof text === 'string' && text.length > AREA_INLINE);
    const named = sql => area.reduce((out, [token, text]) => out.split(text).join(token), String(sql));
    if (area.length) {
        const parts = area.map(([token, text]) => (text.length <= AREA_SQL_MAX
            ? `<p><code>${token}</code> is the area's H3 cells:</p><pre>${escapeHtml(text)}</pre>`
            : `<p><code>${token}</code> is the area's H3 cells, ${Math.round(text.length / 1000).toLocaleString('en-US')} kB of SQL, left out here.</p>`));
        turns.push({ origin: 'app', prompt: `${subject.name}: the area`, startedAt, steps: [], intro: parts.join('') });
    }
    for (const section of report.spec.sections) {
        const cards = report.cardsOf ? report.cardsOf(section) : section.cards;
        if (!cards.length) continue;
        // a section that loads in view and has not been scrolled to is left out, as one still running is
        if (report.waiting?.(section)) continue;
        const steps = [];
        let loading = false;
        const used = [...new Set(cards.map(c => c.query).filter(Boolean))];
        for (const name of used) {
            const q = section.queries[name];
            const entry = report.results.get(`${section.id}/${name}`);
            if (!q || !entry || entry.error) continue;
            if (!entry.rows) { loading = true; continue; }
            // peers rows are the first kind's (report.peerId)
            const pid = report.peerId ? report.peerId() : subject?.id ?? null;
            const rows = q.peers ? entry.rows.filter(r => pid !== null && String(r[q.id]) === pid) : entry.rows;
            steps.push(queryStep(named(q.peers && pid !== null ? subjectSql(entry.sql, q.id, pid) : entry.sql), rows.slice(0, OUTPUT_ROWS)));
        }
        if (loading) continue;
        const intro = [
            section.blurb ? `<p>${escapeHtml(section.blurb)}</p>` : '',
            section.method ? `<details><summary>Method</summary><p>${escapeHtml(section.method)}</p></details>` : '',
        ].join('');
        const label = section.label || (subject ? '' : 'Report');
        turns.push({
            origin: 'app',
            prompt: subject ? (label ? `${subject.name}: ${label}` : subject.name) : label,
            startedAt,
            steps,
            intro,
            figure: sectionFigure(report, section),
        });
    }
    const ranking = table ? tableTurn(table, report, startedAt) : null;
    if (ranking) turns.push(ranking);
    return turns;
}

/**
 * The controls away from their defaults, as [{ id, label, value }], in
 * order: what the report's numbers are filtered by.
 */
export function reportSettings(params) {
    if (!params) return [];
    const out = [];
    for (const p of params.params) {
        if (!params.active(p)) continue;
        const v = params.values[p.id];
        const def = paramDefault(p);
        if (String(v) === String(def)) continue;
        out.push({ id: p.id, label: p.label || p.id, value: paramValueLabel(p, v) });
    }
    return out;
}

/**
 * The report's title, from the config's `report.title`: a template, or a
 * list of { when, text } of which the first that applies is used.
 * Placeholders: {subject}, {kind}, {app}, {date}, and each control's value
 * as {<control id>}.
 */
export function reportTitle(report, { appTitle = '', now = new Date() } = {}) {
    return fillReport(pickText(report, report.spec.report?.title) || '{subject}', reportVars(report, { appTitle, now }));
}

function pickText(report, value) {
    if (!Array.isArray(value)) return value || null;
    const hit = value.find(v => v && (!v.when || report.applies(v)));
    return hit ? hit.text : null;
}

function reportVars(report, { appTitle, now, url = '' }) {
    const subject = report.current;
    const kind = subject?.kind === 'region' ? null : report.kindOf?.(subject?.kind);
    const vars = {
        subject: subject?.name || '',
        kind: kind?.singular || '',
        app: appTitle,
        date: now.toISOString().slice(0, 10),
        url,
    };
    for (const p of report.params?.params || []) vars[p.id] = paramValueLabel(p, report.params.values[p.id]);
    return vars;
}

function fillReport(text, vars) {
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/**
 * The report's opening, before its sections: its title, the controls it is
 * filtered by, and the config's `report.byline` and `report.citation`
 * (with {title} too). Null before a subject is chosen.
 */
export function reportOpening(report, { appTitle = '', url = '', now = new Date() } = {}) {
    if (report.spec.subject && !report.current) return null;
    const block = report.spec.report || {};
    const vars = reportVars(report, { appTitle, now, url });
    const title = reportTitle(report, { appTitle, now });
    vars.title = title;
    const settings = reportSettings(report.params);
    const intro = [
        settings.length ? `<p class="report-settings">${settings.map(s => `${escapeHtml(s.label)}: <b>${escapeHtml(s.value)}</b>`).join(' · ')}</p>` : '',
        block.byline ? `<p class="report-byline">${escapeHtml(fillReport(block.byline, vars))}</p>` : '',
        block.citation ? `<p class="report-citation">Cite as: ${escapeHtml(fillReport(block.citation, vars))}</p>` : '',
    ].join('');
    return { origin: 'app', prompt: title, startedAt: now.toISOString(), steps: [], intro };
}

/** A section's cards as the page shows them, without its heading, blurb and method. */
function sectionFigure(report, section) {
    const group = report.groups?.get(section.id)?.group;
    if (!group) return '';
    const copy = group.cloneNode(true);
    copy.querySelectorAll(':scope > .report-group-title, :scope > .report-blurb, :scope > .report-method').forEach(el => el.remove());
    // the card's own busy state and anything interactive stay on the page
    copy.querySelectorAll('[aria-busy]').forEach(el => el.removeAttribute('aria-busy'));
    copy.querySelectorAll('button, input, select, .report-card-actions, .report-card-status').forEach(el => el.remove());
    // cards that do not apply now
    copy.querySelectorAll('[hidden]').forEach(el => el.remove());
    // the section's colour, which the page sets on the group left behind
    const color = section.color && /^[#\w(),.%\s-]+$/.test(section.color) ? section.color : null;
    return color ? `<div style="--report-c: ${color}">${copy.innerHTML.trim()}</div>` : copy.innerHTML.trim();
}

/** The ranking as a section: the top rows, what they are ranked by, and the weights. */
function tableTurn(table, report, startedAt) {
    const d = table.describe({ limit: TABLE_ROWS });
    if (!d || d.loading || !d.rows?.length) return null;
    const pillars = table.data?.pillars || [];
    const label = id => pillars.find(p => p.id === id)?.label || id;
    const weights = Object.entries(d.weights || {}).map(([id, w]) => `${escapeHtml(label(id))} ${escapeHtml(String(w))}`).join(', ');
    const plural = report.spec.subject?.plural || 'subjects';
    // the scope, when the reader narrowed it
    const scoped = d.scope && d.scope === table.spec?.scope?.label;
    const intro = `<p>The top ${d.rows.length} of ${d.of} ${escapeHtml(plural)}${scoped ? ` (${escapeHtml(d.scope)})` : ''}, ranked by ${escapeHtml(d.ranked_by)}.`
        + ` Section weights: ${weights}. The app scores in the browser from the sections' queries; its link reopens this ranking.</p>`;
    const head = ['Rank', 'Name', d.ranked_by, ...pillars.map(p => p.label)];
    const rows = d.rows.map(r => [r.rank, r.name, r.overall, ...pillars.map(p => r[p.id])]);
    const th = (v, i) => `<th${i === 1 ? '' : ' class="num"'}>${escapeHtml(String(v))}</th>`;
    const td = (v, i) => `<td${i === 1 ? '' : ' class="num"'}>${v == null ? '' : escapeHtml(String(v))}</td>`;
    const figure = `<table><thead><tr>${head.map(th).join('')}</tr></thead><tbody>`
        + rows.map(r => `<tr>${r.map(td).join('')}</tr>`).join('') + '</tbody></table>';
    return {
        origin: 'app',
        prompt: table.spec?.title || `Ranks by ${report.spec.subject?.label || 'row'}`,
        startedAt,
        steps: [],
        intro,
        figure,
    };
}

/** The classes used in some markup. */
export function classesIn(html) {
    const out = new Set();
    for (const m of String(html).matchAll(/\bclass="([^"]*)"/g)) {
        for (const c of m[1].split(/\s+/)) if (c) out.add(c);
    }
    return out;
}

/**
 * The rules of a stylesheet that style some markup: every class in a
 * selector is used in it. @-rules are left out, and so are selectors with no
 * class, which would style the whole export.
 *
 * @param {string} css - the stylesheet's text
 * @param {Set<string>} classes - classesIn(markup)
 * @returns {string}
 */
export function rulesFor(css, classes) {
    const text = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
    const out = [];
    let i = 0;
    while (i < text.length) {
        const open = text.indexOf('{', i);
        if (open < 0) break;
        const prelude = text.slice(i, open).trim();
        // the block's end, past any nested blocks (@media)
        let depth = 1, j = open + 1;
        while (j < text.length && depth) {
            if (text[j] === '{') depth++;
            else if (text[j] === '}') depth--;
            j++;
        }
        const body = text.slice(open + 1, j - 1).trim();
        i = j;
        if (!prelude || prelude.startsWith('@')) continue;
        const keep = prelude.split(',').map(s => s.trim()).filter(sel => {
            const used = [...sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(m => m[1]);
            return used.length && used.every(c => classes.has(c));
        });
        if (keep.length) out.push(`${keep.map(s => `.report-app-figure ${s}`).join(',\n')} { ${body} }`);
    }
    return out.join('\n');
}

/**
 * The export's styles for the report's figures.
 * @param {Object[]} turns - reportTurns()
 * @param {string} css - glen's stylesheet text
 */
export function figureCss(turns, css) {
    const classes = classesIn(turns.map(t => t.figure || '').join('\n'));
    return `${LIGHT_TOKENS}\n${rulesFor(css, classes)}`;
}
