/**
 * report.js — An app's report on the Report tab (SchmidtDSE/glen#572,
 * docs/design/v5-blocks.md): a subject the reader chooses, and sections of
 * cards over the sections' queries.
 *
 * A subject has kinds, each with its own list, and may have a region, which
 * is the subject whenever no area is chosen (docs/design/v5-subjects.md).
 * A kind's list loads when the reader or the agent first needs it.
 *
 * A query marked `peers` returns every subject's rows with an `id` column. It
 * runs once, before a subject is chosen, and a subject's cards show the rows
 * whose id is the subject's, so choosing another subject re-runs nothing.
 * Any other query that uses a subject's tokens (`{{ID}}`, `{{CELLS}}`, a list
 * column) runs when a subject is chosen. Every query re-runs when a control
 * changes a token it uses.
 *
 * A section, a card or a bar card's series may carry `when`, as controls do:
 * `{ "manager": "all" }` shows it only at that setting, and `kind` names
 * kinds of subject (`{ "kind": ["county", "region"] }`). What does not apply
 * is hidden, its queries are not run, and the export leaves it out.
 *
 * Queries run through `ctx.query` (core/run-query.js), at most three at once.
 * A card shows that it is loading with `aria-busy`, which the sidebar's tab
 * shows too (sidebar-tabs.js).
 */

import { panelSection, noteViewNews, SECTION } from './panel-sections.js';
import { expand, matchesWhen, SUBJECT_KEYS } from './params.js';
import { resolveTokens, tokensUsed, subjectTokens, findSubject, searchText, lookupId, layerRow, idFilter, regionRow, parseSubjectRef, valueAt, isShapePick, REGION } from './report-config.js';
import { shapeAoi, storedAoi, isShapeGeometry, featureColumns, filterFeatures, filterText, filterExpression, groupedAoi, compactGroups, compactAoi, geometryBounds } from './shape-area.js';
import { pickRow } from './report-cards.js';
import { drawFigure, figureReady } from './figures.js';
import { CardFrame, openEnlarged, ENLARGE_TYPES } from './card-frame.js';
import { RunStep } from './run-step.js';
import { escapeHtml, fmt } from './chart-format.js';

const RESIZE_MS = 150;

export class Report {
    /**
     * @param {Object} opts
     * @param {Object} opts.spec - loadReport()'s result
     * @param {(sql: string) => Promise<Object[]>} opts.query - ctx.query
     * @param {Object|null} [opts.params] - the controls' ParamBus
     * @param {Element} opts.pane - the layer panel
     * @param {string} [opts.title] - the section's heading
     * @param {Object} [opts.extensions] - { cards, tokens }: card types and
     *   tokens an app's plugin adds (ctx.cardType, ctx.reportToken)
     * @param {(text: string) => Promise<Object>|null} [opts.uploadTable] - stores
     *   an uploaded file on the query server and gives its path (ctx.uploadTable,
     *   app/upload-table.js), or null when the server stores none
     */
    constructor({ spec, query, params = null, pane, title, extensions = null, uploadTable = null }) {
        // A subject written as one kind, as loadReport() gave before kinds.
        this.spec = spec.subject && !spec.subject.kinds
            ? { ...spec, subject: { ...spec.subject, kinds: [{ id: 'subject', label: spec.subject.plural || spec.subject.label, singular: spec.subject.label, plural: spec.subject.plural || spec.subject.label, pick: [].concat(spec.subject.pick || ['list']), list: spec.subject.list, cells: spec.subject.cells || null, boundary: spec.subject.boundary || null, hint: spec.subject.hint || null }], region: null } }
            : spec;
        this.query = query;
        this.uploadTable = uploadTable;
        this.params = params;
        this.pane = pane;
        this.lists = new Map();
        this.found = new Map();       // kind → Map(id → row): subjects a search or lookup found
        this._searchSeq = 0;
        this._picks = 0;              // bumped by every choice, so a late server answer cannot undo a newer one
        this.shapeSources = {};       // { draw?: () => void, upload?: () => void }, from core/report.js
        this._shapeRun = 0;
        this._shapeFilterFns = [];    // (layerId, MapLibre filter | null), for the upload's layer on the map
        this._filteredLayer = null;
        this.current = null;
        this.kind = null;
        this.tab = null;              // the subject tab on show, with subject.tabs (SchmidtDSE/glen#627)
        this._tabSubjects = new Map();   // tab id → the last subject chosen in it
        this._tabKinds = new Map();      // tab id → the kind it was left on, or was given while hidden
        this._tabListeners = new Set();
        this.results = new RunStep();   // `${section}/${query}` → its rows (app/run-step.js)
        this.refResults = new RunStep();   // `${ref}|${section}/${query}` → a subject reference's rows
        this._listeners = new Set();
        this._kindListeners = new Set();
        this._resultListeners = new Set();
        this._pending = null;
        this.ext = extensions || { cards: new Map(), tokens: new Map() };
        this._custom = new Map();   // a custom card's figure → its loaded data
        this._runs = new Map();     // SQL → its rows' promise, shared by every query the report runs
        this.off = new Set();       // sections the reader turned off in the section menu
        this.shown = null;          // the menu's one section on show, in one-at-a-time mode
        this._seen = new Set();     // lazy sections that came into view for this subject, and those loaded for the agent or the export
        this._io = null;            // watches lazy sections come into view
        this._sectionListeners = new Set();
        this.doc = pane.ownerDocument;
        this._addCardCss();
        this._build(title || 'Report');
        this._watchSections();
        params?.subscribe?.((changed) => {
            this._onTokens(changed);
            // a control's value may show or hide sections and cards
            this._runAll();
            this._renderAll();
        });
    }

    /** The sections the section menu offers: none without report.section_menu. */
    menuSections() {
        return this.spec.report?.section_menu ? this.spec.sections.filter(s => s.in_menu !== false && s.label) : [];
    }

    /**
     * Whether the section menu shows one section at a time, as tabs inside
     * Explore (`section_menu.one_at_a_time`, SchmidtDSE/glen#651). The others
     * are then only out of view, not turned off: they wait to run, as a lazy
     * section does, and the agent and the saved report still have them.
     */
    oneAtATime() {
        const m = this.spec.report?.section_menu;
        return Boolean(m && typeof m === 'object' && m.one_at_a_time) && this.menuSections().length > 0;
    }

    /** The menu's section on show at first in one-at-a-time mode: the first offered. */
    _firstShown() {
        const menu = this.menuSections();
        return (menu.find(s => this._kindApplies(s)) || menu[0])?.id ?? null;
    }

    /** The ids of the menu's sections on show, in the config's order. */
    shownSections() {
        if (this.oneAtATime()) {
            this.shown ??= this._firstShown();
            return this.shown ? [this.shown] : [];
        }
        return this.menuSections().filter(s => !this.off.has(s.id)).map(s => s.id);
    }

    /**
     * Show only these of the menu's sections (ids not in the menu are
     * ignored); a section turned on runs its queries. In one-at-a-time mode
     * the first of them known is shown. fn(ids) of onSections() hears of it.
     */
    showSections(ids, { source = 'reader' } = {}) {
        const want = new Set([].concat(ids || []).map(String));
        if (this.oneAtATime()) {
            const next = this.menuSections().find(s => want.has(s.id))?.id;
            if (!next || next === this.shownSections()[0]) return;
            this.shown = next;
        } else {
            const off = new Set(this.menuSections().filter(s => !want.has(s.id)).map(s => s.id));
            if (off.size === this.off.size && [...off].every(id => this.off.has(id))) return;
            this.off = off;
        }
        this._syncContext();
        this._showMenu();
        this._runAll();
        this._renderAll();
        this._resultsChanged();
        for (const fn of this._sectionListeners) fn(this.shownSections(), { source });
    }

    /** onSections(fn) → unsubscribe; fn(ids, { source }) when the reader shows or hides a section. */
    onSections(fn) {
        this._sectionListeners.add(fn);
        return () => this._sectionListeners.delete(fn);
    }

    /**
     * What a `when` matches the subject by: its kind and that kind's tab
     * (SchmidtDSE/glen#627, SchmidtDSE/glen#648), and in one-at-a-time mode
     * the section on show (SchmidtDSE/glen#651).
     */
    _subjectContext() {
        const kind = this.current?.kind ?? null;
        return { kind, tab: kind == null ? null : this.tabOf(kind), ...this._sectionContext() };
    }

    /** `section`, the menu's section on show, only in one-at-a-time mode: elsewhere a `when` naming it always holds. */
    _sectionContext() {
        return this.oneAtATime() ? { section: this.shownSections()[0] ?? null } : {};
    }

    /**
     * Whether a section's `when` takes in the subject, by its `kind`, `tab`
     * and a `not` of them, leaving the controls aside: the menu offers only
     * those (SchmidtDSE/glen#627).
     */
    _kindApplies(item) {
        const when = subjectWhen(item?.when);
        const kind = this.current?.kind ?? null;
        return !when || matchesWhen(when, [], {}, { kind, tab: kind == null ? null : this.tabOf(kind) });
    }

    /**
     * The kinds of subject a section shows for, by its `when`'s `kind`, `tab`
     * and a `not` of them, the controls left aside: the region's as REGION.
     */
    kindsOfSection(section) {
        const ids = [...(this.spec.subject?.region ? [REGION] : []), ...this.kinds.map(k => k.id)];
        const when = subjectWhen(section?.when);
        if (!when) return ids;
        return ids.filter(kind => matchesWhen(when, [], {}, { kind, tab: this.tabOf(kind) }));
    }

    _showMenu() {
        const offered = this.subjectInTab() ? this.menuSections().filter(s => this._kindApplies(s)) : [];
        const ids = new Set(offered.map(s => s.id));
        const one = this.oneAtATime();
        // a kind with no tab of the one on show opens on its first
        if (one && offered.length && !ids.has(this.shownSections()[0])) {
            this.shown = offered[0].id;
            this._syncContext();
            for (const fn of this._sectionListeners) fn(this.shownSections(), { source: 'kind' });
        }
        const shown = new Set(this.shownSections());
        for (const [id, b] of this.menuButtons || []) {
            if (one) {
                b.setAttribute('aria-selected', String(shown.has(id)));
                b.tabIndex = shown.has(id) ? 0 : -1;
            } else b.setAttribute('aria-pressed', String(!this.off.has(id)));
            b.hidden = !ids.has(id);
        }
        if (this.menu) this.menu.hidden = !offered.length;
        if (this.menuNote) this.menuNote.hidden = one || !offered.length || offered.some(s => !this.off.has(s.id));
    }

    /** subscribe(fn) → unsubscribe; fn(row, { source }) when the subject changes. */
    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    /** onKind(fn) → unsubscribe; fn(kind id) when the reader picks a kind of subject. */
    onKind(fn) {
        this._kindListeners.add(fn);
        return () => this._kindListeners.delete(fn);
    }

    /** The subject's kinds, or none. */
    get kinds() {
        return this.spec.subject?.kinds || [];
    }

    /** A kind by its id. */
    kindOf(id) {
        return this.kinds.find(k => k.id === id) || null;
    }

    // ── Subject tabs (SchmidtDSE/glen#627, docs/design/v5-subject-tabs.md) ──

    /** The subject's tabs, or null for one Explore tab. */
    get tabs() {
        return this.spec.subject?.tabs || null;
    }

    /** The id of the tab that holds a kind (or the region), or null. */
    tabOf(kind) {
        const tabs = this.tabs;
        if (!tabs || kind == null) return null;
        return (kind === REGION ? tabs.find(t => t.region) : tabs.find(t => t.kinds.includes(String(kind))))?.id || null;
    }

    /** Whether the subject is one of the tab on show's: always, with no tabs. */
    subjectInTab() {
        if (!this.tabs) return true;
        return Boolean(this.current && this.tabOf(this.current.kind) === this.tab);
    }

    /** Whether a kind's button belongs in the picker now. */
    _kindOnShow(kind) {
        return !this.tabs || this.tabOf(kind) === this.tab;
    }

    /**
     * The reader opened a subject tab: bring back its last subject, else the
     * region for the region's tab, else show its picker alone and leave the
     * subject as it is until the reader picks one.
     * @returns {boolean} whether the tab is one of the subject's
     */
    openTab(id, { source = 'reader' } = {}) {
        const tab = this.tabs?.find(t => t.id === id);
        if (!tab) return false;
        if (this.tab === id) return true;
        // the reader has moved on: a choice still being found in the other tab is dropped
        this._picks++;
        this._pending = null;
        const left = this._tabKinds.get(id);
        if (this.current && this.tabOf(this.current.kind) === id) {
            this.tab = id;
            if (this.tabOf(this.kind) !== id) this._selectKind(left ?? this.current.kind);
            this._tabChanged();
            return true;
        }
        const back = this._tabSubjects.get(id) || (tab.region ? regionRow(this.spec.subject.region) : null);
        this.tab = id;
        this._selectKind(left ?? (back ? back.kind : this.firstKind(id)));
        if (back) this._setCurrent(back, source);
        this._tabChanged();
        return true;
    }

    /** onTab(fn) → unsubscribe; fn(tab id) when the subject tab on show changes. */
    onTab(fn) {
        this._tabListeners.add(fn);
        return () => this._tabListeners.delete(fn);
    }

    /** What shows depends on whether the subject is the tab's: picker, menu, controls, sections. */
    _tabChanged() {
        this._syncContext();
        this._showKind();
        this._showMenu();
        this._showSubject();
        this._rewatchSections();
        this._runAll();
        this._renderAll();
        this._emitTab();
    }

    _emitTab() {
        for (const fn of [...this._tabListeners]) {
            try { fn(this.tab); } catch (err) { console.error('[report] tab listener failed:', err); }
        }
    }

    /** Controls with a `when.kind` or `when.tab` show only for that subject, and none in a tab with no subject of its own. */
    _syncContext() {
        this.params?.setContext?.(this.context());
    }

    /**
     * What a `when` may name besides the controls (app/scope.js): the
     * subject's kind and tab, both null in a tab with no subject of its own.
     */
    context() {
        const kind = this.current && this.subjectInTab() ? this.current.kind : null;
        return { kind, tab: kind == null ? null : this.tabOf(kind), ...this._sectionContext() };
    }

    /** The rows of a kind's list, each with its kind; empty until it loads. */
    rowsOf(kind) {
        const listed = this.lists.get(kind)?.rows || [];
        const found = this.found.get(kind);
        return found?.size ? [...listed, ...found.values()] : listed;
    }

    // ── A kind too large to list: found by search (SchmidtDSE/glen#585) ───

    _keep(kind, rows) {
        if (!this.found.has(kind)) this.found.set(kind, new Map());
        const m = this.found.get(kind);
        const k = this.kindOf(kind);
        return rows.map(r => {
            // a layer kind's row is named by its template, from the table's columns (SchmidtDSE/glen#678)
            const name = k?.find && !k.lookup ? layerRow(k, r.id, r).name : String(r.name ?? r.id);
            const row = { ...r, id: String(r.id), name, kind };
            m.set(row.id, row);
            return row;
        });
    }

    /** The subjects of a search kind whose names match what was typed. */
    async searchKind(kind, text) {
        const k = this.kindOf(kind);
        const sql = k?.search || k?.find?.search;
        if (!sql || searchText(text).length < 3) return [];
        const rows = await this.query(expand(sql, { ...this.tokens(), QUERY: searchText(text) }, `the ${k.singular} search`));
        return this._keep(kind, rows);
    }

    /** One subject of a search kind by its id, or null. */
    async lookupKind(kind, id) {
        const k = this.kindOf(kind);
        const sql = k?.lookup || k?.find?.lookup;
        if (!sql || !lookupId(id)) return null;
        const rows = await this.query(expand(sql, { ...this.tokens(), ID: lookupId(id) }, `the ${k.singular} lookup`));
        return rows.length ? this._keep(kind, rows.slice(0, 1))[0] : null;
    }

    /** choose() for a subject no list holds: by id, then by name, from the server. */
    _remoteChoose(kinds, text, source) {
        const pick = this._picks;
        const promise = (async () => {
            for (const k of kinds) {
                const row = await this.lookupKind(k.id, text).catch(() => null);
                if (row) return { row, matches: [row] };
            }
            const rows = (await Promise.all(kinds.map(k => this.searchKind(k.id, text).catch(() => [])))).flat();
            const found = findSubject(rows, text);
            if (found.row || !rows.length) return found;
            // the server matched another column ("Seychelles" as the territory of
            // the "Seychellois Exclusive Economic Zone"): one exact match, or its rows
            const exact = rows.filter(r => String(r._exact).toLowerCase() === 'true');
            if (exact.length === 1) return { row: exact[0], matches: exact };
            return found.matches.length ? found : { row: rows.length === 1 ? rows[0] : null, matches: rows.slice(0, 8) };
        })().then(found => {
            // the reader chose something else while the server answered
            if (pick !== this._picks) return { ...found, row: null, superseded: true };
            if (found.row) {
                if (found.row.kind !== this.kind) this._selectKind(found.row.kind);
                this._setCurrent(found.row, source);
            }
            return found;
        });
        return { row: null, matches: [], pending: true, promise };
    }

    /** The subject's id among the peers queries' rows, which are the first kind's; null for another kind or the region. */
    peerId(row = this.current) {
        if (!row) return null;
        return !this.kinds.length || row.kind === this.kinds[0].id ? String(row.id) : null;
    }

    /** The first kind's rows: the subjects the Table tab ranks. */
    get subjects() {
        return this.kinds.length ? this.rowsOf(this.kinds[0].id) : [];
    }

    /** Why the first kind's list did not load, or null. */
    get listError() {
        return this.kinds.length ? (this.lists.get(this.kinds[0].id)?.error || null) : null;
    }

    /** The cells query of a subject: its kind's, or the region's. */
    _cellsFor(row) {
        if (!row) return null;
        if (row.kind === REGION) return this.spec.subject?.region?.cells || null;
        return this.kindOf(row.kind)?.cells || null;
    }

    /** onResults(fn) → unsubscribe; fn() when the list or a query's rows arrive. */
    onResults(fn) {
        this._resultListeners.add(fn);
        return () => this._resultListeners.delete(fn);
    }

    _resultsChanged() {
        for (const fn of [...this._resultListeners]) {
            try { fn(); } catch (err) { console.error('[report] results listener failed:', err); }
        }
    }

    /**
     * Whether a section, card or series applies now: its `when` matches the
     * controls' values, and its `kind` the subject's kind.
     */
    applies(item, { menu = true, subject = true } = {}) {
        // a subject tab whose subject is the other tab's shows its picker alone
        if (subject && !this.subjectInTab()) return false;
        if (menu && item?.cards && this.off.has(item.id)) return false;
        const when = item?.when;
        if (!when) return true;
        const { grouped, ...rest } = when;
        // the Table's peers queries rank the first kind whatever subject is chosen:
        // with no context, matchesWhen leaves the subject's kind and tab aside
        if (!subject) return matchesWhen(rest, this.params?.params || [], this.params?.values || {});
        // a breakdown of an uploaded area by one of its columns (SchmidtDSE/glen#585)
        if (grouped !== undefined && Boolean(this.current?.shape_groups) !== (grouped === true || grouped === 'true')) return false;
        return matchesWhen(rest, this.params?.params || [], this.params?.values || {}, this._subjectContext());
    }

    /** The cards of a section that apply now. */
    cardsOf(section) {
        return this.applies(section) ? section.cards.filter(c => this.applies(c)) : [];
    }

    /** The tokens queries expand with now, for the subject or another row. */
    tokens(row = this.current) {
        return resolveTokens(this._rawTokens(row));
    }

    _rawTokens(row = this.current) {
        const out = {
            ...this.spec.tokens,
            ...(this.params?.tokens?.() || {}),
            ...subjectTokens(row, this._cellsFor(row)),
        };
        // the resolution of the subject's cells, and a layer kind's id filter (SchmidtDSE/glen#648)
        const k = row && row.kind !== REGION ? this.kindOf(row.kind) : null;
        const res = row?.kind === REGION ? this.spec.subject?.region?.res : k?.res;
        if (res != null) out.RES = String(res);
        if (k?.id_column) out.ID_FILTER = idFilter(row.id, k.id_column);
        // tokens an app builds in code, from the subject and the controls
        for (const [name, fn] of this.ext.tokens) {
            try {
                const v = fn({ subject: row, settings: this.params?.values || {}, params: this.params?.params || [], tokens: { ...out } });
                if (v !== undefined && v !== null) out[name] = String(v);
            } catch (err) {
                console.error(`[report] Token ${name} failed:`, err);
            }
        }
        return out;
    }

    // ── Custom cards ───────────────────────────────────────────────────

    /** Each custom card type's styles, once, in the page's head. */
    _addCardCss() {
        const head = this.doc.head;
        if (!head) return;
        for (const [name, def] of this.ext.cards) {
            if (!def?.css || head.querySelector(`style[data-report-card="${name.replace(/["\\]/g, "")}"]`)) continue;
            const style = this.doc.createElement('style');
            style.dataset.reportCard = name;
            style.textContent = def.css;
            head.appendChild(style);
        }
    }

    /** The references a custom card is given: every one that applies now. */
    _customRefs() {
        return this.references.filter(r => this.applies(r)).map(r => ({
            id: r.id,
            label: r.label,
            chart_label: r.chart_label || r.label,
            kind: r.kind,
            title: r.title,
            citation: r.citation,
            url: r.url,
            ...(r.kind === 'values' ? { values: r.values } : { subject: this._refRow(r), isSubject: this.current?.kind === r.subject }),
        }));
    }

    /**
     * Run a section's query for the subject, or with `{ subject: 'region' }`
     * or a list row for another, with the controls' current values. `name` is
     * a query of the card's section or "section/query".
     */
    run(section, name, { subject = null } = {}) {
        let sec = section, qname = String(name);
        if (qname.includes('/')) {
            const [sid, n] = qname.split('/');
            sec = this.spec.sections.find(x => x.id === sid);
            qname = n;
        }
        const q = sec?.queries[qname];
        if (!q) return Promise.reject(new Error(`No query "${name}".`));
        const row = subject === REGION ? regionRow(this.spec.subject?.region) : (subject || this.current);
        let sql;
        try {
            sql = expand(q.sql, this.tokens(row), `query "${name}"`);
        } catch (err) {
            return Promise.reject(err);
        }
        return this.runSql(sql);
    }

    /**
     * Run SQL once: a section's query, a reference's and a custom card's
     * run() are often the same text, and each costs the server seconds, so
     * all of them share one run, and a subject chosen again is drawn from its
     * earlier rows. A failed run is forgotten, so the next asks again.
     */
    runSql(sql) {
        if (!this._runs.has(sql)) {
            if (this._runs.size > 200) this._runs.clear();
            const p = this.query(sql);
            p.catch(() => { if (this._runs.get(sql) === p) this._runs.delete(sql); });
            this._runs.set(sql, p);
        }
        return this._runs.get(sql);
    }

    /** Draw a card of a type an app added. */
    _renderCustom(section, card, fig, body, def, frame) {
        const helpers = {
            subject: this.current,
            references: this._customRefs(),
            settings: this.params?.values || {},
            format: fmt,
            escapeHtml,
        };
        const draw = (data) => {
            frame.setBusy(false);
            try {
                body.replaceChildren();
                def.render(body, card, data, helpers);
            } catch (err) {
                frame.message(`This did not draw: ${err.message}`);
            }
        };
        const q = card.query ? section.queries[card.query] : null;
        if (!def.load) {
            if (!q) return draw([]);
            const data = this._cardData(section, q);
            frame.setBusy(data.state === 'loading');
            if (data.state === 'ready') return draw(data.rows);
            frame.message(cardMessage(data, this.spec.subject));
            return;
        }
        if (!this.current || this.waiting(section)) {
            frame.message(cardMessage({ state: this.current ? 'waiting' : 'none' }, this.spec.subject));
            return;
        }
        // an upload broken down another way keeps its id, so its breakdown is part of the key
        const key = JSON.stringify([this.current.kind, this.current.id, this.current.group_by || null, this.params?.values || {}]);
        let st = this._custom.get(fig);
        if (!st || st.key !== key) {
            st = { key, state: 'loading', data: null, error: null };
            this._custom.set(fig, st);
            Promise.resolve()
                .then(() => def.load({ card, run: (name, opts) => this.run(section, name, opts), ...helpers }))
                .then(d => { st.state = 'ready'; st.data = d; }, err => { st.state = 'error'; st.error = err?.message || String(err); })
                .then(() => { if (this._custom.get(fig) === st) { this._renderSection(section); this._resultsChanged(); } });
        }
        if (st.state === 'ready') return draw(st.data);
        frame.setBusy(st.state === 'loading');
        frame.message(cardMessage(st, this.spec.subject));
    }

    // ── References ─────────────────────────────────────────────────────

    get references() {
        return this.spec.references || [];
    }

    /**
     * The references a card shows now, as [{ ref, path }]: by default every
     * subject reference; `"references": false` none; a list names subject
     * references; an object maps a reference's id to true, or for a values
     * reference to the path of its value. A reference whose `when` does not
     * match, or that is the subject itself, is left out.
     */
    cardRefs(card) {
        const want = card.references;
        if (want === false) return [];
        const out = [];
        for (const ref of this.references) {
            let path = null;
            if (want === undefined || want === null) {
                if (ref.kind !== 'subject') continue;
            } else if (Array.isArray(want)) {
                if (!want.includes(ref.id) || ref.kind !== 'subject') continue;
            } else if (typeof want === 'object') {
                const w = want[ref.id];
                if (w === undefined || w === false) continue;
                if (ref.kind === 'values') {
                    if (typeof w !== 'string') continue;
                    path = w;
                }
            }
            if (!this.applies(ref)) continue;
            if (ref.kind === 'subject' && this.current?.kind === ref.subject) continue;
            out.push({ ref, path });
        }
        return out;
    }

    _refRow(ref) {
        return ref.subject === REGION ? regionRow(this.spec.subject?.region) : null;
    }

    /** Run a query for the subject references its cards show, beside the subject's. */
    _runRefs(section, q, readers) {
        if (q.peers || !this.current) return;
        const refs = new Set();
        for (const c of readers) if (this.applies(c)) for (const { ref } of this.cardRefs(c)) if (ref.kind === 'subject') refs.add(ref);
        for (const ref of refs) {
            const key = `${ref.id}|${section.id}/${q.name}`;
            this.refResults.run(key, {
                fill: () => expand(q.sql, this.tokens(this._refRow(ref)), `query "${q.name}" for reference "${ref.id}"`),
                exec: (sql) => this.runSql(sql),
                onDone: () => this._renderSection(section),
            });
        }
    }

    /**
     * A card's references with their values: [{ id, label, title, rows }]
     * for a subject reference whose rows are in, and { …, value } or
     * { …, rows: [object] } for a values reference's path.
     */
    _refData(section, q, card, rows) {
        const out = [];
        for (const { ref, path } of this.cardRefs(card)) {
            const base = { id: ref.id, label: ref.label, chart_label: ref.chart_label || ref.label, title: ref.title || ref.citation || null };
            if (ref.kind === 'subject') {
                const entry = q && this.refResults.get(`${ref.id}|${section.id}/${q.name}`);
                if (entry?.rows) out.push({ ...base, rows: entry.rows });
            } else {
                const v = valueAt(ref.values, path, pickRow(rows || [], card.row) || {});
                if (v === undefined || v === null) continue;
                out.push(v && typeof v === 'object' ? { ...base, rows: [v] } : { ...base, value: v });
            }
        }
        return out;
    }

    /** Whether a query waits for a subject: it uses a token only a subject gives. */
    needsSubject(q) {
        const bound = { ...this.spec.tokens, ...(this.params?.tokens?.() || {}) };
        const cells = this.spec.subject?.cells || this.spec.subject?.region?.cells;
        const raw = { ...bound, ...(cells && { CELLS: cells }) };
        return [...tokensUsed(q.sql, raw)].some(k => !(k in bound));
    }

    /**
     * Load the list of the kind on show and run the queries that need no
     * subject. Choose `initial` (`kind:id`, an id or a name) once its list is
     * in, else the config's default; with a region and neither, the region.
     */
    async start({ initial = null } = {}) {
        // a control's token wins over the config's own of the same name, which is easy to miss
        const clash = Object.keys(this.params?.tokens?.() || {}).filter(k => k in (this.spec.tokens || {}));
        if (clash.length) console.warn(`[report] The controls set ${clash.map(k => `{{${k}}}`).join(', ')}, which the config's tokens also define; the controls' values are used. Rename one.`);
        const subj = this.spec.subject;
        // controls with `when: {section}` show for the section on show from the start
        if (this.oneAtATime()) this._syncContext();
        if (!subj) {
            this._runAll();
            return;
        }
        const ref = initial ? parseSubjectRef(initial, this.kinds) : null;
        const region = regionRow(subj.region);
        if (region) this.current = region;
        const kind = ref?.kind || (region ? REGION : this.kinds[0].id);
        if (this.tabs) {
            this.tab = this.tabOf(kind);
            if (region && this.tab === this.tabOf(REGION)) this._tabSubjects.set(this.tab, region);
        }
        // The list is asked for first, so it is not queued behind the sections.
        this._selectKind(kind, { notify: false });
        if (region) this._showSubject();
        if (this.tabs) {
            this._syncContext();
            this._showKind();
            this._showMenu();
            this._emitTab();
        }
        this._runAll();
        this._renderAll();
        if (region) this._notify('start');
        const want = ref && (ref.text || ref.kind === REGION) ? ref : (this._pending || (subj.default != null ? parseSubjectRef(subj.default, this.kinds) : null));
        this._pending = null;
        this._started = true;
        if (kind !== REGION) await this._loadList(kind);
        // a drawn area comes from the draw plugin, once it has drawn it (SchmidtDSE/glen#506)
        if (want && !(want.kind === REGION && region) && !isShapePick(this.kindOf(want.kind || kind)?.pick)) this.choose(want.text, { kind: want.kind, source: want.source || 'start' });
    }

    /**
     * Show a kind of subject: its list in the picker and its outlines on the
     * map. The region shows itself; another kind keeps the subject on show
     * until the reader picks one of its own.
     */
    setKind(kind, { source = 'reader' } = {}) {
        if (kind !== REGION && !this.kindOf(kind)) return false;
        if (kind === REGION && !this.spec.subject?.region) return false;
        this._selectKind(kind);
        if (kind === REGION && this.current?.kind !== REGION) this._setCurrent(regionRow(this.spec.subject.region), source);
        return true;
    }

    /**
     * Show a kind in its tab's picker and leave the subject as it is: in the
     * tab on show now, or in its own tab when the reader opens it. The map
     * calls this when a kind's View layer is turned on or off (SchmidtDSE/glen#657).
     */
    showKind(kind) {
        if (kind === REGION ? !this.spec.subject?.region : !this.kindOf(kind)) return false;
        const tab = this.tabOf(kind);
        if (!this.tabs || tab === this.tab) {
            if (this.kind !== kind) this._selectKind(kind);
        } else {
            this._tabKinds.set(tab, kind);
        }
        return true;
    }

    /** The kind a tab opens on with nothing chosen: the region in its tab (or with no tabs), else its first kind. */
    firstKind(tab) {
        const t = this.tabs?.find(x => x.id === tab);
        if (t) return t.region ? REGION : t.kinds[0];
        return this.spec.subject?.region ? REGION : this.kinds[0]?.id;
    }

    /** The kind a tab's picker shows: the kind on show for the tab on show (or with no tabs), else the one it was left on. */
    kindInTab(tab) {
        if (!this.tabs || tab === this.tab) return this.kind;
        return this._tabKinds.get(tab) ?? null;
    }

    _selectKind(kind, { notify = true } = {}) {
        this.kind = kind;
        if (this.tabs && kind != null) this._tabKinds.set(this.tabOf(kind), kind);
        if (kind !== REGION) this._loadList(kind);
        this._showKind();
        if (notify) {
            for (const fn of [...this._kindListeners]) {
                try { fn(kind); } catch (err) { console.error('[report] kind listener failed:', err); }
            }
        }
    }

    /** Load a kind's list once; a choice waiting for it is made when it arrives. */
    _loadList(kind) {
        const have = this.lists.get(kind);
        if (have) return have.promise;
        const k = this.kindOf(kind);
        if (isShapePick(k.pick) || !k.list) {
            // a drawn or uploaded area, or a kind found by search: nothing to list
            const done = { rows: [], error: null, done: true, promise: Promise.resolve() };
            this.lists.set(kind, done);
            return done.promise;
        }
        const entry = { rows: [], error: null, done: false, promise: null };
        this.lists.set(kind, entry);
        let p;
        try {
            p = this.query(expand(k.list, this.tokens(), `the ${k.singular} list`));
        } catch (err) {
            p = Promise.reject(err);
        }
        this._showKind();
        entry.promise = p.then(
            rows => { entry.rows = rows.map(r => ({ ...r, id: String(r.id), name: String(r.name ?? r.id), kind })); },
            err => { entry.error = err.message; console.error(`[report] The ${k.singular} list failed:`, err); },
        ).then(() => {
            entry.done = true;
            this._showKind();
            this._resultsChanged();
            const w = this._pending;
            if (w && this._listsFor(w.kind).every(x => this.lists.get(x.id)?.done)) {
                this._pending = null;
                this.choose(w.text, { kind: w.kind, source: w.source });
            }
        });
        return entry.promise;
    }

    _listsFor(kind) {
        return kind ? this.kinds.filter(k => k.id === kind) : this.kinds;
    }

    /**
     * Choose a subject: by `kind:id`, or by id or name within `kind`, or in
     * every kind's list when no kind is given. `region` (or the region's name)
     * chooses the region.
     * @returns {{row: Object|null, matches: Object[], pending?: boolean}}
     */
    choose(text, { source = 'reader', kind = null, properties = null } = {}) {
        this._picks++;
        const subj = this.spec.subject;
        if (!subj) return { row: null, matches: [] };
        if (!this._started) {
            // before start(): chosen once the list is in, as the page's first subject
            this._pending = { ...(kind ? { kind, text: String(text ?? '').trim() } : parseSubjectRef(text, this.kinds)), source: 'start' };
            return { row: null, matches: [], pending: true };
        }
        const ref = kind ? { kind, text: String(text ?? '').trim() } : parseSubjectRef(text, this.kinds);
        const region = regionRow(subj.region);
        if (region && (ref.kind === REGION || (!ref.kind && ref.text && [region.id, region.name].some(v => v.toLowerCase() === ref.text.toLowerCase())))) {
            if (this.kind !== REGION) this._selectKind(REGION);
            this._setCurrent(region, source);
            return { row: region, matches: [region] };
        }
        if (ref.kind && !this.kindOf(ref.kind)) return { row: null, matches: [] };
        // a layer kind's subject is the feature's id, named from its properties (SchmidtDSE/glen#648)
        const lk = ref.kind ? this.kindOf(ref.kind) : null;
        if (lk?.layer && !lk.list && !lk.search) {
            if (!ref.text) return { row: null, matches: [] };
            // with no feature to read, the collection's table finds it by id or name (SchmidtDSE/glen#678)
            if (!properties && lk.find) return this._remoteChoose([lk], ref.text, source);
            // without one, an id that can't be the id column's is refused, not taken
            if (!properties && /int|float|double|number|decimal/i.test(lk.id_column?.type || '') && !/^-?\d+(\.\d+)?$/.test(ref.text)) {
                return { row: null, matches: [], error: `A ${lk.singular.toLowerCase()} is chosen by its ${lk.id_prop}, a number, and "${ref.text}" is not one. Find its ${lk.id_prop} in the layer's data, or ask the reader to click it on the map.` };
            }
            const row = layerRow(lk, ref.text, properties);
            if (row.kind !== this.kind) this._selectKind(row.kind);
            this._setCurrent(row, source);
            return { row, matches: [row] };
        }
        const kinds = this._listsFor(ref.kind);
        // a kind found by search, or a drawn area, has no list to wait for (SchmidtDSE/glen#628)
        for (const k of kinds) if (isShapePick(k.pick) || !k.list) this._loadList(k.id);
        const missing = kinds.filter(k => !this.lists.get(k.id)?.done);
        if (missing.length) {
            // a list is still loading: choose when it arrives
            this._pending = { text: ref.text, kind: ref.kind, source };
            for (const k of missing) this._loadList(k.id);
            return { row: null, matches: [], pending: true };
        }
        const found = findSubject(kinds.flatMap(k => this.rowsOf(k.id)), ref.text);
        const searched = kinds.filter(k => k.search);
        // the few subjects a search kind has seen decide only an exact id or name; the server holds the rest
        const t = ref.text.toLowerCase();
        const sure = found.row && (!this.kindOf(found.row.kind)?.search || found.row.id === ref.text || found.row.name.toLowerCase() === t);
        if (!sure && searched.length && ref.text) return this._remoteChoose(searched, ref.text, source);
        if (!found.row) return found;
        if (found.row.kind !== this.kind) this._selectKind(found.row.kind);
        this._setCurrent(found.row, source);
        return found;
    }

    /**
     * Name a layer kind's subject from its feature's properties, when it was
     * chosen with none to read (a link, the agent) and the map has since
     * found the feature (SchmidtDSE/glen#662). Only the name changes: the
     * subject is the same, so listeners are not told and a query re-runs only
     * if it reads {{NAME}}.
     * @returns {boolean} whether the name changed
     */
    nameFromFeature(kind, id, properties) {
        const c = this.current;
        const k = this.kindOf(kind);
        if (!c || !k?.layer || c.kind !== kind || c.id !== String(id)) return false;
        const { name } = layerRow(k, id, properties);
        if (name === c.name) return false;
        this.current = { ...c, name };
        if (this.tabs && this._tabSubjects.get(this.tabOf(kind)) === c) this._tabSubjects.set(this.tabOf(kind), this.current);
        this._showKind();
        this._showSubject();
        this._runAll();
        this._renderAll();
        return true;
    }

    /** Back to the region, when there is one: what the page shows with no area chosen. */
    clear({ source = 'reader' } = {}) {
        const region = regionRow(this.spec.subject?.region);
        if (region) this._setCurrent(region, source);
    }

    /** The kinds that are a drawn or uploaded area. */
    get shapeKinds() {
        return this.kinds.filter(k => isShapePick(k.pick));
    }

    /**
     * Where the picker's Draw and Upload buttons go: `{ draw, upload }`, each
     * a function that starts drawing or opens the file chooser, given by the
     * page when the draw or uploads plugin is loaded.
     */
    setShapeSources(sources = {}) {
        this.shapeSources = { ...sources };
        this._showKind();
    }

    /**
     * Make a drawn or uploaded area the subject (SchmidtDSE/glen#585). Its
     * polygons are filled with H3 cells once, and the cells listed compacted
     * when that is shorter SQL than the polygons, so every section reads the
     * same cells without filling again; the subject's `{{SHAPE}}` token is
     * that SQL (h0, h8, h10). An uploaded file of points is a subject too:
     * the cells under its points.
     *
     * An uploaded file is also stored once on the query server when it can
     * store uploads (SchmidtDSE/geo-query#586): the sections then read its
     * cells from that file by path, filtered and broken down there, and
     * nothing is filled or listed in the browser.
     *
     * @param {Object[]} geometries - drawn GeoJSON Polygon or MultiPolygon geometries
     * @param {{name?: string, kind?: string, source?: string, text?: string}} [opts]
     *   text: the uploaded file as read, to store as given
     * @returns {Promise<Object|null>} the subject's row, or null when there
     *   is no area kind, no polygon, or a newer area replaced this one
     */
    async chooseShape(geometries, { name = 'Drawn area', kind = null, source = 'reader', features = null, attributes = null, layerId = null, text = null } = {}) {
        const k = kind ? this.kindOf(kind) : this.shapeKinds[0];
        if (!k || !isShapePick(k.pick)) return null;
        const isPoly = g => g && (g.type === 'Polygon' || g.type === 'MultiPolygon');
        // an upload's features keep their columns, to filter and break down by
        const feats = Array.isArray(features)
            ? features.filter(f => isShapeGeometry(f?.geometry))
            : (geometries || []).filter(isPoly).map(g => ({ type: 'Feature', properties: {}, geometry: g }));
        if (!feats.length) return null;
        this.shape = {
            kind: k.id, name: String(name), features: feats,
            drawn: !Array.isArray(features),   // on the map, so a link can carry it
            columns: Array.isArray(features) && attributes ? featureColumns(feats, attributes) : [],
            filter: null, groupBy: null,
            points: !feats.some(f => isPoly(f.geometry)),
            layerId,
            stored: Array.isArray(features) ? this._storeShape(text, feats) : null,
        };
        this._showShapeAttrs();
        return this._runShape(source);
    }

    /**
     * Keep only the uploaded area's features that pass a filter on one of its
     * columns: `{ column, values }` or `{ column, min, max }`, or null for
     * every feature. The subject's cells are found again from those features.
     */
    setShapeFilter(filter, { source = 'reader' } = {}) {
        if (!this.shape) return Promise.resolve(null);
        this.shape.filter = filter?.column ? filter : null;
        return this._runShape(source);
    }

    /** Break the uploaded area down by one of its columns, or by none: `{{SHAPE_GROUPS}}`. */
    setShapeGroupBy(column, { source = 'reader' } = {}) {
        if (!this.shape) return Promise.resolve(null);
        const c = this.shape.columns.find(x => x.name === column && x.groups);
        this.shape.groupBy = c ? c.name : null;
        return this._runShape(source);
    }

    /**
     * The uploaded file stored on the query server, or null when it cannot be:
     * a promise that never fails, so the sections fill in the browser instead.
     */
    _storeShape(text, features) {
        if (!this.uploadTable) return null;
        let p;
        try {
            p = this.uploadTable(typeof text === 'string' && text ? text : JSON.stringify({ type: 'FeatureCollection', features }));
        } catch (err) {
            p = Promise.reject(err);
        }
        if (!p || typeof p.then !== 'function') return null;
        return p.catch((err) => {
            if (err?.name !== 'UploadUnsupported') console.warn('[report] Could not store the file on the query server; each query fills it:', err?.message || err);
            return null;
        });
    }

    async _runShape(source) {
        const sh = this.shape;
        const k = this.kindOf(sh.kind);
        const kept = filterFeatures(sh.features, sh.filter);
        if (!kept.length) {
            this._attrNote(`No ${sh.points ? 'point' : 'feature'} passes this filter, so the report still shows the last area.`);
            return null;
        }
        this._attrNote(null);
        this._mapFilter(sh.layerId, sh.filter);
        const polys = kept.map(f => f.geometry);
        const run = ++this._shapeRun;
        if (this.kind !== k.id) this._selectKind(k.id);
        this._shapeStatus(sh.points ? 'Finding the points\u2019 cells\u2026' : 'Finding the area\u2019s cells\u2026');
        // a file stored on the query server: its cells are read from it there
        const stored = sh.stored ? await sh.stored : null;
        if (run !== this._shapeRun) return null;
        const types = Object.fromEntries(sh.columns.map(c => [c.name, c.type]));
        const onServer = stored ? storedAoi(stored, { filter: sh.filter, groupBy: sh.groupBy, types }) : null;
        if (onServer) return this._shapeRow(sh, k, polys, onServer.key, onServer.shape, onServer.groups, source);
        const aoi = shapeAoi(polys, sh.name);
        const list = async (fn, fallback, what) => {
            try {
                return (await fn()) || fallback;
            } catch (err) {
                // the sections fill the polygons themselves instead
                console.warn(`[report] Could not list ${what}; each query fills it:`, err?.message || err);
                return fallback;
            }
        };
        const grouped = sh.groupBy ? groupedAoi(kept, sh.groupBy) : null;
        const [shape, groups] = await Promise.all([
            list(() => compactAoi(sql => this.query(sql), aoi), aoi.sql10, 'the area\u2019s cells'),
            grouped ? list(() => compactGroups(sql => this.query(sql), grouped), grouped.sql, 'each group\u2019s cells') : null,
        ]);
        if (run !== this._shapeRun) return null;
        return this._shapeRow(sh, k, polys, aoi.key, shape, groups, source);
    }

    /** The area's subject row, made current. */
    _shapeRow(sh, k, polys, id, shape, groups, source) {
        this._shapeStatus(null);
        const b = geometryBounds(polys);
        const ft = filterText(sh.filter);
        const row = {
            id, name: ft ? `${sh.name} (${ft})` : sh.name, kind: k.id, shape,
            ...(groups ? { shape_groups: groups, group_by: sh.groupBy } : {}),
            ...(b ? { xmin: b[0], ymin: b[1], xmax: b[2], ymax: b[3] } : {}),
        };
        this._setCurrent(row, source);
        return row;
    }

    /**
     * Call `fn(layerId, filter)` to show an uploaded file's layer filtered as
     * the report filters it: a MapLibre expression, or null for every feature.
     */
    onShapeFilter(fn) {
        this._shapeFilterFns.push(fn);
    }

    _mapFilter(layerId, filter) {
        const calls = [];
        if (this._filteredLayer && this._filteredLayer !== layerId) calls.push([this._filteredLayer, null]);
        const expr = layerId ? filterExpression(filter) : null;
        if (layerId && (expr || this._filteredLayer === layerId)) calls.push([layerId, expr]);
        this._filteredLayer = expr ? layerId : null;
        for (const [id, f] of calls) {
            for (const fn of this._shapeFilterFns) {
                try { fn(id, f); } catch (err) { console.warn('[report] could not filter the upload on the map:', err?.message || err); }
            }
        }
    }

    _attrNote(text) {
        this._attrMsg = text;
        const n = this.attrBox?.querySelector('.report-attr-note');
        if (n) {
            n.textContent = text || '';
            n.hidden = !text;
        }
    }

    /**
     * The uploaded area's columns under the picker: "Only features where" a
     * column has some values or lies in a range, and "Break down by" a column
     * with 2 to MAX_GROUPS values. Rebuilt for a new file or filter column.
     */
    _showShapeAttrs(filterColumn) {
        const box = this.attrBox;
        if (!box) return;
        const sh = this.shape;
        const cols = sh?.columns || [];
        box.hidden = !cols.length;
        box.replaceChildren();
        if (!cols.length) return;
        const doc = this.doc;
        const col = filterColumn !== undefined ? filterColumn : (sh.filter?.column || '');
        const select = (cls, label, first, options, value) => {
            const l = doc.createElement('label');
            l.className = `report-attr ${cls}`;
            const span = doc.createElement('span');
            span.textContent = label;
            const sel = doc.createElement('select');
            for (const [v, t] of [['', first], ...options.map(o => [o, o])]) {
                const o = doc.createElement('option');
                o.value = v;
                o.textContent = t;
                o.selected = v === value;
                sel.appendChild(o);
            }
            l.append(span, sel);
            box.appendChild(l);
            return sel;
        };
        const fsel = select('report-attr-filter', sh.points ? 'Only points where' : 'Only features where', sh.points ? 'every point' : 'every feature', cols.map(c => c.name), col);
        fsel.addEventListener('change', () => {
            this._showShapeAttrs(fsel.value);
            if (!fsel.value && sh.filter) this.setShapeFilter(null);
        });
        const c = cols.find(x => x.name === col);
        if (c) {
            const vals = doc.createElement('div');
            vals.className = 'report-attr-values';
            const f = sh.filter?.column === c.name ? sh.filter : null;
            if (c.type === 'number') {
                const num = (end, text) => {
                    const l = doc.createElement('label');
                    const i = doc.createElement('input');
                    i.type = 'number';
                    i.dataset.end = end;
                    i.placeholder = String(c[end]);
                    i.step = 'any';
                    if (f && Number.isFinite(f[end])) i.value = String(f[end]);
                    l.append(doc.createTextNode(text + ' '), i);
                    vals.appendChild(l);
                    return i;
                };
                const lo = num('min', 'from'), hi = num('max', 'to');
                const apply = () => {
                    const [a, b] = [lo.value === '' ? null : Number(lo.value), hi.value === '' ? null : Number(hi.value)];
                    this.setShapeFilter(a === null && b === null ? null : { column: c.name, ...(a !== null ? { min: a } : {}), ...(b !== null ? { max: b } : {}) });
                };
                lo.addEventListener('change', apply);
                hi.addEventListener('change', apply);
            } else {
                const on = new Set(f ? f.values.map(String) : c.values);
                for (const v of c.values) {
                    const l = doc.createElement('label');
                    const i = doc.createElement('input');
                    i.type = 'checkbox';
                    i.value = v;
                    i.checked = on.has(v);
                    i.addEventListener('change', () => {
                        const keep = [...vals.querySelectorAll('input:checked')].map(x => x.value);
                        this.setShapeFilter(keep.length === c.values.length ? null : { column: c.name, values: keep });
                    });
                    l.append(i, doc.createTextNode(' ' + v));
                    vals.appendChild(l);
                }
            }
            box.appendChild(vals);
        }
        const groupCols = cols.filter(x => x.groups).map(x => x.name);
        if (groupCols.length) {
            const gsel = select('report-attr-group', 'Break down by', 'nothing', groupCols, sh.groupBy || '');
            gsel.addEventListener('change', () => this.setShapeGroupBy(gsel.value || null));
        }
        const note = doc.createElement('p');
        note.className = 'report-attr-note';
        box.appendChild(note);
        this._attrNote(this._attrMsg);
    }

    _shapeStatus(text) {
        this._shapeNote = text;
        this.picker?.setAttribute('aria-busy', String(Boolean(text)));
        this._showKind();
    }

    _setCurrent(row, source) {
        this._picks++;
        // the same area drawn after it was uploaded keeps its cells but takes its new name
        const c = this.current;
        if (c && c.kind === row.kind && c.id === row.id && c.name === row.name && c.shape_groups === row.shape_groups) return;
        // an area chosen otherwise drops the last upload's columns
        if (this.shape && !(row.kind === this.shape.kind && row.shape)) {
            this.shape = null;
            this._mapFilter(null, null);
            this._showShapeAttrs();
        }
        this.current = row;
        if (this.tabs) {
            // the subject's tab is the one whose kinds hold it (core/report.js follows it in the sidebar)
            const tab = this.tabOf(row.kind);
            const moved = tab !== this.tab;
            this.tab = tab;
            this._tabSubjects.set(tab, row);
            if (moved) {
                if (this.kind !== row.kind && this.tabOf(this.kind) !== tab) this._selectKind(row.kind, { notify: true });
                this._emitTab();
            }
        }
        // controls with a `when.kind` show only for that kind of subject
        this._syncContext();
        this._showKind();
        this._showMenu();
        this._showSubject();
        this._rewatchSections();
        this._runAll();
        this._renderAll();
        if (source !== 'start') noteViewNews(this.pane, 'report');
        this._notify(source);
    }

    _notify(source) {
        for (const fn of [...this._listeners]) {
            try { fn(this.current, { source }); } catch (err) { console.error('[report] listener failed:', err); }
        }
    }

    /**
     * The chosen subject's numbers, for the agent: each section's number
     * cards and each strip's rows, as label and formatted value.
     */
    describe() {
        if (!this.current) return null;
        const kind = this.current.kind === REGION ? null : this.kindOf(this.current.kind);
        const out = {
            id: this.current.id,
            name: this.current.name,
            ...(this.kinds.length > 1 || this.spec.subject?.region ? { kind: kind ? kind.singular : (this.spec.subject.region.kind_label || 'Region') } : {}),
            sections: [],
        };
        for (const section of this.spec.sections) {
            const values = [];
            const errors = new Set();
            let loading = false;
            if (!this.applies(section)) continue;
            for (const card of this.cardsOf(section)) {
                const def = this.ext.cards.get(card.type);
                if (def) {
                    // a custom card says what it shows, if it can
                    const fig = this.groups.get(section.id)?.cards.find(c => c.card === card)?.fig;
                    const st = fig && this._custom.get(fig);
                    if (st?.state === 'loading') loading = true;
                    if (def.describe && st?.state === 'ready') {
                        try { values.push(...[].concat(def.describe(card, st.data) || [])); } catch { /* not described */ }
                    }
                    continue;
                }
                const q = section.queries[card.query];
                if (!q) continue;
                const data = this._cardData(section, q);
                if (data.state === 'loading') { loading = true; continue; }
                // a failed query is named, so the agent knows why a number is missing
                if (data.state === 'error') { if (data.error) errors.add(String(data.error)); continue; }
                if (data.state !== 'ready') continue;
                if (card.type === 'number') {
                    const row = data.rows.find(r => !card.row || Object.entries(card.row).every(([k, v]) => String(r[k]) === String(v)));
                    if (!row) continue;
                    const refs = this._refData(section, q, card, data.rows)
                        .map(r => ({ label: r.label, value: r.value ?? pickRow(r.rows || [], card.row)?.[card.field] ?? null }))
                        .filter(r => r.value !== null);
                    values.push({ label: card.label || card.field, value: row[card.field] ?? null, ...(refs.length && { references: refs }) });
                } else if (card.type === 'bar' && card.category !== '__label') {
                    // each bar's value, by its series and category (SchmidtDSE/glen#675)
                    for (const r of data.rows) {
                        for (const sr of card.series || []) {
                            const cat = card.category && data.rows.length > 1 ? `${r[card.category]}: ` : '';
                            values.push({ label: `${cat}${sr.label || sr.field}`, value: r[sr.field] ?? null });
                        }
                    }
                } else if (card.type === 'strip') {
                    for (const r of data.rows) {
                        values.push({
                            label: String(r[card.label || card.key]),
                            value: r[card.value] ?? null,
                            ...(card.rank && r[card.rank] != null && { percentile: Number(r[card.rank]) }),
                        });
                    }
                }
            }
            if (this.waiting(section)) {
                out.sections.push({ id: section.id, label: section.label, not_loaded: true, values: [] });
                continue;
            }
            out.sections.push({ id: section.id, label: section.label, ...(loading && { loading: true }), ...(errors.size && { error: [...errors].join('; ') }), values });
        }
        return out;
    }

    // ── Sections that load when they come into view ────────────────────

    /** Whether a section waits to be seen before it runs (`lazy`, or `report.lazy`). */
    isLazy(section) {
        return Boolean(section.lazy ?? this.spec.report?.lazy);
    }

    /**
     * Whether a section's queries wait: a lazy section not yet in view, or in
     * one-at-a-time mode a menu section not on show. Either runs once loaded
     * for the agent or the saved report (loadSections). The section on show
     * in one-at-a-time mode never waits: choosing its tab asks for it.
     */
    waiting(section) {
        if (this._seen.has(section.id)) return false;
        if (this.oneAtATime() && section.in_menu !== false && section.label) return section.id !== this.shownSections()[0];
        return Boolean(this._io) && this.isLazy(section);
    }

    /**
     * Before the report is saved: in one-at-a-time mode every section is in
     * the saved report, so those not yet run run now, and this resolves once
     * they are in (or after a time). A lazy section not in view stays out.
     */
    async prepareExport(opts) {
        if (!this.oneAtATime() || !this.current) return true;
        return this.settled(opts);
    }

    /** Resolves once the lists a choice among these kinds needs are in. */
    whenListed(kind = null) {
        return Promise.all(this._listsFor(kind).map(k => this._loadList(k.id)));
    }

    /**
     * For the agent (SchmidtDSE/glen#675): run the subject's sections whether
     * or not they are in view, since \`lazy\` saves the reader's scrolling and
     * the agent reads every number, and resolve once none is still loading:
     * true, or false if some still run after \`timeoutMs\`.
     */
    async settled({ timeoutMs = 60000, pollMs = 250 } = {}) {
        this.loadSections();
        const t0 = Date.now();
        for (;;) {
            const d = this.describe();
            if (!d || !d.sections.some(s => s.loading || s.not_loaded)) return true;
            if (Date.now() - t0 >= timeoutMs) return false;
            await new Promise(r => setTimeout(r, pollMs));
        }
    }

    /** Run lazy sections now, seen or not: for the saved report, say. */
    loadSections(ids = this.spec.sections.map(s => s.id)) {
        for (const id of [].concat(ids)) this._seen.add(String(id));
        this._runAll();
        this._renderAll();
    }

    /** Watch the lazy sections, so each runs as it comes within a screen of the view. */
    _watchSections() {
        const win = this.doc.defaultView;
        const lazy = this.spec.sections.filter(sec => this.isLazy(sec) && this.groups?.get(sec.id));
        if (!lazy.length || typeof win?.IntersectionObserver !== 'function') return;
        this._io = new win.IntersectionObserver((entries) => {
            const seen = entries.filter(e => e.isIntersecting).map(e => e.target.dataset.group).filter(id => id && !this._seen.has(id));
            if (!seen.length) return;
            for (const id of seen) this._seen.add(id);
            for (const id of seen) {
                const sec = this.spec.sections.find(x => x.id === id);
                for (const q of Object.values(sec.queries)) this._run(sec, q);
                this._renderSection(sec);
            }
        }, { root: scrollParent(this.pane), rootMargin: '100% 0px' });
        for (const sec of lazy) this._io.observe(this.groups.get(sec.id).group);
    }

    /** A new subject: lazy sections wait again, and those in view run at once. */
    _rewatchSections() {
        if (!this._io) {
            // the sections loaded for the agent or the export were the last subject's
            if (this.oneAtATime()) this._seen.clear();
            return;
        }
        this._seen.clear();
        for (const sec of this.spec.sections) {
            const g = this.isLazy(sec) && this.groups.get(sec.id)?.group;
            if (!g) continue;
            // observing again reports whether it is in view now
            this._io.unobserve(g);
            this._io.observe(g);
        }
    }

    // ── Queries ────────────────────────────────────────────────────────

    _runAll() {
        for (const section of this.spec.sections) {
            for (const q of Object.values(section.queries)) this._run(section, q);
        }
    }

    _run(section, q) {
        const key = `${section.id}/${q.name}`;
        // a query whose cards are all hidden waits until one shows; one no
        // card reads (the Table tab's) runs whenever its section applies
        const readers = section.cards.filter(c => c.query === q.name);
        if (q.peers) {
            // the Table tab ranks the first kind whichever sections are on show,
            // whatever subject is chosen and whether its cards show
            if (!this.applies(section, { menu: false, subject: false })) return;
        } else {
            if (!this.applies(section, { menu: readers.length > 0 })) return;
            if (readers.length && !readers.some(c => this.applies(c))) return;
        }
        // an outside subject's own rows (a peers query's subject_rows) run only
        // while such a subject is chosen: a peer's rows are in the peers query
        if (Object.values(section.queries).some(p => p.subject_rows === q.name) && !(this.current && this.peerId() === null)) {
            this.results.forget(key);
            return;
        }
        // the Table tab ranks with a peers query whether or not its section is in view
        if (this.waiting(section) && !q.peers) {
            this.results.forget(key);
            return;
        }
        this._runRefs(section, q, readers);
        if (this.needsSubject(q) && !this.current) {
            this.results.forget(key);
            return;
        }
        const { changed } = this.results.run(key, {
            fill: () => expand(q.sql, this.tokens(), `query "${q.name}" of section "${section.id}"`),
            exec: (sql) => this.runSql(sql),
            onDone: () => {
                this._renderSection(section);
                this._resultsChanged();
            },
        });
        if (changed) this._renderSection(section);
    }

    _onTokens(changed) {
        const raw = this._rawTokens();
        for (const section of this.spec.sections) {
            for (const q of Object.values(section.queries)) {
                if ([...tokensUsed(q.sql, raw)].some(k => changed.has(k))) this._run(section, q);
            }
        }
    }

    /**
     * A card's data: { state: 'none' | 'loading' | 'error' | 'ready', rows,
     * all, error }. A peers query's rows are filtered to the subject.
     */
    _cardData(section, q) {
        if (this.waiting(section) && !q.peers) return { state: 'waiting' };
        const entry = this.results.get(`${section.id}/${q.name}`);
        if (!entry) return { state: 'none' };
        if (entry.error) return { state: 'error', error: entry.error };
        if (!entry.rows) return { state: 'loading' };
        if (q.peers) {
            if (!this.current) return { state: 'none', all: entry.rows };
            // peers rows are the first kind's: another kind's subject may share an id with one
            const id = this.peerId();
            // a subject outside the peers (a drawn area) brings its own rows, ranked among theirs
            if (id === null && q.subject_rows) {
                const own = this.results.get(`${section.id}/${q.subject_rows}`);
                if (!own || (!own.rows && !own.error)) return { state: 'loading', all: entry.rows };
                if (own.error) return { state: 'error', error: own.error };
                return { state: 'ready', rows: own.rows, all: entry.rows, outsider: true, notComparable: q.not_comparable };
            }
            return { state: 'ready', rows: id === null ? [] : entry.rows.filter(r => String(r[q.id]) === id), all: entry.rows };
        }
        return { state: 'ready', rows: entry.rows };
    }

    /** The peers rows of every peers query, by `section/query`, for the Table tab. */
    peersResults() {
        const out = {};
        for (const section of this.spec.sections) {
            for (const q of Object.values(section.queries)) {
                if (!q.peers) continue;
                const entry = this.results.get(`${section.id}/${q.name}`);
                const own = q.subject_rows && this.current && this.peerId() === null ? this.results.get(`${section.id}/${q.subject_rows}`) : null;
                out[`${section.id}/${q.name}`] = {
                    section, query: q, rows: entry?.rows || null, error: entry?.error || null,
                    // a subject outside the peers, ranked among them in the Table tab (SchmidtDSE/glen#599)
                    ...(own && { subjectRows: own.rows || null }),
                };
            }
        }
        return out;
    }

    // ── The page ───────────────────────────────────────────────────────

    _build(title) {
        const doc = this.doc;
        const { section, body } = panelSection(this.pane, SECTION.REPORT, { title, className: 'report-section' });
        this.section = section;
        this.body = body;

        if (this.spec.subject) {
            // The picker has a section of its own, before Settings, so the
            // reader picks an area and then narrows it with the controls.
            const { body: subjectBody } = panelSection(this.pane, SECTION.SUBJECT, { title: this.spec.subject.label, className: 'report-subject-section' });
            const subj = this.spec.subject;
            const picker = doc.createElement('div');
            picker.className = 'report-picker';
            // The kinds, and the region first, as buttons when there is a choice.
            if (subj.region || this.kinds.length > 1) {
                const row = doc.createElement('div');
                row.className = 'seg report-kinds';
                row.setAttribute('role', 'radiogroup');
                row.setAttribute('aria-label', subj.label);
                this.kindButtons = new Map();
                const add = (id, text) => {
                    const b = doc.createElement('button');
                    b.type = 'button';
                    b.className = 'report-kind';
                    b.setAttribute('role', 'radio');
                    b.dataset.kind = id;
                    b.textContent = text;
                    b.setAttribute('aria-checked', 'false');
                    b.addEventListener('click', () => this.setKind(id));
                    this.kindButtons.set(id, b);
                    row.appendChild(b);
                };
                if (subj.region) add(REGION, subj.region.name);
                for (const k of this.kinds) add(k.id, k.label);
                picker.appendChild(row);
                this.kindRow = row;
            }
            if (this.kinds.some(k => k.pick.includes('list') || k.pick.includes('search'))) {
                const id = 'report-picker-input';
                const label = doc.createElement('label');
                label.className = 'report-picker-label visually-hidden';
                label.htmlFor = id;
                const input = doc.createElement('input');
                input.type = 'search';
                input.id = id;
                input.className = 'report-picker-input';
                input.autocomplete = 'off';
                input.setAttribute('list', 'report-picker-list');
                const list = doc.createElement('datalist');
                list.id = 'report-picker-list';
                input.addEventListener('change', () => {
                    if (!input.value.trim()) {
                        this.clear();
                        input.setCustomValidity('');
                        return;
                    }
                    const k = this.kindOf(this.kind);
                    const found = this.choose(input.value, { kind: k?.id || null });
                    input.setCustomValidity(found.row || found.pending ? '' : `No ${k?.singular || subj.label} is called that.`);
                    input.reportValidity?.();
                });
                // a kind found by search: its matches as the reader types
                let timer = null;
                input.addEventListener('input', () => {
                    const k = this.kindOf(this.kind);
                    if (!k?.search) return;
                    clearTimeout(timer);
                    const text = input.value;
                    timer = setTimeout(async () => {
                        const seq = ++this._searchSeq;
                        let rows = [];
                        try { rows = await this.searchKind(k.id, text); } catch (err) { console.warn(`[report] The ${k.singular} search failed:`, err?.message || err); }
                        if (seq !== this._searchSeq) return;
                        list.replaceChildren(...rows.map(r => {
                            const o = doc.createElement('option');
                            o.value = r.name;
                            if (r.label) o.label = r.label;
                            return o;
                        }));
                    }, 300);
                });
                picker.append(label, input, list);
                this.input = input;
                this.inputLabel = label;
                this.datalist = list;
            }
            // A drawn or uploaded area: buttons that start the draw or
            // uploads plugin, shown when that plugin is on the page.
            if (this.shapeKinds.length) {
                const row = doc.createElement('div');
                row.className = 'panel-actions report-shape-actions';
                this.shapeButtons = new Map();
                const want = new Set(this.shapeKinds.flatMap(k => k.pick));
                for (const [id, text] of [['draw', 'Draw an area'], ['upload', 'Upload a file']]) {
                    if (!want.has(id)) continue;
                    const b = doc.createElement('button');
                    b.type = 'button';
                    b.className = 'panel-btn report-shape-btn';
                    b.dataset.source = id;
                    b.textContent = text;
                    b.addEventListener('click', () => this.shapeSources[id]?.());
                    this.shapeButtons.set(id, b);
                    row.appendChild(b);
                }
                picker.appendChild(row);
                this.shapeRow = row;
                // an upload's columns: a filter on one, and a breakdown by one
                this.attrBox = doc.createElement('div');
                this.attrBox.className = 'report-shape-attrs';
                this.attrBox.hidden = true;
                picker.appendChild(this.attrBox);
            }
            this.hint = doc.createElement('p');
            this.hint.className = 'report-hint';
            picker.appendChild(this.hint);
            subjectBody.appendChild(picker);
            this.picker = picker;

            this.heading = doc.createElement('h4');
            this.heading.className = 'report-subject';
            this.heading.hidden = true;
            body.appendChild(this.heading);
        }
        // The section menu: a chip per section, all on at first, as
        // glen-charts' explorer offers its themes.
        const menu = this.menuSections();
        if (menu.length > 1) {
            const opts = typeof this.spec.report.section_menu === 'object' ? this.spec.report.section_menu : {};
            const wrap = doc.createElement('div');
            wrap.className = 'report-menu';
            const label = doc.createElement('div');
            label.className = 'report-menu-label';
            label.id = 'report-menu-label';
            label.textContent = opts.label || 'Sections';
            const one = this.oneAtATime();
            if (one) wrap.classList.add('report-menu--tabs');
            const row = doc.createElement('div');
            row.className = 'report-menu-chips';
            row.setAttribute('role', one ? 'tablist' : 'group');
            row.setAttribute('aria-labelledby', label.id);
            this.menuButtons = new Map();
            if (one) {
                // arrow keys move between the tabs on offer
                row.addEventListener('keydown', (e) => {
                    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                    if (!step) return;
                    const bs = [...this.menuButtons.values()].filter(b => !b.hidden);
                    const i = bs.indexOf(doc.activeElement);
                    if (i < 0) return;
                    const next = bs[(i + step + bs.length) % bs.length];
                    e.preventDefault();
                    next.focus();
                    next.click();
                });
            }
            for (const sec of menu) {
                const b = doc.createElement('button');
                b.type = 'button';
                b.dataset.section = sec.id;
                if (one) b.setAttribute('role', 'tab');
                if (sec.color) b.style.setProperty('--report-c', sec.color);
                if (sec.blurb) b.title = sec.blurb;
                const dot = doc.createElement('span');
                dot.className = 'report-menu-dot';
                dot.setAttribute('aria-hidden', 'true');
                b.append(dot, doc.createTextNode(sec.label));
                b.addEventListener('click', () => {
                    if (this.oneAtATime()) return this.showSections([sec.id]);
                    const on = new Set(this.shownSections());
                    if (on.has(sec.id)) on.delete(sec.id);
                    else on.add(sec.id);
                    this.showSections([...on]);
                });
                this.menuButtons.set(sec.id, b);
                row.appendChild(b);
            }
            this.menuNote = doc.createElement('p');
            this.menuNote.className = 'report-hint report-menu-note';
            this.menuNote.textContent = 'Choose one or more sections to add them to the report.';
            wrap.append(label, row);
            body.insertBefore(wrap, this.heading || null);
            this.menu = wrap;
        }
        // the report's own buttons (Save report, core/report.js)
        this.actions = doc.createElement('div');
        this.actions.className = 'report-actions';
        body.appendChild(this.actions);
        if (this.menuNote) {
            body.appendChild(this.menuNote);
            this._showMenu();
        }

        this.groups = new Map();
        for (const sec of this.spec.sections) {
            const group = doc.createElement('section');
            group.className = 'report-group';
            group.dataset.group = sec.id;
            if (sec.color) group.style.setProperty('--report-c', sec.color);
            if (sec.label) {
                const h = doc.createElement('h4');
                h.className = 'report-group-title';
                h.textContent = sec.label;
                group.appendChild(h);
            }
            if (sec.blurb) {
                const p = doc.createElement('p');
                p.className = 'report-blurb';
                p.textContent = sec.blurb;
                group.appendChild(p);
            }
            let numbers = null;
            const cards = sec.cards.map(card => {
                // the card every figure has (card-frame.js, SchmidtDSE/glen#669);
                // a chart can be enlarged once it has drawn
                const entry = { card };
                const frame = new CardFrame(doc, {
                    type: card.type,
                    title: card.title,
                    subtitle: card.subtitle,
                    note: card.note,
                    onEnlarge: ENLARGE_TYPES.has(card.type) ? () => this._enlarge(entry) : null,
                });
                frame.canEnlarge(false);
                const fig = frame.el;
                if (card.type === 'number') {
                    if (!numbers) {
                        numbers = doc.createElement('div');
                        numbers.className = 'report-numbers';
                        group.appendChild(numbers);
                    }
                    numbers.appendChild(fig);
                } else {
                    numbers = null;
                    group.appendChild(fig);
                }
                return Object.assign(entry, { frame, fig, body: frame.body });
            });
            if (sec.method) {
                const d = doc.createElement('details');
                d.className = 'report-method';
                const sum = doc.createElement('summary');
                sum.textContent = 'Method';
                const p = doc.createElement('p');
                p.textContent = sec.method;
                d.append(sum, p);
                group.appendChild(d);
            }
            body.appendChild(group);
            this.groups.set(sec.id, { group, cards });
        }
        this._renderAll();

        // Charts are drawn at the body's width: draw again when it changes,
        // as when the Report tab opens or the sidebar is widened.
        const win = doc.defaultView;
        if (win?.ResizeObserver) {
            let width = 0, timer = null;
            new win.ResizeObserver(() => {
                const w = Math.round(body.clientWidth);
                if (!w || Math.abs(w - width) < 8) return;
                width = w;
                clearTimeout(timer);
                timer = setTimeout(() => this._renderAll(), RESIZE_MS);
            }).observe(body);
        }
    }

    /** The picker for the kind on show: its buttons, its list and its hint. */
    _showKind() {
        const subj = this.spec.subject;
        if (!subj) return;
        let shownKinds = 0;
        for (const [id, b] of this.kindButtons || []) {
            b.setAttribute('aria-checked', String(id === this.kind));
            b.hidden = !this._kindOnShow(id);
            if (!b.hidden) shownKinds++;
        }
        // a tab of one kind needs no buttons
        if (this.kindRow) this.kindRow.hidden = shownKinds < 2;
        const k = this.kindOf(this.kind);
        const entry = k ? this.lists.get(k.id) : null;
        this.picker?.setAttribute('aria-busy', String(Boolean((entry && !entry.done) || this._shapeNote)));
        const shape = Boolean(k && isShapePick(k.pick));
        if (this.shapeRow) {
            this.shapeRow.hidden = !shape;
            for (const [id, b] of this.shapeButtons) b.hidden = !(shape && k.pick.includes(id) && typeof this.shapeSources[id] === 'function');
        }
        if (this.input) {
            const searchable = Boolean(k && (k.pick.includes('list') || k.pick.includes('search')));
            this.input.hidden = !searchable;
            this.inputLabel.textContent = k?.singular || subj.label;
            if (searchable) {
                if (entry?.error) {
                    this.input.disabled = true;
                    this.input.placeholder = 'The list did not load';
                } else {
                    this.input.disabled = !entry?.done;
                    this.input.placeholder = entry?.done ? (k.search ? `Search for ${article(k.singular)} ${k.singular} by name` : `Find ${article(k.singular)} ${k.singular}`) : 'Loading the list…';
                }
                this.datalist.replaceChildren(...(entry?.rows || []).map(r => {
                    const o = this.doc.createElement('option');
                    o.value = r.name;
                    return o;
                }));
                // not while the reader is typing in it
                if (this.doc.activeElement !== this.input) this.input.value = this.current?.kind === k.id ? this.current.name : '';
            }
        }
        if (this.hint) {
            this.hint.textContent = this._shapeNote || (k ? (k.hint || (shape ? shapeHint(k, this.shapeSources) : '') || subj.hint || (k.pick.includes('map') ? `${k.pick.includes('list') || k.pick.includes('search') ? 'Or click' : 'Click'} ${article(k.singular)} ${k.singular} on the map.` : '')) : '');
            this.hint.hidden = !this.hint.textContent;
        }
    }

    _showSubject() {
        if (this.input && this.current && this.current.kind === this.kind) this.input.value = this.current.name;
        if (this.heading) {
            this.heading.hidden = !this.current || !this.subjectInTab();
            this.heading.textContent = this.current?.name || '';
        }
    }

    _renderAll() {
        for (const section of this.spec.sections) this._renderSection(section);
    }

    _renderSection(section) {
        const g = this.groups.get(section.id);
        if (!g) return;
        const s = this.spec.subject;
        // in one-at-a-time mode a menu section shows only while it is the one on show
        g.group.hidden = !this.applies(section) || (this.oneAtATime() && section.in_menu !== false && Boolean(section.label) && section.id !== this.shownSections()[0]);
        if (g.group.hidden) return;
        for (const entry of g.cards) {
            const { fig, body, frame } = entry;
            let { card } = entry;
            fig.hidden = !this.applies(card);
            if (fig.hidden) continue;
            // {group}: the column an uploaded area is broken down by
            if (/\{group\}/.test(`${card.title || ''}${card.subtitle || ''}`)) {
                const by = this.current?.group_by || '';
                frame.setText({ title: card.title?.replaceAll('{group}', by), subtitle: card.subtitle?.replaceAll('{group}', by) });
            }
            if (card.series) card = { ...card, series: card.series.filter(x => this.applies(x)) };
            entry.drawn = null;
            const def = this.ext.cards.get(card.type);
            if (def) {
                this._renderCustom(section, card, fig, body, def, frame);
                continue;
            }
            const q = card.query ? section.queries[card.query] : null;
            if (!q) {
                frame.setBusy(false);
                drawFigure(body, card, { rows: [] });
                continue;
            }
            const data = this._cardData(section, q);
            frame.setBusy(data.state === 'loading');
            // a Plot type (line, scatter, histogram) draws once Plot has loaded (SchmidtDSE/glen#669)
            const ready = data.state === 'ready' && figureReady(card.type);
            if (ready && ready !== true) {
                frame.message(cardMessage({ state: 'loading' }, s));
                ready.then(() => this._renderSection(section), (err) => frame.message(`This did not draw: ${err.message}`));
                continue;
            }
            if (data.state === 'ready') {
                const drawData = {
                    rows: data.rows,
                    all: data.all,
                    idField: q.id,
                    subjectName: this.current?.name,
                    plural: s?.plural,
                    references: this._refData(section, q, card, data.rows),
                    ...(data.outsider && { outsider: true, notComparable: data.notComparable }),
                };
                drawFigure(body, card, drawData);
                entry.drawn = { card, data: drawData };
                frame.canEnlarge(data.rows.length > 0);
            } else {
                frame.message(cardMessage(data, s));
            }
        }
    }

    /** A card's figure large, drawn again at the dialog's size from what it last drew. */
    _enlarge(entry) {
        const { drawn, frame } = entry;
        if (!drawn) return;
        openEnlarged(this.doc, {
            title: frame.titleEl.textContent || frame.subtitleEl.textContent,
            draw: (size) => {
                const box = this.doc.createElement('div');
                box.className = 'chart-figure';
                drawFigure(box, drawn.card, drawn.data, size);
                return box;
            },
        });
    }
}

/** The nearest ancestor that scrolls, so a lazy section starts loading a screen before it is in view; null for the page. */
function scrollParent(el) {
    const win = el?.ownerDocument?.defaultView;
    for (let e = el?.parentElement; e && win; e = e.parentElement) {
        const y = win.getComputedStyle(e).overflowY;
        if (y === 'auto' || y === 'scroll') return e;
    }
    return null;
}

function cardMessage(data, subject) {
    if (data.state === 'loading') return 'Loading…';
    if (data.state === 'waiting') return 'Loads when you scroll to it.';
    if (data.state === 'error') return `This did not load: ${data.error}`;
    return subject ? `Choose ${article(subject.label)} ${subject.label} to see this.` : '';
}

/** What the picker says for an area the reader draws or uploads. */
function shapeHint(k, sources) {
    const draw = k.pick.includes('draw') && sources.draw;
    const upload = k.pick.includes('upload') && sources.upload;
    if (draw && upload) return 'Draw an area on the map, or upload a GeoJSON file of polygons or points, or a CSV file of points.';
    if (draw) return 'Draw an area on the map.';
    if (upload) return 'Upload a GeoJSON file of polygons or points, or a CSV file of points.';
    return '';
}

/** "a" or "an" before a word. */
export function article(word) {
    return /^[aeiou]/i.test(String(word || '')) && !/^(eu|uni|use|one)/i.test(word) ? 'an' : 'a';
}

/** A `when`'s keys about the subject (`kind`, `tab`, and a `not` of them), or null with none. */
export function subjectWhen(when) {
    if (!when || typeof when !== 'object') return null;
    const out = {};
    for (const [k, v] of Object.entries(when)) {
        if (SUBJECT_KEYS.includes(k)) out[k] = v;
        else if (k === 'not') {
            const inner = subjectWhen(v);
            if (inner) out.not = inner;
        }
    }
    return Object.keys(out).length ? out : null;
}
