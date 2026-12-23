// @vitest-environment jsdom
// The page's scope (SchmidtDSE/glen#667): one token source and one `when` for
// every part that runs SQL or fills a filter, over the controls, the report or
// both, and the charts and layer filters that read it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Scope, scopeOf, offersTokens, fillSqlArgs, takesSql } from '../app/scope.js';
import { ParamBus } from '../app/params.js';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { ChartRenderer } from '../app/chart-renderer.js';
import { createRenderChartTool } from '../app/chart-tool.js';
import { bindParamFilters } from '../app/param-filters.js';

const config = {
    tokens: { UNITS: 'SELECT * FROM units WHERE h8 IN ({{CELLS}})' },
    subject: {
        kinds: [
            { id: 'forest', singular: 'Forest', plural: 'Forests', list: 'FORESTS', cells: 'FOREST {{ID}}' },
            { id: 'huc', singular: 'Watershed', plural: 'Watersheds', list: 'HUCS', cells: 'HUC {{ID}}' },
        ],
    },
    sections: [{ id: 'plan', queries: { a: 'PLAN {{UNITS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] }],
};
const rows = { FORESTS: [{ id: 'f1', name: 'Tahoe' }, { id: 'f2', name: 'Eldorado' }], HUCS: [{ id: 'h1', name: 'Upper Yuba' }] };

async function makeReport(bus) {
    const spec = await loadReport(config, { base: 'https://app.test/', fetchText: async () => '' });
    const report = new Report({ spec, params: bus, query: async (sql) => rows[sql] || [{ n: 1 }], pane: document.getElementById('pane') });
    await report.start();
    return report;
}

describe('the scope', () => {
    let bus;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        bus = new ParamBus([{ id: 'budget', token: 'BUDGET', options: [10, 20] }, { id: 'mode', options: ['a', 'b'] }]);
    });

    it('gives the controls\' tokens and `when` with no report, and hears their changes', () => {
        const scope = new Scope({ params: bus });
        expect(scope.tokens().BUDGET).toBe('10');
        expect(scope.applies({ mode: 'b' })).toBe(false);
        expect(scope.applies(null)).toBe(true);
        const fn = vi.fn();
        scope.subscribe(fn);
        bus.set('mode', 'b');
        expect(fn).toHaveBeenCalled();
        expect(scope.applies({ mode: 'b' })).toBe(true);
    });

    it('fills a template, or gives null and says why while a token is unbound, inside a token too', async () => {
        const report = await makeReport(bus);
        const scope = new Scope({ params: bus, report });
        expect(scope.fill('SELECT {{BUDGET}}')).toBe('SELECT 10');
        expect(scope.fill('SELECT n FROM ({{UNITS}})')).toBeNull();
        expect(scope.unbound('SELECT n FROM ({{UNITS}})')).toEqual(['CELLS']);
        expect(scope.whyUnbound('{{UNITS}}', 'sql')).toMatch(/Unbound token \{\{CELLS\}\} in sql; bound now: .*\{\{BUDGET\}\}/);
        report.choose('f1', { kind: 'forest' });
        expect(scope.fill('SELECT n FROM ({{UNITS}})')).toBe('SELECT n FROM (SELECT * FROM units WHERE h8 IN (FOREST f1))');
    });

    it('takes the report\'s tokens and the subject\'s kind for `when`, attached in either order', async () => {
        const scope = new Scope();
        const fn = vi.fn();
        scope.subscribe(fn);
        const report = await makeReport(bus);
        scope.setReport(report);
        scope.setParams(bus);
        expect(fn).toHaveBeenCalledTimes(2);
        expect(scope.applies({ kind: 'forest' })).toBe(false);
        fn.mockClear();
        report.choose('f1', { kind: 'forest' });
        expect(fn).toHaveBeenCalled();
        expect(scope.tokens().ID).toBe('f1');
        expect(scope.applies({ kind: 'forest' })).toBe(true);
        expect(scope.applies({ kind: 'forest', mode: 'b' })).toBe(false);
        expect(scope.applies({ not: { kind: 'huc' } })).toBe(true);
    });

    it('names the tokens bound now for get_map_state, leaving out one waiting on a subject (SchmidtDSE/glen#668)', async () => {
        const report = await makeReport(bus);
        const scope = new Scope({ params: bus, report });
        expect(scope.boundNames()).toContain('BUDGET');
        expect(scope.boundNames()).not.toContain('UNITS');
        expect(scope.boundNames()).not.toContain('CELLS');
        report.choose('f1', { kind: 'forest' });
        expect(scope.boundNames()).toEqual(expect.arrayContaining(['BUDGET', 'CELLS', 'ID', 'NAME', 'UNITS']));
    });

    it('fills a tool call\'s sql or sql_query, and refuses one with a token unbound (SchmidtDSE/glen#668)', async () => {
        const report = await makeReport(bus);
        const scope = new Scope({ params: bus, report });
        expect(() => fillSqlArgs(scope, { sql: 'SELECT n FROM ({{UNITS}})' })).toThrow(/Unbound token \{\{CELLS\}\} in sql/);
        report.choose('f2', { kind: 'forest' });
        expect(fillSqlArgs(scope, { sql_query: 'SELECT n FROM ({{UNITS}})', agg: 'MIN' }))
            .toEqual({ sql_query: 'SELECT n FROM (SELECT * FROM units WHERE h8 IN (FOREST f2))', agg: 'MIN' });
        expect(takesSql({ inputSchema: { properties: { sql: {} } } })).toBe(true);
        expect(takesSql({ inputSchema: { properties: { id: {} } } })).toBe(false);
    });

    it('fills any argument named sql, sql_query or ending in _sql (SchmidtDSE/glen#697)', async () => {
        const report = await makeReport(bus);
        const scope = new Scope({ params: bus, report });
        report.choose('f2', { kind: 'forest' });
        expect(fillSqlArgs(scope, { units_sql: 'SELECT h8 FROM ({{UNITS}})', k: 2, name: '{{UNITS}}' }))
            .toEqual({ units_sql: 'SELECT h8 FROM (SELECT * FROM units WHERE h8 IN (FOREST f2))', k: 2, name: '{{UNITS}}' });
        expect(takesSql({ inputSchema: { properties: { units_sql: {}, k: {} } } })).toBe(true);
        expect(takesSql({ inputSchema: { properties: { sqlish: {}, mysql: {} } } })).toBe(false);
    });

    it('is made once per page, with the controls and report already there', () => {
        const ctx = { params: bus };
        const scope = scopeOf(ctx);
        expect(scopeOf(ctx)).toBe(scope);
        expect(scope.params).toBe(bus);
    });

    it('knows an app offers tokens by its controls plugin or its report', () => {
        expect(offersTokens({ plugins: ['core/plugins/controls.js'] })).toBe(true);
        expect(offersTokens({ subject: {} })).toBe(true);
        expect(offersTokens({ sections: [{}] })).toBe(true);
        expect(offersTokens({ plugins: ['core/plugins/charts.js'] })).toBe(false);
    });
});

describe('charts over the report (SchmidtDSE/glen#667)', () => {
    let bus, report, renderer, query, tool;
    beforeEach(async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="pane"></div><div id="charts"></div>';
        bus = new ParamBus([{ id: 'budget', token: 'BUDGET', options: [10, 20] }]);
        report = await makeReport(bus);
        renderer = new ChartRenderer({ mount: document.getElementById('charts') });
        query = vi.fn(async () => '[{"y":1,"v":2}]');
        tool = createRenderChartTool(renderer, query, { scope: new Scope({ params: bus, report }), debounceMs: 20 });
    });
    afterEach(() => vi.useRealTimers());

    const chart = { chart_id: 'units', chart_type: 'bar', x: 'y', y: 'v', title: 'Units in {{NAME}}', sql: 'SELECT y, v FROM ({{UNITS}}) WHERE c < {{BUDGET}}' };
    const sent = () => query.mock.calls.at(-1)[0];

    it('waits, hidden, for a subject, then runs for it and again for the next subject or a control', async () => {
        const res = await tool.drawConfigured(chart);
        expect(res).toMatchObject({ success: true, deferred: true });
        expect(query).not.toHaveBeenCalled();
        expect(document.querySelector('.chart-card').hidden).toBe(true);

        report.choose('f1', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(30);
        expect(query).toHaveBeenCalledTimes(1);
        expect(sent()).toContain('h8 IN (FOREST f1)) WHERE c < 10');
        expect(document.querySelector('.chart-card').hidden).toBe(false);

        report.choose('f2', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(30);
        expect(query).toHaveBeenCalledTimes(2);
        expect(sent()).toContain('FOREST f2');

        bus.set('budget', 20);
        await vi.advanceTimersByTimeAsync(30);
        expect(query).toHaveBeenCalledTimes(3);
        expect(sent()).toContain('c < 20');
    });

    it('hides by the subject\'s kind, and runs on showing only if its SQL changed', async () => {
        await tool.drawConfigured({ ...chart, sql: 'SELECT y, v FROM t WHERE id = \'{{ID}}\'' }, { when: { kind: 'forest' } });
        report.choose('f1', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(30);
        expect(query).toHaveBeenCalledTimes(1);
        report.choose('h1', { kind: 'huc' });
        await vi.advanceTimersByTimeAsync(30);
        expect(document.querySelector('.chart-card').hidden).toBe(true);
        expect(query).toHaveBeenCalledTimes(1);
        report.choose('f1', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(30);
        expect(document.querySelector('.chart-card').hidden).toBe(false);
        expect(query).toHaveBeenCalledTimes(1);   // the same SQL as last drawn
    });

    it('tells the agent which token is unbound before a subject is chosen', async () => {
        const res = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'y', y: 'v', sql: 'SELECT y, v FROM ({{UNITS}})' }));
        expect(res.success).toBe(false);
        expect(res.error).toMatch(/Unbound token \{\{CELLS\}\}/);
    });
});

describe('layer filters over the report (SchmidtDSE/glen#667)', () => {
    it('fill a default_filter with the subject\'s tokens, showing every feature until it is chosen', async () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const bus = new ParamBus([]);
        const report = await makeReport(bus);
        const map = { layers: new Map([['units', { tokenFilter: ['==', ['get', 'forest'], '{{ID}}'] }]]), applyParamFilter: vi.fn() };
        bindParamFilters(map, new Scope({ params: bus, report }));
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('units', null);
        report.choose('f1', { kind: 'forest' });
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('units', ['==', ['get', 'forest'], 'f1']);
        const calls = map.applyParamFilter.mock.calls.length;
        report.setKind?.('forest');
        expect(map.applyParamFilter.mock.calls.length).toBe(calls);   // the same filter: left be
    });
});
