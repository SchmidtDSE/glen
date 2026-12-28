// @vitest-environment jsdom
// A control over a span of numbers, and one relative to a value from a
// report query (SchmidtDSE/glen#626).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ParamBus, normalizeParam, numberValue, paramDefault, resolveParams, paramsToLink, controlKind } from '../app/params.js';
import { ControlPanel } from '../app/control-panel.js';
import { bindParamBases } from '../app/param-base.js';
import { Scope } from '../app/scope.js';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { reportSettings } from '../app/report-export.js';
import { createControlTools } from '../core/plugins/controls.js';

const degrees = { id: 'adjust', label: 'Leaf threshold', token: 'ADJUST', control: 'number', min: -10, max: 10, step: 0.01, format: '{} °C' };
const based = { ...degrees, base: { query: 'heat/team', field: 'team_c' } };

describe('a number in a span', () => {
    it('is held to the span and its steps, with no floating point tail', () => {
        const p = normalizeParam(degrees);
        expect(numberValue(p, '0.3')).toBe(0.3);
        expect(numberValue(p, 1.23456)).toBe(1.23);
        expect(numberValue(p, -10)).toBe(-10);
        expect(numberValue(p, 10.01)).toBeNull();
        expect(numberValue(p, '1; DROP TABLE x')).toBeNull();
        expect(numberValue(p, '')).toBeNull();
        expect(Object.is(numberValue(p, -0.001), 0)).toBe(true);
        // a max that is not on a step is not reached
        expect(numberValue(normalizeParam({ id: 'x', min: 0, max: 10, step: 4 }), 10)).toBe(8);
    });

    it('defaults to `default`, else min, else no difference from its base', () => {
        expect(paramDefault(normalizeParam({ ...degrees, default: 2 }))).toBe(2);
        expect(paramDefault(normalizeParam(degrees))).toBe(-10);
        expect(paramDefault(normalizeParam(based))).toBe(0);
    });

    it('refuses a definition it cannot draw', () => {
        const bad = (o, why) => expect(() => normalizeParam({ ...degrees, ...o })).toThrow(why);
        bad({ options: [1, 2] }, /both options/);
        bad({ max: undefined }, /min and max/);
        bad({ min: 10, max: 0 }, /min below max/);
        bad({ step: 0 }, /step above 0/);
        bad({ control: 'range' }, /slider or number/);
        bad({ multiple: true }, /several picks/);
        bad({ base: { query: 'team', field: 'x' } }, /section\/query/);
        expect(() => normalizeParam({ id: 'x', options: [1, 2], control: 'number' })).toThrow(/number box/);
        expect(() => normalizeParam({ id: 'x', options: [1, 2], base: { query: 'a/b', field: 'x' } })).toThrow(/min and max/);
    });

    it('gives its token, and goes in the link away from its default', () => {
        const bus = new ParamBus([{ ...degrees, default: 0 }]);
        expect(bus.tokens()).toEqual({ ADJUST: '0' });
        expect(paramsToLink(bus.params, bus.values)).toEqual({ adjust: null });
        expect(bus.set('adjust', '1.5')).toEqual({ success: true, value: 1.5 });
        expect(bus.tokens()).toEqual({ ADJUST: '1.5' });
        expect(paramsToLink(bus.params, bus.values)).toEqual({ adjust: '1.5' });
        expect(resolveParams(bus.params, { adjust: '99' })).toEqual({ adjust: 0 });
        expect(bus.set('adjust', 11).error).toMatch(/from -10 to 10/);
    });

    it('is made and changed by the agent, and options replace the span', async () => {
        const bus = new ParamBus();
        const [create] = createControlTools({ bus });
        const call = async (args) => JSON.parse(await create.execute(args));
        const made = await call({ id: 'k', token: 'K', min: 0, max: 5, step: 0.5, value: '2.5' });
        expect(made).toMatchObject({ created: true, control: { control: 'slider', value: 2.5, min: 0, max: 5, step: 0.5 } });
        expect(made.control.options).toBeUndefined();
        expect((await call({ id: 'k', max: 2 })).control).toMatchObject({ value: 0, max: 2 });
        expect((await call({ id: 'k', options: [1, 2] })).control).toMatchObject({ options: [1, 2], value: 1 });
        expect((await call({ id: 'k', min: 0, max: 9 })).control).toMatchObject({ min: 0, max: 9, value: 1 });
    });
});

it('keeps the reader\'s setting when the agent changes a control it made with a value', async () => {
    const bus = new ParamBus();
    const [create] = createControlTools({ bus });
    await create.execute({ id: 'k', options: [1, 2, 3], value: '2' });
    bus.set('k', 3);
    await create.execute({ id: 'k', label: 'Rings' });
    expect(bus.values.k).toBe(3);
});

describe('its control in the panel', () => {
    const draw = (p) => {
        document.body.innerHTML = '<div id="pane"></div>';
        const bus = new ParamBus([p]);
        const panel = new ControlPanel(bus, { mount: document.getElementById('pane') });
        const row = panel.rows.get(p.id).row;
        return { bus, row, input: row.querySelector('input'), readout: row.querySelector('.param-value') };
    };
    const type = (input, v, event = 'change') => { input.value = v; input.dispatchEvent(new Event(event)); };

    it('is a slider that sets its value on release', () => {
        const { bus, input, readout } = draw({ ...degrees, control: undefined, step: 0.5, default: 0 });
        expect(controlKind(bus.params[0])).toBe('slider');
        expect([input.type, input.min, input.max, input.step]).toEqual(['range', '-10', '10', '0.5']);
        type(input, '1.5', 'input');
        expect(readout.textContent).toBe('1.5 °C');
        expect(bus.values.adjust).toBe(0);
        type(input, '1.5');
        expect(bus.values.adjust).toBe(1.5);
    });

    it('is a box that moves what is typed into the span', () => {
        const { bus, input } = draw({ ...degrees, default: 0 });
        expect(input.type).toBe('number');
        type(input, '3.456');
        expect([bus.values.adjust, input.value]).toEqual([3.46, '3.46']);
        type(input, '99');
        expect([bus.values.adjust, input.value]).toEqual([10, '10']);
        type(input, '99');
        expect(input.value).toBe('10');
        type(input, '');
        expect([bus.values.adjust, input.value]).toEqual([0, '0']);
    });

    it('shows and takes base plus difference, and waits for the base', () => {
        const { bus, input, readout } = draw(based);
        expect([input.disabled, input.value, readout.textContent]).toEqual([true, '', 'no value']);
        bus.setBase('adjust', 45.01);
        expect([input.disabled, input.value, input.min, input.max, readout.textContent]).toEqual([false, '45.01', '35.01', '55.01', '45.01 °C']);
        type(input, '46');
        expect(bus.values.adjust).toBe(0.99);
        expect(bus.tokens().ADJUST).toBe('0.99');
        expect(readout.textContent).toBe('46 °C (+0.99)');
        bus.setBase('adjust', 50);
        expect([bus.values.adjust, input.value]).toEqual([0.99, '50.99']);
        type(input, '');
        expect([bus.values.adjust, input.value]).toEqual([0, '50']);
    });
});

describe('a base read from the report', () => {
    const config = (over = {}) => ({
        subject: { kinds: [{ id: 'sp', singular: 'Species', plural: 'Species', list: 'LIST' }] },
        sections: [{
            id: 'heat',
            queries: { team: "TEAM {{ID}} {{METRIC}}", days: 'DAYS {{ID}} {{ADJUST}}', all: { sql: 'ALL', peers: true } },
            cards: [{ type: 'number', query: 'days', field: 'n' }],
        }],
        ...over,
    });
    let asked, answers, warn;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        asked = [];
        answers = {};
        warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());
    const flush = () => new Promise(r => setTimeout(r, 5));

    async function setup(param = based) {
        const bus = new ParamBus([{ id: 'metric', token: 'METRIC', options: ['tcrit', 't50'] }, param]);
        const spec = await loadReport(config(), { base: 'https://app.test/', fetchText: async () => '' });
        const query = async (sql) => {
            asked.push(sql);
            if (sql === 'LIST') return [{ id: 'a', name: 'Abies' }, { id: 'b', name: 'Betula' }];
            if (sql === 'ALL') return [{ id: 'a', team_c: 41 }, { id: 'b', team_c: 42 }];
            return answers[sql] ?? [{ n: 1 }];
        };
        const report = new Report({ spec, params: bus, query, pane: document.getElementById('pane') });
        const scope = new Scope({ params: bus, report });
        await report.start();
        bindParamBases(report, scope);
        await flush();
        return { bus, report };
    }

    it('follows the subject and the settings its query uses, keeping the difference', async () => {
        answers = { 'TEAM a tcrit': [{ team_c: 45 }], 'TEAM a t50': [{ team_c: 50 }], 'TEAM b t50': [{ team_c: 52.5 }] };
        const { bus, report } = await setup();
        expect(bus.base('adjust')).toBeNull();
        report.choose('a');
        await flush();
        expect(bus.base('adjust')).toBe(45);
        bus.set('adjust', 1);
        bus.set('metric', 't50');
        expect(bus.base('adjust')).toBeNull();   // never the last one's
        await flush();
        expect(bus.base('adjust')).toBe(50);
        report.choose('b');
        await flush();
        expect(bus.describe()[1]).toMatchObject({ value: 1, base: 52.5, value_label: '53.5 °C (+1)', value_is: 'difference from base' });
        expect(reportSettings(bus).find(s => s.id === 'adjust').value).toBe('53.5 °C (+1)');
    });

    it('runs no other query again when a base arrives', async () => {
        answers = { 'TEAM a tcrit': [{ team_c: 45 }] };
        const { report } = await setup();
        report.choose('a');
        await flush();
        expect(asked.filter(q => q.startsWith('DAYS'))).toEqual(['DAYS a 0']);
        expect(asked.filter(q => q.startsWith('TEAM'))).toEqual(['TEAM a tcrit']);
    });

    it('drops a base that comes back after another subject is chosen', async () => {
        let late;
        answers = { 'TEAM a tcrit': new Promise(r => { late = r; }), 'TEAM b tcrit': [{ team_c: 42 }] };
        const { bus, report } = await setup();
        report.choose('a');
        report.choose('b');
        await flush();
        late([{ team_c: 45 }]);
        await flush();
        expect(bus.base('adjust')).toBe(42);
    });

    it('takes the subject\'s row of a peers query', async () => {
        const { bus, report } = await setup({ ...based, base: { query: 'heat/all', field: 'team_c' } });
        report.choose('b');
        await flush();
        expect(bus.base('adjust')).toBe(42);
        report.choose('a');
        await flush();
        expect(bus.base('adjust')).toBe(41);
    });

    it('has none for a subject without a value, and warns once of a query the report lacks', async () => {
        answers = { 'TEAM a tcrit': [{ team_c: null }] };
        const { bus, report } = await setup();
        report.choose('a');
        await flush();
        expect(bus.base('adjust')).toBeNull();
        const other = await setup({ ...based, base: { query: 'heat/nope', field: 'team_c' } });
        other.report.choose('a');
        await flush();
        expect(warn.mock.calls.filter(c => /heat\/nope/.test(c[0]))).toHaveLength(1);
    });
});
