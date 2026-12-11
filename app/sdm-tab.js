/**
 * sdm-tab.js — The SDM tab (SchmidtDSE/glen#585): choose a species from GBIF
 * or OBIS, or use an uploaded file of points, fit a species distribution
 * model on the hexsdm server, and see its suitability, range and
 * cross-validation, with its overlap with protected areas and with the IUCN
 * range when the app gives those datasets. Ported from global-30x30's /sdm/
 * page (sdm/app.js); the rules with no DOM are in sdm.js.
 *
 * Everything it reaches comes through `env`, which core/plugins/sdm.js builds
 * from the extension API: the server's tools through `ctx.callTool`, SQL
 * through `ctx.query`, uploaded files from the uploads plugin. See
 * docs/design/v5-extensions.md.
 */

import { fmt, escapeHtml } from './chart-format.js';
import {
    DOMAIN_TYPES, countries, scenarioLabel, viewBox, buildSpec, domainSpec, linkSpec,
    uploadOccurrences, presenceColumn, speciesLookupSql, previewSql, landCheckSql,
    iucnFindSql, pickIucn, iucnCellsSql, iucnAgreementSql, protectedShareSql, pythonCode, rCode,
} from './sdm.js';

const VIRIDIS = ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'];
const RANGE_COLOR = '#bd0026';
const OCC_COLOR = '#1f4e9c';
const IUCN_COLOR = '#e66101';
const LAYERS = ['sdm-range-line', 'sdm-range', 'sdm-suit', 'sdm-occ', 'sdm-iucn'];

const esc = escapeHtml;

/**
 * @typedef {Object} SdmEnv
 * @property {(name: string, args?: Object) => Promise<string>} callTool - ctx.callTool
 * @property {(sql: string) => Promise<Object[]>} query - ctx.query
 * @property {Object|null} map - the MapLibre map
 * @property {() => Promise<Object>} loadH3 - h3-js
 * @property {Object} options - the plugin's options, normalized
 * @property {() => string} serverUrl - the SDM server's address, for the code to refit
 * @property {(spec: string|null) => void} setLink - keeps a request in the page's link
 * @property {() => void} [openUpload] - opens the uploads plugin's file picker
 * @property {() => boolean} [canUpload] - whether the page has the uploads plugin
 * @property {() => void} [news] - marks the tab while it is closed
 * @property {(url: string) => Promise<Object>} [fetchJson]
 */

export class SdmTab {
    /**
     * @param {HTMLElement} pane - the tab's pane (ctx.addTab)
     * @param {SdmEnv} env
     */
    constructor(pane, env) {
        this.pane = pane;
        this.env = env;
        this.o = env.options;
        this.doc = pane.ownerDocument;
        this.fetchJson = env.fetchJson || (url => fetch(url).then(r => (r.status === 204 ? [] : r.json())));
        this.state = {
            realm: 'land', source: this.o.gbif ? 'gbif' : 'upload', species: null, upload: null,
            iucn: null, result: null, view: 'current', running: false, domain: 'buffer', covs: null,
            layerOn: { suit: true, range: true, occ: true, iucn: true },
        };
        this.seq = { search: 0, preview: 0, iucn: 0 };
        this._build();
        // a box from a link holds until the reader moves the map
        env.map?.on?.('moveend', e => { if (e?.originalEvent) this.state._bbox = null; });
    }

    $(sel) { return this.pane.querySelector(sel); }

    _build() {
        const o = this.o;
        const sources = [
            o.obis ? '<button role="radio" aria-checked="false" data-src="obis" hidden>OBIS records</button>' : '',
            o.gbif ? '<button role="radio" aria-checked="true" data-src="gbif">GBIF records</button>' : '',
            '<button role="radio" aria-checked="false" data-src="upload">Uploaded points</button>',
        ].join('');
        this.pane.classList.add('sdm-tab');
        this.pane.innerHTML = `
            ${o.obis ? `<div class="sdm-seg sdm-realm" role="radiogroup" aria-label="Realm">
                <button role="radio" aria-checked="true" data-realm="land">Land species</button>
                <button role="radio" aria-checked="false" data-realm="marine">Marine species</button></div>` : ''}
            <section class="sdm-step"><h4>Occurrences</h4>
                <div class="sdm-seg sdm-source" role="radiogroup" aria-label="Occurrence source">${sources}</div>
                <div class="sdm-search" data-panel="search">
                    <input class="sdm-species" type="search" autocomplete="off" spellcheck="false" aria-label="Species"
                        placeholder="Scientific or common name, e.g. Lynx pardinus or Iberian lynx">
                    <ul class="sdm-results" role="listbox" hidden></ul>
                    <div class="sdm-help sdm-species-help">${esc(o.gbif?.note || 'Names are checked against the GBIF snapshot the model reads.')}</div>
                </div>
                <div class="sdm-upload" data-panel="upload" hidden></div>
                ${o.iucn ? `<label class="sdm-check"><input type="checkbox" class="sdm-iucn-on" checked> Compare with the IUCN Red List range, when there is one</label>
                <div class="sdm-help sdm-iucn-help" hidden></div>` : ''}
            </section>
            <section class="sdm-step"><h4>Study area</h4>
                <div class="sdm-seg sdm-domain" role="radiogroup" aria-label="Study area"></div>
                <div class="sdm-domain-opts"></div>
            </section>
            <section class="sdm-step"><h4>Methods</h4>
                <div class="sdm-checks sdm-algos"><span class="sdm-help">Loading the server's methods…</span></div>
                <label class="sdm-check"><input type="checkbox" class="sdm-ensemble" checked> Combine into an ensemble weighted by cross-validated AUC</label>
            </section>
            <section class="sdm-step"><h4>Predictors</h4><div class="sdm-checks sdm-covs"></div></section>
            <section class="sdm-step"><h4>Future climate</h4>
                <select class="sdm-scenario" aria-label="Future climate"><option value="">None (current climate only)</option></select>
            </section>
            <details class="sdm-step sdm-advanced"><summary>Advanced</summary>
                <div class="sdm-adv">
                    <label>Background sampling <select class="sdm-bias"><option value="">Uniform</option><option value="target_group">Target group (corrects for observer effort)</option></select></label>
                    <label>Background cells <input class="sdm-bg-n" type="number" min="1000" max="100000" step="1000" value="20000"></label>
                    <label>H3 resolution <select class="sdm-resolution"><option value="">Auto</option><option>8</option><option>7</option><option>6</option><option>5</option></select></label>
                    <label>Range threshold <select class="sdm-threshold"><option value="maxSSS">maxSSS</option><option value="p10">10th percentile</option><option value="mtp">Minimum training presence</option></select></label>
                    <label>Max coordinate uncertainty (m) <input class="sdm-max-unc" type="number" min="10" step="100" value="1000"></label>
                    <label>Records from year <input class="sdm-min-year" type="number" min="1800" max="2100" placeholder="any"></label>
                    <label class="sdm-check"><input type="checkbox" class="sdm-allow-off"> <span class="sdm-allow-off-label">Fit even if most records are offshore (models only the land cells)</span></label>
                </div>
            </details>
            <div class="sdm-run-row">
                <button type="button" class="sdm-run" disabled>Fit model</button>
                <span class="sdm-status" aria-live="polite"></span>
            </div>
            <div class="sdm-intro">
                <p>Choose a species or upload points, then fit a model. The fit runs on the
                ${o.methods_url ? `<a href="${esc(o.methods_url)}" target="_blank" rel="noopener">hexsdm</a>` : 'hexsdm'} server:
                regional species take under a minute, continent-wide ranges several minutes, and an identical request returns its stored result at once.</p>
                <p>Suitability is relative habitat suitability from presence-only data. Cross-validation compares presences with background cells, not surveyed absences, so the modelled range is a potential distribution, not a confirmed one.</p>
            </div>
            <div class="sdm-out"></div>`;
        this._wire();
        this._renderDomain();
        this.setSource(this.state.source);
    }

    _wire() {
        const p = this.pane;
        p.querySelectorAll('.sdm-source button').forEach(b => b.addEventListener('click', () => this.setSource(b.dataset.src)));
        p.querySelectorAll('.sdm-realm button').forEach(b => b.addEventListener('click', () => this.setRealm(b.dataset.realm)));
        const input = this.$('.sdm-species');
        let timer = null;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            this.state.species = null;
            this._updateRun();
            const q = input.value.trim();
            if (q.length < 3) { this.$('.sdm-results').hidden = true; return; }
            timer = setTimeout(() => this._search(q), 350);
        });
        this.doc.addEventListener('click', e => { if (!e.target.closest?.('.sdm-search')) this.$('.sdm-results').hidden = true; });
        this.$('.sdm-iucn-on')?.addEventListener('change', () => this._findIucn(this._speciesName()));
        this.$('.sdm-run').addEventListener('click', () => this.fit());
        this.$('.sdm-ensemble').addEventListener('change', () => this._updateRun());
        for (const cls of ['.sdm-max-unc', '.sdm-min-year']) {
            this.$(cls).addEventListener('change', () => { if (this._searchSource() && this.state.species) this._preview(); });
        }
    }

    // ── Settings ─────────────────────────────────────────────────────────

    /** Load the server's methods, predictors and scenarios. */
    async loadOptions() {
        try {
            const [algos, covs] = await Promise.all([
                this.env.callTool('list_sdm_algorithms', {}).then(JSON.parse),
                this.env.callTool('list_covariate_layers', {}).then(JSON.parse),
            ]);
            const defaults = new Set(algos.default || []);
            this.$('.sdm-algos').innerHTML = Object.entries(algos.algorithms || {})
                .filter(([id]) => id !== 'ensemble')
                .map(([id, a]) => `<label class="sdm-check" title="${esc(a.summary)} (${esc(a.reference)})">
                    <input type="checkbox" name="sdm-algo" value="${esc(id)}" ${defaults.has(id) ? 'checked' : ''}>
                    <span>${esc(id)}<small>${esc(a.data)}, ${esc(a.speed)}</small></span></label>`).join('');
            this.pane.querySelectorAll('input[name="sdm-algo"]').forEach(i => i.addEventListener('change', () => this._updateRun()));
            this.state.covs = covs;
            this._renderCovariates();
            this.$('.sdm-scenario').insertAdjacentHTML('beforeend', (covs.future_scenarios || [])
                .map(s => `<option value="${esc(s)}">${esc(scenarioLabel(s))}</option>`).join(''));
            this.ready = true;
        } catch (err) {
            this.$('.sdm-algos').innerHTML = '';
            this._status(`Could not reach the SDM server: ${err.message}`, true);
        }
        this._updateRun();
    }

    _renderCovariates(selected) {
        const c = this.state.covs;
        if (!c) return;
        const marine = this.state.realm === 'marine';
        const on = new Set(selected || (marine ? c.marine_default : c.default) || []);
        this.$('.sdm-covs').innerHTML = Object.entries((marine ? c.marine_layers : c.layers) || {})
            .map(([id, l]) => `<label class="sdm-check" title="${esc(l.description)}">
                <input type="checkbox" name="sdm-cov" value="${esc(id)}" ${on.has(id) ? 'checked' : ''}>
                <span>${esc(id.replace(/_/g, ' '))}<small>${esc((l.columns || []).join(', '))}</small></span></label>`).join('');
        this.pane.querySelectorAll('input[name="sdm-cov"]').forEach(i => i.addEventListener('change', () => this._updateRun()));
    }

    _renderDomain() {
        const s = this.state;
        const marine = s.realm === 'marine';
        if (marine && !['buffer', 'bbox'].includes(s.domain)) s.domain = 'buffer';
        const seg = this.$('.sdm-domain');
        seg.innerHTML = DOMAIN_TYPES.filter(d => !marine || ['buffer', 'bbox'].includes(d.id))
            .map(d => `<button role="radio" aria-checked="${s.domain === d.id}" data-d="${d.id}">${d.label}</button>`).join('');
        seg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { s.domain = b.dataset.d; s._bbox = null; this._renderDomain(); }));
        const opts = this.$('.sdm-domain-opts');
        if (s.domain === 'buffer') {
            opts.innerHTML = `<label>Buffer <input class="sdm-buffer" type="number" min="10" max="2000" step="10" value="${Number(s._buffer) || 100}"> km around the occupied cells</label>`;
        } else if (s.domain === 'country') {
            this._countries ??= countries();
            opts.innerHTML = `<select class="sdm-country" aria-label="Country">${this._countries.map(c =>
                `<option value="${c.code}" ${c.code === (s._country || 'ES') ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`;
        } else if (s.domain === 'region') {
            opts.innerHTML = `<label>ISO 3166-2 code <input class="sdm-region" type="text" size="8" value="${esc(s._region || 'US-CA')}" placeholder="US-CA"></label>`;
        } else {
            opts.innerHTML = '<span class="sdm-help">Fits inside the area shown on the map.</span>';
        }
        if (marine) {
            opts.insertAdjacentHTML('beforeend', `<label class="sdm-depth">Depth <input class="sdm-depth-min" type="number" min="0" step="10" placeholder="0"> to
                <input class="sdm-depth-max" type="number" min="0" step="10" placeholder="any"> m (sea-floor depth; optional)</label>`);
        }
    }

    _domain() {
        const s = this.state;
        const v = cls => this.$(cls)?.value;
        let bbox = s._bbox || null;
        if (s.domain === 'bbox' && !bbox && this.env.map) {
            const b = this.env.map.getBounds();
            bbox = viewBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        }
        return domainSpec({
            type: s.domain, bufferKm: v('.sdm-buffer'), country: v('.sdm-country'), region: v('.sdm-region'), bbox,
            depth: s.realm === 'marine' ? [v('.sdm-depth-min'), v('.sdm-depth-max')] : null,
        });
    }

    setRealm(realm) {
        const s = this.state;
        s.realm = realm;
        const marine = realm === 'marine';
        this.pane.querySelectorAll('.sdm-realm button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.realm === realm)));
        const obis = this.$('.sdm-source [data-src="obis"]');
        const gbif = this.$('.sdm-source [data-src="gbif"]');
        if (obis) obis.hidden = !marine;
        if (gbif) gbif.hidden = marine;
        const sc = this.$('.sdm-scenario');
        sc.disabled = marine;
        if (marine) sc.value = '';
        this.$('.sdm-allow-off-label').textContent = marine
            ? 'Fit even if most records lack marine predictors (land, or outside the depth range)'
            : 'Fit even if most records are offshore (models only the land cells)';
        this.$('.sdm-species').placeholder = marine
            ? 'Scientific or common name, e.g. Posidonia oceanica or loggerhead turtle'
            : 'Scientific or common name, e.g. Lynx pardinus or Iberian lynx';
        this._renderCovariates();
        this._renderDomain();
        // an app may offer OBIS and no GBIF: land species then come only from uploads
        if (s.source !== 'upload') this.setSource(marine ? 'obis' : (this.o.gbif ? 'gbif' : 'upload'));
    }

    // ── Occurrences: a species, or uploaded points ───────────────────────

    _searchSource() { return this.state.source === 'gbif' || this.state.source === 'obis'; }

    _speciesName() {
        const s = this.state;
        return this._searchSource() ? s.species?.name || null : s.upload?.label || null;
    }

    setSource(src) {
        const s = this.state;
        // GBIF and OBIS name species differently, so a species does not carry over
        if (src !== s.source && src !== 'upload' && s.source !== 'upload') {
            s.species = null;
            this.$('.sdm-species').value = '';
        }
        s.source = src;
        this.pane.querySelectorAll('.sdm-source button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.src === src)));
        this.$('[data-panel="search"]').hidden = !this._searchSource();
        this.$('[data-panel="upload"]').hidden = src !== 'upload';
        if (src === 'upload') {
            this._renderUpload();
            this._setOverlay('sdm-occ', null);
        } else if (s.species) {
            this._preview();
        } else {
            this._setOverlay('sdm-occ', null);
        }
        this._findIucn(this._speciesName());
        this._updateRun();
    }

    async _search(q) {
        const seq = ++this.seq.search;
        const ul = this.$('.sdm-results');
        ul.hidden = false;
        ul.innerHTML = '<li class="sdm-empty">Searching…</li>';
        try {
            const hits = this.state.source === 'obis' ? await this._lookupWorms(q) : await this._lookupGbif(q);
            if (seq !== this.seq.search) return;
            ul.innerHTML = hits.length
                ? hits.map((h, i) => `<li role="option" data-i="${i}"><span><i>${esc(h.name)}</i>${h.common ? ` — ${esc(h.common)}` : ''}</span><small>${esc(h.cls || '')}</small></li>`).join('')
                : `<li class="sdm-empty">${this.state.source === 'obis' ? 'No marine species of that name in WoRMS.' : 'No species of that name in the GBIF snapshot.'}</li>`;
            ul.querySelectorAll('li[data-i]').forEach(li => li.addEventListener('click', () => this.chooseSpecies(hits[+li.dataset.i])));
        } catch (err) {
            if (seq === this.seq.search) ul.innerHTML = `<li class="sdm-empty">Search failed: ${esc(err.message)}</li>`;
        }
    }

    /** GBIF's vernacular and scientific matches, kept to names in the snapshot. */
    async _lookupGbif(q) {
        const names = new Map();
        const urls = [
            `https://api.gbif.org/v1/species/search?q=${encodeURIComponent(q)}&qField=VERNACULAR&rank=SPECIES&limit=20`,
            `https://api.gbif.org/v1/species/suggest?q=${encodeURIComponent(q)}&rank=SPECIES&limit=10`,
        ];
        for (const r of await Promise.allSettled(urls.map(u => this.fetchJson(u)))) {
            if (r.status !== 'fulfilled') continue;
            for (const row of (Array.isArray(r.value) ? r.value : r.value?.results || [])) {
                const name = row.species || row.canonicalName;
                if (!name || !/^\S+ \S+$/.test(name)) continue;
                const common = (row.vernacularNames || []).find(v => v.language === 'eng')?.vernacularName;
                const prev = names.get(name) || {};
                names.set(name, { common: prev.common || common, cls: prev.cls || row.class });
            }
        }
        const rows = await this.env.query(speciesLookupSql(this.o.gbif, [...names.keys()], q));
        return rows.map(r => ({ name: r.species, ...(names.get(r.species) || {}) }));
    }

    /** Marine species from WoRMS, which OBIS uses, resolved to accepted names. */
    async _lookupWorms(q) {
        const base = 'https://www.marinespecies.org/rest';
        const urls = [`${base}/AphiaRecordsByName/${encodeURIComponent(q)}?like=true&marine_only=true`,
            `${base}/AphiaRecordsByVernacular/${encodeURIComponent(q)}?like=true`];
        const seen = new Map();
        for (const r of await Promise.allSettled(urls.map(u => this.fetchJson(u)))) {
            if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
            for (const a of r.value) {
                if (a.rank !== 'Species' || !a.valid_AphiaID || !a.valid_name) continue;
                if (a.isMarine === 0 && a.isBrackish !== 1) continue;
                if (!seen.has(a.valid_AphiaID)) seen.set(a.valid_AphiaID, { name: a.valid_name, aphiaid: a.valid_AphiaID, cls: a.class || a.order || '' });
            }
        }
        return [...seen.values()].slice(0, 12);
    }

    chooseSpecies(sp) {
        this.state.species = sp;
        this.$('.sdm-species').value = sp.name;
        this.$('.sdm-results').hidden = true;
        this.$('.sdm-species-help').innerHTML = `<span class="sdm-chosen"><i>${esc(sp.name)}</i>${sp.common ? `, ${esc(sp.common)}` : ''}</span> <span class="sdm-occ-summary">· counting records…</span>`;
        this._updateRun();
        this._preview();
        this._findIucn(sp.name);
    }

    /** The records the server will fit, on the map and counted. */
    async _preview() {
        const s = this.state;
        const seq = ++this.seq.preview;
        this.pane.querySelectorAll('.sdm-land-warn').forEach(e => e.remove());
        const filters = { maxUncertainty: Number(this.$('.sdm-max-unc').value) || 1000, minYear: Number(this.$('.sdm-min-year').value) || null };
        const el = () => this.$('.sdm-occ-summary');
        try {
            const rows = await this.env.query(previewSql(this.o, { source: s.source, name: s.species.name, aphiaid: s.species.aphiaid, ...filters }));
            if (seq !== this.seq.preview || !this._searchSource()) return;
            const kept = rows.reduce((a, r) => a + Number(r.n || 0), 0), dropped = rows.reduce((a, r) => a + Number(r.n_drop || 0), 0);
            s.occLegend = `${s.source === 'obis' ? 'OBIS' : 'GBIF'} records kept by the filters (${fmt(kept, 'int')})`;
            const h3 = await this.env.loadH3();
            const fc = { type: 'FeatureCollection', features: rows.filter(r => r.n > 0).map(r => {
                const [lat, lng] = h3.cellToLatLng(r.cell);
                return { type: 'Feature', properties: { n: Number(r.n) }, geometry: { type: 'Point', coordinates: [lng, lat] } };
            }) };
            this._setOverlay('sdm-occ', fc, { type: 'circle', paint: {
                'circle-color': OCC_COLOR, 'circle-opacity': 0.75, 'circle-stroke-color': '#fff', 'circle-stroke-width': 0.6,
                'circle-radius': ['interpolate', ['linear'], ['ln', ['+', 1, ['get', 'n']]], 0, 2.5, 7, 9],
            } });
            if (el()) {
                el().textContent = rows.length
                    ? `· ${fmt(kept, 'int')} usable records` + (dropped ? `, ${fmt(dropped, 'int')} more with coordinate uncertainty over ${fmt(filters.maxUncertainty, 'int')} m (${fmt(dropped / (kept + dropped), 'pct')})` : '')
                    : '· no records for this species';
            }
            if (!s.result) this._fitTo(fc);
            if (s.source === 'gbif' && s.realm === 'land' && this.o.land) this._checkLand(seq, filters);
        } catch (err) {
            if (seq === this.seq.preview && el()) el().textContent = `· record preview failed: ${err.message.slice(0, 120)}`;
        }
    }

    async _checkLand(seq, filters) {
        try {
            const [row] = await this.env.query(landCheckSql(this.o, { name: this.state.species.name, ...filters }));
            if (seq !== this.seq.preview || !row?.cells) return;
            const share = row.land / row.cells;
            if (share >= 0.8) return;
            const warn = this.doc.createElement('div');
            warn.className = `sdm-land-warn${share < 0.5 ? ' sdm-err' : ''}`;
            warn.textContent = share < 0.5
                ? `Only ${fmt(share, 'pct')} of this species' occupied cells are on land. The predictors are all terrestrial, so the server will refuse the fit: this looks like a marine or largely offshore species.`
                : `${fmt(1 - share, 'pct')} of this species' occupied cells are offshore; the model describes only the land part of its distribution.`;
            this.$('.sdm-species-help').after(warn);
        } catch { /* the server checks the same when fitting */ }
    }

    /** A point file from the uploads plugin (`geojson-read`) becomes the records on offer. */
    setUpload(rec) {
        if (rec?.kind !== 'point') return;
        const attrs = rec.attributes || [];
        this.state.uploadRec = rec;
        this.state.uploadOpts = { presence: presenceColumn(attrs), column: '', value: '' };
        this._applyUpload();
        if (this.state.source !== 'upload') this.env.news?.();
        else this._renderUpload();
    }

    _applyUpload() {
        const s = this.state;
        const rec = s.uploadRec;
        if (!rec) { s.upload = null; return; }
        const u = s.uploadOpts;
        try {
            const occ = uploadOccurrences(rec.geojson?.features, { presence: u.presence || null, only: u.column ? { column: u.column, value: u.value } : null });
            s.upload = { ...occ, file: rec.displayName || 'uploaded points', label: u.column ? u.value : (rec.displayName || '') };
            s.uploadError = null;
        } catch (err) {
            s.upload = null;
            s.uploadError = err.message;
        }
    }

    _renderUpload() {
        const box = this.$('[data-panel="upload"]');
        const s = this.state;
        const rec = s.uploadRec;
        const open = this.env.openUpload && (this.env.canUpload?.() ?? true) ? '<button type="button" class="sdm-upload-btn">Upload a file</button>' : '';
        if (!rec) {
            box.innerHTML = `${open}<div class="sdm-help">A GeoJSON file of points, or a CSV file with longitude and latitude columns (such as a GBIF download), up to 50,000 points. A column such as <code>presence</code> with 0 marks a true absence.</div>`;
        } else {
            const attrs = (rec.attributes || []).filter(a => a.type !== 'json');
            const u = s.uploadOpts;
            const values = u.column ? [...new Set((rec.geojson?.features || []).map(f => f.properties?.[u.column]).filter(v => v !== null && v !== undefined && v !== '').map(String))].sort().slice(0, 500) : [];
            const opt = (v, label, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(label)}</option>`;
            box.innerHTML = `${open}
                <div class="sdm-help"><b>${esc(rec.displayName || 'Uploaded points')}</b>: ${s.upload
                    ? `${fmt(s.upload.points.length, 'int')} presence points${s.upload.absences.length ? ` and ${fmt(s.upload.absences.length, 'int')} absences` : ''}.`
                    : `<span class="sdm-err">${esc(s.uploadError || '')}</span>`}</div>
                <label>Absences marked by <select class="sdm-presence"><option value="">none (all are presences)</option>${attrs.map(a => opt(a.name, `${a.name} = 0`, a.name === u.presence)).join('')}</select></label>
                <label>Only points where <select class="sdm-only-col"><option value="">every point</option>${attrs.map(a => opt(a.name, a.name, a.name === u.column)).join('')}</select>
                ${u.column ? `is <select class="sdm-only-val">${values.map(v => opt(v, v, v === u.value)).join('')}</select>` : ''}</label>`;
            const change = (patch) => { Object.assign(u, patch); this._applyUpload(); this._renderUpload(); this._findIucn(this._speciesName()); this._updateRun(); };
            box.querySelector('.sdm-presence').addEventListener('change', e => change({ presence: e.target.value }));
            box.querySelector('.sdm-only-col').addEventListener('change', e => {
                const col = e.target.value;
                const first = col ? [...new Set((rec.geojson?.features || []).map(f => f.properties?.[col]).filter(v => v !== null && v !== undefined && v !== '').map(String))].sort()[0] || '' : '';
                change({ column: col, value: first });
            });
            box.querySelector('.sdm-only-val')?.addEventListener('change', e => change({ value: e.target.value }));
        }
        box.querySelector('.sdm-upload-btn')?.addEventListener('click', () => this.env.openUpload());
    }

    // ── The IUCN range ───────────────────────────────────────────────────

    async _findIucn(name) {
        if (!this.o.iucn) return;
        const seq = ++this.seq.iucn;
        const s = this.state;
        s.iucn = null;
        const help = this.$('.sdm-iucn-help');
        this._setOverlay('sdm-iucn', null);
        if (!this.$('.sdm-iucn-on').checked || !name) { help.hidden = true; return; }
        help.hidden = false;
        help.textContent = 'Looking for an IUCN range map…';
        try {
            const rows = await this.env.query(iucnFindSql(this.o.iucn, name));
            if (seq !== this.seq.iucn) return;
            const hit = pickIucn(rows, name);
            if (!hit) {
                help.textContent = rows.length
                    ? `No IUCN range under this name; the same epithet appears as ${rows.map(r => r.sci_name).join(', ')}.`
                    : 'No IUCN range map for this species.';
                return;
            }
            s.iucn = hit;
            const words = `IUCN range: ${hit.sci_name}${hit.common ? ` (${hit.common})` : ''}${hit.cat ? `, Red List ${hit.cat}` : ''}`
                + (hit.sci_name === name ? '' : ', matched on the species epithet under another genus.');
            help.textContent = `${words} Loading its outline…`;
            const cells = await this.env.query(iucnCellsSql(this.o.iucn, hit.id_no));
            if (seq !== this.seq.iucn) return;
            const h3 = await this.env.loadH3();
            const poly = h3.cellsToMultiPolygon(cells.map(c => c.cell), true);
            this._setOverlay('sdm-iucn', { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: poly } },
                { type: 'line', paint: { 'line-color': IUCN_COLOR, 'line-width': 1.8, 'line-dasharray': [2, 1.5] } });
            help.textContent = words;
        } catch (err) {
            if (seq === this.seq.iucn) help.textContent = `IUCN lookup failed: ${err.message.slice(0, 120)}`;
        }
    }

    // ── Fitting ──────────────────────────────────────────────────────────

    _checked(name) {
        return [...this.pane.querySelectorAll(`input[name="${name}"]:checked`)].map(i => i.value);
    }

    /** The fit_sdm request the settings make, or null without occurrences. */
    spec() {
        const s = this.state;
        if (this._searchSource() ? !s.species : !s.upload) return null;
        const v = cls => this.$(cls).value;
        return buildSpec({
            source: s.source, realm: s.realm, species: s.species, upload: s.upload,
            maxUncertainty: Number(v('.sdm-max-unc')) || 1000, minYear: Number(v('.sdm-min-year')) || null,
            algorithms: this._checked('sdm-algo'), covariates: this._checked('sdm-cov'),
            ensemble: this.$('.sdm-ensemble').checked, domain: this._domain(),
            bias: v('.sdm-bias'), backgroundN: Number(v('.sdm-bg-n')) || 20000,
            resolution: Number(v('.sdm-resolution')) || null, threshold: v('.sdm-threshold'),
            scenario: v('.sdm-scenario'), allowOff: this.$('.sdm-allow-off').checked,
        });
    }

    /** Put a request from a link back into the settings; false when this app cannot fit it. */
    applySpec(spec) {
        const s = this.state;
        const src = spec.occurrences?.obis ? 'obis' : 'gbif';
        if (!this.o[src]) return false;
        if (spec.realm === 'marine') this.setRealm('marine');
        this.setSource(src);
        const g = spec.occurrences?.[src] || {};
        if (g.max_uncertainty_m) this.$('.sdm-max-unc').value = g.max_uncertainty_m;
        if (g.min_year) this.$('.sdm-min-year').value = g.min_year;
        if (g.species) this.chooseSpecies({ name: g.species, aphiaid: g.aphiaid });
        const setChecks = (name, vals) => vals && this.pane.querySelectorAll(`input[name="${name}"]`).forEach(i => { i.checked = vals.includes(i.value); });
        setChecks('sdm-algo', spec.algorithms);
        if (spec.covariates) this._renderCovariates(spec.covariates.filter(c => typeof c === 'string'));
        if (spec.ensemble === false) this.$('.sdm-ensemble').checked = false;
        const d = spec.domain || { type: 'buffer' };
        s.domain = d.type;
        s._buffer = d.buffer_km; s._country = d.country; s._region = d.region;
        // the linked box exactly, so the request (and its stored run) matches
        if (d.type === 'bbox' && Array.isArray(d.bbox)) {
            s._bbox = d.bbox;
            this.env.map?.fitBounds([[d.bbox[0], d.bbox[1]], [d.bbox[2], d.bbox[3]]], { duration: 0 });
        }
        this._renderDomain();
        if (spec.background?.bias) this.$('.sdm-bias').value = spec.background.bias;
        if (spec.background?.n) this.$('.sdm-bg-n').value = spec.background.n;
        if (spec.resolution) this.$('.sdm-resolution').value = spec.resolution;
        if (spec.threshold) this.$('.sdm-threshold').value = spec.threshold;
        if (spec.project_to) this.$('.sdm-scenario').value = spec.project_to;
        if (spec.allow_offshore || spec.allow_onshore) this.$('.sdm-allow-off').checked = true;
        this._updateRun();
        return true;
    }

    _updateRun() {
        const algos = this._checked('sdm-algo');
        this.$('.sdm-ensemble').disabled = algos.length < 2;
        const s = this.state;
        const have = this._searchSource() ? Boolean(s.species) : Boolean(s.upload);
        this.$('.sdm-run').disabled = s.running || !this.ready || !have || !algos.length || !this._checked('sdm-cov').length;
    }

    _status(text, err = false) {
        const el = this.$('.sdm-status');
        el.textContent = text;
        el.classList.toggle('sdm-err', err);
    }

    /** Fit the model the settings describe, waiting for a long fit, and show it. */
    async fit() {
        const spec = this.spec();
        if (!spec) return null;
        const s = this.state;
        this.env.setLink(linkSpec(spec));
        s.running = true;
        this._updateRun();
        // what this fit is of, as chosen now: the reader may pick another species while it runs
        const of = { label: this._label(), source: this._sourceLabel(), base: this._baseLabel(), iucn: s.iucn, records: this._searchSource() };
        const status = this.$('.sdm-status');
        status.setAttribute('aria-busy', 'true');
        const t0 = Date.now();
        const tick = setInterval(() => this._status(`Fitting… ${Math.round((Date.now() - t0) / 1000)} s`), 1000);
        this._status('Fitting…');
        try {
            let r = JSON.parse(await this.env.callTool('fit_sdm', spec));
            while (r.status === 'running') r = JSON.parse(await this.env.callTool('get_sdm_result', { run_id: r.run_id, wait_seconds: 60 }));
            if (r.status !== 'done') throw new Error(r.error || `fit ${r.status}`);
            const secs = Math.round((Date.now() - t0) / 1000);
            this._status(r.cached || secs < 3 ? 'Done (stored result).' : `Done in ${secs} s.`);
            s.result = r;
            s.spec = spec;
            s.of = of;
            s.view = 'current';
            this.$('.sdm-intro').hidden = true;
            this._showLayers(r.artifacts.map_layers);
            const bb = r.domain?.bbox;
            if (bb && this.env.map) this.env.map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 30 });
            this._renderResults(spec, r, of);
            this.env.news?.();
            if (this.o.protected_areas?.length) {
                this.env.query(protectedShareSql(this.o.protected_areas, r))
                    .then(rows => this._renderProtected({ rows }), err => this._renderProtected({ error: err.message }));
            }
            if (of.iucn) {
                this.env.query(iucnAgreementSql(this.o.iucn, r, of.iucn.id_no))
                    .then(([row]) => this._renderIucn(row), err => this._renderIucn({ error: err.message }));
            }
            return r;
        } catch (err) {
            this._status(`Failed: ${String(err.message).slice(0, 300)}`, true);
            return null;
        } finally {
            clearInterval(tick);
            status.removeAttribute('aria-busy');
            s.running = false;
            this._updateRun();
        }
    }

    // ── The map ──────────────────────────────────────────────────────────

    _setOverlay(id, data, layer) {
        const map = this.env.map;
        if (!map) return;
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
        if (data) {
            map.addSource(id, { type: 'geojson', data });
            map.addLayer({ id, source: id, ...layer });
        }
        this._applyVisibility();
    }

    _showLayers(layers) {
        const map = this.env.map;
        if (!map || !layers) return;
        for (const id of ['sdm-range-line', 'sdm-range', 'sdm-suit']) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of ['sdm-range', 'sdm-suit']) if (map.getSource(id)) map.removeSource(id);
        // under the records and the IUCN outline, whichever was drawn first
        const order = (map.getStyle?.()?.layers || []).map(l => l.id);
        const before = ['sdm-occ', 'sdm-iucn'].filter(id => map.getLayer(id))
            .sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
        map.addSource('sdm-suit', { type: 'geojson', data: layers.suitability.geojson_url });
        map.addLayer({ id: 'sdm-suit', type: 'fill', source: 'sdm-suit', paint: {
            'fill-color': ['interpolate', ['linear'], ['get', layers.suitability.value_column || 'suitability'],
                ...VIRIDIS.flatMap((c, i) => [i / (VIRIDIS.length - 1), c])],
            'fill-opacity': 0.75 } }, before);
        map.addSource('sdm-range', { type: 'geojson', data: layers.range.geojson_url });
        map.addLayer({ id: 'sdm-range', type: 'fill', source: 'sdm-range', paint: { 'fill-color': RANGE_COLOR, 'fill-opacity': 0.45 } }, before);
        map.addLayer({ id: 'sdm-range-line', type: 'line', source: 'sdm-range', paint: { 'line-color': RANGE_COLOR, 'line-width': 1 } }, before);
        this._applyVisibility();
    }

    _applyVisibility() {
        const map = this.env.map;
        if (!map) return;
        const on = this.state.layerOn;
        const key = { 'sdm-suit': 'suit', 'sdm-range': 'range', 'sdm-range-line': 'range', 'sdm-occ': 'occ', 'sdm-iucn': 'iucn' };
        for (const id of LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on[key[id]] ? 'visible' : 'none');
    }

    _fitTo(fc) {
        let w = 180, s = 90, e = -180, n = -90;
        const walk = c => { if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
        for (const f of fc.features) walk(f.geometry.coordinates);
        if (w < e && this.env.map) this.env.map.fitBounds([[w, s], [e, n]], { padding: 40, maxZoom: 8 });
    }

    // ── Results ──────────────────────────────────────────────────────────

    _label() {
        return this._speciesName() || 'Uploaded records';
    }

    _sourceLabel() {
        const s = this.state;
        return s.source === 'obis' ? 'OBIS records' : s.source === 'gbif' ? 'GBIF records' : `uploaded records (${s.upload?.file || ''})`;
    }

    _baseLabel() {
        return this.state.realm === 'marine' ? '2010s ocean conditions' : '1981–2010 climate';
    }

    _renderResults(spec, r, of) {
        const s = this.state;
        const cv = r.cv_metrics || {};
        const final = r.final_model;
        const models = Object.keys(cv).filter(m => !m.startsWith('_'));
        const proj = r.projection;
        const a = r.artifacts || {};
        const tile = (label, value, note = '') => `<div class="sdm-tile"><div class="sdm-tile-label">${label}</div><div class="sdm-tile-value">${value}</div>${note ? `<div class="sdm-tile-note">${note}</div>` : ''}</div>`;
        const regions = (list, title) => (list?.length ? `<h4>${title}</h4><table class="sdm-table">
            <tr><th>Region</th><th class="n">Suitable km²</th><th class="n">Share</th></tr>
            ${list.map(x => `<tr><td>${esc(x.region)}${x.country ? ` <small>${esc(x.country)}</small>` : ''}</td><td class="n">${fmt(x.suitable_km2, 'int')}</td><td class="n">${fmt(x.share_of_range, 'pct')}</td></tr>`).join('')}</table>` : '');
        const toggle = (key, label, c) => `<button type="button" class="sdm-layer-btn" data-layer="${key}" aria-pressed="${s.layerOn[key]}" style="--c:${c}">${label}</button>`;
        const out = this.$('.sdm-out');
        out.innerHTML = `
            <div class="sdm-card">
                <h3><i>${esc(of.label)}</i></h3>
                <p class="sdm-blurb">${esc(final)} model at H3 resolution ${Number(r.resolution)}, ${fmt(r.occurrences?.presence_cells_at_res, 'int')} presence cells from ${fmt(r.occurrences?.records, 'int')} ${esc(of.source)}.</p>
                <div class="sdm-map-row">
                    ${a.map_layers_future ? `<span>Climate</span>
                        <button type="button" class="sdm-view-btn" data-view="current" aria-pressed="true">${esc(of.base)}</button>
                        <button type="button" class="sdm-view-btn" data-view="future" aria-pressed="false">${esc(scenarioLabel(proj?.scenario || ''))}</button>` : ''}
                    <span>Show</span>${toggle('suit', 'Suitability', '#21918c')}${toggle('range', 'Range', RANGE_COLOR)}
                    ${of.records ? toggle('occ', 'Records', OCC_COLOR) : ''}${of.iucn ? toggle('iucn', 'IUCN range', IUCN_COLOR) : ''}
                </div>
                <div class="sdm-legend"><span>Suitability</span><span class="sdm-ramp">${VIRIDIS.map(c => `<i style="background:${c}"></i>`).join('')}</span><span>0 low – 1 high</span>
                    <span class="sdm-swatch" style="background:${RANGE_COLOR}"></span><span>Modelled range (threshold ${fmt(r.threshold?.value, 'num2')})</span></div>
                <div class="sdm-tiles">
                    ${tile('Cross-validated AUC', fmt(cv[final]?.auc, 'num2'), 'presences vs background')}
                    ${tile('Suitable area', `${fmt(r.suitable_area_km2, 'compact')} km²`, esc(of.base))}
                    ${this.o.protected_areas?.length ? tile(esc(this.o.protected_label || 'In protected areas'), '<span class="sdm-pa-current sdm-skeleton">00%</span>', 'share of the modelled range') : ''}
                </div>
                ${proj ? `<div class="sdm-tiles">
                    ${tile(esc(scenarioLabel(proj.scenario)), `${fmt(proj.suitable_area_km2, 'compact')} km²`, 'suitable area')}
                    ${tile('Gained / lost', `+${fmt(proj.gained_km2, 'compact')} / −${fmt(proj.lost_km2, 'compact')}`, 'km² of range')}
                    ${this.o.protected_areas?.length ? tile('Future range protected', '<span class="sdm-pa-future sdm-skeleton">00%</span>', `${fmt(proj.cells_extrapolated, 'int')} cells extrapolated`) : ''}
                </div>` : ''}
                ${of.iucn ? `<h4>Agreement with the IUCN range (${esc(of.iucn.sci_name)})</h4>
                <div class="sdm-tiles">
                    ${tile('Modelled range inside the IUCN range', '<span class="sdm-iucn-a sdm-skeleton">00%</span>')}
                    ${tile('IUCN range modelled as suitable', '<span class="sdm-iucn-b sdm-skeleton">00%</span>', 'within the study area')}
                    ${tile('AUC against the IUCN range', '<span class="sdm-iucn-auc sdm-skeleton">0.00</span>', 'threshold-free')}
                </div>
                <p class="sdm-blurb">The IUCN range is an expert-drawn current distribution; the model shows potential habitat, which can reach well beyond where a species lives now.</p>` : ''}
                <h4>Cross-validation (${esc(cv._blocks?.folds ?? 5)} spatial folds)</h4>
                <table class="sdm-table"><tr><th>Model</th><th class="n">AUC</th><th class="n">TSS</th><th class="n">Boyce</th><th class="n">Weight</th></tr>
                ${models.map(m => `<tr class="${m === final ? 'sdm-final' : ''}"><td>${esc(m)}</td><td class="n">${fmt(cv[m].auc, 'num2')}</td><td class="n">${fmt(cv[m].tss, 'num2')}</td><td class="n">${fmt(cv[m].boyce, 'num2')}</td><td class="n">${r.ensemble_weights?.[m] !== undefined ? fmt(r.ensemble_weights[m], 'num2') : ''}</td></tr>`).join('')}
                </table>
                ${regions(r.range_by_region, 'Where the range lies')}
                ${proj ? regions(proj.range_by_region, `Where the range lies, ${esc(scenarioLabel(proj.scenario))}`) : ''}
                ${r.top_covariates?.length ? `<h4>Most important predictors</h4><p class="sdm-blurb">${r.top_covariates.map(esc).join(', ')}</p>` : ''}
                <h4>Notes</h4>
                <ul class="sdm-notes">${[r.occurrences?.uncertainty_note, ...(r.notes || [])].filter(Boolean).map(n => `<li>${esc(n)}</li>`).join('')}</ul>
                <h4>Files and code</h4>
                <div class="sdm-links">
                    ${[['map', 'Full-resolution viewer'], ['predictions_parquet', 'predictions.parquet'], ['projection_parquet', 'projection.parquet'], ['range_geojson', 'range.geojson'], ['summary', 'summary.json']]
                        .filter(([k]) => /^https:\/\//.test(a[k] || '')).map(([k, l]) => `<a href="${esc(a[k])}" target="_blank" rel="noopener">${l}</a>`).join('')}
                </div>
                <div class="sdm-seg sdm-code-seg" role="radiogroup" aria-label="Code">
                    <button role="radio" aria-checked="false" data-lang="python">Python</button>
                    <button role="radio" aria-checked="false" data-lang="r">R</button>
                    <button role="radio" aria-checked="false" data-lang="json">Request</button>
                </div>
                <pre class="sdm-code" hidden></pre>
            </div>`;
        out.querySelectorAll('.sdm-layer-btn').forEach(b => b.addEventListener('click', () => {
            s.layerOn[b.dataset.layer] = !s.layerOn[b.dataset.layer];
            b.setAttribute('aria-pressed', String(s.layerOn[b.dataset.layer]));
            this._applyVisibility();
        }));
        out.querySelectorAll('.sdm-view-btn').forEach(b => b.addEventListener('click', () => {
            s.view = b.dataset.view;
            out.querySelectorAll('.sdm-view-btn').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
            this._showLayers(s.view === 'future' ? a.map_layers_future : a.map_layers);
        }));
        const url = this.env.serverUrl();
        const code = { python: () => pythonCode(spec, url), r: () => rCode(spec, url), json: () => JSON.stringify(spec, null, 2) };
        const pre = out.querySelector('.sdm-code');
        out.querySelectorAll('.sdm-code-seg button').forEach(b => b.addEventListener('click', () => {
            const open = b.getAttribute('aria-checked') !== 'true';
            out.querySelectorAll('.sdm-code-seg button').forEach(x => x.setAttribute('aria-checked', String(open && x === b)));
            pre.hidden = !open;
            pre.textContent = open ? code[b.dataset.lang]() : '';
        }));
    }

    /**
     * The tab's part of the export (core/export-parts.js): the fitted model
     * as a section (app/sdm-export.js), once there is one.
     * @param {Object} [opts] - { pageUrl, now }
     */
    exportPart({ pageUrl = () => (typeof location !== 'undefined' ? location.href : '') } = {}) {
        return {
            ready: () => Boolean(this.state.result && this.state.spec),
            sections: async () => {
                const { sdmTurn, cardFigure } = await import('./sdm-export.js');
                const s = this.state;
                if (!s.result || !s.spec) return [];
                this._exportTurns = [sdmTurn({ spec: s.spec, result: s.result, of: s.of || {} }, {
                    serverUrl: this.env.serverUrl(),
                    methodsUrl: this.o.methods_url,
                    pageUrl: pageUrl(),
                    figure: cardFigure(this.$('.sdm-card')),
                })];
                return this._exportTurns;
            },
            turns: () => this._exportTurns || [],
        };
    }

    _renderProtected(share) {
        for (const which of ['current', 'future']) {
            const el = this.$(`.sdm-pa-${which}`);
            if (!el) continue;
            el.classList.remove('sdm-skeleton');
            const row = share.rows?.find(x => x.scenario === which);
            el.textContent = row && Number(row.cells) ? fmt(row.protected_cells / row.cells, 'pct') : '—';
            if (share.error) el.title = share.error;
        }
    }

    _renderIucn(row) {
        const ok = row && !row.error && Number(row.model_cells);
        const set = (cls, v) => { const el = this.$(cls); if (el) { el.classList.remove('sdm-skeleton'); el.textContent = v; if (row?.error) el.title = row.error; } };
        set('.sdm-iucn-a', ok ? fmt(row.both_cells / row.model_cells, 'pct') : '—');
        set('.sdm-iucn-b', ok && Number(row.iucn_cells) ? fmt(row.both_cells / row.iucn_cells, 'pct') : '—');
        set('.sdm-iucn-auc', ok && row.auc !== null ? fmt(row.auc, 'num2') : '—');
    }
}
