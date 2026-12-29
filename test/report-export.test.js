// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Report } from '../app/report.js';
import { reportTurns, rowsMarkdown, subjectSql, classesIn, rulesFor, figureCss, LIGHT_TOKENS, reportOpening, reportTitle, reportSettings } from '../app/report-export.js';
import { createReportExport, reportReady } from '../core/report.js';
import { exportOn } from '../core/export-parts.js';
import { ParamBus } from '../app/params.js';
import { loadReport } from '../app/report-config.js';

/** The report in the export, ahead of the chat's questions (SchmidtDSE/glen#572). */
describe('the report in the export', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    const spec = {
        tokens: {},
        subject: { label: 'Site', plural: 'Sites', pick: ['search'], list: 'LIST', cells: "CELLS OF '{{ID}}'" },
        sections: [
            {
                id: 's', label: 'Scores', color: '#4caf6a', blurb: 'How each site scores.', method: 'Mid-rank <percentiles>.',
                queries: {
                    all: { name: 'all', sql: 'SELECT * FROM scores', peers: true, id: 'id' },
                    mine: { name: 'mine', sql: 'MINE {{CELLS}}', peers: false, id: 'id' },
                },
                cards: [
                    { type: 'number', query: 'all', field: 'score', label: 'Score' },
                    { type: 'number', query: 'mine', field: 'n', label: 'Cells' },
                ],
            },
            { id: 'about', label: null, queries: {}, cards: [{ type: 'text', html: '<p class="intro-note">About the sites.</p>' }] },
        ],
    };
    const rowsFor = {
        LIST: [{ id: 'a', name: 'Alpha' }, { id: "b'2", name: 'Beta' }],
        'SELECT * FROM scores': [{ id: 'a', score: 10 }, { id: "b'2", score: 20 }],
    };

    async function chosen(name = 'Beta') {
        const query = vi.fn(async (sql) => rowsFor[sql] || [{ n: 7 }]);
        const report = new Report({ spec, query, pane });
        await report.start();
        report.choose(name);
        await vi.waitFor(() => expect([...pane.querySelectorAll('.report-number-value')].map(v => v.textContent)).toEqual(['20', '7']));
        return report;
    }

    it('gives nothing until a subject is chosen', async () => {
        const report = new Report({ spec, query: async (sql) => rowsFor[sql] || [], pane });
        await report.start();
        expect(reportTurns(report)).toEqual([]);
        expect(reportReady(report)).toBe(false);
    });

    it('makes a section of the app\'s own for each of the report\'s, with its cards as shown', async () => {
        const report = await chosen();
        expect(reportReady(report)).toBe(true);
        const turns = reportTurns(report, { now: new Date('2026-12-08T10:00:00Z') });
        expect(turns.map(t => [t.origin, t.prompt])).toEqual([['app', 'Beta: Scores'], ['app', 'Beta']]);
        const [scores, about] = turns;
        expect(scores.startedAt).toBe('2026-12-08T10:00:00.000Z');
        expect(scores.intro).toBe('<p>How each site scores.</p><details><summary>Method</summary><p>Mid-rank &lt;percentiles&gt;.</p></details>');
        // the cards, in the section's colour, without the heading, blurb or method
        expect(scores.figure).toMatch(/^<div style="--report-c: #4caf6a">/);
        expect(scores.figure).toContain('report-number-value');
        expect(scores.figure).not.toMatch(/report-group-title|report-blurb|report-method|aria-busy/);
        expect(about.figure).toContain('<p class="intro-note">About the sites.</p>');
        expect(about.steps).toEqual([]);
    });

    it('gives each query its code and the subject\'s rows, a peers query filtered to the subject', async () => {
        const report = await chosen();
        const [scores] = reportTurns(report);
        expect(scores.steps.map(s => s.args.sql_query)).toEqual([
            "SELECT * FROM (\nSELECT * FROM scores\n) WHERE id = 'b''2'",
            "MINE CELLS OF 'b'2'",
        ]);
        expect(scores.steps[0]).toMatchObject({ name: 'query', source: 'remote', success: true });
        expect(scores.steps[0].result).toBe("| id | score |\n|---|---|\n| b'2 | 20 |");
    });

    it('leaves out a section whose queries are still running', async () => {
        const report = await chosen();
        report.results.get('s/all').rows = null;
        expect(reportTurns(report).map(t => t.prompt)).toEqual(['Beta']);
    });

    it('adds the ranking, with what it is ranked by and the weights', async () => {
        const report = await chosen();
        const table = {
            spec: { title: 'Ranks by site', scope: { label: 'High seas' } },
            data: { pillars: [{ id: 's', label: 'Scores' }] },
            describe: () => ({
                ranked_by: 'Overall', scope: 'High seas', of: 2, weights: { s: 2 },
                rows: [{ id: "b'2", name: 'Beta <b>', rank: 1, overall: 75, s: 75 }],
            }),
        };
        const turns = reportTurns(report, { table });
        const ranking = turns.at(-1);
        expect(ranking.prompt).toBe('Ranks by site');
        expect(ranking.intro).toContain('The top 1 of 2 Sites (High seas), ranked by Overall. Section weights: Scores 2.');
        expect(ranking.figure).toContain('<td>Beta &lt;b&gt;</td>');
        expect(ranking.figure).toContain('<th class="num">Scores</th>');
        expect(reportTurns(report, { table: { ...table, describe: () => ({ loading: true }) } }).at(-1).prompt).toBe('Beta');
        // every subject in view: no scope named
        const all = { ...table, describe: () => ({ ...table.describe(), scope: 'All' }) };
        expect(reportTurns(report, { table: all }).at(-1).intro).toContain('The top 1 of 2 Sites, ranked by Overall.');
    });
});

describe('the export\'s pieces', () => {
    it('writes rows as a markdown table, escaping what would break it', () => {
        expect(rowsMarkdown([{ a: 'x|y', b: null }, { a: 'two\nlines', c: 3 }])).toBe(
            '| a | b | c |\n|---|---|---|\n| x\\|y |  |  |\n| two lines |  | 3 |');
        expect(rowsMarkdown([])).toBe('The query returned no rows.');
    });

    it('filters a peers query by its id column, quoting an odd one', () => {
        expect(subjectSql('SELECT 1;', 'GLOBAL_ID', 'WC_13')).toBe("SELECT * FROM (\nSELECT 1\n) WHERE GLOBAL_ID = 'WC_13'");
        expect(subjectSql('SELECT 1', 'site id', 'x')).toBe("SELECT * FROM (\nSELECT 1\n) WHERE \"site id\" = 'x'");
    });

    it('keeps the stylesheet\'s rules whose classes the figures all use, under the figure', () => {
        const css = `/* c */ .report-card { margin: 0 }
.report-card .val, .peers-table td { fill: red }
.report-picker { display: grid }
body { color: blue }
@media (max-width: 700px) { .report-card { margin: 4px } }
.report-numbers{gap:8px}`;
        const classes = classesIn('<div class="report-numbers"><figure class="report-card x"><text class="val">1</text></figure></div>');
        expect([...classes]).toEqual(['report-numbers', 'report-card', 'x', 'val']);
        expect(rulesFor(css, classes)).toBe([
            '.report-app-figure .report-card { margin: 0 }',
            '.report-app-figure .report-card .val { fill: red }',
            '.report-app-figure .report-numbers { gap:8px }',
        ].join('\n'));
        const out = figureCss([{ figure: '<p class="report-card"></p>' }, { figure: null }], css);
        expect(out.startsWith(LIGHT_TOKENS)).toBe(true);
        expect(out).toContain('.report-app-figure .report-card { margin: 0 }');
    });
});

describe('core\'s report export', () => {
    it('is on for true or a block not turned off', () => {
        expect([true, 'true', { enabled: true }, {}, false, null, undefined, { enabled: false }, { enabled: 'false' }].map(e => exportOn({ export: e })))
            .toEqual([true, true, true, true, false, false, false, false, false]);
    });

    it('gives the sections and their styles, fetching the stylesheet once', async () => {
        const fetchCss = vi.fn(async () => '.report-card { margin: 0 }');
        const reportTurnsStub = vi.fn(() => [{ origin: 'app', prompt: 'x', figure: '<div class="report-card"></div>' }]);
        const load = async () => ({ reportTurns: reportTurnsStub, figureCss });
        const ctx = { table: 'T' };
        const ex = createReportExport(ctx, 'R', { fetchCss, cssUrl: 'https://x/app/style.css', load });
        expect(ex.css()).toBe('');
        expect((await ex.sections()).map(t => t.prompt)).toEqual(['x']);
        await ex.sections();
        expect(fetchCss).toHaveBeenCalledTimes(1);
        expect(reportTurnsStub).toHaveBeenCalledWith('R', expect.objectContaining({ table: 'T', opening: expect.objectContaining({ appTitle: expect.any(String) }) }));
        expect(ex.css()).toContain('.report-app-figure .report-card { margin: 0 }');
    });
});

describe('the report\'s opening', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });
    const params = () => new ParamBus([
        { id: 'manager', label: 'Managed by', token: 'M', options: [{ value: 'all', label: 'All' }, { value: 'federal', label: 'Federal' }] },
        { id: 'agency', label: 'Federal manager', token: 'A', multiple: true, any: 'all', when: { manager: 'federal' }, options: [{ value: 'all', label: 'All federal' }, { value: 'blm', label: 'BLM' }] },
    ]);
    async function make(report) {
        const spec = await loadReport({
            subject: { label: 'Area', region: { id: 'CA', label: 'California', cells: 'S' }, kinds: [{ id: 'eco', label: 'Ecoregions', singular: 'Ecoregion', list: 'L' }] },
            report,
            sections: [{ id: 's', label: 'Land', queries: { q: 'Q' }, cards: [{ type: 'number', query: 'q', field: 'v' }] }],
        }, { base: 'https://app.test/', fetchText: async () => '' });
        const bus = params();
        const r = new Report({ spec, query: async (sql) => (sql === 'L' ? [{ id: 'm', name: 'Mojave Desert' }] : [{ v: 1 }]), params: bus, pane: document.getElementById('pane') });
        await r.start();
        return { r, bus };
    }
    const now = new Date('2026-12-08T10:00:00Z');

    it('titles the report by the first of its titles that applies, with the controls\' values', async () => {
        const { r, bus } = await make({ title: [{ when: { manager: 'all' }, text: '30x30 in {subject}' }, { text: '{agency} land in {subject}' }] });
        expect(reportTitle(r, { now })).toBe('30x30 in California');
        r.choose('m', { kind: 'eco' });
        await new Promise(res => setTimeout(res, 0));
        bus.set('manager', 'federal');
        bus.set('agency', 'blm');
        expect(reportTitle(r, { now })).toBe('BLM land in Mojave Desert');
    });

    it('lists the controls away from their defaults, and fills the byline and citation', async () => {
        const { r, bus } = await make({ byline: 'Boettiger Lab', citation: '{app}: {title}. Report generated {date}. {url}' });
        expect(reportSettings(bus)).toEqual([]);
        bus.set('manager', 'federal');
        bus.set('agency', 'blm');
        expect(reportSettings(bus)).toEqual([{ id: 'manager', label: 'Managed by', value: 'Federal' }, { id: 'agency', label: 'Federal manager', value: 'BLM' }]);
        const o = reportOpening(r, { appTitle: 'Explorer', url: 'https://app.test/?subject=CA', now });
        expect(o.prompt).toBe('California');
        expect(o.steps).toEqual([]);
        expect(o.intro).toContain('Managed by: <b>Federal</b> · Federal manager: <b>BLM</b>');
        expect(o.intro).toContain('Boettiger Lab');
        expect(o.intro).toContain('Cite as: Explorer: California. Report generated 2026-12-08. https://app.test/?subject=CA');
    });

    it('opens the export\'s sections when asked', async () => {
        const { r } = await make(null);
        await new Promise(res => setTimeout(res, 0));
        expect(reportTurns(r, { now }).map(t => t.prompt)).toEqual(['California: Land']);
        expect(reportTurns(r, { now, opening: { appTitle: 'X' } }).map(t => t.prompt)).toEqual(['California', 'California: Land']);
    });
});

describe('an uploaded area in the saved report', () => {
    it('names the area {{SHAPE}} in each query, and gives its SQL once', async () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const spec = await loadReport({
            subject: { kinds: [{ id: 'area', singular: 'Area', pick: ['upload'] }] },
            sections: [{ id: 'land', label: 'Land', queries: { a: 'A OF {{CELLS}}', b: 'B OF {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }, { type: 'number', query: 'b', field: 'n' }] }],
        }, { base: 'https://app.test/', fetchText: async () => '' });
        const big = 'SELECT 1 AS h10 FROM (VALUES ' + Array.from({ length: 400 }, (_, i) => `(${i})`).join(', ') + ')';
        const report = new Report({ spec, query: async () => [{ n: 1 }], pane: document.getElementById('pane') });
        await report.start();
        report._setCurrent({ id: 'poly:x', name: 'parcels', kind: 'area', shape: big }, 'reader');
        await vi.waitFor(() => expect([...report.results.values()].every(e => e.rows)).toBe(true));
        const turns = reportTurns(report);
        const area = turns.find(t => t.prompt === 'parcels: the area');
        expect(area.intro).toContain('SELECT 1 AS h10');
        const land = turns.find(t => t.prompt === 'parcels: Land');
        expect(land.steps.map(s => s.sqlQuery)).toEqual(['A OF {{SHAPE}}', 'B OF {{SHAPE}}']);
    });
});
