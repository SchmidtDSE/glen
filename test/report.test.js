// @vitest-environment jsdom
/**
 * An app's report (SchmidtDSE/glen#572): its config, tokens, subject, cards,
 * and the queries that run for them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    loadReport, resolveTokens, tokensUsed, subjectTokens, findSubject, subjectBounds,
} from '../app/report-config.js';
import { renderCard, pickRow, stripRank, compare, wrap } from '../app/report-cards.js';
import { Report, article } from '../app/report.js';
import { createChooseSubjectTool, smallestSubject, hasReportConfig } from '../core/report.js';
import { boundaryLayers, selectedFilter } from '../app/subject-map.js';
import { renderBarChart } from '../app/svg-bar-chart.js';

const files = {
    'https://app.test/sql/list.sql': "SELECT id, name FROM sites",
    'https://app.test/sections/protection.json': JSON.stringify({
        id: 'protection', label: 'Protection',
        queries: { protection: { file: 'protection.sql', peers: true } },
        cards: [{ type: 'number', query: 'protection', field: 'pillar_score', row: { variable: 'mpa' }, label: 'Score' }],
    }),
    'https://app.test/sections/protection.sql': 'SELECT * FROM scores',
};
const fetchText = async (url) => {
    if (!(url in files)) throw new Error(`no ${url}`);
    return files[url];
};

describe('the report config', () => {
    it('reads text, files and sections kept in their own files', async () => {
        const spec = await loadReport({
            tokens: { SOURCE: 's3://bucket' },
            subject: { label: 'Site', list: { file: 'sql/list.sql' }, cells: "SELECT h8 FROM c WHERE id = '{{ID}}'" },
            sections: ['sections/protection.json'],
        }, { base: 'https://app.test/layers-input.json', fetchText });
        expect(spec.tokens).toEqual({ SOURCE: 's3://bucket' });
        expect(spec.subject).toMatchObject({ label: 'Site', plural: 'Site', pick: ['list'], list: 'SELECT id, name FROM sites' });
        expect(spec.sections[0].queries.protection).toEqual({ name: 'protection', sql: 'SELECT * FROM scores', peers: true, id: 'id' });
    });

    it('refuses a card that reads a query its section lacks, and a subject with no list', async () => {
        await expect(loadReport({ sections: [{ id: 'a', cards: [{ type: 'number', query: 'nope' }] }] }, { base: 'https://app.test/', fetchText }))
            .rejects.toThrow(/reads query "nope"/);
        await expect(loadReport({ subject: { label: 'Site' } }, { base: 'https://app.test/', fetchText }))
            .rejects.toThrow(/list query/);
    });

    it('knows an app has a report by its subject or sections', () => {
        expect(hasReportConfig({ subject: {} })).toBe(true);
        expect(hasReportConfig({ sections: [{}] })).toBe(true);
        expect(hasReportConfig({ sections: [] })).toBe(false);
    });
});

describe('tokens', () => {
    it('expands tokens inside token values, and leaves unbound ones as written', () => {
        expect(resolveTokens({ CELLS: "WHERE id = '{{ID}}' AND {{MISSING}}", ID: 'WC_13' }))
            .toEqual({ CELLS: "WHERE id = 'WC_13' AND {{MISSING}}", ID: 'WC_13' });
    });

    it('refuses a token that uses itself', () => {
        expect(() => resolveTokens({ A: '{{B}}', B: '{{A}}' })).toThrow(/uses itself/);
    });

    it('finds the tokens a query uses through the tokens it names', () => {
        expect([...tokensUsed('SELECT * FROM {{CELLS}}', { CELLS: "id = '{{ID}}'" })].sort()).toEqual(['CELLS', 'ID']);
        expect([...tokensUsed('-- {{ID}} in a comment\nSELECT 1', {})]).toEqual([]);
    });

    it("gives a subject's id, name, cells and list columns", () => {
        expect(subjectTokens({ id: 7, name: 'Bay', scope_type: 'eco', x: null }, 'cells {{ID}}'))
            .toEqual({ ID: '7', NAME: 'Bay', SCOPE_TYPE: 'eco', CELLS: 'cells {{ID}}' });
        expect(subjectTokens(null, 'x')).toEqual({});
    });
});

describe('finding a subject', () => {
    const rows = [
        { id: 'WC_13', name: 'Sargasso Sea' },
        { id: 'A_1', name: 'Agulhas Bank Nursery Area' },
        { id: 'A_2', name: 'Agulhas Front' },
    ];
    it('by id, by name, then by a part of one name', () => {
        expect(findSubject(rows, 'WC_13').row.name).toBe('Sargasso Sea');
        expect(findSubject(rows, 'sargasso sea').row.id).toBe('WC_13');
        expect(findSubject(rows, 'nursery').row.id).toBe('A_1');
    });
    it('gives the candidates when a part names several', () => {
        const found = findSubject(rows, 'agulhas');
        expect(found.row).toBeNull();
        expect(found.matches.map(m => m.id)).toEqual(['A_1', 'A_2']);
    });
    it("shows a box across the antimeridian east of 180°, and picks the smaller of overlapping outlines", () => {
        expect(subjectBounds({ xmin: 170, ymin: -10, xmax: -170, ymax: 10 })).toEqual([[170, -10], [190, 10]]);
        expect(subjectBounds({ xmin: 1 })).toBeNull();
        const subjects = [
            { id: 'big', xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
            { id: 'small', xmin: 2, ymin: 2, xmax: 3, ymax: 3 },
        ];
        expect(smallestSubject(subjects, ['big', 'small']).id).toBe('small');
        expect(smallestSubject(subjects, ['none'])).toBeNull();
    });
    it('says "an" before a vowel', () => {
        expect(article('EBSA')).toBe('an');
        expect(article('Site')).toBe('a');
    });
});

describe('cards', () => {
    let body;
    beforeEach(() => { body = document.createElement('div'); document.body.appendChild(body); });

    it('number: the field of the row the card names, formatted', () => {
        renderCard(body, { type: 'number', field: 'v', row: { variable: 'b' }, format: 'pct', label: 'Share' },
            { rows: [{ variable: 'a', v: 0.1 }, { variable: 'b', v: 0.88 }] });
        expect(body.querySelector('.report-number-value').textContent).toBe('88%');
        expect(body.querySelector('.report-number-label').textContent).toBe('Share');
        expect(pickRow([{ a: 1 }], null)).toEqual({ a: 1 });
    });

    it('says so when the subject has no rows', () => {
        renderCard(body, { type: 'bar', category: 'c', series: [{ field: 'v' }] }, { rows: [] });
        expect(body.textContent).toMatch(/No data/);
    });

    it('text: the config\'s HTML with values from the first row escaped', () => {
        renderCard(body, { type: 'text', html: '<p>Hello {name}</p>' }, { rows: [{ name: '<b>x</b>' }] });
        expect(body.querySelector('p').innerHTML).toBe('Hello &lt;b&gt;x&lt;/b&gt;');
    });

    it('table: sorts by a column when its heading is clicked', () => {
        renderCard(body, { type: 'table', columns: [{ field: 'n', label: 'N' }] }, { rows: [{ n: 2 }, { n: null }, { n: 10 }] });
        const cells = () => [...body.querySelectorAll('tbody td')].map(td => td.textContent);
        body.querySelector('th button').click();
        expect(cells()).toEqual(['2', '10', '—']);
        body.querySelector('th button').click();
        expect(cells()).toEqual(['10', '2', '—']);
        expect(compare('a2', 'a10')).toBeLessThan(0);
    });

    it("strip: a row per variable, the subject's dot among every subject's ticks", () => {
        const all = [
            { id: 'x', variable: 'v', value: 1, pct: 25 },
            { id: 'y', variable: 'v', value: 2, pct: 75 },
            { id: 'z', variable: 'v', value: null, pct: null },
        ];
        renderCard(body, { type: 'strip', key: 'variable', value: 'value', rank: 'pct' },
            { rows: [all[1]], all, subjectName: 'Y', plural: 'sites' });
        expect(body.querySelectorAll('.report-strip-peer')).toHaveLength(2);
        expect(body.querySelectorAll('.report-strip-me')).toHaveLength(1);
        expect(body.querySelector('.report-strip-rank').textContent).toBe('75th percentile');
        expect(body.querySelector('.report-card-note').textContent).toBe('Ticks: all 3 sites. Dot: Y.');
    });

    it("strip: the mid-rank when the card names no rank, flipped for dir −1", () => {
        expect(stripRank({}, {}, 2, [1, 2, 3])).toBe(50);
        expect(stripRank({}, { dir: -1 }, 3, [1, 2, 3])).toBe(17);
        expect(stripRank({ rank: 'p' }, { p: 41.6 }, 0, [])).toBe(42);
    });

    it('wraps a long label onto two lines', () => {
        expect(wrap('Area in Important Marine Megafauna Areas', 16, 2)).toEqual(['Area in', 'Important Marin…']);
    });

    it('bar: the axis runs to domain_max', () => {
        renderBarChart(body, { category: 'c', series: [{ field: 'v' }], domain_max: 100 }, [{ c: 'a', v: 10 }], { width: 400 });
        const ticks = [...body.querySelectorAll('svg text')].map(t => t.textContent);
        expect(ticks).toContain('100');
    });
});

describe('the report', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    const spec = {
        tokens: {},
        subject: { label: 'Site', plural: 'Sites', pick: ['search'], list: 'LIST', cells: "CELLS OF '{{ID}}'" },
        sections: [{
            id: 's', label: 'Scores', queries: {
                all: { name: 'all', sql: 'ALL', peers: true, id: 'id' },
                mine: { name: 'mine', sql: 'MINE {{CELLS}}', peers: false, id: 'id' },
            },
            cards: [
                { type: 'number', query: 'all', field: 'score', label: 'Score' },
                { type: 'number', query: 'mine', field: 'n', label: 'Cells' },
            ],
        }],
    };
    const rowsFor = {
        LIST: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
        ALL: [{ id: 'a', score: 10 }, { id: 'b', score: 20 }],
    };

    function makeReport() {
        const query = vi.fn(async (sql) => rowsFor[sql] || [{ n: sql.length }]);
        const report = new Report({ spec, query, pane });
        return { report, query };
    }

    it('asks for the list first, runs the peers query before a subject is chosen, and the rest after', async () => {
        const { report, query } = makeReport();
        await report.start();
        expect(query.mock.calls.map(c => c[0])).toEqual(['LIST', 'ALL']);
        expect(pane.querySelector('.report-card [class=report-card-empty]').textContent).toMatch(/Choose a Site/);

        report.choose('Beta');
        await vi.waitFor(() => expect(query).toHaveBeenCalledWith("MINE CELLS OF 'b'"));
        await vi.waitFor(() => expect([...pane.querySelectorAll('.report-number-value')].map(v => v.textContent)).toEqual(['20', '17']));
        expect(pane.querySelector('.report-subject').textContent).toBe('Beta');
    });

    it('re-runs nothing for a peers query when another subject is chosen', async () => {
        const { report, query } = makeReport();
        await report.start({ initial: 'a' });
        await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3));
        report.choose('b');
        await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(4));
        expect(query.mock.calls.filter(c => c[0] === 'ALL')).toHaveLength(1);
    });

    it('marks a card busy while its query runs, and shows an error', async () => {
        let fail;
        const query = vi.fn((sql) => (sql === 'ALL' ? new Promise((_, rej) => { fail = rej; }) : Promise.resolve(rowsFor[sql] || [])));
        const report = new Report({ spec, query, pane });
        report.start();
        await vi.waitFor(() => expect(query).toHaveBeenCalledWith('ALL'));
        expect(pane.querySelector('.report-card').getAttribute('aria-busy')).toBe('true');
        fail(new Error('timeout'));
        await vi.waitFor(() => expect(pane.querySelector('.report-card').getAttribute('aria-busy')).toBe('false'));
        expect(pane.querySelector('.report-card').textContent).toMatch(/did not load: timeout/);
    });

    it('re-runs a query when a control changes a token it uses', async () => {
        let listener;
        const params = { tokens: () => ({ YEAR: String(year) }), subscribe: (fn) => { listener = fn; } };
        let year = 2020;
        const yearSpec = { ...spec, sections: [{ ...spec.sections[0], queries: { all: { name: 'all', sql: 'ALL {{YEAR}}', peers: true, id: 'id' } }, cards: [] }] };
        const query = vi.fn(async () => []);
        const report = new Report({ spec: yearSpec, query, params, pane });
        await report.start();
        year = 2021;
        listener(new Set(['YEAR']));
        expect(query).toHaveBeenLastCalledWith('ALL 2021');
        listener(new Set(['OTHER']));
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('waits for the list before choosing, and tells listeners who chose', async () => {
        const { report } = makeReport();
        const seen = [];
        report.subscribe((row, { source }) => seen.push([row.id, source]));
        expect(report.choose('a').pending).toBe(true);
        await report.start();
        report.choose('b', { source: 'map' });
        expect(seen).toEqual([['a', 'start'], ['b', 'map']]);
    });

    it("gives the agent the subject's numbers through choose_subject", async () => {
        const { report } = makeReport();
        await report.start();
        const tool = createChooseSubjectTool(report);
        expect(tool.description).toMatch(/Choose the Site/);
        expect(tool.description).not.toMatch(/tab|sidebar|panel/i);
        const res = await tool.execute({ subject: 'Alpha' });
        expect(res).toMatchObject({ success: true, id: 'a', name: 'Alpha' });
        expect(res.sections[0].values[0]).toEqual({ label: 'Score', value: 10 });
        expect((await tool.execute({ subject: 'zzz' })).error).toMatch(/No Site matches/);
    });
});

describe('the subjects on the map', () => {
    const boundary = { url: 'https://x/ebsa.pmtiles', source_layer: 'ebsa', id_prop: 'GLOBAL_ID' };
    it('draws a clickable fill, the outlines and the chosen one', () => {
        const layers = boundaryLayers(boundary);
        expect(layers.map(l => l.type)).toEqual(['fill', 'line', 'line']);
        expect(layers.every(l => l['source-layer'] === 'ebsa')).toBe(true);
        expect(selectedFilter(boundary, 'WC_13')).toEqual(['==', ['to-string', ['get', 'GLOBAL_ID']], 'WC_13']);
    });
});
