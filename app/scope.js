/**
 * scope.js — The one place every part that runs SQL or fills a filter reads
 * its tokens and matches its `when` (SchmidtDSE/glen#667,
 * docs/design/interfaces.md).
 *
 * The scope joins the controls (a ParamBus, plugins/controls.js) and the
 * report (app/report.js), whichever the app has:
 *
 * - tokens(): the report's tokens when the app has a report (the config's,
 *   the controls', the subject's and the app code's), else the controls'.
 * - applies(when): a `when` matched against the controls' values and the
 *   subject's kind and tab, by the same rule the controls use.
 * - fill(template): the text with its tokens put in, or null while a token
 *   it needs is unbound, directly or inside a token's value (the report
 *   leaves `{{CELLS}}` as written until a subject is chosen).
 * - subscribe(fn): fn() after anything a token or a `when` reads changes: a
 *   control, the subject, its kind or its tab. A part keeps the text it last
 *   ran and runs again only when fill() now gives other text, so it needs no
 *   list of which token names changed.
 *
 * glen core makes one scope per page (ctx.scope); the controls plugin and the
 * report attach themselves to it, in either order.
 */

import { tokensIn, expand, matchesWhen } from './params.js';

export class Scope {
    constructor({ params = null, report = null } = {}) {
        this.params = null;
        this.report = null;
        this._listeners = new Set();
        this._offParams = null;
        this._offReport = null;
        if (params) this.setParams(params);
        if (report) this.setReport(report);
    }

    /** The controls' ParamBus; the scope hears of each change to it. */
    setParams(bus) {
        if (bus === this.params) return;
        this._offParams?.();
        this.params = bus || null;
        const offs = bus ? [bus.subscribe?.(() => this._emit()), bus.onContext?.(() => this._emit())] : [];
        this._offParams = () => offs.forEach(f => f?.());
        this._emit();
    }

    /** The report; the scope hears of a new subject, kind or tab. */
    setReport(report) {
        if (report === this.report) return;
        this._offReport?.();
        this.report = report || null;
        const offs = report ? [report.subscribe?.(() => this._emit()), report.onKind?.(() => this._emit()), report.onTab?.(() => this._emit())] : [];
        this._offReport = () => offs.forEach(f => f?.());
        this._emit();
    }

    /** The tokens now: the report's, which hold the controls', else the controls'. */
    tokens() {
        if (this.report) {
            try { return this.report.tokens(); } catch (err) { console.warn('[scope] report tokens:', err.message); }
        }
        return this.params?.tokens?.() || {};
    }

    /** What a `when` may name besides the controls: the subject's kind and tab. */
    context() {
        return this.report?.context?.() || this.params?.context || {};
    }

    /** Whether a `when` holds now. No `when` always holds. */
    applies(when) {
        if (!when) return true;
        const bus = this.params || this.report?.params || null;
        return matchesWhen(when, bus?.params || [], bus?.values || {}, this.context());
    }

    /** The tokens a template uses that nothing binds now, directly or in a token's value. */
    unbound(template, tokens = this.tokens()) {
        const has = (t) => Object.prototype.hasOwnProperty.call(tokens, t);
        const used = tokensIn(template);
        const out = new Set([...used].filter(t => !has(t)));
        for (const t of used) if (has(t)) for (const inner of tokensIn(String(tokens[t]))) if (!has(inner)) out.add(inner);
        return [...out];
    }

    /** Why fill() gives null for a template: the tokens it needs that nothing binds, and those bound now. */
    whyUnbound(template, where = '') {
        const tokens = this.tokens();
        const missing = this.unbound(template, tokens).map(t => `{{${t}}}`);
        const bound = Object.keys(tokens).filter(t => !this.unbound(`{{${t}}}`, tokens).length);
        return `Unbound token${missing.length > 1 ? 's' : ''} ${missing.join(', ')}${where ? ` in ${where}` : ''}; ${bound.length ? `bound now: ${bound.map(t => `{{${t}}}`).join(', ')}` : 'nothing binds a token now'}.`;
    }

    /** The template with the tokens put in, or null while one it needs is unbound. */
    fill(template, where = '', tokens = this.tokens()) {
        if (template == null) return null;
        if (!tokensIn(template).size) return String(template);
        if (this.unbound(template, tokens).length) return null;
        return expand(template, tokens, where);
    }

    /** subscribe(fn) → unsubscribe; fn() after a control, the subject, its kind or its tab changes. */
    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    _emit() {
        for (const fn of [...this._listeners]) {
            try { fn(); } catch (err) { console.error('[scope] listener failed:', err); }
        }
    }
}

/** The page's scope, made on first use, with the controls and report already on ctx. */
export function scopeOf(ctx) {
    if (!ctx.scope) ctx.scope = new Scope({ params: ctx.params || null, report: ctx.report || null });
    return ctx.scope;
}

/** Whether an app's config gives tokens for SQL: the controls plugin, or a report. */
export function offersTokens(config) {
    const controls = (config?.plugins || []).some((p) => /(^|\/)controls\.js(\?|$)/.test(typeof p === 'string' ? p : p?.url || ''));
    return controls || Boolean(config?.subject || config?.sections?.length);
}
