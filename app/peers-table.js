/**
 * peers-table.js — The Table tab (SchmidtDSE/glen#572): every subject ranked
 * by an overall score the reader can re-weight, from the report's peers
 * queries (app/report.js). Nothing re-runs to re-weight: scoring happens
 * here, from each variable's value and direction.
 *
 * Each scored section's peers query returns one row per subject and variable
 * with the columns id, variable, label, value and dir (+1 when higher is
 * better, −1 when lower is).
 *
 *   variable percentile  mid-rank of dir × value among the subjects in view,
 *                        0–100, ties sharing the midpoint of their rank
 *                        range. Reversing a variable negates dir. With every
 *                        subject in view and nothing changed this is the
 *                        SQL's own `pct`.
 *   section score        weighted mean of its variables' percentiles
 *   overall              weighted mean of the section scores
 *
 * config.table:
 *   "title", "intro" (HTML),
 *   "sections": ["biodiversity", …]     the sections scored (default: every
 *                                      section whose peers query has dir rows)
 *   "weights": { "protection": 2, "protection.vme_share": { "weight": 0, "reverse": true } }
 *   "overall": { "label": "Overall", "note": "…" },
 *   "scope": { "section": "jurisdiction", "field": "abnj_share", "min": 0.5,
 *              "label": "High seas", "all_label": "All EBSAs", "column": "High seas share", "note": "…",
 *              "default": true },              the table opens on the scope (default: every subject)
 *   "map": { "label": "Overall score", "ramp": [colours, low to high] },
 *   "area": true or { "label": "…" }   Draw an area and Upload a file limit the
 *                                      ranking to the subjects inside (SchmidtDSE/glen#687)
 *   "open": true                       the page opens on this tab
 *   "scoring_open": false              fold "Adjust the scoring" (default: open)
 *
 * The scoring and its port follow glen-charts' core/leaderboard.js; the two
 * now change separately.
 */

import { panelSection, SECTION } from './panel-sections.js';
import { fmt, escapeHtml, isMissing } from './chart-format.js';

/** The most a weight can be. */
export const MAX_W = 3;

/** A weight held to 0–MAX_W in quarters. */
export const clampW = w => Math.max(0, Math.min(MAX_W, Math.round(Number(w) * 4) / 4)) || 0;

/**
 * A value rounded to 6 significant digits before it is ranked. DuckDB's
 * parallel sums move the last digits from run to run, so a share of exactly 1
 * comes back as 0.9999999999999998 one time and 1.0000000000000002 the next;
 * unrounded, those break ties at random and the ranks change between page
 * loads. glen-charts' compare scoring (core/score.js) rounds the same way.
 */
export const SIG = x => +Number(x).toPrecision(6);

/** Mid-rank percentiles, 0–100, rounded to 0.1 like the SQL: Map id → pct. */
export function midRank(pts) {
    const out = new Map();
    const n = pts.length;
    if (!n) return out;
    pts.sort((a, b) => a.x - b.x);
    for (let i = 0; i < n;) {
        let j = i;
        while (j + 1 < n && pts[j + 1].x === pts[i].x) j++;
        const pct = n > 1 ? Math.round(1000 * (i + j) / 2 / (n - 1)) / 10 : null;
        for (let k = i; k <= j; k++) out.set(pts[k].id, pct);
        i = j + 1;
    }
    return out;
}

/**
 * A subject's point for the area test (SchmidtDSE/glen#687): its list row's
 * `x`, `y`, else the centre of its box (`xmin` … `ymax`, across the
 * antimeridian when `xmin` > `xmax`), else null.
 */
export function subjectPoint(s) {
    const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const x = num(s?.x), y = num(s?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
    const [x0, y0, x1, y1] = [s?.xmin, s?.ymin, s?.xmax, s?.ymax].map(num);
    if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
    let cx = x0 <= x1 ? (x0 + x1) / 2 : (x0 + x1 + 360) / 2;
    if (cx > 180) cx -= 360;
    return [cx, (y0 + y1) / 2];
}

function inRing([x, y], ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Whether a point lies in any of the polygons (GeoJSON Polygon or MultiPolygon geometries), holes left out. */
export function inArea(pt, geometries) {
    if (!pt) return false;
    const inPolygon = rings => rings.length > 0 && inRing(pt, rings[0]) && !rings.slice(1).some(h => inRing(pt, h));
    return (geometries || []).some(g => (
        g?.type === 'Polygon' ? inPolygon(g.coordinates || [])
            : g?.type === 'MultiPolygon' ? (g.coordinates || []).some(inPolygon)
                : false
    ));
}

/** Whether a row is in view: in the scope when it is on, and inside the area when one is set. */
const inViewOf = state => r => (!state.scope || r.inScope) && (!state.inside || state.inside.has(r.id));

/** The scoring the config starts from: { scope, sections: {id: w}, vars: {key: {w, rev}} }. */
export function defaultState(spec, data) {
    const sections = {}, vars = {};
    const given = spec.weights || {};
    for (const p of data.pillars) {
        sections[p.id] = clampW(typeof given[p.id] === 'number' ? given[p.id] : 1);
        for (const v of p.variables) {
            const g = given[v.key];
            vars[v.key] = typeof g === 'number'
                ? { w: clampW(g), rev: false }
                : { w: clampW(g?.weight ?? 1), rev: Boolean(g?.reverse) };
        }
    }
    return { scope: Boolean(spec.scope && spec.scope.default === true), sections, vars };
}

/**
 * Non-default settings as "scope;biodiversity=2;protection.vme_share=-1" ('' when
 * default). The scope is written when it differs from the config's: "scope" for
 * the scope, "all" for every subject when the table opens on the scope.
 */
export function stateString(state, spec, data) {
    const d = defaultState(spec, data);
    const parts = [];
    if (Boolean(state.scope) !== d.scope) parts.push(state.scope ? 'scope' : 'all');
    for (const [k, w] of Object.entries(state.sections)) if (w !== d.sections[k]) parts.push(`${k}=${w}`);
    for (const [k, v] of Object.entries(state.vars)) {
        const dv = d.vars[k] || { w: 1, rev: false };
        if (v.w !== dv.w || v.rev !== dv.rev) parts.push(`${k}=${v.rev ? '-' : ''}${v.w}`);
    }
    return parts.join(';');
}

/** A state from its link string; names the data does not have are skipped. */
export function parseState(str, spec, data) {
    const state = defaultState(spec, data);
    for (const part of String(str || '').split(';').filter(Boolean)) {
        if (part === 'scope') { state.scope = Boolean(spec.scope); continue; }
        if (part === 'all') { state.scope = false; continue; }
        const [k, v] = part.split('=');
        const n = Number(v);
        if (!Number.isFinite(n)) continue;
        if (k in state.vars) state.vars[k] = { w: clampW(Math.abs(n)), rev: String(v).startsWith('-') };
        else if (k in state.sections) state.sections[k] = clampW(n);
    }
    return state;
}

/**
 * The table's data from the peers rows: { pillars, rows }. `pillars` are the
 * scored sections with their variables; `rows` one per subject with its
 * values by `section.variable` and its scope value.
 *
 * @param {Object} spec - config.table
 * @param {Object[]} subjects - the subject list (id, name)
 * @param {Object<string, {section, query, rows}>} results - Report.peersResults()
 */
export function tableData(spec, subjects, results) {
    const entries = Object.values(results);
    const wanted = spec.sections ? new Set(spec.sections) : null;
    const pillars = [];
    for (const entry of entries) {
        const { section, query, rows } = entry;
        if (wanted ? !wanted.has(section.id) : !(rows || []).some(r => Number(r.dir))) continue;
        if (pillars.some(p => p.id === section.id)) continue;
        const vars = new Map();
        for (const r of rows || []) {
            if (r.variable == null || vars.has(r.variable)) continue;
            vars.set(r.variable, { variable: r.variable, key: `${section.id}.${r.variable}`, label: r.label || r.variable, dir: Number(r.dir) || 1 });
        }
        pillars.push({ id: section.id, label: section.label || section.id, color: section.color || null, idField: query.id, rows, variables: [...vars.values()], entry });
    }
    if (wanted) pillars.sort((a, b) => spec.sections.indexOf(a.id) - spec.sections.indexOf(b.id));

    let scopeBy = null;
    if (spec.scope) {
        const e = entries.find(x => x.section.id === spec.scope.section);
        scopeBy = new Map();
        for (const r of e?.rows || []) {
            const id = String(r[e.query.id]);
            if (!scopeBy.has(id) && !isMissing(r[spec.scope.field])) scopeBy.set(id, Number(r[spec.scope.field]));
        }
    }

    const vals = new Map(subjects.map(s => [String(s.id), {}]));
    for (const p of pillars) {
        for (const r of p.rows || []) {
            const v = vals.get(String(r[p.idField]));
            if (v) v[`${p.id}.${r.variable}`] = isMissing(r.value) ? null : SIG(r.value);
        }
    }
    const rows = subjects.map(s => {
        const id = String(s.id);
        const share = scopeBy?.get(id) ?? null;
        return { id, name: s.name, vals: vals.get(id), share, inScope: share !== null && share >= (spec.scope?.min ?? 0.5), pt: spec.area ? subjectPoint(s) : null };
    }).filter(r => Object.values(r.vals).some(v => v !== null));
    // a chosen subject outside the peers (a drawn area), with its own rows
    // from each section's subject_rows query (SchmidtDSE/glen#599)
    let area = null;
    const outside = pillars.filter(p => p.entry && 'subjectRows' in p.entry);
    if (outside.length) {
        const vals = {}, skip = new Set();
        for (const p of outside) {
            for (const r of p.entry.subjectRows || []) {
                if (r.variable != null) vals[`${p.id}.${r.variable}`] = isMissing(r.value) ? null : SIG(r.value);
            }
            for (const v of p.entry.query.not_comparable || []) skip.add(`${p.id}.${v}`);
        }
        area = { vals, skip, loading: outside.some(p => p.entry.subjectRows === null) };
    }
    // loading while a query the table reads (its sections, its scope) has no rows yet
    const reads = e => !wanted || wanted.has(e.section.id) || e.section.id === spec.scope?.section;
    return { pillars, rows, area, loading: entries.filter(reads).some(e => !e.rows && !e.error) };
}

/**
 * Score a subject outside the peers (data.area): each variable's percentile
 * among the peers in view (theirs unchanged), its section scores and overall
 * under the reader's weights, and the rank it would take among them. Variables
 * it is not compared on (not_comparable) are left out of its score, and out of
 * the peers' scores it is ranked against.
 *
 * @returns {{pct, pillars, overall, rank, of, partial}|null}
 */
export function scoreArea(data, state) {
    const a = data.area;
    if (!a) return null;
    const vars = { ...state.vars };
    for (const k of a.skip) vars[k] = { ...(vars[k] || { rev: false }), w: 0 };
    const fair = { ...state, vars };
    const view = data.rows.filter(inViewOf(state));
    const pct = {}, pillars = {};
    for (const p of data.pillars) {
        for (const v of p.variables) {
            const x = a.vals[v.key];
            if (a.skip.has(v.key) || x == null) continue;
            const vs = fair.vars[v.key] || { w: 1, rev: false };
            const d = vs.rev ? -v.dir : v.dir;
            const pts = view.filter(r => r.vals[v.key] != null).map(r => ({ id: r.id, x: d * r.vals[v.key] }));
            pts.push({ id: '\u0000area', x: d * x });
            pct[v.key] = midRank(pts).get('\u0000area');
        }
    }
    let sum = 0, w = 0, want = 0, have = 0;
    for (const p of data.pillars) {
        let ps = 0, pw = 0;
        for (const v of p.variables) {
            const vw = fair.vars[v.key]?.w ?? 1;
            if (!vw || pct[v.key] == null) continue;
            ps += pct[v.key] * vw;
            pw += vw;
        }
        pillars[p.id] = pw ? ps / pw : null;
        const W = fair.sections[p.id] ?? 1;
        if (!W) continue;
        want++;
        if (pillars[p.id] === null) continue;
        sum += pillars[p.id] * W;
        w += W;
        have++;
    }
    const overall = w ? sum / w : null;
    const peers = score(data, fair);
    const above = peers.rows.filter(r => r.inView && r.overall !== null && overall !== null && r.overall > overall).length;
    return { pct, pillars, overall, rank: overall === null ? null : above + 1, of: peers.ranked, partial: have < want };
}

/**
 * Score every row under `state`: { rows, inView, ranked }, each row with its
 * section scores, overall and rank (ties share a rank).
 */
export function score(data, state) {
    const inView = inViewOf(state);
    const view = data.rows.filter(inView);
    const out = data.rows.map(r => ({ ...r, inView: inView(r), pillars: {}, pct: {}, overall: null, rank: null, partial: false }));
    const byId = new Map(out.map(r => [r.id, r]));
    for (const p of data.pillars) {
        for (const v of p.variables) {
            const vs = state.vars[v.key] || { w: 1, rev: false };
            const d = vs.rev ? -v.dir : v.dir;
            const pts = view.filter(r => r.vals[v.key] != null).map(r => ({ id: r.id, x: d * r.vals[v.key] }));
            for (const [id, pct] of midRank(pts)) byId.get(id).pct[v.key] = pct;
        }
    }
    for (const r of out) {
        if (!r.inView) continue;
        let sum = 0, w = 0, want = 0, have = 0;
        for (const p of data.pillars) {
            let ps = 0, pw = 0;
            for (const v of p.variables) {
                const vw = state.vars[v.key]?.w ?? 1;
                const x = r.pct[v.key];
                if (!vw || x == null) continue;
                ps += x * vw;
                pw += vw;
            }
            const s = pw ? ps / pw : null;
            r.pillars[p.id] = s;
            const W = state.sections[p.id] ?? 1;
            if (!W) continue;
            want++;
            if (s === null) continue;
            sum += s * W;
            w += W;
            have++;
        }
        r.overall = w ? sum / w : null;
        r.partial = have < want;
    }
    const ranked = out.filter(r => r.inView && r.overall !== null).sort((a, b) => b.overall - a.overall);
    ranked.forEach((r, i) => { r.rank = i && r.overall === ranked[i - 1].overall ? ranked[i - 1].rank : i + 1; });
    return { rows: out, inView: view.length, ranked: ranked.length };
}

/** A colour on the ramp for a score of 0–100. */
export function rampColor(ramp, x) {
    if (!ramp?.length || x == null) return null;
    const t = Math.max(0, Math.min(1, x / 100)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(t));
    if (ramp.length === 1) return ramp[0];
    return mix(ramp[i], ramp[i + 1], t - i);
}

function mix(a, b, t) {
    const pa = hex(a), pb = hex(b);
    if (!pa || !pb) return t < 0.5 ? a : b;
    return '#' + pa.map((c, k) => Math.round(c + (pb[k] - c) * t).toString(16).padStart(2, '0')).join('');
}

function hex(c) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(c).trim());
    return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : null;
}

/** The fill colour expression that colours each subject by its overall score. */
export function scoreFill(idProp, rows, ramp) {
    const pairs = [];
    for (const r of rows) {
        const c = r.inView ? rampColor(ramp, r.overall) : null;
        if (c) pairs.push(r.id, c);
    }
    if (!pairs.length) return 'rgba(0,0,0,0)';
    return ['match', ['to-string', ['get', idProp]], ...pairs, 'rgba(0,0,0,0)'];
}

const DEFAULT_RAMP = ['#f0f921', '#fca636', '#e16462', '#b12a90', '#6a00a8'];

export class PeersTable {
    /**
     * @param {Object} opts
     * @param {Object} opts.spec - config.table
     * @param {Object} opts.report - the Report
     * @param {Element} opts.pane - the layer panel
     * @param {(state: string) => void} [opts.onState] - the reader changed the scoring
     * @param {(rows: Object[]) => void} [opts.onScores] - new scores, for the map
     * @param {{draw?: Function, upload?: Function, clearDraw?: Function}} [opts.areaSources] -
     *   start a drawing, open the file picker, clear the drawing (the draw and uploads plugins)
     */
    constructor({ spec, report, pane, onState = () => {}, onScores = () => {}, areaSources = {} }) {
        this.areaSources = areaSources || {};
        /** The area the ranking is limited to: { name, from, geometries, inside: Set } or null. */
        this.limit = null;
        /** The source a button started, whose next area the table takes. */
        this.armed = null;
        this.spec = spec;
        this.report = report;
        this.pane = pane;
        this.onState = onState;
        this.onScores = onScores;
        this.doc = pane.ownerDocument;
        this.data = null;
        this.state = null;
        this.result = null;
        this.sort = { key: 'rank', dir: 1 };
        this.pendingState = null;
        this._build();
    }

    get plural() {
        return this.report.spec.subject?.plural || 'rows';
    }

    /** Rebuild from the report's latest results. */
    refresh() {
        const data = tableData(this.spec, this.report.subjects, this.report.peersResults());
        const first = !this.data || this.data.pillars.length !== data.pillars.length
            || this.data.pillars.some((p, i) => p.variables.length !== data.pillars[i].variables.length);
        this.data = data;
        if (this.limit) this.limit.inside = this._inside(this.limit.geometries);
        if (first || !this.state) {
            this.state = parseState(this.pendingState ?? (this.state ? stateString(this.state, this.spec, this.data) : ''), this.spec, this.data);
            this._renderScoring();
        }
        this._rescore();
    }

    /** Set the scoring from a link string. */
    setState(str) {
        this.pendingState = str;
        if (this.data) {
            this.state = parseState(str, this.spec, this.data);
            this._renderScoring();
            this._rescore();
        }
    }

    /** Whether the table takes the next area from this source: a button of its own started it. */
    takes(from) {
        return this.armed === from;
    }

    /**
     * Limit the ranking to the subjects inside an area (SchmidtDSE/glen#687):
     * polygons drawn or uploaded, tested against each subject's point here,
     * so nothing re-runs. The scope still applies.
     */
    setArea(geometries, { name = 'the drawn area', from = 'draw' } = {}) {
        // disarmed once every listener of this drawing or file has seen that the table took it
        queueMicrotask(() => { this.armed = null; });
        if (!geometries?.length) {
            this._areaStatus(from === 'upload' ? 'The file has no polygons to limit the ranking to.' : '');
            return;
        }
        this.limit = { name, from, geometries, inside: this._inside(geometries) };
        this._rescore();
        this._areaStatus();
    }

    /** Rank every subject again. */
    clearArea() {
        this.armed = null;
        if (!this.limit) return;
        this.limit = null;
        this._rescore();
        this._areaStatus();
    }

    _inside(geometries) {
        return new Set((this.data?.rows || []).filter(r => inArea(r.pt, geometries)).map(r => r.id));
    }

    /** The reader's scoring with the area's subjects. */
    _scoring() {
        return { ...this.state, inside: this.limit?.inside || null };
    }

    /** The ranking for the agent: the top (or bottom) rows and what they are ranked by. */
    describe({ section = null, limit = 10, order = 'top', scope = null } = {}) {
        if (!this.data || !this.data.pillars.length) return { loading: true };
        const state = { ...this._scoring(), ...(scope !== null && { scope: Boolean(scope) && Boolean(this.spec.scope) }) };
        const res = score(this.data, state);
        const key = section && this.data.pillars.some(p => p.id === section) ? section : null;
        const val = r => (key ? r.pillars[key] : r.overall);
        const list = res.rows.filter(r => r.inView && val(r) != null).sort((a, b) => val(b) - val(a));
        if (order === 'bottom') list.reverse();
        const round = x => (x == null ? null : Math.round(x * 10) / 10);
        return {
            ranked_by: key ? `${this.data.pillars.find(p => p.id === key).label} score` : (this.spec.overall?.label || 'Overall'),
            ...(this.spec.scope && { scope: state.scope ? this.spec.scope.label : (this.spec.scope.all_label || 'All') }),
            ...(this.limit && { area: { name: this.limit.name, inside: this.limit.inside.size } }),
            of: list.length,
            weights: Object.fromEntries(this.data.pillars.map(p => [p.id, state.sections[p.id]])),
            rows: list.slice(0, Math.max(1, Math.min(50, Number(limit) || 10))).map(r => ({
                id: r.id,
                name: r.name,
                rank: r.rank,
                overall: round(r.overall),
                ...Object.fromEntries(this.data.pillars.map(p => [p.id, round(r.pillars[p.id])])),
            })),
            ...(this.data.loading && { loading: true }),
            ...(this.data.area && (() => {
                const a = scoreArea(this.data, state);
                return a ? { chosen_area: {
                    name: this.report.current?.name || null,
                    would_rank: a.rank, of: a.of, overall: round(a.overall),
                    ...Object.fromEntries(this.data.pillars.map(p => [p.id, round(a.pillars[p.id])])),
                    not_compared: [...this.data.area.skip],
                } } : {};
            })()),
        };
    }

    // ── The page ───────────────────────────────────────────────────────

    _build() {
        const doc = this.doc;
        const spec = this.spec;
        const { section, body } = panelSection(this.pane, SECTION.TABLE, { title: spec.title || `Ranks by ${this.report.spec.subject?.label || 'row'}`, className: 'report-section peers-section' });
        this.section = section;
        if (spec.intro) {
            const intro = doc.createElement('div');
            intro.className = 'report-text peers-intro';
            intro.innerHTML = spec.intro;   // the app's own config
            body.appendChild(intro);
        }
        const bar = doc.createElement('div');
        bar.className = 'peers-bar';
        if (spec.scope) {
            const group = doc.createElement('div');
            group.className = 'peers-scope';
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', 'Which to rank');
            for (const [on, text] of [[false, spec.scope.all_label || `All ${this.plural}`], [true, spec.scope.label]]) {
                const b = doc.createElement('button');
                b.type = 'button';
                b.className = 'peers-scope-btn';
                b.dataset.scope = String(on);
                b.textContent = text;
                b.addEventListener('click', () => {
                    if (!this.state || this.state.scope === on) return;
                    this.state.scope = on;
                    this._changed();
                });
                group.appendChild(b);
            }
            bar.appendChild(group);
        }
        this.count = doc.createElement('span');
        this.count.className = 'peers-count';
        bar.appendChild(this.count);
        body.appendChild(bar);
        if (spec.area && (this.areaSources.draw || this.areaSources.upload)) body.appendChild(this._buildArea());

        if (spec.map) {
            const legend = doc.createElement('div');
            legend.className = 'peers-legend';
            const ramp = spec.map.ramp || DEFAULT_RAMP;
            legend.innerHTML = `<span>${escapeHtml(spec.map.label || 'Score')} on the map</span>` +
                `<span class="peers-legend-ramp" style="background: linear-gradient(to right, ${ramp.map(escapeHtml).join(', ')})"></span>` +
                '<span class="peers-legend-ends"><span>0</span><span>100</span></span>';
            body.appendChild(legend);
        }

        this.scoring = doc.createElement('details');
        this.scoring.className = 'peers-scoring';
        this.scoring.open = spec.scoring_open !== false;
        const sum = doc.createElement('summary');
        sum.textContent = 'Adjust the scoring';
        this.scoringBody = doc.createElement('div');
        this.scoring.append(sum, this.scoringBody);
        body.appendChild(this.scoring);

        const wrap = doc.createElement('div');
        wrap.className = 'peers-wrap';
        this.table = doc.createElement('table');
        this.table.className = 'peers-table';
        wrap.appendChild(this.table);
        body.appendChild(wrap);
        this.note = doc.createElement('p');
        this.note.className = 'report-card-note';
        body.appendChild(this.note);

        this.table.addEventListener('click', (e) => {
            const th = e.target.closest('th[data-sort]');
            if (th) {
                const key = th.dataset.sort;
                this.sort = this.sort.key === key ? { key, dir: -this.sort.dir } : { key, dir: key === 'name' || key === 'rank' ? 1 : -1 };
                this._drawRows();
                return;
            }
            const tr = e.target.closest('tr[data-id]');
            if (tr && e.target.closest('.peers-name')) {
                // the table ranks the first kind: its ids, so only that kind's list is needed
                const kind = this.report.kinds?.[0]?.id;
                this.report.choose(tr.dataset.id, { source: 'table', ...(kind && { kind }) });
            }
        });
        this.report.subscribe(() => this._markChosen());
        this._drawRows();
    }

    /** Limit to an area: Draw an area, Upload a file, Clear, and what is limited. */
    _buildArea() {
        const doc = this.doc;
        const box = doc.createElement('div');
        box.className = 'peers-limit';
        box.setAttribute('role', 'group');
        const label = doc.createElement('span');
        label.className = 'peers-limit-label';
        label.textContent = (typeof this.spec.area === 'object' && this.spec.area.label) || 'Limit to an area';
        label.id = `peers-limit-${Math.random().toString(36).slice(2, 8)}`;
        box.setAttribute('aria-labelledby', label.id);
        box.appendChild(label);
        const button = (text, cls, onClick) => {
            const b = doc.createElement('button');
            b.type = 'button';
            b.className = `peers-limit-btn ${cls}`;
            b.textContent = text;
            b.addEventListener('click', onClick);
            box.appendChild(b);
            return b;
        };
        if (this.areaSources.draw) button('Draw an area', 'peers-limit-draw', () => { this.armed = 'draw'; this._areaStatus('Draw the area on the map.'); this.areaSources.draw(); });
        if (this.areaSources.upload) button('Upload a file', 'peers-limit-upload', () => { this.armed = 'upload'; this.areaSources.upload(); });
        this.clearBtn = button('Clear', 'peers-limit-clear', () => {
            const drawn = this.limit?.from === 'draw';
            this.clearArea();
            if (drawn) this.areaSources.clearDraw?.();
        });
        this.areaNote = doc.createElement('span');
        this.areaNote.className = 'peers-limit-note';
        this.areaNote.setAttribute('aria-live', 'polite');
        box.appendChild(this.areaNote);
        this.areaBox = box;
        this._areaStatus();
        return box;
    }

    _areaStatus(text = null) {
        if (!this.areaBox) return;
        this.clearBtn.hidden = !this.limit;
        this.areaBox.classList.toggle('is-on', Boolean(this.limit));
        this.areaNote.textContent = text ?? (this.limit ? `${this.limit.name}: ${this.limit.inside.size} ${this.plural} inside` : '');
    }

    /** After a change the reader made: rescore and update the link, leaving the panel as it is. */
    _changed() {
        this._rescore();
        this._syncReset();
        this.onState(stateString(this.state, this.spec, this.data));
    }

    _rescore() {
        if (!this.data) return;
        this.result = score(this.data, this._scoring());
        this.area = scoreArea(this.data, this._scoring());
        this.onScores(this.result.rows);
        this._drawRows();
    }

    _syncReset() {
        const b = this.scoringBody?.querySelector('.peers-reset');
        if (b) b.disabled = !stateString(this.state, this.spec, this.data).replace(/(^|;)(scope|all)(;|$)/, '');
    }

    /**
     * The scoring panel, laid out as glen-charts' leaderboard: a row per
     * section with a caret that opens its variables, and under it a row per
     * variable with a checkbox, a weight and a reverse button. Controls change
     * the state in place; only a reset or a new link rebuilds the panel, and
     * that keeps open sections open.
     */
    _renderScoring() {
        const body = this.scoringBody;
        if (!this.data || !this.state) return;
        const s = this.state;
        const open = this._open || (this._open = new Set());
        const last = this._lastW || (this._lastW = {});
        body.innerHTML = `<p class="report-card-note">Weights run from 0 (left out) to ${MAX_W}×. Open a section to switch its variables on or off, weight them, or reverse which direction counts as better.</p>` +
            this.data.pillars.map(p => `
            <div class="peers-pillar" data-pillar="${escapeHtml(p.id)}"${p.color ? ` style="--report-c:${escapeHtml(p.color)}"` : ''}>
                <div class="peers-prow">
                    <button type="button" class="peers-expand" aria-expanded="${open.has(p.id)}" title="Show this section's variables"><span class="peers-caret" aria-hidden="true">▸</span><span class="peers-dot"></span>${escapeHtml(p.label)}</button>
                    ${weightInput(`s:${p.id}`, s.sections[p.id], p.label)}
                </div>
                <div class="peers-vars"${open.has(p.id) ? '' : ' hidden'}>
                ${p.variables.map(v => {
                    const vs = s.vars[v.key];
                    return `<div class="peers-var${vs.w === 0 ? ' off' : ''}">
                        <label class="peers-var-label"><input type="checkbox" data-on="${escapeHtml(v.key)}"${vs.w > 0 ? ' checked' : ''}> ${escapeHtml(v.label)}</label>
                        ${weightInput(`v:${v.key}`, vs.w, v.label)}
                        <button type="button" class="peers-rev" data-rev="${escapeHtml(v.key)}" aria-pressed="${vs.rev}" title="${escapeHtml(dirText(v.dir * (vs.rev ? -1 : 1)))}. Click to reverse.">${vs.rev ? 'Reversed' : 'Reverse'}</button>
                    </div>`;
                }).join('')}
                </div>
            </div>`).join('') +
            '<button type="button" class="peers-reset">Reset the scoring</button>';
        this._syncReset();
        for (const b of body.querySelectorAll('.peers-expand')) {
            b.addEventListener('click', () => {
                const id = b.closest('.peers-pillar').dataset.pillar;
                const on = b.getAttribute('aria-expanded') !== 'true';
                b.setAttribute('aria-expanded', String(on));
                b.closest('.peers-pillar').querySelector('.peers-vars').hidden = !on;
                if (on) open.add(id); else open.delete(id);
            });
        }
        const setVar = (row, key, w) => {
            s.vars[key] = { ...s.vars[key], w };
            row.classList.toggle('off', w === 0);
            row.querySelector('input[type=checkbox]').checked = w > 0;
        };
        for (const input of body.querySelectorAll('input[type=range]')) {
            input.addEventListener('input', () => {
                const w = clampW(input.value);
                input.nextElementSibling.textContent = wText(w);
                const [kind, key] = [input.dataset.key.slice(0, 1), input.dataset.key.slice(2)];
                if (kind === 's') s.sections[key] = w;
                else setVar(input.closest('.peers-var'), key, w);
                this._rescore();
            });
            input.addEventListener('change', () => this._changed());
        }
        for (const cb of body.querySelectorAll('input[data-on]')) {
            cb.addEventListener('change', () => {
                const key = cb.dataset.on;
                const row = cb.closest('.peers-var');
                const range = row.querySelector('input[type=range]');
                if (!cb.checked) last[key] = s.vars[key].w || 1;
                const w = cb.checked ? (last[key] || 1) : 0;
                setVar(row, key, w);
                range.value = String(w);
                range.nextElementSibling.textContent = wText(w);
                this._changed();
            });
        }
        for (const b of body.querySelectorAll('.peers-rev')) {
            b.addEventListener('click', () => {
                const key = b.dataset.rev;
                const v = s.vars[key];
                s.vars[key] = { ...v, rev: !v.rev };
                const dir = this.data.pillars.flatMap(p => p.variables).find(x => x.key === key)?.dir ?? 1;
                b.setAttribute('aria-pressed', String(!v.rev));
                b.textContent = !v.rev ? 'Reversed' : 'Reverse';
                b.title = `${dirText(dir * (!v.rev ? -1 : 1))}. Click to reverse.`;
                this._changed();
            });
        }
        body.querySelector('.peers-reset').addEventListener('click', () => {
            const scope = s.scope;
            this.state = defaultState(this.spec, this.data);
            this.state.scope = scope;
            this._renderScoring();
            this._changed();
        });
    }

    _drawRows() {
        const pillars = this.data?.pillars || [];
        for (const b of this.section.querySelectorAll('.peers-scope-btn')) b.setAttribute('aria-pressed', String(String(Boolean(this.state?.scope)) === b.dataset.scope));
        const loading = !this.data || this.data.loading || !this.report.subjects.length;
        this.section.querySelector('.peers-wrap').setAttribute('aria-busy', String(loading));
        const cols = `<colgroup><col class="peers-col-rank"><col><col class="peers-col-overall">${pillars.map(() => '<col class="peers-col-pillar">').join('')}${this.spec.scope?.column ? '<col class="peers-col-share">' : ''}</colgroup>`;
        const head = cols + `<thead><tr>
            <th data-sort="rank" scope="col" class="num">#</th>
            <th data-sort="name" scope="col">${escapeHtml(this.report.spec.subject?.label || 'Name')}</th>
            <th data-sort="overall" scope="col" class="num">${escapeHtml(this.spec.overall?.label || 'Overall')}</th>
            ${pillars.map(p => `<th data-sort="p:${escapeHtml(p.id)}" scope="col" class="num peers-pcol" title="${escapeHtml(p.label)}" style="--report-c:${escapeHtml(p.color || 'currentColor')}"><span class="peers-dot"></span><span class="visually-hidden">${escapeHtml(p.label)}</span></th>`).join('')}
            ${this.spec.scope?.column ? `<th data-sort="share" scope="col" class="num">${escapeHtml(this.spec.scope.column)}</th>` : ''}
        </tr></thead>`;
        if (!this.result) {
            this.table.innerHTML = head;
            this.count.textContent = 'Loading…';
            return;
        }
        const val = (r, k) => (k === 'rank' ? r.rank ?? Infinity : k === 'name' ? r.name : k === 'overall' ? r.overall : k === 'share' ? r.share : r.pillars[k.slice(2)]);
        const { key, dir } = this.sort;
        const shown = this.result.rows.filter(r => r.inView).sort((a, b) => {
            const va = val(a, key), vb = val(b, key);
            if (va === vb) return (a.rank ?? Infinity) - (b.rank ?? Infinity);
            if (va == null) return 1;
            if (vb == null) return -1;
            return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
        });
        const chosen = this.report.peerId ? this.report.peerId() : this.report.current?.id;
        // a chosen subject outside the peers, placed among them (SchmidtDSE/glen#599)
        const a = this.area;
        const areaRow = a ? `
            <tr class="is-chosen peers-area" data-area="1">
                <td class="num" title="The rank it would take among the ${escapeHtml(this.plural)}">${a.rank != null ? `≈${a.rank}` : ''}</td>
                <td class="peers-name-cell"><span class="peers-name peers-area-name" title="${escapeHtml(this.report.current?.name || '')}">${escapeHtml(this.report.current?.name || 'This area')}</span>${(() => {
                    // what it is, beside its name (an uploaded file's name may say little)
                    const k = this.report.kindOf?.(this.report.current?.kind);
                    const what = k?.label || k?.singular;
                    return what && what !== this.report.current?.name ? ` <span class="peers-area-kind">· ${escapeHtml(what)}</span>` : '';
                })()}</td>
                <td class="num"><b>${fmt(a.overall, 'num1')}</b>${a.partial && a.overall !== null ? '*' : ''}</td>
                ${pillars.map(p => `<td class="num peers-pcell" style="--report-c:${escapeHtml(p.color || 'currentColor')}">${cellBar(a.pillars[p.id])}</td>`).join('')}
                ${this.spec.scope?.column ? '<td class="num"></td>' : ''}
            </tr>` : '';
        this.table.innerHTML = head + `<tbody>${areaRow}${shown.map(r => `
            <tr data-id="${escapeHtml(r.id)}"${r.id === chosen ? ' class="is-chosen"' : ''}>
                <td class="num">${r.rank ?? ''}</td>
                <td class="peers-name-cell"><button type="button" class="peers-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</button></td>
                <td class="num"><b>${fmt(r.overall, 'num1')}</b>${r.partial && r.overall !== null ? '*' : ''}</td>
                ${pillars.map(p => `<td class="num peers-pcell" style="--report-c:${escapeHtml(p.color || 'currentColor')}">${cellBar(r.pillars[p.id])}</td>`).join('')}
                ${this.spec.scope?.column ? `<td class="num">${fmt(r.share, 'pct')}</td>` : ''}
            </tr>`).join('')}</tbody>`;
        for (const th of this.table.querySelectorAll('th[data-sort]')) {
            if (th.dataset.sort === key) th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending');
        }
        this.count.textContent = `${this.result.ranked} ${this.plural} ranked${this.limit ? ` inside ${this.limit.name}` : ''}${loading ? ' so far' : ''}`;
        const scopeNote = this.state.scope && this.spec.scope?.note ? ` ${this.spec.scope.note}` : '';
        const limitNote = this.limit ? ` Only the ${this.plural} inside ${this.limit.name} are ranked, and their scores are percentiles among them.` : '';
        const skipped = a ? pillars.flatMap(p => p.variables.filter(v => this.data.area.skip.has(v.key)).map(v => v.label)) : [];
        const areaNote = a
            ? ` The first row, ${this.report.current?.name || 'this area'}, is not one of the ${this.plural}: ${a.rank != null ? `≈${a.rank} of ${a.of} is the rank it would take among them, each of its values ranked among theirs` : 'its values are still loading'}${skipped.length ? `, leaving out ${skipped.join(', ')}, which grow with an area's size` : ''}.`
            : '';
        this.note.textContent = (this.spec.overall?.note || `${this.spec.overall?.label || 'Overall'}: the weighted mean of the section scores.`) +
            (shown.some(r => r.partial) ? ' * Some sections have no data here; the score uses those present.' : '') + areaNote + scopeNote + limitNote;
    }

    _markChosen() {
        const id = this.report.peerId ? this.report.peerId() : this.report.current?.id;
        let row = null;
        for (const tr of this.table.querySelectorAll('tbody tr')) {
            const on = tr.dataset.id === id;
            tr.classList.toggle('is-chosen', on);
            if (on) row = tr;
        }
        if (row && this.pane.dataset.view === 'table') row.scrollIntoView?.({ block: 'nearest' });
    }
}

function weightInput(key, w, label) {
    return `<span class="peers-weight"><input type="range" min="0" max="${MAX_W}" step="0.25" value="${w}" data-key="${escapeHtml(key)}" aria-label="Weight of ${escapeHtml(label)}"><output>${wText(w)}</output></span>`;
}

const wText = w => (w === 0 ? 'off' : `${w}×`);

function dirText(dir) {
    return dir < 0 ? 'Lower counts as better' : 'Higher counts as better';
}

function cellBar(x) {
    if (x == null) return '<span class="peers-nodata">—</span>';
    return `<span class="peers-cellbar" style="--w:${Math.max(0, Math.min(100, x))}%"></span><span class="peers-cellnum">${Math.round(x)}</span>`;
}
