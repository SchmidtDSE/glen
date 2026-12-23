// @vitest-environment jsdom
// One set of figure types (SchmidtDSE/glen#669): the report's cards and the
// charts draw through app/figures.js, so a report section may hold a line
// chart and a chart may be a number or a table.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { drawFigure, figureFromChart, figureReady, figureTypes, registerFigure, validateChartSpec } from '../app/figures.js';
import { plotSpec } from '../app/plot-figures.js';
import { ChartRenderer } from '../app/chart-renderer.js';
import { createRenderChartTool } from '../app/chart-tool.js';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';

const plotted = [];
const fakePlot = {
    barY: (data, opts) => ({ mark: 'barY', data, opts }),
    lineY: (data, opts) => ({ mark: 'lineY', data, opts }),
    dot: (data, opts) => ({ mark: 'dot', data, opts }),
    rectY: (data, opts) => ({ mark: 'rectY', data, opts }),
    binX: (outputs, opts) => ({ binX: outputs, opts }),
    ruleY: (data) => ({ mark: 'ruleY', data }),
    plot: (options) => {
        plotted.push(options);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'plot');
        return svg;
    },
};

beforeEach(() => { plotted.length = 0; document.body.innerHTML = ''; });
afterEach(() => { delete globalThis.Plot; });

describe('render_chart\'s arguments as a figure spec', () => {
    it('turns the chart names into the card\'s, and leaves a card spec as it is', () => {
        expect(figureFromChart({ chart_type: 'line', x: 'year', y: 'ha', series: 'state', title: 'Loss', x_label: 'Year', y_label: 'Hectares' }))
            .toEqual({ type: 'line', title: 'Loss', category: 'year', series: [{ field: 'ha', label: 'Hectares' }], group: 'state', category_label: 'Year', value_label: 'Hectares' });
        expect(figureFromChart({ chart_type: 'bar', x: 'c', y: 'v', sort: 'desc' })).toMatchObject({ type: 'bar', category: 'c', series: [{ field: 'v', label: 'v' }], format: 'num', sort: 'desc' });
        expect(figureFromChart({ chart_type: 'histogram', x: 'n' })).toEqual({ type: 'histogram', field: 'n' });
        expect(figureFromChart({ chart_type: 'number', y: 'share', y_label: 'Protected', format: 'pct' })).toEqual({ type: 'number', field: 'share', label: 'Protected', format: 'pct' });
        expect(figureFromChart({ chart_type: 'table', x: 'ignored' })).toEqual({ type: 'table' });
        const card = { type: 'line', category: 'year', series: [{ field: 'ha' }] };
        expect(figureFromChart(card)).toBe(card);
    });

    it('checks either names before any query runs', () => {
        expect(() => validateChartSpec({ chart_type: 'pie', x: 'a' })).toThrow(/Unsupported chart_type "pie"/);
        expect(() => validateChartSpec({ chart_type: 'line', x: 'a' })).toThrow(/requires a y/);
        expect(() => validateChartSpec({ chart_type: 'number' })).toThrow(/requires a y column/);
        expect(() => validateChartSpec({ chart_type: 'table' })).not.toThrow();
        expect(() => validateChartSpec({ type: 'line', category: 'year' })).toThrow(/needs category and series/);
        expect(() => validateChartSpec({ type: 'number', field: 'n' })).not.toThrow();
        expect(() => validateChartSpec({ type: 'donut' })).toThrow(/No chart type "donut"/);
    });
});

describe('the Plot types over the card\'s names', () => {
    const rows = [{ year: 2020, a: 1, b: 2 }, { year: 2021, a: 3, b: 4 }];
    it('plots one series, several fields as long rows, or long rows by a group column', () => {
        expect(plotSpec({ type: 'line', category: 'year', series: [{ field: 'a', label: 'A' }] }, rows).chart)
            .toEqual({ chart_type: 'line', x: 'year', x_label: 'year', y: 'a', y_label: 'A' });
        const several = plotSpec({ type: 'line', category: 'year', series: [{ field: 'a', label: 'A', color: '#111111' }, { field: 'b' }] }, rows);
        expect(several.chart).toMatchObject({ x: 'year', y: '__value', series: '__series' });
        expect(several.rows).toEqual([
            { year: 2020, __value: 1, __series: 'A' }, { year: 2020, __value: 2, __series: 'b' },
            { year: 2021, __value: 3, __series: 'A' }, { year: 2021, __value: 4, __series: 'b' },
        ]);
        expect(several.colors).toEqual({ domain: ['A', 'b'], range: ['#111111', '#1baf7a'] });
        const long = [{ year: 2020, state: 'CA', ha: 5 }, { year: 2020, state: 'OR', ha: 2 }];
        expect(plotSpec({ type: 'scatter', category: 'year', series: [{ field: 'ha' }], group: 'state' }, long))
            .toMatchObject({ chart: { x: 'year', y: 'ha', series: 'state' }, rows: long });
        expect(plotSpec({ type: 'histogram', field: 'a', label: 'Richness' }, rows).chart).toEqual({ chart_type: 'histogram', x: 'a', x_label: 'Richness' });
    });

    it('waits for Plot, and draws with it once it is on the page', () => {
        globalThis.Plot = fakePlot;
        expect(figureReady('line')).toBe(true);
        expect(figureReady('number')).toBe(true);
        const body = document.createElement('div');
        drawFigure(body, { type: 'line', category: 'year', series: [{ field: 'a', color: '#ff0000' }] }, { rows }, { width: 400 });
        expect(body.querySelector('svg.plot')).not.toBeNull();
        expect(plotted[0]).toMatchObject({ width: 400, height: 248 });
        expect(plotted[0].marks.at(-1)).toMatchObject({ mark: 'lineY', opts: { stroke: '#ff0000' } });
    });
});

describe('an app\'s card type in the registry', () => {
    it('draws in a chart from its rows, and one that loads its own data only in a report', () => {
        registerFigure('stamp', { render: (body, spec, rows, h) => { body.textContent = `${spec.word} ${h.format(rows[0].n, 'int')}`; } });
        registerFigure('fetcher', { load: async () => [], render: () => {} });
        expect(figureTypes()).toEqual(expect.arrayContaining(['line', 'number', 'stamp']));
        const body = document.createElement('div');
        drawFigure(body, { type: 'stamp', word: 'Fires' }, { rows: [{ n: 1200 }] });
        expect(body.textContent).toBe('Fires 1,200');
        drawFigure(body, { type: 'fetcher' }, { rows: [{ n: 1 }] });
        expect(body.textContent).toMatch(/draws only in a report/);
    });
});

describe('render_chart\'s number and table (SchmidtDSE/glen#669)', () => {
    it('draws a number and a table on chart cards', async () => {
        const renderer = new ChartRenderer({ mount: document.body });
        const tool = createRenderChartTool(renderer, null);
        const n = JSON.parse(await tool.execute({ chart_type: 'number', title: 'Protected', data: [{ share: 0.31 }], y: 'share', format: 'pct' }));
        expect(n).toMatchObject({ success: true, chart_type: 'number' });
        const card = document.querySelector(`[data-chart-id="${n.chart_id}"]`);
        expect(card.querySelector('.report-card-title').textContent).toBe('Protected');
        expect(card.querySelector('.report-card-body').textContent).toMatch(/31/);
        const t = JSON.parse(await tool.execute({ chart_type: 'table', data: [{ name: 'Tahoe', acres: 10 }, { name: 'Sierra', acres: 20 }] }));
        const table = document.querySelector(`[data-chart-id="${t.chart_id}"] table.report-table`);
        expect([...table.querySelectorAll('th')].map(th => th.textContent.trim())).toEqual(['name', 'acres']);
        expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
        expect(JSON.parse(await tool.execute({ chart_type: 'number', data: [{ v: 1 }] }))).toMatchObject({ success: false, error: expect.stringMatching(/requires a y column/) });
    });

    it('draws an app\'s configured chart written in the card\'s names', async () => {
        globalThis.Plot = fakePlot;
        const renderer = new ChartRenderer({ mount: document.body });
        const tool = createRenderChartTool(renderer, null);
        const res = JSON.parse(await tool.execute({ type: 'line', title: 'Loss', category: 'year', series: [{ field: 'ha', label: 'Hectares' }], data: [{ year: 2020, ha: 1 }, { year: 2021, ha: 2 }] }));
        expect(res).toMatchObject({ success: true, chart_type: 'line' });
        expect(plotted.at(-1).marks.at(-1)).toMatchObject({ mark: 'lineY', opts: { x: 'year', y: 'ha' } });
        expect(renderer.describe()[0]).toMatchObject({ chart_type: 'line', title: 'Loss' });
    });
});

describe('a line chart in a report section', () => {
    const fetchText = async (url) => { throw new Error(`no file ${url}`); };
    it('draws once its rows are in, through the same Plot types', async () => {
        globalThis.Plot = fakePlot;
        document.body.innerHTML = '<div id="pane"></div>';
        const spec = await loadReport({
            subject: { label: 'Forest', plural: 'Forests', list: 'FORESTS', cells: 'CELLS {{ID}}' },
            sections: [{ id: 'trend', label: 'Trend', queries: { q: 'TREND {{ID}}' }, cards: [
                { type: 'line', query: 'q', title: 'Burned by year', category: 'year', series: [{ field: 'acres', label: 'Acres' }] },
                { type: 'histogram', query: 'q', field: 'acres' },
            ] }],
        }, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => (sql === 'FORESTS' ? [{ id: 'tahoe', name: 'Tahoe' }] : [{ year: 2020, acres: 5 }, { year: 2021, acres: 9 }]));
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        report.choose('tahoe');
        await vi.waitFor(() => expect(document.querySelectorAll('#pane svg.plot')).toHaveLength(2));
        const line = plotted.find(o => o.marks.at(-1).mark === 'lineY');
        expect(line.marks.at(-1).opts).toMatchObject({ x: 'year', y: 'acres' });
        expect(line.y.label).toBe('Acres');
        expect(plotted.some(o => o.marks.at(-1).mark === 'rectY')).toBe(true);
    });
});
