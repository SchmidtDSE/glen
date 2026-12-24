/**
 * control-panel.js — The Settings section of the side panel, which draws an
 * app's params as controls (SchmidtDSE/glen#426). The markup and its styles
 * are glen-charts' settings controls: pill buttons, a slider over clickable
 * stops, a two-handle range over the same stops, and a menu for long lists.
 * A control that takes several picks is toggle pills, or past eight options
 * a menu with a checklist, grouped, and a filter box past twelve.
 * A span of numbers (min, max, step) is a slider with no stops, or a box to
 * type in, which shows base plus difference when the control has a base.
 * It goes first in the layer panel, in the floating and sidebar layouts alike,
 * and shares the section with the map's filter sliders and players
 * (settings-section.js).
 *
 * The panel only shows and sets values; the ParamBus (params.js) holds them.
 * A slider or range sets its value when the handle is released, not while it
 * is dragged, so a drag costs one query. A control the agent sets, or a
 * drill-down whose `when` stops matching, redraws here from the bus.
 */

import { optionValue, optionLabel, controlKind, paramDefault, paramValueLabel, rangeValue, optionGroups, toggleValue, toggleGroup, isNumberParam, numberValue, shownNumber } from './params.js';
import { settingsList, refreshSettings, SETTING } from './settings-section.js';

/** Past this many stops, label only every few, so the labels do not collide. */
const MAX_STOP_LABELS = 7;

/** Past this many options, a menu's checklist has a filter box. */
const FILTER_AT = 12;

export class ControlPanel {
    /**
     * @param {import('./params.js').ParamBus} bus
     * @param {Object} opts
     * @param {Element} opts.mount - the layer panel; the section goes first in it
     * @param {Document} [opts.doc]
     */
    constructor(bus, { mount, doc } = {}) {
        this.bus = bus;
        this.doc = doc || mount?.ownerDocument || (typeof document !== 'undefined' ? document : null);
        this.rows = new Map();   // param id → { row, sync }
        this.section = null;
        if (!this.doc || !mount) return;
        // the params' rows share the Settings section with the map's own controls
        const list = settingsList(this.doc, mount);
        this.section = list.parentElement;
        this.list = this.doc.createElement('div');
        this.list.className = 'param-rows';
        this.list.style.order = String(SETTING.PARAMS);
        list.prepend(this.list);
        const offTokens = bus.subscribe(() => this.sync());
        const offContext = bus.onContext?.(() => this.sync());
        this._unsub = () => { offTokens(); offContext?.(); };
        // one listener for every menu control: a click elsewhere closes an open menu
        this._closeMenus = (e) => {
            for (const m of this.list.querySelectorAll('details.param-menu[open]')) if (!m.contains(e.target)) m.open = false;
        };
        this.doc.addEventListener('click', this._closeMenus);
        this.render();
    }

    /** Rebuild every control, after one is added, changed or removed. */
    render() {
        if (!this.section) return;
        this.list.replaceChildren();
        this.rows.clear();
        for (const p of this.bus.params) {
            const built = this._build(p);
            this.list.appendChild(built.row);
            this.rows.set(p.id, built);
        }
        this.sync();
    }

    /** Show each control's value, and hide drill-downs that do not apply. */
    sync() {
        if (!this.section) return;
        for (const p of this.bus.params) {
            const r = this.rows.get(p.id);
            if (!r) continue;
            r.row.hidden = !this.bus.active(p);
            r.sync(this.bus.values[p.id]);
        }
        refreshSettings(this.doc, this.section);
    }

    destroy() {
        this._unsub?.();
        if (this._closeMenus) this.doc.removeEventListener('click', this._closeMenus);
        this.list?.remove();
        if (this.section) refreshSettings(this.doc, this.section);
    }

    _build(p) {
        const d = this.doc;
        const name = p.label || p.id;
        const row = d.createElement('div');
        row.className = 'param';
        row.dataset.paramId = p.id;
        const head = d.createElement('div');
        head.className = 'param-head';
        const label = d.createElement('span');
        label.className = 'step-label';
        label.textContent = name;
        const readout = d.createElement('span');
        readout.className = 'param-value';
        head.append(label, readout);
        row.appendChild(head);
        const set = (v) => this.bus.set(p.id, v);
        const values = (p.options || []).map(optionValue);
        const indexOf = (v) => values.findIndex(x => String(x) === String(v));
        const kind = controlKind(p);
        let sync;

        if (isNumberParam(p)) {
            sync = this._numberControl(p, { row, name, readout, set, box: kind === 'number' });
        } else if (kind === 'pills' || kind === 'menu') {
            const has = (v, x) => (v || []).some(y => String(y) === String(x));
            const cur = () => this.bus.values[p.id];
            if (kind === 'pills') {
                const box = d.createElement('div');
                box.className = 'param-pills';
                box.setAttribute('role', 'group');
                box.setAttribute('aria-label', name);
                const pills = [];
                for (const g of optionGroups(p)) {
                    let seg = box;
                    if (g.group) {
                        const head = d.createElement('button');
                        head.type = 'button';
                        head.className = 'param-group-btn';
                        head.textContent = g.group;
                        head.addEventListener('click', () => set(toggleGroup(p, cur(), g.group)));
                        box.appendChild(head);
                    }
                    seg = d.createElement('div');
                    seg.className = 'seg';
                    box.appendChild(seg);
                    for (const o of g.options) {
                        const b = d.createElement('button');
                        b.type = 'button';
                        b.textContent = optionLabel(p, o);
                        b.addEventListener('click', () => set(toggleValue(p, cur(), optionValue(o))));
                        seg.appendChild(b);
                        pills.push([optionValue(o), b]);
                    }
                }
                row.appendChild(box);
                readout.hidden = true;
                sync = (v) => pills.forEach(([x, b]) => b.setAttribute('aria-pressed', String(has(v, x))));
            } else {
                const menu = d.createElement('details');
                menu.className = 'param-menu';
                const summary = d.createElement('summary');
                summary.className = 'param-menu-btn';
                summary.setAttribute('aria-label', name);
                const panel = d.createElement('div');
                panel.className = 'param-menu-panel';
                let filter = null;
                if (p.options.length > FILTER_AT) {
                    filter = d.createElement('input');
                    filter.type = 'search';
                    filter.className = 'param-menu-filter';
                    filter.placeholder = 'Filter';
                    filter.setAttribute('aria-label', `Filter ${name}`);
                    panel.appendChild(filter);
                }
                const list = d.createElement('div');
                list.className = 'param-menu-list';
                panel.appendChild(list);
                const boxes = [];
                const groups = [];
                for (const g of optionGroups(p)) {
                    let head = null;
                    if (g.group) {
                        head = d.createElement('button');
                        head.type = 'button';
                        head.className = 'param-group-btn';
                        head.addEventListener('click', () => set(toggleGroup(p, cur(), g.group)));
                        list.appendChild(head);
                    }
                    const items = g.options.map(o => {
                        const label = d.createElement('label');
                        label.className = 'param-menu-item';
                        const cb = d.createElement('input');
                        cb.type = 'checkbox';
                        cb.addEventListener('change', () => {
                            set(toggleValue(p, cur(), optionValue(o)));
                            // a toggle the control refuses (the last pick, or the lone "any") changes no token, so no sync follows
                            sync(cur());
                        });
                        label.append(cb, d.createTextNode(optionLabel(p, o)));
                        list.appendChild(label);
                        boxes.push([optionValue(o), cb]);
                        return { label, text: optionLabel(p, o).toLowerCase() };
                    });
                    groups.push({ g, head, items });
                }
                filter?.addEventListener('input', () => {
                    const t = filter.value.trim().toLowerCase();
                    for (const { g, head, items } of groups) {
                        const inGroup = Boolean(t && g.group && g.group.toLowerCase().includes(t));
                        let any = false;
                        for (const it of items) {
                            it.label.hidden = Boolean(t) && !inGroup && !it.text.includes(t);
                            any ||= !it.label.hidden;
                        }
                        if (head) head.hidden = !any;
                    }
                });
                menu.append(summary, panel);
                row.appendChild(menu);
                readout.hidden = true;
                sync = (v) => {
                    summary.textContent = paramValueLabel(p, v);
                    boxes.forEach(([x, cb]) => { cb.checked = has(v, x); });
                    for (const { g, head } of groups) {
                        if (!head) continue;
                        const n = g.options.filter(o => has(v, optionValue(o))).length;
                        head.textContent = n ? `${g.group} (${n} of ${g.options.length})` : g.group;
                    }
                };
            }
        } else if (kind === 'segmented') {
            const group = d.createElement('div');
            group.className = 'seg';
            group.setAttribute('role', 'radiogroup');
            group.setAttribute('aria-label', name);
            const buttons = p.options.map((o) => {
                const b = d.createElement('button');
                b.type = 'button';
                b.setAttribute('role', 'radio');
                b.textContent = optionLabel(p, o);
                b.addEventListener('click', () => set(optionValue(o)));
                group.appendChild(b);
                return b;
            });
            row.appendChild(group);
            readout.hidden = true;
            sync = (v) => buttons.forEach((b, i) => b.setAttribute('aria-checked', String(String(values[i]) === String(v))));
        } else if (kind === 'select') {
            const sel = d.createElement('select');
            sel.className = 'param-select';
            sel.setAttribute('aria-label', name);
            p.options.forEach((o, i) => {
                const opt = d.createElement('option');
                opt.value = String(i);
                opt.textContent = optionLabel(p, o);
                sel.appendChild(opt);
            });
            sel.addEventListener('change', () => set(values[Number(sel.value)]));
            row.appendChild(sel);
            readout.hidden = true;
            sync = (v) => { sel.value = String(indexOf(v)); };
        } else if (kind === 'slider') {
            const wrap = d.createElement('div');
            wrap.className = 'param-slider';
            wrap.style.setProperty('--n', String(values.length));
            const input = rangeInput(d, values.length, name);
            const stops = stopButtons(d, p);
            wrap.append(input, stops.el);
            // the readout follows the handle; the value is set on release
            input.addEventListener('input', () => { readout.textContent = paramValueLabel(p, values[Number(input.value)]); });
            input.addEventListener('change', () => set(values[Number(input.value)]));
            stops.buttons.forEach((b, i) => b.addEventListener('click', () => set(values[i])));
            row.appendChild(wrap);
            sync = (v) => {
                const i = indexOf(v);
                input.value = String(i);
                readout.textContent = paramValueLabel(p, v);
                stops.buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
            };
        } else {
            // range: two handles on one track over the stops, low never past high
            const n = values.length;
            const wrap = d.createElement('div');
            wrap.className = 'param-span';
            wrap.style.setProperty('--n', String(n));
            wrap.style.setProperty('--last', String(Math.max(1, n - 1)));
            const track = d.createElement('div');
            track.className = 'pr-track';
            const fill = d.createElement('div');
            fill.className = 'pr-fill';
            const lo = rangeInput(d, n, `${name}: from`);
            const hi = rangeInput(d, n, `${name}: to`);
            track.append(fill, lo, hi);
            const stops = stopButtons(d, p);
            wrap.append(track, stops.el);
            row.appendChild(wrap);
            const mark = (a, z) => {
                wrap.style.setProperty('--lo', String(a));
                wrap.style.setProperty('--hi', String(z));
                // both handles at the last stop: the "from" handle on top, so it can move left
                wrap.classList.toggle('lo-top', a === z && z === n - 1);
                stops.buttons.forEach((b, i) => {
                    b.setAttribute('aria-pressed', String(i === a || i === z));
                    b.classList.toggle('in-range', i > a && i < z);
                });
                readout.textContent = paramValueLabel(p, [values[a], values[z]]);
            };
            const value = () => [values[Number(lo.value)], values[Number(hi.value)]];
            lo.addEventListener('input', () => { if (+lo.value > +hi.value) lo.value = hi.value; mark(+lo.value, +hi.value); });
            hi.addEventListener('input', () => { if (+hi.value < +lo.value) hi.value = lo.value; mark(+lo.value, +hi.value); });
            lo.addEventListener('change', () => set(value()));
            hi.addEventListener('change', () => set(value()));
            // clicking a stop moves the nearer handle
            stops.buttons.forEach((b, i) => b.addEventListener('click', () => {
                const a = +lo.value, z = +hi.value;
                if (i < a || (i <= z && i - a <= z - i && i !== z)) lo.value = String(i); else hi.value = String(i);
                set(value());
            }));
            sync = (v) => {
                const r = rangeValue(p, v) || [values[0], values[n - 1]];
                const a = indexOf(r[0]), z = indexOf(r[1]);
                lo.value = String(a);
                hi.value = String(z);
                mark(a, z);
            };
        }
        return { row, sync };
    }

    /** A span of numbers: a slider, or a box to type in. Returns its sync. */
    _numberControl(p, { row, name, readout, set, box }) {
        const input = this.doc.createElement('input');
        input.type = box ? 'number' : 'range';
        input.setAttribute('aria-label', name);
        const label = (v) => paramValueLabel(p, v, this.bus.base(p.id));
        if (!box) {
            const wrap = this.doc.createElement('div');
            wrap.className = 'param-slider';
            wrap.style.setProperty('--n', '1');
            input.classList.add('param-span-slider');
            input.min = String(p.min);
            input.max = String(p.max);
            input.step = String(p.step);
            const show = (v) => {
                readout.textContent = label(v);
                input.setAttribute('aria-valuetext', readout.textContent);
            };
            input.addEventListener('input', () => show(numberValue(p, input.value)));
            input.addEventListener('change', () => set(input.value));
            wrap.appendChild(input);
            row.appendChild(wrap);
            return (v) => { input.value = String(v); show(v); };
        }
        input.className = 'param-number';
        input.step = String(p.step);
        row.appendChild(input);
        const base = () => (p.base ? this.bus.base(p.id) : 0);
        const sync = (v) => {
            const b = base();
            // a base still to come, or none for this subject: nothing to type against
            input.disabled = b === null;
            input.value = b === null ? '' : String(shownNumber(p, v, b));
            input.min = b === null ? '' : String(shownNumber(p, p.min, b));
            input.max = b === null ? '' : String(shownNumber(p, p.max, b));
            readout.textContent = label(v);
        };
        input.addEventListener('change', () => {
            const b = base();
            const typed = input.value.trim();
            if (b !== null) {
                // emptied, it goes back to where it starts; past an end, to that end
                const v = typed === '' || !Number.isFinite(Number(typed)) ? paramDefault(p) : Number((Number(typed) - b).toFixed(12));
                set(Math.min(p.max, Math.max(p.min, v)));
            }
            // a value that came out the same changes no token, so no sync follows
            sync(this.bus.values[p.id]);
        });
        return sync;
    }
}

function rangeInput(d, n, label) {
    const input = d.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = String(n - 1);
    input.step = '1';
    input.setAttribute('aria-label', label);
    return input;
}

/** The clickable stops under a slider; past a few, only every few carry a label. */
function stopButtons(d, p) {
    const el = d.createElement('div');
    el.className = 'param-stops';
    const n = p.options.length;
    const every = n > MAX_STOP_LABELS ? Math.ceil((n - 1) / (MAX_STOP_LABELS - 1)) : 1;
    const buttons = p.options.map((o, i) => {
        const b = d.createElement('button');
        b.type = 'button';
        const text = optionLabel(p, o);
        b.setAttribute('aria-label', text);
        b.textContent = i % every === 0 || i === n - 1 ? text : '';
        if (!b.textContent) b.classList.add('param-stop-tick');
        el.appendChild(b);
        return b;
    });
    return { el, buttons };
}
