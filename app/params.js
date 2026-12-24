/**
 * params.js — Params: settings a reader chooses that enter SQL as {{TOKEN}}s
 * (SchmidtDSE/glen#426). The rules for a param's value, its tokens and `when`
 * were ported from glen-charts' core/engine.js. The two libraries now change
 * separately, and compatibility with glen-charts is not kept.
 *
 *   { "id": "years", "label": "Loss years", "token": "YEAR", "control": "range",
 *     "options": [2001, 2005, 2010, 2015, 2020, 2024], "default": [2010, 2024] }
 *
 * - A param's value is always one of its options, or a number in its span, so
 *   it is safe in SQL.
 * - `control` is how the panel draws it: "segmented" (buttons), "select" (a
 *   menu), "slider" (a slider over the options, for ordered settings) or
 *   "range" (two handles over ordered stops, bound as {{TOKEN_MIN}} and
 *   {{TOKEN_MAX}}, or the two names in "tokens"). Without `control`, five
 *   options or fewer are buttons and more are a menu.
 * - An option is a bare value or { value, label, tokens }. An option's own
 *   `tokens` are bound while it is chosen, so one choice can set a dataset's
 *   path, its column and its unit together.
 * - `when` ({ "<param id>": value or [values] }) makes a param a drill-down: it
 *   applies only at those settings of the params before it, and elsewhere is
 *   held at its default and hidden. A chart may carry `when` too. `kind` in a
 *   param's `when` names the report's kind of subject (SchmidtDSE/glen#627):
 *   matched against the bus's context, it hides the control but keeps its value.
 * - `"multiple": true` lets the reader choose several options (glen-charts'
 *   form). The value is a list in option order, and the token a SQL list
 *   (`'a', 'b'`, or bare numbers when every option is a number), for
 *   `x IN ({{TOKEN}})`. `any` names an option that stands for all of them and
 *   excludes the others. An option's `group` puts it under a heading. Up to
 *   eight options are drawn as pills, more as a menu with a checklist
 *   (`"control": "pills"` or `"menu"` to choose). A `when` naming a multiple
 *   param matches only when every chosen value is one it names.
 *
 * - A control over a span of numbers gives `min`, `max` and `step` in place of
 *   `options` (SchmidtDSE/glen#626), drawn as a slider or, with
 *   `"control": "number"`, a box to type in. Its value is a number in the
 *   span, on a step from `min`, so it is as safe in SQL as an option.
 *   `base` ({ query: "section/query", field }) reads a number for the
 *   report's subject, and the control's value is then the difference from it:
 *   the token holds the difference, and the reader sees and types base plus
 *   difference (app/param-base.js reads the base, bus.setBase holds it).
 *
 * ParamBus holds the current values and tells subscribers which tokens a
 * change touched, so a chart re-runs only when its SQL uses one of them.
 */

/** An option is a bare value or { value, label, tokens }. */
export const optionValue = o => (o && typeof o === 'object' ? o.value : o);

/** An option's label, with the param's `format` ("{} km") applied to a bare value. */
export function optionLabel(p, o) {
    if (o && typeof o === 'object' && o.label) return String(o.label);
    const text = String(optionValue(o));
    return p.format ? p.format.replace('{}', text) : text;
}

// "0.4" and "0.40" name the option 0.4, as an agent may write either
const sameValue = (a, b) => String(a) === String(b) || (isNumeric(a) && isNumeric(b) && Number(a) === Number(b));
const isNumeric = (x) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)));

/**
 * A range param's value from [low, high] or "low,high": two of its options,
 * low first, or null when either is not an option.
 */
export function rangeValue(p, want) {
    if (want === undefined || want === null) return null;
    const parts = Array.isArray(want) ? want : String(want).split(',');
    if (parts.length !== 2) return null;
    const vals = p.options.map(optionValue);
    let [i, j] = parts.map(x => vals.findIndex(v => sameValue(v, String(x).trim())));
    if (i < 0 || j < 0) return null;
    if (i > j) [i, j] = [j, i];
    return [vals[i], vals[j]];
}

/**
 * A multiple param's value from a list or "a,b": the chosen options in option
 * order, or null when any is not an option. `any` chosen with others is
 * dropped, since the others say more.
 */
export function multiValue(p, want) {
    if (want === undefined || want === null) return null;
    const parts = (Array.isArray(want) ? want : String(want).split(',')).map(x => String(x).trim()).filter(Boolean);
    if (!parts.length) return null;
    const vals = p.options.map(optionValue);
    if (!parts.every(x => vals.some(v => sameValue(v, x)))) return null;
    let picked = vals.filter(v => parts.some(x => sameValue(v, x)));
    if (p.any != null && picked.length > 1) picked = picked.filter(v => !sameValue(v, p.any));
    return picked;
}

/** Whether a param is a span of numbers (`min`, `max`, `step`) rather than options. */
export const isNumberParam = p => !p.options && p.min !== undefined && p.max !== undefined;

/** The decimals a number is written with, so steps of 0.01 stay at two. */
function decimalsOf(n) {
    const [mantissa, exp] = String(Number(n)).split('e');
    return Math.max(0, (mantissa.split('.')[1] || '').length - Number(exp || 0));
}

/** A number param's value: the step nearest `want`, or null when it is not a number in the span. */
export function numberValue(p, want) {
    if (!isNumeric(want)) return null;
    const v = Number(want);
    if (v < p.min || v > p.max) return null;
    const places = Math.min(12, Math.max(decimalsOf(p.step), decimalsOf(p.min)));
    // the last step may stop short of a max that is not on one
    const n = Math.min(Math.round((v - p.min) / p.step), Math.floor((p.max - p.min) / p.step + 1e-9));
    return Number((p.min + n * p.step).toFixed(places)) || 0;
}

/** What a param would hold for `want`: valid by its own rule, else null. */
export function validValue(p, want) {
    if (want === undefined || want === null) return null;
    if (isNumberParam(p)) return numberValue(p, want);
    if (p.multiple) return multiValue(p, want);
    if (p.control === 'range') return rangeValue(p, want);
    const i = p.options.findIndex(o => sameValue(optionValue(o), want));
    return i < 0 ? null : optionValue(p.options[i]);
}

/**
 * A param's default: `default`, else its first option (a range's full span).
 * A number param's is its `min`, or no difference from its `base`.
 */
export function paramDefault(p) {
    if (isNumberParam(p)) return numberValue(p, p.default) ?? (p.base ? numberValue(p, 0) : null) ?? p.min;
    if (p.multiple) {
        const first = p.any != null ? p.any : optionValue(p.options[0]);
        return multiValue(p, p.default) || [first];
    }
    if (p.control === 'range') {
        const vals = p.options.map(optionValue);
        return rangeValue(p, p.default) || [vals[0], vals[vals.length - 1]];
    }
    const hit = p.default !== undefined && p.options.find(o => sameValue(optionValue(o), p.default));
    return hit !== undefined && hit !== false ? optionValue(hit) : optionValue(p.options[0]);
}

/** The token names a param binds: its token, or a range param's two. */
export function paramTokenNames(p) {
    const t = p.token || String(p.id).toUpperCase();
    return p.control === 'range' ? (p.tokens || [`${t}_MIN`, `${t}_MAX`]) : [t];
}

/**
 * Whether an item applies at the current settings. `when` maps a param id to
 * a value or a list of values; every param named must match. An item without
 * `when` always applies.
 *
 * Besides the controls, a `when` may name the report's subject: `kind`, its
 * kind (SchmidtDSE/glen#627), and `tab`, the subject tab holding that kind
 * (SchmidtDSE/glen#648), and `section`, the report's section on show in
 * one-at-a-time mode (SchmidtDSE/glen#651), each matched only where the caller knows it
 * (`context`). `not` holds a `when` of its own, and the item applies unless
 * that matches: `{ "tab": "region", "not": { "kind": "region" } }`. What the
 * caller cannot know is left out of a `not`, so it never excludes by a guess.
 */
export function matchesWhen(when, params, values = {}, context = null) {
    if (!when) return true;
    return Object.entries(when).every(([id, want]) => {
        // the subject's kind and tab, never held a value to a default
        if (SUBJECT_KEYS.includes(id) && !params.some(x => x.id === id)) {
            if (context?.[id] === undefined) return true;
            return (Array.isArray(want) ? want : [want]).map(String).includes(String(context[id]));
        }
        if (id === 'not' && !params.some(x => x.id === 'not')) {
            const known = knownWhen(want, params, context);
            return !known || !matchesWhen(known, params, values, context);
        }
        const p = params.find(x => x.id === id);
        const v = values[id] ?? (p ? paramDefault(p) : undefined);
        if (v === undefined) return false;
        const wants = Array.isArray(want) ? want : [want];
        // a multiple param matches when every chosen value is named
        if (Array.isArray(v) && p?.multiple) return v.length > 0 && v.every(x => wants.some(w => sameValue(w, x)));
        return wants.some(w => sameValue(w, v));
    });
}

/**
 * Why a `when` does not match, in words, or null when it does: its first
 * clause that fails, with what it wants and what it found, so whoever was
 * refused knows what to change (SchmidtDSE/glen#683).
 */
export function unmetWhen(when, params, values = {}, context = null) {
    if (!when || matchesWhen(when, params, values, context)) return null;
    const or = (xs) => xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : String(xs[0]);
    for (const [id, want] of Object.entries(when)) {
        if (matchesWhen({ [id]: want }, params, values, context)) continue;
        const wants = [].concat(want).map(String);
        if (SUBJECT_KEYS.includes(id) && !params.some(x => x.id === id)) {
            if (id === 'section') return `the section on show is ${or(wants)}; it is ${context?.section ?? 'none'}`;
            const what = id === 'kind' ? "the subject's kind" : "the subject's tab";
            return `${what} is ${or(wants)}; it is ${context?.[id] ?? 'none, no subject is chosen'}`;
        }
        if (id === 'not' && !params.some(x => x.id === 'not')) {
            const parts = Object.entries(want).map(([k, v]) => [k === 'section' ? 'the section on show' : SUBJECT_KEYS.includes(k) ? `the subject's ${k}` : `"${k}"`, or([].concat(v).map(String))]);
            return parts.length === 1 ? `${parts[0][0]} is not ${parts[0][1]}` : `it is not so that ${parts.map(([k, v]) => `${k} is ${v}`).join(' and ')}`;
        }
        const p = params.find(x => x.id === id);
        const v = values[id] ?? (p ? paramDefault(p) : undefined);
        return `"${id}" is ${or(wants)}; it is ${v === undefined ? 'not set' : JSON.stringify(v)}`;
    }
    return null;
}

/** What a `when` may name about the report's subject, besides the controls. */
export const SUBJECT_KEYS = ['kind', 'tab', 'section'];

/** A `not`'s keys the caller can decide, or null when it can decide none. */
function knownWhen(when, params, context) {
    if (!when || typeof when !== 'object') return null;
    const out = Object.fromEntries(Object.entries(when).filter(([id]) => (
        !(SUBJECT_KEYS.includes(id) && !params.some(x => x.id === id)) || context?.[id] !== undefined
    )));
    return Object.keys(out).length ? out : null;
}

/**
 * Every param's value, from the values given where they are valid and apply
 * (`when`), else the default. Params are read in order, so a drill-down's
 * `when` sees the values before it.
 */
export function resolveParams(params, given = {}) {
    const out = {};
    for (const p of params) {
        const want = given[p.id];
        const applies = matchesWhen(p.when, params, out);
        out[p.id] = (applies ? validValue(p, want) : null) ?? paramDefault(p);
    }
    return out;
}

/** { YEAR_MIN: '2010', LAND: 'cocoa', LAND_PATH: 's3://…' } for template expansion. */
export function paramTokens(params, values = {}) {
    const out = {};
    for (const p of params) {
        const v = values[p.id] ?? paramDefault(p);
        if (isNumberParam(p)) {
            out[paramTokenNames(p)[0]] = String(numberValue(p, v) ?? paramDefault(p));
            continue;
        }
        if (p.multiple) {
            out[paramTokenNames(p)[0]] = sqlList(p, multiValue(p, v) || paramDefault(p));
            continue;
        }
        if (p.control === 'range') {
            const r = rangeValue(p, v) || paramDefault(p);
            const [lo, hi] = paramTokenNames(p);
            out[lo] = String(r[0]);
            out[hi] = String(r[1]);
            continue;
        }
        out[paramTokenNames(p)[0]] = String(v);
        // an option's own tokens are bound while it is chosen
        const chosen = p.options.find(o => o && typeof o === 'object' && sameValue(optionValue(o), v));
        if (chosen?.tokens) for (const [k, t] of Object.entries(chosen.tokens)) out[k] = String(t);
    }
    return out;
}

/** A multiple param's values as a SQL list: quoted text, or bare numbers. */
export function sqlList(p, values) {
    const numeric = p.options.every(o => typeof optionValue(o) === 'number');
    return values.map(v => (numeric ? String(Number(v)) : `'${String(v).replace(/'/g, "''")}'`)).join(', ');
}

/** A multiple param's options by group: [{ group: null|name, options }], ungrouped first. */
export function optionGroups(p) {
    const out = [{ group: null, options: [] }];
    for (const o of p.options) {
        const g = o && typeof o === 'object' && o.group ? String(o.group) : null;
        let entry = out.find(x => x.group === g);
        if (!entry) out.push(entry = { group: g, options: [] });
        entry.options.push(o);
    }
    return out.filter(x => x.options.length);
}

/**
 * The value after the reader toggles one option of a multiple param: `any`
 * clears the others, another option clears `any`, and clearing the last falls
 * back to `any` (or is refused without one).
 */
export function toggleValue(p, current, v) {
    const cur = multiValue(p, current) || paramDefault(p);
    if (p.any != null && sameValue(v, p.any)) return [optionValue(p.options.find(o => sameValue(optionValue(o), p.any)))];
    const has = cur.some(x => sameValue(x, v));
    const next = (has ? cur.filter(x => !sameValue(x, v)) : [...cur, v]).filter(x => p.any == null || !sameValue(x, p.any));
    if (!next.length) return p.any != null ? [p.any] : cur;
    return multiValue(p, next);
}

/** Choose a whole group of a multiple param, or clear it when all of it is chosen. */
export function toggleGroup(p, current, group) {
    const cur = multiValue(p, current) || paramDefault(p);
    const members = (optionGroups(p).find(g => g.group === group)?.options || []).map(optionValue);
    const all = members.every(m => cur.some(x => sameValue(x, m)));
    const rest = cur.filter(x => !members.some(m => sameValue(m, x)) && (p.any == null || !sameValue(x, p.any)));
    const next = all ? rest : [...rest, ...members];
    if (!next.length) return p.any != null ? [p.any] : cur;
    return multiValue(p, next);
}

/** A number param's shown value: its base plus the difference, at the step's decimals or the base's first two. */
export function shownNumber(p, value, base = 0) {
    const places = Math.max(decimalsOf(p.step), decimalsOf(p.min), Math.min(2, decimalsOf(base)));
    return Number((Number(base) + Number(value)).toFixed(Math.min(12, places))) || 0;
}

/**
 * The label of a param's value: its option's label, or "low – high" for a
 * range. A number with a `base` reads as the two together and the difference,
 * "45.2 °C (+1)", or as "no value" while the base is not known.
 */
export function paramValueLabel(p, value, base = null) {
    if (isNumberParam(p)) {
        const text = n => (p.format ? p.format.replace('{}', String(n)) : String(n));
        if (!p.base) return text(value);
        const change = value ? ` (${value > 0 ? '+' : ''}${value})` : '';
        return `${base === null ? 'no value' : text(shownNumber(p, value, base))}${change}`;
    }
    const label = v => {
        const o = p.options.find(x => sameValue(optionValue(x), v));
        return o === undefined ? String(v) : optionLabel(p, o);
    };
    if (p.multiple) {
        const vals = multiValue(p, value) || paramDefault(p);
        if (vals.length === 1) return label(vals[0]);
        // a whole group reads as the group
        const whole = optionGroups(p).find(g => g.group && g.options.length === vals.length && g.options.every(o => vals.some(v => sameValue(v, optionValue(o)))));
        if (whole) return `${whole.group} (${vals.length})`;
        return vals.length === 2 ? `${label(vals[0])}, ${label(vals[1])}` : `${label(vals[0])} +${vals.length - 1}`;
    }
    if (p.control === 'range') {
        const r = rangeValue(p, value);
        if (!r) return String(value);
        const vals = p.options.map(optionValue);
        if (p.all_label && sameValue(r[0], vals[0]) && sameValue(r[1], vals[vals.length - 1])) return p.all_label;
        return sameValue(r[0], r[1]) ? label(r[0]) : `${label(r[0])} – ${label(r[1])}`;
    }
    return label(value);
}

/** The control a param is drawn as. */
export function controlKind(p) {
    if (isNumberParam(p)) return p.control === 'number' ? 'number' : 'slider';
    if (p.multiple) return p.control === 'menu' || (p.control !== 'pills' && p.options.length > 8) ? 'menu' : 'pills';
    if (['segmented', 'select', 'slider', 'range'].includes(p.control)) return p.control;
    return p.options.length <= 5 ? 'segmented' : 'select';
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_RE = /^[A-Za-z_]\w{0,63}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Check a param definition and return it with its fields normalised, or throw
 * with a message the agent can act on.
 */
export function normalizeParam(spec, others = []) {
    if (!spec || typeof spec !== 'object') throw new Error('A control must be an object.');
    const p = { ...spec };
    if (!ID_RE.test(String(p.id ?? '')) || RESERVED.has(p.id)) throw new Error('A control needs an id of letters, digits, "_" or "-".');
    const span = p.min !== undefined || p.max !== undefined;
    if (span) normalizeSpan(p);
    else if (!Array.isArray(p.options) || p.options.length === 0) throw new Error(`Control "${p.id}" needs a non-empty options list, or min and max for a span of numbers.`);
    for (const o of p.options || []) {
        const v = optionValue(o);
        if (!['string', 'number'].includes(typeof v) || v === '') throw new Error(`Control "${p.id}" has an option whose value is not a string or number.`);
        if (o && typeof o === 'object' && o.tokens) {
            for (const [k, t] of Object.entries(o.tokens)) {
                if (!TOKEN_RE.test(k)) throw new Error(`Control "${p.id}" has an option token named "${k}"; use letters, digits and "_".`);
                if (!['string', 'number'].includes(typeof t)) throw new Error(`Control "${p.id}" option token ${k} must be text or a number.`);
            }
        }
    }
    if (!span && p.base != null) throw new Error(`Control "${p.id}" has a base, which only a control with min and max takes.`);
    if (span) {
        // checked in normalizeSpan
    } else if (p.multiple) {
        if (p.control != null && !['pills', 'menu'].includes(p.control)) throw new Error(`Control "${p.id}" takes several picks, so its control is pills or menu, not "${p.control}".`);
        const comma = p.options.map(optionValue).find(v => String(v).includes(','));
        if (comma !== undefined) throw new Error(`Control "${p.id}" takes several picks, so no option value may contain a comma ("${comma}").`);
        if (p.any != null && !p.options.some(o => sameValue(optionValue(o), p.any))) throw new Error(`Control "${p.id}" names "${p.any}" as its any option, which is not one of its options.`);
    } else if (p.control != null && !['segmented', 'select', 'slider', 'range'].includes(p.control)) {
        throw new Error(p.control === 'number'
            ? `Control "${p.id}" is a number box, which takes min, max and step in place of options.`
            : `Control "${p.id}" has an unknown control "${p.control}"; use segmented, select, slider or range.`);
    }
    if (p.control === 'range' && p.options.length < 2) throw new Error(`Range control "${p.id}" needs at least two options.`);
    if (p.token != null && !TOKEN_RE.test(p.token)) throw new Error(`Control "${p.id}" has a token "${p.token}"; use letters, digits and "_".`);
    if (p.tokens != null && (!Array.isArray(p.tokens) || p.tokens.length !== 2 || !p.tokens.every(t => TOKEN_RE.test(t)))) {
        throw new Error(`Range control "${p.id}" takes "tokens" as two names, low then high.`);
    }
    if (p.when != null && (typeof p.when !== 'object' || Array.isArray(p.when))) throw new Error(`Control "${p.id}" has a "when" that is not an object.`);
    const mine = new Set([...paramTokenNames(p), ...optionTokenNames(p)]);
    for (const q of others) {
        if (q.id === p.id) continue;
        const clash = [...paramTokenNames(q), ...optionTokenNames(q)].find(t => mine.has(t));
        if (clash) throw new Error(`Control "${p.id}" binds {{${clash}}}, which control "${q.id}" already binds.`);
    }
    return p;
}

/** Check a number control's span and base, with its numbers read as numbers. */
function normalizeSpan(p) {
    if (p.options !== undefined) throw new Error(`Control "${p.id}" has both options and min or max; give one or the other.`);
    if (p.multiple) throw new Error(`Control "${p.id}" is a span of numbers, so it cannot take several picks.`);
    if (p.control != null && !['slider', 'number'].includes(p.control)) throw new Error(`Control "${p.id}" is a span of numbers, so its control is slider or number, not "${p.control}".`);
    p.step ??= 1;
    for (const k of ['min', 'max', 'step']) {
        if (!isNumeric(p[k])) throw new Error(`Control "${p.id}" needs min and max as numbers, and step if given.`);
        p[k] = Number(p[k]);
    }
    if (p.min >= p.max || p.step <= 0) throw new Error(`Control "${p.id}" needs min below max and a step above 0.`);
    if (p.base != null && !(typeof p.base === 'object' && /^[^/]+\/[^/]+$/.test(p.base.query || '') && typeof p.base.field === 'string' && p.base.field)) {
        throw new Error(`Control "${p.id}" takes base as { "query": "section/query", "field": "column" }.`);
    }
}

function optionTokenNames(p) {
    const names = new Set();
    for (const o of p.options || []) if (o && typeof o === 'object' && o.tokens) Object.keys(o.tokens).forEach(k => names.add(k));
    return [...names];
}

/* ── Templates ────────────────────────────────────────────────────────── */

/** Index of a `--` comment outside a quoted string, or -1. */
function commentStart(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) { if (ch === q) q = null; continue; }
        if (ch === "'" || ch === '"') q = ch;
        else if (ch === '-' && line[i + 1] === '-') return i;
    }
    return -1;
}

const TOKEN_IN_TEXT = /\{\{(\w+)\}\}/g;

/** The token names a template uses, outside `--` comments. */
export function tokensIn(template) {
    const out = new Set();
    for (const line of String(template ?? '').split('\n')) {
        const c = commentStart(line);
        const code = c < 0 ? line : line.slice(0, c);
        for (const m of code.matchAll(TOKEN_IN_TEXT)) out.add(m[1]);
    }
    return out;
}

/**
 * Fill {{TOKEN}}s in a SQL template. Tokens inside `--` comments are left as
 * written. An unbound token throws, naming the tokens that are bound.
 */
export function expand(template, tokens, where = '') {
    return String(template).split('\n').map(line => {
        const c = commentStart(line);
        const code = c < 0 ? line : line.slice(0, c);
        const filled = code.replace(TOKEN_IN_TEXT, (m, k) => {
            if (!Object.prototype.hasOwnProperty.call(tokens, k)) {
                const bound = Object.keys(tokens);
                throw new Error(`Unbound token ${m}${where ? ` in ${where}` : ''}; ${bound.length ? `the controls bind ${bound.map(b => `{{${b}}}`).join(', ')}` : 'no control binds a token'}.`);
            }
            return tokens[k];
        });
        return c < 0 ? filled : filled + line.slice(c);
    }).join('\n');
}

/**
 * Fill the tokens that are bound in display text, such as a chart's title or
 * axis label ("Loss ({{UNIT_LABEL}})"), and leave any others as written.
 */
export function fillText(text, tokens) {
    if (typeof text !== 'string') return text;
    return text.replace(TOKEN_IN_TEXT, (m, k) => (Object.prototype.hasOwnProperty.call(tokens, k) ? tokens[k] : m));
}

/**
 * A link's values for these params (SchmidtDSE/glen#506): { id: "value" },
 * read by id from the query string, skipping the ids in `reserved`. They are
 * only candidates: resolveParams keeps a value only when it is an option.
 * @param {Object[]} params
 * @param {URLSearchParams} query
 * @param {Set<string>} [reserved]
 */
export function paramsFromLink(params, query, reserved = new Set()) {
    const out = {};
    for (const p of params) if (!reserved.has(p.id) && query.has(p.id)) out[p.id] = query.get(p.id);
    return out;
}

/**
 * The link's keys for these params: a param away from its default gets
 * its value ("2005,2020" for a range), one at its default is removed (null).
 */
export function paramsToLink(params, values, reserved = new Set()) {
    const out = {};
    for (const p of params) {
        if (reserved.has(p.id)) continue;
        const v = values[p.id];
        const text = Array.isArray(v) ? v.join(',') : String(v);
        const def = paramDefault(p);
        out[p.id] = v === undefined || text === (Array.isArray(def) ? def.join(',') : String(def)) ? null : text;
    }
    return out;
}

/* ── The bus ──────────────────────────────────────────────────────────── */

export class ParamBus {
    constructor(params = []) {
        this.params = [];
        this.values = {};
        this.context = {};
        this._bases = new Map();   // number param id → its base for the report's subject
        this._listeners = new Set();
        this._contextListeners = new Set();
        for (const p of params) this.define(p, { silent: true });
    }

    /** The current tokens. */
    tokens() {
        return paramTokens(this.params, this.values);
    }

    get(id) {
        return this.params.find(p => p.id === id) || null;
    }

    /** Whether a param applies at the current settings and, for `when.kind`, the report's subject. */
    active(p) {
        return matchesWhen(p.when, this.params, this.values, this.context);
    }

    /**
     * What a `when` may name besides the controls: { kind }, the report's
     * kind of subject. Changes no value or token; onContext(fn) hears of it.
     */
    setContext(context) {
        const next = { ...this.context, ...context };
        if (Object.keys(next).every(k => next[k] === this.context[k])) return;
        this.context = next;
        this._emitContext();
    }

    _emitContext() {
        for (const fn of [...this._contextListeners]) {
            try { fn(this.context); } catch (err) { console.error('[params] context listener failed:', err); }
        }
    }

    /**
     * The number a param with a `base` is relative to, for the subject now,
     * or null when there is none yet. Changes what is shown, not the value or
     * its token, so no query runs again for it; onContext(fn) hears of it.
     */
    setBase(id, value) {
        const next = isNumeric(value) ? Number(value) : null;
        if (next === this.base(id)) return;
        this._bases.set(id, next);
        this._emitContext();
    }

    /** A param's base now, or null. */
    base(id) {
        return this._bases.get(id) ?? null;
    }

    /** A param's value now, as the reader sees it. */
    valueLabel(p) {
        return paramValueLabel(p, this.values[p.id], this.base(p.id));
    }

    /** onContext(fn) → unsubscribe; fn(context) after setContext() or setBase() changes anything. */
    onContext(fn) {
        this._contextListeners.add(fn);
        return () => this._contextListeners.delete(fn);
    }

    /**
     * Add a param, or replace the one with its id (keeping its value when the
     * new options still hold it). Throws on a bad definition.
     */
    define(spec, { silent = false } = {}) {
        const p = normalizeParam(spec, this.params);
        // a starting value is used once: kept, it would undo the reader's choice when the control is redefined
        delete p.value;
        const i = this.params.findIndex(x => x.id === p.id);
        const before = this.tokens();
        if (i >= 0) this.params[i] = p; else this.params.push(p);
        const given = { ...this.values };
        if (spec.value !== undefined) given[p.id] = spec.value;
        this.values = resolveParams(this.params, given);
        if (!silent) this._emit(before);
        return p;
    }

    remove(id) {
        const i = this.params.findIndex(x => x.id === id);
        if (i < 0) return false;
        const before = this.tokens();
        this.params.splice(i, 1);
        const { [id]: _, ...rest } = this.values;
        this.values = resolveParams(this.params, rest);
        this._emit(before);
        return true;
    }

    /**
     * Set a param's value. Returns { success, value } or { success: false,
     * error } when the value is not one it takes or the param does not
     * apply at the current settings.
     */
    set(id, value) {
        const p = this.get(id);
        if (!p) return { success: false, error: `No control "${id}".` };
        if (!this.active(p)) return { success: false, error: `Control "${id}" applies only while ${unmetWhen(p.when, this.params, this.values, this.context)}.` };
        if (validValue(p, value) === null) {
            if (isNumberParam(p)) return { success: false, error: `${JSON.stringify(value)} is not a number from ${p.min} to ${p.max}, which "${id}" takes${p.base ? ' as a difference from its base' : ''}.` };
            const opts = p.options.map(optionValue).join(', ');
            const how = p.multiple ? ' (give one or more of its options, as a list)' : p.control === 'range' ? ' (give two of its options, low and high)' : '';
            return { success: false, error: `${JSON.stringify(value)} is not an option of "${id}"${how}. Options: ${opts}.` };
        }
        const before = this.tokens();
        this.values = resolveParams(this.params, { ...this.values, [id]: value });
        this._emit(before);
        return { success: true, value: this.values[id] };
    }

    /** subscribe(fn) → unsubscribe; fn(changedTokenNames: Set) after each change. */
    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    /** The controls as get_map_state lists them. */
    describe() {
        return this.params.map(p => ({
            id: p.id,
            label: p.label || p.id,
            control: controlKind(p),
            tokens: [...paramTokenNames(p), ...optionTokenNames(p)],
            value: this.values[p.id],
            value_label: this.valueLabel(p),
            ...(isNumberParam(p) ? { min: p.min, max: p.max, step: p.step } : { options: p.options.map(optionValue) }),
            // the value is a difference; value_label shows the two together
            ...(p.base && { base: this.base(p.id), value_is: 'difference from base' }),
            ...(p.when && { when: p.when, applies: this.active(p) }),
        }));
    }

    _emit(before) {
        const after = this.tokens();
        const changed = new Set();
        for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (before[k] !== after[k]) changed.add(k);
        }
        if (!changed.size) return;
        for (const fn of [...this._listeners]) {
            try { fn(changed); } catch (err) { console.error('[params] listener failed:', err); }
        }
    }
}
