/**
 * report.js — An app's report on the Report tab (SchmidtDSE/glen#572,
 * docs/design/v5-blocks.md): a subject the reader chooses, and sections of
 * cards over the sections' queries.
 *
 * A query marked `peers` returns every subject's rows with an `id` column. It
 * runs once, before a subject is chosen, and a subject's cards show the rows
 * whose id is the subject's, so choosing another subject re-runs nothing.
 * Any other query that uses a subject's tokens (`{{ID}}`, `{{CELLS}}`, a list
 * column) runs when a subject is chosen. Every query re-runs when a control
 * changes a token it uses.
 *
 * Queries run through `ctx.query` (core/run-query.js), at most three at once.
 * A card shows that it is loading with `aria-busy`, which the sidebar's tab
 * shows too (sidebar-tabs.js).
 */

import { panelSection, noteViewNews, SECTION } from './panel-sections.js';
import { expand } from './params.js';
import { resolveTokens, tokensUsed, subjectTokens, findSubject } from './report-config.js';
import { renderCard } from './report-cards.js';
import { escapeHtml } from './chart-format.js';

const RESIZE_MS = 150;

export class Report {
    /**
     * @param {Object} opts
     * @param {Object} opts.spec - loadReport()'s result
     * @param {(sql: string) => Promise<Object[]>} opts.query - ctx.query
     * @param {Object|null} [opts.params] - the controls' ParamBus
     * @param {Element} opts.pane - the layer panel
     * @param {string} [opts.title] - the section's heading
     */
    constructor({ spec, query, params = null, pane, title }) {
        this.spec = spec;
        this.query = query;
        this.params = params;
        this.pane = pane;
        this.subjects = [];
        this.current = null;
        this.listError = null;
        this.results = new Map();
        this._listeners = new Set();
        this._resultListeners = new Set();
        this._waitingFor = null;
        this.doc = pane.ownerDocument;
        this._build(title || spec.subject?.label || 'Report');
        params?.subscribe?.((changed) => this._onTokens(changed));
    }

    /** subscribe(fn) → unsubscribe; fn(row, { source }) when the subject changes. */
    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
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

    /** The tokens queries expand with now. */
    tokens() {
        return resolveTokens(this._rawTokens());
    }

    _rawTokens() {
        return {
            ...this.spec.tokens,
            ...(this.params?.tokens?.() || {}),
            ...subjectTokens(this.current, this.spec.subject?.cells),
        };
    }

    /** Whether a query waits for a subject: it uses a token only a subject gives. */
    needsSubject(q) {
        const bound = { ...this.spec.tokens, ...(this.params?.tokens?.() || {}) };
        const raw = { ...bound, ...(this.spec.subject?.cells && { CELLS: this.spec.subject.cells }) };
        return [...tokensUsed(q.sql, raw)].some(k => !(k in bound));
    }

    /**
     * Load the subject list and run the queries that need no subject. Choose
     * `initial` (an id or name) once the list is in, else the config's default.
     */
    async start({ initial = null } = {}) {
        if (!this.spec.subject) {
            this._runAll();
            return;
        }
        this._setListBusy(true);
        // The list is asked for first, so it is not queued behind the sections.
        let listP;
        try {
            listP = this.query(expand(this.spec.subject.list, this.tokens(), 'the subject list'));
        } catch (err) {
            listP = Promise.reject(err);
        }
        this._runAll();
        try {
            const rows = await listP;
            this.subjects = rows.map(r => ({ ...r, id: String(r.id), name: String(r.name ?? r.id) }));
        } catch (err) {
            this.listError = err.message;
            console.error('[report] Subject list failed:', err);
        }
        this._setListBusy(false);
        this._fillPicker();
        this._resultsChanged();
        const want = initial ?? this._waitingFor ?? this.spec.subject.default;
        if (want != null) this.choose(want, { source: 'start' });
    }

    /**
     * Choose a subject by id or name.
     * @returns {{row: Object|null, matches: Object[]}}
     */
    choose(text, { source = 'reader' } = {}) {
        if (!this.subjects.length && !this.listError) {
            // the list is still loading: choose when it arrives
            this._waitingFor = text;
            return { row: null, matches: [], pending: true };
        }
        const found = findSubject(this.subjects, text);
        if (!found.row) return found;
        if (this.current?.id !== found.row.id) {
            this.current = found.row;
            this._showSubject();
            this._runAll();
            this._renderAll();
            if (source !== 'start') noteViewNews(this.pane, 'report');
            for (const fn of [...this._listeners]) {
                try { fn(this.current, { source }); } catch (err) { console.error('[report] listener failed:', err); }
            }
        }
        return found;
    }

    /**
     * The chosen subject's numbers, for the agent: each section's number
     * cards and each strip's rows, as label and formatted value.
     */
    describe() {
        if (!this.current) return null;
        const out = { id: this.current.id, name: this.current.name, sections: [] };
        for (const section of this.spec.sections) {
            const values = [];
            let loading = false;
            for (const card of section.cards) {
                const q = section.queries[card.query];
                if (!q) continue;
                const data = this._cardData(section, q);
                if (data.state === 'loading') { loading = true; continue; }
                if (data.state !== 'ready') continue;
                if (card.type === 'number') {
                    const row = data.rows.find(r => !card.row || Object.entries(card.row).every(([k, v]) => String(r[k]) === String(v)));
                    if (row) values.push({ label: card.label || card.field, value: row[card.field] ?? null });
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
            out.sections.push({ id: section.id, label: section.label, ...(loading && { loading: true }), values });
        }
        return out;
    }

    // ── Queries ────────────────────────────────────────────────────────

    _runAll() {
        for (const section of this.spec.sections) {
            for (const q of Object.values(section.queries)) this._run(section, q);
        }
    }

    _run(section, q) {
        const key = `${section.id}/${q.name}`;
        if (this.needsSubject(q) && !this.current) {
            this.results.delete(key);
            return;
        }
        let sql;
        try {
            sql = expand(q.sql, this.tokens(), `query "${q.name}" of section "${section.id}"`);
        } catch (err) {
            this.results.set(key, { sql: null, rows: null, error: err.message });
            this._renderSection(section);
            return;
        }
        const prev = this.results.get(key);
        if (prev && prev.sql === sql) return;
        const entry = { sql, rows: null, error: null };
        this.results.set(key, entry);
        this.query(sql).then(
            rows => { entry.rows = rows; },
            err => { entry.error = err.message; },
        ).then(() => {
            if (this.results.get(key) !== entry) return;
            this._renderSection(section);
            this._resultsChanged();
        });
        this._renderSection(section);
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
        const entry = this.results.get(`${section.id}/${q.name}`);
        if (!entry) return { state: 'none' };
        if (entry.error) return { state: 'error', error: entry.error };
        if (!entry.rows) return { state: 'loading' };
        if (q.peers) {
            if (!this.current) return { state: 'none', all: entry.rows };
            const id = this.current.id;
            return { state: 'ready', rows: entry.rows.filter(r => String(r[q.id]) === id), all: entry.rows };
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
                out[`${section.id}/${q.name}`] = { section, query: q, rows: entry?.rows || null, error: entry?.error || null };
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
            const s = this.spec.subject;
            const picker = doc.createElement('div');
            picker.className = 'report-picker';
            const pick = new Set(s.pick);
            if (pick.has('list') || pick.has('search')) {
                const id = 'report-picker-input';
                const label = doc.createElement('label');
                label.className = 'report-picker-label visually-hidden';
                label.htmlFor = id;
                label.textContent = s.label;
                const input = doc.createElement('input');
                input.type = 'search';
                input.id = id;
                input.className = 'report-picker-input';
                input.autocomplete = 'off';
                input.placeholder = `Find ${article(s.label)} ${s.label}`;
                input.setAttribute('list', 'report-picker-list');
                const list = doc.createElement('datalist');
                list.id = 'report-picker-list';
                input.addEventListener('change', () => {
                    const found = this.choose(input.value);
                    input.setCustomValidity(found.row || found.pending || !input.value ? '' : `No ${s.label} is called that.`);
                    input.reportValidity?.();
                });
                picker.append(label, input, list);
                this.input = input;
                this.datalist = list;
            }
            const hint = doc.createElement('p');
            hint.className = 'report-hint';
            hint.textContent = s.hint || (pick.has('map') ? `Or click ${article(s.label)} ${s.label} on the map.` : '');
            if (hint.textContent) picker.appendChild(hint);
            body.appendChild(picker);

            this.heading = doc.createElement('h4');
            this.heading.className = 'report-subject';
            this.heading.hidden = true;
            body.appendChild(this.heading);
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
                const fig = doc.createElement('figure');
                fig.className = `report-card report-card--${card.type}`;
                if (card.title) {
                    const t = doc.createElement('figcaption');
                    t.className = 'report-card-title';
                    t.textContent = card.title;
                    fig.appendChild(t);
                }
                if (card.subtitle) {
                    const st = doc.createElement('p');
                    st.className = 'report-card-subtitle';
                    st.textContent = card.subtitle;
                    fig.appendChild(st);
                }
                const b = doc.createElement('div');
                b.className = 'report-card-body';
                fig.appendChild(b);
                if (card.note) {
                    const n = doc.createElement('p');
                    n.className = 'report-card-note';
                    n.textContent = card.note;
                    fig.appendChild(n);
                }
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
                return { card, fig, body: b };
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

    _setListBusy(busy) {
        if (this.input) {
            this.input.disabled = busy;
            if (busy) this.input.placeholder = 'Loading the list…';
            else this.input.placeholder = `Find ${article(this.spec.subject.label)} ${this.spec.subject.label}`;
        }
        this.section.querySelector('.report-picker')?.setAttribute('aria-busy', String(busy));
    }

    _fillPicker() {
        if (this.datalist) {
            this.datalist.replaceChildren(...this.subjects.map(r => {
                const o = this.doc.createElement('option');
                o.value = r.name;
                return o;
            }));
        }
        if (this.listError && this.input) {
            this.input.disabled = true;
            this.input.placeholder = 'The list did not load';
        }
    }

    _showSubject() {
        if (this.input && this.current) this.input.value = this.current.name;
        if (this.heading) {
            this.heading.hidden = !this.current;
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
        for (const { card, fig, body } of g.cards) {
            const q = card.query ? section.queries[card.query] : null;
            if (!q) {
                fig.setAttribute('aria-busy', 'false');
                renderCard(body, card, { rows: [] });
                continue;
            }
            const data = this._cardData(section, q);
            fig.setAttribute('aria-busy', String(data.state === 'loading'));
            if (data.state === 'ready') {
                renderCard(body, card, {
                    rows: data.rows,
                    all: data.all,
                    idField: q.id,
                    subjectName: this.current?.name,
                    plural: s?.plural,
                });
            } else {
                body.innerHTML = `<p class="report-card-empty">${escapeHtml(cardMessage(data, s))}</p>`;
            }
        }
    }
}

function cardMessage(data, subject) {
    if (data.state === 'loading') return 'Loading…';
    if (data.state === 'error') return `This did not load: ${data.error}`;
    return subject ? `Choose ${article(subject.label)} ${subject.label} to see this.` : '';
}

/** "a" or "an" before a word. */
export function article(word) {
    return /^[aeiou]/i.test(String(word || '')) && !/^(eu|uni|use|one)/i.test(word) ? 'an' : 'a';
}
