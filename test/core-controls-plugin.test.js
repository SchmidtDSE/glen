// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import plugin, { controlsPrompt } from '../core/plugins/controls.js';
import chartsPlugin from '../core/plugins/charts.js';
import { offersTokens } from '../app/scope.js';
import { ParamBus } from '../app/params.js';
import { ControlPanel } from '../app/control-panel.js';

function registry() {
    const tools = new Map();
    tools.set('create_slider', { name: 'create_slider' });
    tools.set('get_map_state', { name: 'get_map_state', description: 'Get the map state.' });
    return {
        tools,
        registerLocal: vi.fn((t) => tools.set(t.name, { ...t, source: 'local' })),
    };
}

const years = { id: 'years', label: 'Loss years', token: 'YEAR', control: 'range', options: [2001, 2010, 2020] };
const unit = { id: 'unit', label: 'Unit', token: 'UNIT', options: ['hex', 'radius'] };
const radius = { id: 'radius', label: 'Radius', token: 'K', control: 'slider', options: [1, 2, 3], when: { unit: 'radius' } };

async function setup(controls = [years, unit, radius]) {
    document.body.innerHTML = '<div id="sidebar-layers-pane"></div>';
    const sections = new Map();
    const map = {
        createSlider: vi.fn(async (a) => ({ success: true, layer: a.layer_id })),
        removeSlider: vi.fn((id) => ({ success: id === 'fires' })),
        addStateSection: (name, fn) => sections.set(name, fn),
    };
    const prompts = [];
    const ctx = { tools: registry(), map, layout: { menuMountId: 'sidebar-layers-pane' }, addPrompt: (t) => t && prompts.push(t) };
    await plugin.setup(ctx, { controls });
    const call = async (name, args) => JSON.parse(await ctx.tools.tools.get(name).execute(args));
    return { ctx, map, sections, prompts, call };
}

// Setting a control rewrites the page's link, which the next setup reads.
beforeEach(() => history.replaceState(null, '', '/app/'));

describe('glen core controls plugin (#426)', () => {
    it('puts the configured controls on the bus and in the layer panel', async () => {
        const { ctx } = await setup();
        expect(ctx.params.tokens()).toMatchObject({ YEAR_MIN: '2001', YEAR_MAX: '2020', UNIT: 'hex', K: '1' });
        const section = document.querySelector('#sidebar-layers-pane > .param-controls');
        expect(section).not.toBeNull();
        expect(document.getElementById('sidebar-layers-pane').firstElementChild).toBe(section);
        expect([...section.querySelectorAll('.param')].map(r => r.dataset.paramId)).toEqual(['years', 'unit', 'radius']);
        expect(section.querySelector('[data-param-id="radius"]').hidden).toBe(true);
    });

    it('replaces create_slider with create_control and remove_widget', async () => {
        const { ctx } = await setup();
        expect(ctx.tools.tools.has('create_slider')).toBe(false);
        expect(ctx.tools.tools.has('create_control')).toBe(true);
        expect(ctx.tools.tools.has('remove_widget')).toBe(true);
    });

    it('names the controls and their tokens in the prompt, without their values', async () => {
        const { prompts } = await setup();
        expect(prompts[0]).toContain('- Loss years (`years`): {{YEAR_MIN}}, {{YEAR_MAX}}');
        expect(prompts[0]).not.toMatch(/2020/);
        expect(controlsPrompt(new ParamBus())).toBe('');
    });

    it('lists the controls in get_map_state, and says so in its description', async () => {
        const { ctx, sections } = await setup();
        expect(sections.get('controls')()[0]).toMatchObject({ id: 'years', value: [2001, 2020], value_label: '2001 – 2020' });
        expect(ctx.tools.tools.get('get_map_state').description).toMatch(/controls/);
    });

    it('makes a filter slider from a configured filter control', async () => {
        const { map } = await setup([{ bind: 'filter', layer_id: 'fires', field: 'YEAR_', min: 1950, max: 2024 }]);
        expect(map.createSlider).toHaveBeenCalledWith(expect.objectContaining({ layer_id: 'fires', field: 'YEAR_' }));
    });

    it('skips a bad configured control and keeps the rest', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { ctx } = await setup([{ id: 'bad', options: [] }, unit]);
        expect(ctx.params.params.map(p => p.id)).toEqual(['unit']);
        warn.mockRestore();
    });
});

describe('create_control', () => {
    it('adds a param control the panel draws', async () => {
        const { ctx, call } = await setup([]);
        const res = await call('create_control', { id: 'land', label: 'Land use', options: [{ value: 'cocoa', label: 'Cocoa', tokens: { PATH: 'a' } }, { value: 'soy', label: 'Soy', tokens: { PATH: 'b' } }] });
        expect(res).toMatchObject({ success: true, created: true, control: { id: 'land', tokens: ['LAND', 'PATH'], value: 'cocoa' } });
        expect(ctx.params.tokens().PATH).toBe('a');
        const buttons = document.querySelectorAll('[data-param-id="land"] button');
        expect([...buttons].map(b => b.textContent)).toEqual(['Cocoa', 'Soy']);
        expect(buttons[0].getAttribute('aria-checked')).toBe('true');
    });

    it('sets a value by id alone, and refuses one that is not an option', async () => {
        const { ctx, call } = await setup();
        expect(await call('create_control', { id: 'years', value: '2010,2020' })).toMatchObject({ success: true, updated: true, control: { value: [2010, 2020] } });
        expect(ctx.params.tokens().YEAR_MIN).toBe('2010');
        const bad = await call('create_control', { id: 'years', value: '2005,2020' });
        expect(bad.success).toBe(false);
        expect(bad.error).toMatch(/Options: 2001, 2010, 2020/);
    });

    it('changes the fields of a control it made, keeping the rest', async () => {
        const { ctx, call } = await setup();
        await call('create_control', { id: 'scale', label: 'Scale', options: ['hex', 'county'] });
        expect(await call('create_control', { id: 'scale', label: 'Unit of analysis' })).toMatchObject({ success: true, updated: true });
        expect(ctx.params.get('scale')).toMatchObject({ label: 'Unit of analysis', options: ['hex', 'county'] });
        expect(document.querySelector('[data-param-id="scale"] .step-label').textContent).toBe('Unit of analysis');
    });

    it('sets only the value of a control the app defines, as its option, and never replaces it (SchmidtDSE/glen#686)', async () => {
        const w = { id: 'w_wui', label: 'Weight: communities nearby', token: 'W_WUI', control: 'slider', options: Array.from({ length: 21 }, (_, i) => Math.round(i * 5) / 100), value: 0.5 };
        const { ctx, call } = await setup([w]);
        const res = await call('create_control', { id: 'w_wui', label: 'Weight', control: 'slider', token: 'W_WUI', options: ['0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6'], value: '0.40' });
        expect(res).toMatchObject({ success: true, updated: true, control: { value: 0.4 }, note: expect.stringMatching(/app's control, so only its value was set; its label, token, options, control stay/) });
        expect(ctx.params.get('w_wui')).toMatchObject({ label: 'Weight: communities nearby', options: w.options });
        expect(ctx.params.values.w_wui).toBe(0.4);
        expect(await call('create_control', { id: 'w_wui', options: [0, 1] })).toMatchObject({ success: false, error: expect.stringMatching(/app's control: its options cannot be changed. Give "value"/) });
        expect(await call('create_control', { id: 'w_wui', value: '0.42' })).toMatchObject({ success: false, error: expect.stringMatching(/not an option/) });
    });

    it('reports a bad definition', async () => {
        const { call } = await setup();
        expect(await call('create_control', { id: 'x', token: 'UNIT', options: [1] })).toMatchObject({ success: false, error: expect.stringMatching(/already binds/) });
        expect(await call('create_control', { bind: 'style' })).toMatchObject({ success: false });
    });

    it('passes a filter control to the map\'s slider', async () => {
        const { map, call } = await setup();
        await call('create_control', { bind: 'filter', layer_id: 'fires', field: 'YEAR_', min: 1, max: 2, mode: '>=' });
        expect(map.createSlider).toHaveBeenCalledWith(expect.objectContaining({ layer_id: 'fires', mode: '>=' }));
    });

    it('makes the agent\'s filter a two-handle range by default, with no play button', async () => {
        const { map, call } = await setup();
        await call('create_control', { bind: 'filter', layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, value: '2015,2025', animate: true });
        const sent = map.createSlider.mock.calls.at(-1)[0];
        expect(sent).toMatchObject({ layer_id: 'fires', mode: 'range', default: '2015,2025' });
        expect(sent).not.toHaveProperty('animate');
    });

    it('leaves a configured filter slider\'s mode to its config', async () => {
        const { map } = await setup([{ bind: 'filter', layer_id: 'fires', field: 'YEAR_', min: 1950, max: 2024 }]);
        expect(map.createSlider.mock.calls[0][0].mode).toBeUndefined();
    });
});

describe('remove_widget', () => {
    it('removes a control, a chart, or a layer\'s filter slider', async () => {
        const { ctx, call } = await setup();
        ctx.charts = { has: (id) => id === 'c1', remove: vi.fn(), describe: () => [{ chart_id: 'c1' }] };
        expect(await call('remove_widget', { id: 'unit' })).toMatchObject({ success: true, removed: 'control' });
        expect(document.querySelector('[data-param-id="unit"]')).toBeNull();
        expect(await call('remove_widget', { id: 'c1' })).toMatchObject({ success: true, removed: 'chart' });
        expect(ctx.charts.remove).toHaveBeenCalledWith('c1');
        expect(await call('remove_widget', { id: 'fires' })).toMatchObject({ success: true, removed: 'filter slider' });
        const miss = await call('remove_widget', { id: 'nope' });
        expect(miss.error).toMatch(/Controls and charts: years, radius, c1/);
    });
});

describe('ControlPanel', () => {
    let bus, mount;
    beforeEach(() => {
        document.body.innerHTML = '<div id="m"></div>';
        mount = document.getElementById('m');
        bus = new ParamBus([years, unit, radius, { id: 'many', token: 'MANY', options: [1, 2, 3, 4, 5, 6], format: '{} km' }]);
        new ControlPanel(bus, { mount });
    });

    it('sets the bus from buttons, menus, sliders and ranges', () => {
        document.querySelectorAll('[data-param-id="unit"] button')[1].click();
        expect(bus.values.unit).toBe('radius');
        expect(document.querySelector('[data-param-id="radius"]').hidden).toBe(false);

        const sel = document.querySelector('[data-param-id="many"] select');
        expect(sel.options[2].textContent).toBe('3 km');
        sel.value = '2';
        sel.dispatchEvent(new Event('change'));
        expect(bus.values.many).toBe(3);

        const k = document.querySelector('[data-param-id="radius"] input');
        k.value = '2';
        k.dispatchEvent(new Event('input'));             // dragging moves the handle only
        expect(bus.values.radius).toBe(1);
        k.dispatchEvent(new Event('change'));            // the value is set on release
        expect(bus.values.radius).toBe(3);
        document.querySelectorAll('[data-param-id="radius"] .param-stops button')[1].click();
        expect(bus.values.radius).toBe(2);

        const [lo, hi] = document.querySelectorAll('[data-param-id="years"] .pr-track input');
        hi.value = '1';
        hi.dispatchEvent(new Event('input'));
        expect(document.querySelector('[data-param-id="years"] .param-value').textContent).toBe('2001 – 2010');
        hi.dispatchEvent(new Event('change'));
        expect(bus.values.years).toEqual([2001, 2010]);
        lo.value = '2';                                   // past the high handle: held to it
        lo.dispatchEvent(new Event('input'));
        lo.dispatchEvent(new Event('change'));
        expect(bus.values.years).toEqual([2010, 2010]);
        // a stop moves the nearer handle
        document.querySelectorAll('[data-param-id="years"] .param-stops button')[0].click();
        expect(bus.values.years).toEqual([2001, 2010]);
    });

    it('labels only every few stops when there are many', () => {
        const yrs = new ParamBus([{ id: 'y', control: 'range', options: Array.from({ length: 25 }, (_, i) => 2001 + i) }]);
        document.body.innerHTML = '<div id="m2"></div>';
        new ControlPanel(yrs, { mount: document.getElementById('m2') });
        const labels = [...document.querySelectorAll('.param-stops button')].map(b => b.textContent).filter(Boolean);
        expect(labels).toEqual(['2001', '2005', '2009', '2013', '2017', '2021', '2025']);
        expect(document.querySelectorAll('.param-stops button')[1].getAttribute('aria-label')).toBe('2002');
    });

    it('shows a value the agent set', () => {
        bus.set('years', [2010, 2020]);
        const [lo, hi] = document.querySelectorAll('[data-param-id="years"] .pr-track input');
        expect([lo.value, hi.value]).toEqual(['1', '2']);
    });
});

describe('charts plugin with controls', () => {
    it('knows when the app loads the controls plugin', () => {
        expect(offersTokens({ plugins: ['core/plugins/controls.js', 'core/plugins/charts.js'] })).toBe(true);
        expect(offersTokens({ plugins: [{ url: 'https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@v4.1.0/core/plugins/controls.js' }] })).toBe(true);
        expect(offersTokens({ plugins: ['core/plugins/charts.js'] })).toBe(false);
    });

    it('draws the configured charts once the app is ready, with their tokens filled', async () => {
        document.body.innerHTML = '<div id="sidebar-layers-pane"></div>';
        const ready = [];
        const tools = new Map();
        const run = vi.fn(async () => 'rows\n[{"y":2001,"v":1}]');
        tools.set('query', { inputSchema: { properties: { sql_query: {} } } });
        const ctx = {
            config: { plugins: ['core/plugins/controls.js', 'core/plugins/charts.js'] },
            tools: { tools, registerLocal: (t) => tools.set(t.name, t), execute: async (n, a) => ({ success: true, result: await run(a) }) },
            layout: { menuMountId: 'sidebar-layers-pane' },
            onReady: (fn) => ready.push(fn),
        };
        await chartsPlugin.setup(ctx, { charts: [{ chart_id: 'loss', chart_type: 'line', x: 'y', y: 'v', sql: 'SELECT y, v FROM t WHERE y >= {{YEAR_MIN}}', when: { unit: 'hex' } }] });
        await plugin.setup(ctx, { controls: [years, unit] });
        ctx.charts.render = vi.fn(async (spec, rows, o) => ({ id: o.id }));
        ctx.charts.setHidden = vi.fn();
        await ready[0]();
        expect(run.mock.calls[0][0].sql_query).toContain('WHERE y >= 2001');
        expect(ctx.tools.tools.get('render_chart').live.has('loss')).toBe(true);
        expect(ctx.tools.tools.get('render_chart').description).toMatch(/TOKEN/);
    });
});

describe('controls in the link (SchmidtDSE/glen#506)', () => {
    it('opens with the link\'s settings, held to the options', async () => {
        history.replaceState(null, '', '/app/?years=2010,2020&unit=radius&radius=3');
        const { ctx } = await setup();
        expect(ctx.params.tokens()).toMatchObject({ YEAR_MIN: '2010', YEAR_MAX: '2020', UNIT: 'radius', K: '3' });
        expect(document.querySelector('[data-param-id="radius"]').hidden).toBe(false);
    });

    it('ignores a value that is not an option, and a drill-down whose "when" does not hold', async () => {
        history.replaceState(null, '', "/app/?years=1999,2020&unit=x';--&radius=3");
        const { ctx } = await setup();
        expect(ctx.params.tokens()).toMatchObject({ YEAR_MIN: '2001', YEAR_MAX: '2020', UNIT: 'hex', K: '1' });
    });

    it('writes a changed control to the link, and removes it at its default', async () => {
        history.replaceState(null, '', '/app/?harness=h#data');
        const { ctx } = await setup();
        ctx.params.set('years', '2010,2020');
        ctx.params.set('unit', 'radius');
        expect(location.search).toBe('?harness=h&years=2010,2020&unit=radius');
        expect(location.hash).toBe('#data');
        ctx.params.set('unit', 'hex');
        expect(location.search).toBe('?harness=h&years=2010,2020');
    });

    it('takes a removed control out of the link', async () => {
        history.replaceState(null, '', '/app/?unit=radius');
        const { ctx, call } = await setup();
        await call('create_control', { id: 'scen', label: 'Scenario', options: ['low', 'high'], value: 'high' });
        expect(location.search).toBe('?unit=radius&scen=high');
        await call('remove_widget', { id: 'scen' });
        expect(location.search).toBe('?unit=radius');
        await call('remove_widget', { id: 'unit' });
        expect(location.search).toBe('');
    });

    it('leaves a control whose id core uses out of the link', async () => {
        history.replaceState(null, '', '/app/?map=7/18/-77');
        const { ctx } = await setup([{ id: 'map', label: 'Map', options: ['a', 'b'] }]);
        expect(ctx.params.values.map).toBe('a');
        ctx.params.set('map', 'b');
        expect(location.search).toBe('?map=7/18/-77');
    });
});

describe('a menu control of several picks', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="m"></div>'; });

    it('shows a pick it refuses to drop as still checked, and closes menus with one document listener', () => {
        const bus = new ParamBus([{ id: 'agency', token: 'AGENCY', multiple: true, control: 'menu', value: ['a'], options: ['a', 'b', 'c'] }]);
        const add = vi.spyOn(document, 'addEventListener');
        const panel = new ControlPanel(bus, { mount: document.getElementById('m') });
        const box = v => [...document.querySelectorAll('[data-param-id="agency"] input[type=checkbox]')].find(cb => cb.parentElement.textContent.trim() === v);
        // the last pick cannot be dropped: its box stays checked
        box('a').checked = false;
        box('a').dispatchEvent(new Event('change'));
        expect(bus.values.agency).toEqual(['a']);
        expect(box('a').checked).toBe(true);
        // rebuilding the controls adds no listener of its own
        const before = add.mock.calls.filter(c => c[0] === 'click').length;
        panel.render(); panel.render();
        expect(add.mock.calls.filter(c => c[0] === 'click').length).toBe(before);
        const menu = document.querySelector('details.param-menu');
        menu.open = true;
        document.body.click();
        expect(menu.open).toBe(false);
        add.mockRestore();
    });
});
