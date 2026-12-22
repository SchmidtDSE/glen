/**
 * report-cards.js — The cards of an app's report (SchmidtDSE/glen#572): each
 * shows one query's rows for the chosen subject.
 *
 *   number  one field of one row, with a label, format and note
 *           { query, field, label, format?, row?: { column: value },
 *             area_template?: "of {}" (the subject's name under the label),
 *             detail_field?, detail_format?, detail_template?: "{} in GAP 1–2" }
 *   bar     a horizontal bar chart (svg-bar-chart.js)
 *           { query, category, series: [{ field, label?, color? }], group?, format?, domain_max?, sort?, limit? }
 *           `group` names a column of long rows: a series per value, of the one series field
 *   strip   where the subject sits among all subjects, one row per variable;
 *           its query must be a peers query, one row per subject and variable
 *           { query, key, label?, value, format?|format_field?, rank?, scale?|scale_field? }
 *           The percentile is the row's `rank` field (0–100) when given, else
 *           the mid-rank among all subjects, flipped where the row's `dir` is −1.
 *   table   the rows, sortable by a column heading
 *           { query, columns: [{ field, label?, format? }] }
 *   text    HTML from the app's config, with {field} filled from the first row
 *           { html, query? }
 *
 * The strip is ported from glen-charts' charts/percentile-strip.js; the two
 * now change separately.
 *
 * References (`data.references`, from report.js) are drawn each card's way:
 * a number card adds a line per reference ("California: 26.1%"), a bar card
 * whose category is "__label" a row per reference beside the subject's, and
 * a strip card a marker on each row.
 */

import { fmt, escapeHtml, isMissing, ordinal } from './chart-format.js';
import { renderBarChart, wideRows } from './svg-bar-chart.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The card types this module draws, each `draw(body, card, data)`; the figure
 * registry (figures.js) holds them beside the Plot types and an app's own.
 * `data` is { rows, all?, idField?, subjectName?, plural?, references? }:
 * the query's rows for the subject, a peers query's rows for every subject
 * and its id column, what the subjects are called (for the strip), and the
 * references ([{ label, chart_label, title, rows | value }]).
 */
export const CARD_DRAWERS = {
    number: (body, card, data) => drawNumber(body, card, data),
    bar: (body, card, data, opts) => drawBar(body, card, data, opts),
    strip: (body, card, data) => drawStrip(body, card, data),
    table: (body, card, data) => drawTable(body, card, data),
    text: (body, card, data) => drawText(body, card, data),
};

/** A card's one-line message in place of a figure. */
export function noteCard(body, text) {
    const p = body.ownerDocument.createElement('p');
    p.className = 'report-card-empty';
    p.textContent = text;
    body.appendChild(p);
}

/** The first row matching every column of `want`, or the first row. */
export function pickRow(rows, want) {
    if (!want) return rows[0] || null;
    return rows.find(r => Object.entries(want).every(([k, v]) => String(r[k]) === String(v))) || null;
}

/** A reference's value for one field: its own value, or its matching row's. */
export function refValue(ref, card, field = card.field) {
    if (ref.value !== undefined) return ref.value;
    const row = pickRow(ref.rows || [], card.row);
    return row ? row[field] : null;
}

function drawNumber(body, card, { rows, references = [], subjectName = '' }) {
    const doc = body.ownerDocument;
    const row = pickRow(rows, card.row);
    // label first, as glen-charts' headline tiles read: what it is, then how much
    if (card.label) {
        const label = doc.createElement('div');
        label.className = 'report-number-label';
        label.textContent = card.label;
        body.appendChild(label);
    }
    const value = doc.createElement('div');
    value.className = 'report-number-value';
    value.textContent = fmt(row ? row[card.field] : null, card.format || 'num');
    body.appendChild(value);
    if (card.area_template && subjectName) {
        const area = doc.createElement('div');
        area.className = 'report-number-area';
        area.textContent = card.area_template.replace('{}', () => subjectName);
        body.appendChild(area);
    }
    if (card.detail_field && row && !isMissing(row[card.detail_field])) {
        const detail = doc.createElement('div');
        detail.className = 'report-number-detail';
        const text = fmt(row[card.detail_field], card.detail_format || 'num');
        detail.textContent = (card.detail_template || '{}').replace('{}', () => text);
        body.appendChild(detail);
    }
    for (const ref of references) {
        const v = refValue(ref, card);
        if (isMissing(v)) continue;
        const line = doc.createElement('div');
        line.className = 'report-number-ref';
        line.textContent = `${ref.label}: ${fmt(v, card.format || 'num')}`;
        if (ref.title) line.title = ref.title;
        body.appendChild(line);
    }
}

function drawBar(body, card, { rows, references = [], subjectName = '' }, { width } = {}) {
    // "__label": one row for the subject and one per reference, each named
    if (card.category === '__label') {
        rows = [
            ...rows.slice(0, 1).map(r => ({ ...r, __label: subjectName || 'This one' })),
            ...references.filter(ref => ref.rows?.length).map(ref => ({ ...pickRow(ref.rows, card.row), __label: ref.chart_label || ref.label })),
        ];
    }
    let series = (card.series || []).map(s => ({ field: s.field, label: s.label || s.field, ...(s.color && { color: s.color }) }));
    // `group`: long rows, a series per value of that column (SchmidtDSE/glen#669)
    if (card.group && series[0]) ({ rows, series } = wideRows(rows, card.category, card.group, series[0].field));
    renderBarChart(body, {
        category: card.category,
        series,
        format: card.format || 'num',
        label_lines: card.label_lines || 2,
        title: card.title || '',
        ...(card.domain_max != null && { domain_max: Number(card.domain_max) }),
        ...(card.stacked && { stacked: true }),
        ...(card.show_total === false && { show_total: false }),
        ...(card.label_width && { label_width: card.label_width }),
        ...(card.sort && { sort: card.sort }),
        ...(card.limit && { limit: card.limit }),
    }, rows, { width: width || body.clientWidth || undefined });
}

function drawText(body, card, { rows }) {
    const row = rows?.[0] || {};
    const div = body.ownerDocument.createElement('div');
    div.className = 'report-text';
    // The HTML is the app's own config, as the header's is; values from the
    // query are escaped.
    div.innerHTML = String(card.html || '').replace(/\{(\w+)\}/g, (m, k) => (k in row ? escapeHtml(fmt(row[k], 'text')) : m));
    body.appendChild(div);
}

function drawTable(body, card, { rows }) {
    const doc = body.ownerDocument;
    const columns = card.columns?.length
        ? card.columns
        : Object.keys(rows[0] || {}).map(field => ({ field }));
    const table = doc.createElement('table');
    table.className = 'report-table';
    const head = table.createTHead().insertRow();
    const tbody = table.createTBody();
    let sortBy = null, desc = false;
    const fill = () => {
        const list = [...rows];
        if (sortBy) {
            // missing values stay last whichever way the column is sorted
            list.sort((a, b) => {
                const ma = isMissing(a[sortBy]), mb = isMissing(b[sortBy]);
                if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
                return compare(a[sortBy], b[sortBy]) * (desc ? -1 : 1);
            });
        }
        tbody.replaceChildren(...list.map(r => {
            const tr = doc.createElement('tr');
            for (const c of columns) {
                const td = tr.insertCell();
                td.textContent = fmt(r[c.field], c.format || (typeof r[c.field] === 'number' ? 'num' : 'text'));
            }
            return tr;
        }));
    };
    for (const c of columns) {
        const th = doc.createElement('th');
        th.scope = 'col';
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = c.label || c.field;
        b.addEventListener('click', () => {
            desc = sortBy === c.field ? !desc : false;
            sortBy = c.field;
            for (const other of head.querySelectorAll('th')) other.removeAttribute('aria-sort');
            th.setAttribute('aria-sort', desc ? 'descending' : 'ascending');
            fill();
        });
        th.appendChild(b);
        head.appendChild(th);
    }
    fill();
    const wrap = doc.createElement('div');
    wrap.className = 'report-table-wrap';
    wrap.appendChild(table);
    body.appendChild(wrap);
}

/** Missing values last, numbers by value, text in the reader's order. */
export function compare(a, b) {
    const ma = isMissing(a), mb = isMissing(b);
    if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
    const na = Number(a), nb = Number(b);
    if (typeof a !== 'string' && typeof b !== 'string') return na - nb;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
}

// ── Strip ────────────────────────────────────────────────────────────────

/**
 * The strip's rank for one row (0–100, rounded): the row's `rank` field when
 * the card names one, else the mid-rank of `v` among `vals` (share below
 * plus half the ties), flipped when the row's `dir` is −1.
 */
export function stripRank(card, row, v, vals) {
    // a precomputed rank, when the row has one: an outside subject's rows do not
    if (card.rank && !isMissing(row[card.rank])) {
        const r = row[card.rank];
        return isMissing(r) ? null : Math.round(Number(r));
    }
    if (v === null || !vals.length) return null;
    const below = vals.filter(x => x < v).length;
    const ties = vals.filter(x => x === v).length;
    let p = 100 * (below + 0.5 * ties) / vals.length;
    if (Number(row[card.dir || 'dir']) < 0) p = 100 - p;
    return Math.round(p);
}

function drawStrip(body, card, { rows, all = [], idField = 'id', subjectName = '', plural = '', references = [], outsider = false, notComparable = [] }) {
    // an outside subject (a drawn area) is placed among the others, except on
    // variables that do not compare, such as totals that grow with its size
    const skip = new Set(outsider ? notComparable.map(String) : []);
    const doc = body.ownerDocument;
    const key = card.key;
    const valueCol = card.value;
    const labelCol = card.label || key;
    const byKey = new Map();
    const ids = new Set();
    for (const r of all) {
        ids.add(String(r[idField]));
        const k = String(r[key]);
        if (!byKey.has(k)) byKey.set(k, []);
        if (!isMissing(r[valueCol])) byKey.get(k).push(Number(r[valueCol]));
    }

    const W = Math.max(300, Math.round(body.clientWidth || 440));
    const labelW = Math.min(card.label_width || 150, Math.round(W * 0.34));
    const textW = Math.min(120, Math.round(W * 0.26));
    const x0 = labelW + 6, x1 = W - textW - 10;
    const rowH = 30, top = 2;
    const H = top + rows.length * rowH + 4;
    const maxChars = Math.max(8, Math.floor((labelW - 10) / 6.4));
    const svg = el(doc, 'svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': card.title || '', class: 'report-strip' });

    rows.forEach((r, i) => {
        const cy = top + i * rowH + rowH / 2;
        const name = String(r[labelCol] ?? r[key]);
        const format = (card.format_field && r[card.format_field]) || card.format || 'num';
        const log = ((card.scale_field && r[card.scale_field]) || card.scale) === 'log';
        svg.appendChild(label(doc, name, labelW - 8, cy, maxChars));

        const v = isMissing(r[valueCol]) ? null : Number(r[valueCol]);
        const vals = byKey.get(String(r[key])) || [];
        const compared = !skip.has(String(r[key]));
        const rank = compared ? stripRank(card, r, v, vals) : null;
        svg.appendChild(el(doc, 'line', { x1: x0, x2: x1, y1: cy, y2: cy, class: 'report-strip-track' }));
        // each reference's value for this row's variable
        const marks = references.map(ref => {
            const rr = (ref.rows || []).find(x => String(x[key]) === String(r[key]));
            const rv = rr ? rr[valueCol] : null;
            return isMissing(rv) ? null : { ref, v: Number(rv) };
        }).filter(Boolean);
        if (vals.length) {
            const sc = scale(vals.concat(v ?? [], marks.map(m => m.v)), log, x0, x1);
            for (const x of vals) svg.appendChild(el(doc, 'line', { x1: sc(x), x2: sc(x), y1: cy - 6, y2: cy + 6, class: 'report-strip-peer' }));
            for (const m of marks) {
                const x = sc(m.v);
                const mark = el(doc, 'path', { d: `M${x} ${cy - 6}L${x + 5} ${cy}L${x} ${cy + 6}L${x - 5} ${cy}Z`, class: 'report-strip-ref' });
                const t = el(doc, 'title', {});
                t.textContent = `${m.ref.label}: ${fmt(m.v, format)}`;
                mark.appendChild(t);
                svg.appendChild(mark);
            }
            if (v !== null && compared) {
                const dot = el(doc, 'circle', { cx: sc(v), cy, r: 5.5, class: 'report-strip-me' });
                const t = el(doc, 'title', {});
                t.textContent = `${name}: ${fmt(v, format)}${rank !== null ? `, ${ordinal(rank)} percentile of ${vals.length}` : ''}`;
                dot.appendChild(t);
                svg.appendChild(dot);
            }
        }
        const vt = el(doc, 'text', { x: W - textW, y: cy - 1, class: 'val' });
        vt.textContent = fmt(v, format);
        svg.appendChild(vt);
        const rt = el(doc, 'text', { x: W - textW, y: cy + 11, class: 'report-strip-rank' });
        rt.textContent = rank !== null ? `${ordinal(rank)} percentile` : (compared ? '' : 'not compared');
        svg.appendChild(rt);
    });
    body.appendChild(svg);

    const foot = doc.createElement('p');
    foot.className = 'report-card-note';
    const refNames = references.map(r => r.label).join(', ');
    foot.textContent = ids.size
        ? `Ticks: all ${ids.size} ${plural || 'others'}. Dot: ${subjectName || 'this one'}${outsider ? `, placed among them` : ''}.${refNames ? ` Diamond: ${refNames}.` : ''}${skip.size && rows.some(r => skip.has(String(r[key]))) ? ' Totals that grow with an area\u2019s size are not compared.' : ''}`
        : `The others are still loading.`;
    body.appendChild(foot);
}

function el(doc, tag, attrs) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
}

/** A right-aligned row label, wrapped onto two lines when long. */
function label(doc, text, x, y, maxChars) {
    const t = el(doc, 'text', { x, y, 'text-anchor': 'end', class: 'report-strip-label' });
    const lines = wrap(text, maxChars, 2);
    lines.forEach((line, i) => {
        const span = el(doc, 'tspan', { x, dy: i === 0 ? (lines.length > 1 ? -2 : 4) : 12 });
        span.textContent = line;
        t.appendChild(span);
    });
    const title = el(doc, 'title', {});
    title.textContent = text;
    t.appendChild(title);
    return t;
}

/** Text in up to `n` lines of `max` characters, the last cut with an ellipsis. */
export function wrap(text, max, n) {
    const words = String(text).split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
        if (!line) line = w;
        else if ((line + ' ' + w).length <= max) line += ' ' + w;
        else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    if (lines.length <= n) return lines;
    const kept = lines.slice(0, n);
    kept[n - 1] = kept[n - 1].slice(0, Math.max(1, max - 1)) + '…';
    return kept;
}

/** Linear or log x-scale over the values, onto [x0, x1]. */
function scale(vals, log, x0, x1) {
    const f = log ? (x => Math.log10(x)) : (x => x);
    const pos = log ? vals.filter(x => x > 0) : vals;
    if (!pos.length) return () => (x0 + x1) / 2;
    let lo = Math.min(...pos.map(f)), hi = Math.max(...pos.map(f));
    if (hi === lo) { lo -= 1; hi += 1; }
    return x => x0 + (((log && x <= 0 ? lo : f(x)) - lo) / (hi - lo)) * (x1 - x0);
}
