/**
 * controls.js — glen core plugin: controls whose values enter SQL as
 * {{TOKEN}}s (SchmidtDSE/glen#426), with the tools the agent uses to make and
 * change them.
 *
 * A control is a param (app/params.js), in the form ported from glen-charts'
 * `params`: an id, a label, a token, its options and how it is drawn.
 * Charts whose `sql` uses a token re-run when the reader changes it (with the
 * charts plugin). The app's config lists the controls it starts with; the
 * agent adds, changes and removes them with `create_control` and
 * `remove_widget`, which take the same objects, and sees them, with what the
 * reader chose, in `get_map_state`.
 *
 *   { "url": "…/core/plugins/controls.js", "options": { "controls": [
 *       { "id": "years", "label": "Loss years", "token": "YEAR", "control": "range",
 *         "options": [2001, 2005, 2010, 2015, 2020, 2024] },
 *       { "id": "land", "label": "Land use", "token": "LAND", "options": [
 *           { "value": "cocoa", "label": "Cocoa", "tokens": { "LAND_PATH": "s3://…/cocoa.parquet" } },
 *           { "value": "soy", "label": "Soy", "tokens": { "LAND_PATH": "s3://…/soy.parquet" } } ] },
 *       { "bind": "filter", "layer_id": "fires/perimeters", "field": "YEAR_", "min": 1950, "max": 2024 }
 *   ] } }
 *
 * A control with `"bind": "filter"` is the layer slider of create_slider: it
 * filters one vector layer by a feature property, with no query. With this
 * plugin, `create_control` takes over from `create_slider`.
 */

import { sliderArgs } from '../../app/map-control-tools.js';

const CONTROL_FIELDS = ['id', 'label', 'token', 'tokens', 'options', 'control', 'default', 'when', 'format', 'all_label', 'min', 'max', 'step'];

/** The prompt section naming the configured controls and their tokens (static per deployment). */
export function controlsPrompt(bus) {
    if (!bus.params.length) return '';
    const lines = bus.describe().map(c => `- ${c.label} (\`${c.id}\`): ${c.tokens.map(t => `{{${t}}}`).join(', ')}`);
    return `## Controls\n\nThe reader's settings, which SQL can use as tokens:\n${lines.join('\n')}`;
}

/** create_control and remove_widget, over a ParamBus, its panel, the map and the charts. */
export function createControlTools({ bus, panel, map, charts }) {
    const createControl = {
        name: 'create_control',
        description: `Add a control to the Settings section of the layer panel, change one, or set its value.

bind "param" (default): a setting whose value enters SQL as a {{TOKEN}}. Give id, label, token and options; an option is a value or {"value", "label", "tokens"}, and an option's "tokens" are bound while it is chosen, so one choice can set a dataset path and its column together. control "range" takes ordered options and binds {{TOKEN_MIN}} and {{TOKEN_MAX}}; "slider" picks one of ordered options; "segmented" and "select" pick one. For any number in a span, give min, max and step in place of options, with control "slider" or "number" (a box to type in). "when": {"<control id>": value} shows a control only at that setting of another.

bind "filter": a slider that filters one vector layer by a numeric feature property, such as a year, with no query. Give layer_id, field, min and max. mode "range" (default) has two handles and shows features between them; ">=" and "<=" have one handle and show features at or above, or at or below, it; "==" shows only features equal to it. "value" sets where the handles start, as "low,high" for a range.

Call again with the same id to change a control you made: fields you pass replace the old ones, and "value" alone sets what it shows. A control the app defines keeps its options, label, token and form; only its value can be set. get_map_state lists the controls and their values.`,
        inputSchema: {
            type: 'object',
            properties: {
                bind: { type: 'string', enum: ['param', 'filter'], description: 'param (default): a {{TOKEN}} for SQL. filter: a slider that filters a vector layer.' },
                id: { type: 'string', description: 'param: the control\'s id (letters, digits, "_" and "-")' },
                label: { type: 'string', description: 'Label shown on the control' },
                token: { type: 'string', description: 'param: the token name, used as {{TOKEN}} in SQL. Defaults to the id in capitals.' },
                options: { type: 'array', items: {}, description: 'param: the choices, as values or {"value", "label", "tokens"} objects. A value is always one of these, so it is safe in SQL.' },
                control: { type: 'string', enum: ['segmented', 'select', 'slider', 'range', 'number'], description: 'param: how it is drawn. Default: buttons for up to five options, else a menu; a slider for min and max.' },
                default: { type: 'string', description: 'param: the starting value; for a range, two options as "low,high"' },
                value: { type: 'string', description: 'param: set the control to this value (for a control that get_map_state gives a base, the difference from it); for a range, two options as "low,high"; for a control that takes several picks, its options separated by commas. filter: where the handles start, "low,high" for a range.' },
                when: { type: 'object', description: 'param: show this control only when other controls have these values, e.g. {"unit": "radius"}' },
                format: { type: 'string', description: 'param: label for a bare option value, with {} for the value, e.g. "{} km"' },
                layer_id: { type: 'string', description: 'filter: the vector layer to filter' },
                field: { type: 'string', description: 'filter: the numeric feature property' },
                min: { type: 'number', description: 'The lowest number: of a filter slider, or of a param without options' },
                max: { type: 'number', description: 'The highest number, likewise' },
                step: { type: 'number', description: 'The step between numbers (default 1)' },
                mode: { type: 'string', enum: ['range', '>=', '<=', '=='], description: 'filter: how the field compares with the slider. Default range.' },
            },
            required: [],
        },
        execute: async (args = {}) => JSON.stringify(await applyControl(args)),
    };

    // the controls this tool made; every other control is the app's, whose definition stays (SchmidtDSE/glen#686)
    const made = new Set();

    async function applyControl(args) {
        if (args.bind === 'filter') {
            if (!map?.createSlider) return { success: false, error: 'This app has no map to filter.' };
            const { bind, ...rest } = args;
            return map.createSlider(sliderArgs(rest));
        }
        if (args.bind && args.bind !== 'param') return { success: false, error: `Unknown bind "${args.bind}"; use param or filter.` };
        const prev = args.id != null ? bus.get(String(args.id)) : null;
        const fields = Object.fromEntries(CONTROL_FIELDS.filter(k => args[k] !== undefined).map(k => [k, args[k]]));
        if (prev && !made.has(prev.id)) {
            const left = Object.keys(fields).filter(k => k !== 'id');
            if (args.value === undefined) {
                return { success: false, error: `"${prev.id}" is the app's control: its ${left.join(', ') || 'definition'} cannot be changed. Give "value" to set it.` };
            }
            const res = bus.set(prev.id, args.value);
            if (!res.success) return res;
            const control = bus.describe().find(c => c.id === prev.id);
            return { success: true, updated: true, control, ...(left.length && { note: `"${prev.id}" is the app's control, so only its value was set; its ${left.join(', ')} stay as the app defines them.` }) };
        }
        // options and a span replace each other
        const kept = { ...(prev || {}) };
        if (fields.options) {
            for (const k of ['min', 'max', 'step']) { delete fields[k]; delete kept[k]; }
        } else if (fields.min !== undefined || fields.max !== undefined) {
            delete kept.options;
        }
        try {
            if (prev && Object.keys(fields).length === 1 && args.value !== undefined) {
                const res = bus.set(prev.id, args.value);
                if (!res.success) return res;
            } else {
                made.add(bus.define({ ...kept, ...fields, ...(args.value !== undefined && { value: args.value }) }).id);
                panel?.render();
                if (args.value !== undefined && String(bus.values[args.id]) !== String(args.value)) {
                    const res = bus.set(String(args.id), args.value);
                    if (!res.success) return res;
                }
            }
        } catch (err) {
            return { success: false, error: err.message };
        }
        const control = bus.describe().find(c => c.id === String(args.id));
        return { success: true, ...(prev ? { updated: true } : { created: true }), control };
    }

    const removeWidget = {
        name: 'remove_widget',
        description: 'Remove a control from Settings (by its id) or a layer\'s filter slider (by its layer_id).',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'The id of what to remove' },
            },
            required: ['id'],
        },
        execute: (args = {}) => {
            const id = String(args.id ?? '');
            if (bus.get(id)) {
                bus.remove(id);
                panel?.render();
                return JSON.stringify({ success: true, removed: 'control', id });
            }
            if (charts?.()?.has?.(id)) {
                charts().remove(id);
                return JSON.stringify({ success: true, removed: 'chart', id });
            }
            if (map?.removeSlider && map.removeSlider(id).success) {
                return JSON.stringify({ success: true, removed: 'filter slider', id });
            }
            const known = [...bus.params.map(p => p.id), ...(charts?.()?.describe?.() || []).map(c => c.chart_id)];
            return JSON.stringify({ success: false, error: `Nothing called "${id}". ${known.length ? `Controls and charts: ${known.join(', ')}.` : 'There are no controls or charts.'}` });
        },
    };

    return [createControl, removeWidget];
}

const plugin = {
    name: 'controls',

    async setup(ctx, options = {}) {
        const [{ ParamBus, paramsFromLink, paramsToLink, resolveParams }, { ControlPanel }, link] = await Promise.all([
            import('../../app/params.js'),
            import('../../app/control-panel.js'),
            import('../../app/link-state.js'),
        ]);
        const bus = new ParamBus();
        const filters = [];
        for (const spec of Array.isArray(options.controls) ? options.controls : []) {
            if (spec?.bind === 'filter') { filters.push(spec); continue; }
            try {
                const { bind, ...p } = spec || {};
                bus.define(p, { silent: true });
            } catch (err) {
                console.warn('[controls] Control skipped:', err.message);
            }
        }
        // The link's settings (SchmidtDSE/glen#506), held to each control's
        // options, before anything is drawn with them.
        const win = options.window ?? (typeof window !== 'undefined' ? window : null);
        const given = paramsFromLink(bus.params, link.linkParams(win), link.RESERVED_LINK_KEYS);
        if (Object.keys(given).length) bus.values = resolveParams(bus.params, { ...bus.values, ...given });
        // From here the link follows the controls; a removed control leaves it.
        let written = new Set(Object.keys(given));
        bus.subscribe(() => {
            const entries = paramsToLink(bus.params, bus.values, link.RESERVED_LINK_KEYS);
            for (const id of written) if (!(id in entries)) entries[id] = null;
            written = new Set(Object.keys(entries).filter(id => entries[id] != null));
            link.updateLink(entries, win);
        });
        // The page's scope reads the controls' tokens and `when` from it (app/scope.js).
        ctx.params = bus;
        const { scopeOf } = await import('../../app/scope.js');
        scopeOf(ctx).setParams(bus);

        const doc = typeof document !== 'undefined' ? document : null;
        const mount = doc && ctx.layout?.menuMountId ? doc.getElementById(ctx.layout.menuMountId) : null;
        const panel = mount ? new ControlPanel(bus, { mount, doc }) : null;
        ctx.controls = panel;

        for (const spec of filters) {
            const res = await ctx.map?.createSlider?.(spec);
            if (res && !res.success) console.warn('[controls] Filter slider skipped:', res.error);
        }

        // create_control takes over from create_slider.
        ctx.tools.tools?.delete?.('create_slider');
        for (const t of createControlTools({ bus, panel, map: ctx.map, charts: () => ctx.charts || null })) ctx.tools.registerLocal(t);

        // charts are another plugin, which may be set up after this one or not at all (SchmidtDSE/glen#716)
        ctx.addToolNote?.('create_control', (has) => has('render_chart')
            && 'A chart drawn with render_chart whose sql uses a control\'s token re-runs whenever the reader changes the control.');
        ctx.addToolNote?.('remove_widget', (has) => has('render_chart')
            && 'It also removes a chart, by its chart_id. Charts that used a removed control\'s tokens stop updating.');

        ctx.map?.addStateSection?.('controls', () => (bus.params.length ? bus.describe() : null));
        const state = ctx.tools.tools?.get?.('get_map_state');
        if (state) state.description += ' It lists the Settings section\'s controls first, each with its current value and value_label: call it to say what a report, chart or plan was run with, rather than reading tokens back in SQL.';
        ctx.addPrompt?.(controlsPrompt(bus));
    },
};

export default plugin;
