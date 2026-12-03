/**
 * reactive-control.js — Reactive-parameter controls (sliders)
 *
 * A ReactiveControl renders a slider in the side panel's Settings and, on each
 * (debounced) change, rebinds a map property derived from the slider value —
 * with no LLM round-trip per tick. The agent (or a `control` block in
 * layers-input.json) sets up the binding once; the control drives it
 * client-side thereafter.
 *
 * The headline use is a filter on a year or other numeric field (issue #147):
 * a two-handle range ("fires from 2000 to 2025"), a one-sided threshold
 * ("everything up to year N", "at or above 40"), or one value at a time. The
 * same machinery is intended to generalise to other
 * reactive parameters (a weight slider that re-styles, etc.) by adding `bind`
 * kinds to `buildControlAction` — `filter` is implemented here.
 *
 * Owns a single DOM row (`.reactive-controls`), mounted in the Settings
 * section (settings-section.js), and, when `animate` is set, a RAF autoplay loop.
 * Lifecycle methods (setVisible / destroy) let MapManager treat it like the
 * trajectory animation's controls.
 */

import { SLOT } from './overlay-rail.js';
import { mountSetting, refreshSettings, SETTING } from './settings-section.js';

const DEFAULTS = {
    type: 'slider',
    bind: 'filter',
    mode: '<=',   // 'range' | '<=' | '>=' | '==' (or the older names 'between', 'cumulative' and 'step')
    step: 1,
    animate: false,
    duration_seconds: 20,
    loop: true,
};

/** The older mode names, kept so existing configs and sessions still work. */
const MODE_ALIASES = { cumulative: '<=', step: '==', between: 'range' };

/**
 * The comparison a filter slider makes: `range` shows features between its two
 * handles, `<=` those up to the value, `>=` those at or above it (a threshold,
 * #362), `==` only the value itself. Unknown modes fall back to `<=`.
 */
export function comparison(mode) {
    const op = MODE_ALIASES[mode] || mode;
    return ['range', '<=', '>=', '=='].includes(op) ? op : '<=';
}

/** A range's two ends, from `[lo, hi]` or "lo,hi", in order; null if not two numbers. */
export function rangePair(v) {
    const parts = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
    if (!parts || parts.length !== 2) return null;
    const [a, b] = parts.map(Number);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return a <= b ? [a, b] : [b, a];
}

/**
 * Pure mapping from (control config, current value) → a map action.
 * Exported so it can be unit-tested without a DOM. Returns null when the
 * config can't produce an action (so callers can no-op safely).
 *
 * @param {Object} config — the resolved control config (DEFAULTS merged in)
 * @param {number} value  — the current slider value
 * @returns {{kind:'filter', expr:Array} | null}  — `style`/`query` binds are
 *   reserved (see below) and not yet emitted.
 */
export function buildControlAction(config, value) {
    const bind = config.bind || 'filter';
    if (bind === 'filter') {
        const field = config.field;
        if (!field) return null;
        const op = comparison(config.mode);
        if (op === 'range') {
            const [lo, hi] = value;
            return { kind: 'filter', expr: ['all', ['>=', ['get', field], lo], ['<=', ['get', field], hi]] };
        }
        return { kind: 'filter', expr: [op, ['get', field], value] };
    }
    // 'style' and 'query' binds are reserved for follow-up work (the
    // landscape-frontiers weight slider). Unknown bind → no-op.
    return null;
}

/** Initial slider value when the config doesn't pin one. */
function initialValue(config) {
    if (comparison(config.mode) === 'range') return rangePair(config.default) || [config.min, config.max];
    if (config.default != null) return config.default;
    // Start where the layer shows the most: `<=` at the high end, `>=` at the
    // low end, so the static (pre-play) state shows every feature. `==` starts
    // at the low end.
    return comparison(config.mode) === '<=' ? config.max : config.min;
}

export class ReactiveControl {
    /**
     * @param {Object} opts
     * @param {string}   opts.layerId      — logical layer id from catalog
     * @param {string}   opts.displayName  — label for the controls panel
     * @param {Object}   opts.config       — `control` block from layers-input.json
     * @param {(action:Object)=>void} opts.apply — called with buildControlAction's result
     * @param {Document} [opts.doc]        — injectable for tests (defaults to global document)
     */
    constructor(opts) {
        this.layerId = opts.layerId;
        this.displayName = opts.displayName || opts.layerId;
        this.config = { ...DEFAULTS, ...opts.config };
        this.apply = opts.apply || (() => {});
        this.doc = opts.doc || (typeof document !== 'undefined' ? document : null);

        if (this.config.min == null || this.config.max == null) {
            throw new Error('ReactiveControl requires numeric min and max');
        }

        this.isRange = comparison(this.config.mode) === 'range';
        this.value = this._bound(initialValue(this.config));
        this.visible = true;
        this.playing = false;
        this.rafId = null;
        this.lastFrame = null;
        this.destroyed = false;

        this._panel = null;
        this._pending = null;
        if (this.doc) this._build();
        this.emit();   // apply the initial binding
    }

    /** Compute and apply the action for the current value, then update the readout. */
    emit() {
        const action = buildControlAction(this.config, this.value);
        if (action) this.apply(action);
        this._showValue();
    }

    /**
     * Apply the filter at most once a frame while a handle is dragged: the
     * readout follows the handle at once, and the map catches up on the next
     * frame instead of redrawing for every input event.
     */
    _emitSoon() {
        this._showValue();
        if (typeof requestAnimationFrame !== 'function') { this.emit(); return; }
        if (this._pending) return;
        this._pending = requestAnimationFrame(() => { this._pending = null; if (!this.destroyed) this.emit(); });
    }

    _showValue() {
        if (!this._valueEl) return;
        this._valueEl.textContent = this.isRange
            ? `${this._format(this.value[0])} – ${this._format(this.value[1])}`
            : this._format(this.value);
        if (this._span) {
            const { min, max } = this.config;
            const at = (v) => `${((v - min) / Math.max(max - min, 1e-12)) * 100}%`;
            this._span.style.setProperty('--from', at(this.value[0]));
            this._span.style.setProperty('--to', at(this.value[1]));
            // Both handles at the top end: the "from" handle on top, so it can move left.
            this._span.classList.toggle('lo-top', this.value[0] === this.value[1] && this.value[1] === max);
        }
    }

    /** A value held to the slider: a single number, or for a range two in order. */
    _bound(v) {
        const { min, max } = this.config;
        if (this.isRange) {
            const pair = rangePair(v) || [min, max];
            return pair.map(x => clamp(x, min, max));
        }
        return this._quantize(clamp(Number(v), min, max));
    }

    /** Set the value: a number, or for a range `[lo, hi]` or "lo,hi". */
    setValue(v) {
        this.value = this._bound(v);
        if (this.isRange) {
            if (this._lo) { this._lo.value = String(this.value[0]); this._hi.value = String(this.value[1]); }
        } else if (this._slider) {
            this._slider.value = String(this.value);
        }
        this.emit();
    }

    /**
     * An `==` slider must stay on the step grid: autoplay advances
     * continuously, and a fractional value matches no feature and empties the
     * layer (#360). `<=` and `>=` sliders keep the fractional value, so their
     * sweep stays smooth.
     */
    _quantize(v) {
        if (comparison(this.config.mode) !== '==') return v;
        const { min, max } = this.config;
        const step = Number(this.config.step) > 0 ? Number(this.config.step) : 1;
        const snapped = min + Math.round((v - min) / step) * step;
        // Trim float noise (0.1 + 0.2) so `==` compares against a clean value.
        return clamp(Number(snapped.toPrecision(12)), min, max);
    }

    _format(v) {
        // Autoplay advances the value continuously (fractional), so round the
        // readout to the step's precision: integer steps (years) show no
        // decimal, fractional steps show two places.
        const dp = Number.isInteger(this.config.step) ? 0 : 2;
        return v.toFixed(dp);
    }

    /**
     * A line naming the layer the slider filters, when the slider's own label
     * does not (SchmidtDSE/glen#559): a filter sits among the app's params in
     * Settings, and "Fire year" alone does not say which layer it acts on.
     */
    _layerNote(label) {
        const name = this.displayName;
        if (!name || name === this.layerId || name === label) return '';
        return `<div class="rc-layer">Filters ${escapeHtml(name)}</div>`;
    }

    _build() {
        const panel = this.doc.createElement('div');
        panel.className = 'param reactive-controls';
        panel.dataset.layerId = this.layerId;

        const label = this.config.label || this.displayName;
        if (this.isRange) { this._buildRange(panel, label); return; }
        const playBtn = this.config.animate
            ? '<button type="button" class="rc-play" title="Play / Pause" aria-label="Play">▶</button>'
            : '';
        panel.innerHTML = `
            <div class="param-head">
                <span class="step-label rc-label" title="${escapeAttr(label)}">${escapeHtml(label)}</span>
                <span class="param-value rc-value"></span>
            </div>${this._layerNote(label)}
            <div class="rc-row">
                ${playBtn}
                <input class="rc-slider" type="range" aria-label="${escapeAttr(label)}"
                       min="${this.config.min}" max="${this.config.max}"
                       step="${this.config.step}" value="${this.value}" />
            </div>
        `;
        mountSetting(panel, SETTING.FILTER, { doc: this.doc, railSlot: SLOT.REACTIVE });

        this._panel = panel;
        this._slider = panel.querySelector('.rc-slider');
        this._valueEl = panel.querySelector('.rc-value');
        this._playBtn = panel.querySelector('.rc-play');

        this._slider.addEventListener('input', () => {
            if (this.playing) this.pause();
            this.value = Number(this._slider.value);
            this._emitSoon();
        });
        if (this._playBtn) {
            this._playBtn.addEventListener('click', () => {
                this.playing ? this.pause() : this.play();
            });
        }
    }

    /** Two handles on one track, as in the settings' range control (control-panel.js). */
    _buildRange(panel, label) {
        const { min, max, step } = this.config;
        const input = (name, v) => `<input type="range" aria-label="${escapeAttr(`${label}: ${name}`)}"
                       min="${min}" max="${max}" step="${step}" value="${v}" />`;
        panel.innerHTML = `
            <div class="param-head">
                <span class="step-label rc-label" title="${escapeAttr(label)}">${escapeHtml(label)}</span>
                <span class="param-value rc-value"></span>
            </div>${this._layerNote(label)}
            <div class="rc-span">
                <div class="pr-track"><div class="pr-fill"></div>${input('from', this.value[0])}${input('to', this.value[1])}</div>
            </div>
        `;
        mountSetting(panel, SETTING.FILTER, { doc: this.doc, railSlot: SLOT.REACTIVE });

        this._panel = panel;
        this._span = panel.querySelector('.rc-span');
        this._valueEl = panel.querySelector('.rc-value');
        [this._lo, this._hi] = panel.querySelectorAll('.pr-track input');
        // The low handle never passes the high one, nor the high the low.
        this._lo.addEventListener('input', () => {
            if (+this._lo.value > +this._hi.value) this._lo.value = this._hi.value;
            this.value = [Number(this._lo.value), Number(this._hi.value)];
            this._emitSoon();
        });
        this._hi.addEventListener('input', () => {
            if (+this._hi.value < +this._lo.value) this._hi.value = this._lo.value;
            this.value = [Number(this._lo.value), Number(this._hi.value)];
            this._emitSoon();
        });
        this._showValue();
    }

    // ---- Autoplay (temporal sweep) ----

    play() {
        if (!this.config.animate || this.isRange || this.destroyed) return;
        // Restart from the low end so the sweep accumulates from the beginning.
        if (this.value >= this.config.max) this.setValue(this.config.min);
        // The sweep position advances continuously; the bound value is that
        // position snapped to the step, so a step slider holds each value
        // until the sweep crosses into the next (#360).
        this._pos = this.value;
        this.playing = true;
        this.lastFrame = null;
        if (this._playBtn) this._playBtn.textContent = '❚❚';
        this._tick = this._tick.bind(this);
        this.rafId = requestAnimationFrame(this._tick);
    }

    pause() {
        this.playing = false;
        if (this._playBtn) this._playBtn.textContent = '▶';
        if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    }

    _tick(now) {
        if (this.destroyed || !this.playing) return;
        if (this.lastFrame !== null) {
            const delta = now - this.lastFrame;
            const durationMs = this.config.duration_seconds * 1000;
            const range = Math.max(1, this.config.max - this.config.min);
            const next = this._pos + (delta / durationMs) * range;
            if (next >= this.config.max) {
                if (this.value < this.config.max) {
                    // Render the final frame (e.g. the most recent year) before
                    // wrapping or stopping — otherwise it flickers past unseen.
                    this._pos = this.config.max;
                    this.setValue(this.config.max);
                } else if (this.config.loop) {
                    this._pos = this.config.min;
                    this.setValue(this.config.min);
                } else {
                    this.pause();
                    return;
                }
            } else {
                this._pos = next;
                // Re-bind only when the snapped value changes, not every frame.
                if (this._quantize(next) !== this.value) this.setValue(next);
            }
        }
        this.lastFrame = now;
        this.rafId = requestAnimationFrame(this._tick);
    }

    // ---- Lifecycle ----

    setVisible(visible) {
        this.visible = visible;
        if (this._panel) this._panel.style.display = visible ? '' : 'none';
        refreshSettings(this.doc);
        if (!visible) this.pause();
    }

    destroy() {
        this.destroyed = true;
        this.pause();
        if (this._pending && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._pending);
        if (this._panel) this._panel.remove();
        refreshSettings(this.doc);
    }
}

// ---- helpers ----

function clamp(v, lo, hi) {
    if (Number.isNaN(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
}

function escapeHtml(s) {
    return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

function escapeAttr(s) {
    return escapeHtml(s).replace(/"/g, '&quot;');
}
