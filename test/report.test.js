// @vitest-environment jsdom
/**
 * An app's report (SchmidtDSE/glen#572): its config, tokens, subject, cards,
 * and the queries that run for them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    loadReport, resolveTokens, tokensUsed, subjectTokens, findSubject, searchText, lookupId, subjectBounds, parseSubjectRef, valueAt,
} from '../app/report-config.js';
import { pickRow, stripRank, compare, wrap } from '../app/report-cards.js';
import { drawFigure as renderCard } from '../app/figures.js';
import { Report, article } from '../app/report.js';
import { createChooseSubjectTool, pickOutline, outlinesShown, startReport, hasReportConfig, subjectLinkValue, sectionsLinkValue, parseSectionsLink, wireShapes, wireSubjectTabs, reportReady, openLinkedSubject } from '../core/report.js';
import { boundaryLayers, selectedFilter, boundaryIds, expandFilter, filterUsesTokens, addSubjectBoundary, POINTS } from '../app/subject-map.js';
import { renderBarChart } from '../app/svg-bar-chart.js';
import { panelSection, SECTION } from '../app/panel-sections.js';
import { ParamBus } from '../app/params.js';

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
        expect(spec.sections[0].queries.protection).toEqual({ name: 'protection', sql: 'SELECT * FROM scores', peers: true, id: 'id', subject_rows: null, not_comparable: [] });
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
    it('shows a box across the antimeridian east of 180°', () => {
        expect(subjectBounds({ xmin: 170, ymin: -10, xmax: -170, ymax: 10 })).toEqual([[170, -10], [190, 10]]);
        expect(subjectBounds({ xmin: 1 })).toBeNull();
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

    it('number: the subject under the label, and a detail line from another field', () => {
        renderCard(body, { type: 'number', field: 'v', format: 'pct', label: 'In 30x30', area_template: 'of {}', detail_field: 'ac', detail_format: 'acres', detail_template: '{} in GAP 1–2' },
            { rows: [{ v: 0.26, ac: 1200 }], subjectName: 'Mojave Desert' });
        expect(body.querySelector('.report-number-area').textContent).toBe('of Mojave Desert');
        expect(body.querySelector('.report-number-detail').textContent).toBe('1,200 ac in GAP 1–2');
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
        expect(layers.map(l => l.type)).toEqual(['fill', 'line', 'line', 'circle', 'circle']);
        expect(layers.every(l => l['source-layer'] === 'ebsa')).toBe(true);
        expect(selectedFilter(boundary, 'WC_13')).toEqual(['==', ['to-string', ['get', 'GLOBAL_ID']], 'WC_13']);
    });

    it('draws a boundary of points as circles, clicked and ringed when chosen (SchmidtDSE/glen#692)', () => {
        const ids = boundaryIds().layers;
        const layers = boundaryLayers(boundary);
        const point = layers.find(l => l.id === ids.point), ring = layers.find(l => l.id === ids.selectedPoint);
        expect(point).toMatchObject({ type: 'circle', filter: POINTS, paint: { 'circle-opacity': 0.5 } });
        expect(ring.paint).toMatchObject({ 'circle-opacity': 0, 'circle-stroke-color': '#ff8a3d' });
        // a View layer already draws them: the circles are only there to click
        expect(boundaryLayers({ ...boundary, outline: false }).find(l => l.id === ids.point).paint['circle-opacity']).toBe(0.01);
        const handlers = new Map(), set = [];
        const map = {
            addSource() {}, addLayer() {}, getLayer: () => true, getCanvas: () => ({ style: {} }),
            on: (ev, layer, fn) => { if (ev === 'click') handlers.set(layer, fn); },
            setFilter: (id, f) => set.push([id, f]),
        };
        const picked = [];
        const o = addSubjectBoundary(map, boundary, { onPick: (f) => picked.push(f) });
        expect([...handlers.keys()]).toEqual([ids.fill, ids.point]);
        handlers.get(ids.point)({ features: [{ properties: { GLOBAL_ID: 'DC_1', name: 'Facility' } }] });
        expect(picked).toEqual([[{ id: 'DC_1', properties: { GLOBAL_ID: 'DC_1', name: 'Facility' } }]]);
        o.select('DC_1');
        expect(set).toContainEqual([ids.selectedPoint, ['all', selectedFilter(boundary, 'DC_1'), POINTS]]);
    });
});

describe('kinds of subject and the region', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    const config = {
        subject: {
            label: 'Area',
            region: { id: 'CA', label: 'California', cells: 'STATE CELLS' },
            kinds: [
                { id: 'county', label: 'Counties', singular: 'County', pick: ['map', 'search'], list: 'COUNTIES', cells: "COUNTY CELLS '{{ID}}'" },
                { id: 'cd', label: 'Congressional', singular: 'Congressional district', list: 'CDS', cells: "CD CELLS '{{ID}}'" },
            ],
        },
        sections: [{ id: 'land', queries: { land: 'LAND OF {{CELLS}} ({{KIND}})' }, cards: [{ type: 'number', query: 'land', field: 'n', label: 'Cells' }] }],
    };
    const rows = {
        COUNTIES: [{ id: '06037', name: 'Los Angeles County' }, { id: '06019', name: 'Fresno County' }],
        CDS: [{ id: '0601', name: 'Congressional District 1' }],
    };
    async function make() {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => rows[sql] || [{ n: 1 }]);
        return { spec, query, report: new Report({ spec, query, pane }) };
    }

    it('reads the kinds and the region, and refuses a kind with no list or a region with no cells', async () => {
        const { spec } = await make();
        expect(spec.subject.kinds.map(k => [k.id, k.singular, k.plural])).toEqual([['county', 'County', 'Counties'], ['cd', 'Congressional district', 'Congressional']]);
        expect(spec.subject.region).toMatchObject({ id: 'CA', name: 'California', cells: 'STATE CELLS' });
        await expect(loadReport({ subject: { kinds: [{ id: 'x' }] } }, { base: 'https://app.test/', fetchText })).rejects.toThrow(/kind "x" needs a list/);
        await expect(loadReport({ subject: { region: { label: 'CA' }, kinds: [{ id: 'x', list: 'L' }] } }, { base: 'https://app.test/', fetchText })).rejects.toThrow(/region needs a cells/);
        await expect(loadReport({ subject: { kinds: [{ id: 'region', list: 'L' }] } }, { base: 'https://app.test/', fetchText })).rejects.toThrow(/other than "region"/);
    });

    it('puts the picker in a section of its own, before Settings and the report', async () => {
        panelSection(pane, SECTION.SETTINGS, { title: 'Settings' });
        await make();
        expect([...pane.querySelectorAll('[data-section]')].map(e => e.dataset.section)).toEqual(['subject', 'settings', 'report']);
        expect(pane.querySelector('[data-section=subject] .report-kinds')).not.toBeNull();
    });

    it('reads a subject of one kind as before', async () => {
        const spec = await loadReport({ subject: { label: 'EBSA', plural: 'EBSAs', list: 'L', boundary: { url: 'u' } } }, { base: 'https://app.test/', fetchText });
        expect(spec.subject).toMatchObject({ label: 'EBSA', plural: 'EBSAs', list: 'L', boundary: { url: 'u' }, region: null });
        expect(spec.subject.kinds).toHaveLength(1);
    });

    it('opens on the region, with its cells, and loads no list until a kind is shown', async () => {
        const { report, query } = await make();
        await report.start();
        expect(report.current).toEqual({ id: 'CA', name: 'California', kind: 'region' });
        expect(query.mock.calls.map(c => c[0])).toEqual(['LAND OF STATE CELLS (region)']);
        expect([...pane.querySelectorAll('.report-kind')].map(b => [b.textContent, b.getAttribute('aria-checked')]))
            .toEqual([['California', 'true'], ['Counties', 'false'], ['Congressional', 'false']]);
        expect(pane.querySelector('.report-picker-input').hidden).toBe(true);
        expect(pane.querySelector('.report-subject').textContent).toBe('California');
    });

    it('shows a kind and keeps the region until an area of it is chosen', async () => {
        const { report, query } = await make();
        await report.start();
        pane.querySelector('[data-kind=county]').click();
        expect(report.kind).toBe('county');
        expect(report.current.kind).toBe('region');
        await vi.waitFor(() => expect(pane.querySelector('.report-picker-input').disabled).toBe(false));
        const input = pane.querySelector('.report-picker-input');
        expect(input.hidden).toBe(false);
        expect(input.placeholder).toBe('Find a County');
        expect([...pane.querySelectorAll('#report-picker-list option')].map(o => o.value)).toEqual(['Los Angeles County', 'Fresno County']);
        input.value = 'Fresno County';
        input.dispatchEvent(new Event('change'));
        expect(report.current).toMatchObject({ id: '06019', kind: 'county' });
        await vi.waitFor(() => expect(query).toHaveBeenCalledWith("LAND OF COUNTY CELLS '06019' (county)"));
        input.value = '';
        input.dispatchEvent(new Event('change'));
        expect(report.current.kind).toBe('region');
    });

    it('chooses by kind:id, searches every kind without one, and goes back to the region by name', async () => {
        const { report } = await make();
        await report.start();
        expect(report.choose('cd:0601').pending).toBe(true);
        await vi.waitFor(() => expect(report.current).toMatchObject({ id: '0601', kind: 'cd' }));
        expect(report.kind).toBe('cd');
        expect(report.choose('fresno').row).toBeNull(); // the county list has not loaded
        await vi.waitFor(() => expect(report.current).toMatchObject({ id: '06019', kind: 'county' }));
        expect(report.choose('california').row.kind).toBe('region');
        expect(report.kind).toBe('region');
    });

    it('starts on a subject from the link', async () => {
        const { report } = await make();
        await report.start({ initial: 'county:06037' });
        expect(report.current).toMatchObject({ id: '06037', name: 'Los Angeles County', kind: 'county' });
        expect(report.kind).toBe('county');
    });

    it('writes the link as kind:id, and nothing for the region or a subject of one kind', async () => {
        const { report } = await make();
        expect(subjectLinkValue(report, { id: '06037', kind: 'county' })).toBe('county:06037');
        expect(subjectLinkValue(report, { id: 'CA', kind: 'region' })).toBeNull();
        expect(parseSubjectRef('county:06037', report.kinds)).toEqual({ kind: 'county', text: '06037' });
        expect(parseSubjectRef('Napa: the valley', report.kinds)).toEqual({ kind: null, text: 'Napa: the valley' });
        expect(parseSubjectRef('region')).toEqual({ kind: 'region', text: '' });
    });

    it('lets the agent choose by kind, and names the kinds and the region', async () => {
        const { report } = await make();
        await report.start();
        const tool = createChooseSubjectTool(report);
        expect(tool.inputSchema.properties.kind.enum).toEqual(['region', 'county', 'cd']);
        expect(tool.description).toMatch(/With no area chosen the page reports on California/);
        expect((await tool.execute({ subject: 'Fresno', kind: 'county' })).pending).toBeUndefined();
        await vi.waitFor(() => expect(report.current?.id).toBe('06019'));
        const res = await tool.execute({ subject: 'Fresno', kind: 'county' });
        expect(res).toMatchObject({ success: true, id: '06019', kind: 'County' });
        expect((await tool.execute({ subject: 'x', kind: 'state' })).error).toMatch(/No kind "state"/);
    });

    it("draws each kind's outlines under ids of its own, keeping a boundary's filter", () => {
        const b = { url: 'u', source_layer: 'county', id_prop: 'GEOID', filter: ['==', ['get', 'STATEFP'], '06'] };
        expect(boundaryIds('cd').layers.fill).toBe('report-subjects-cd-fill');
        expect(boundaryIds().layers.fill).toBe('report-subjects-fill');
        const layers = boundaryLayers(b, 'county');
        expect(layers[0]).toMatchObject({ id: 'report-subjects-county-fill', source: 'report-subjects-county', filter: b.filter });
        expect(selectedFilter(b, '06037')).toEqual(['all', b.filter, ['==', ['to-string', ['get', 'GEOID']], '06037']]);
    });
});

describe('when', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    it('shows sections, cards and series by a control and by the kind of subject, and runs only what shows', async () => {
        const spec = await loadReport({
            subject: {
                region: { id: 'CA', label: 'California', cells: 'STATE' },
                kinds: [{ id: 'county', label: 'Counties', list: 'COUNTIES', cells: "C '{{ID}}'" }],
            },
            sections: [
                { id: 'all', queries: { a: 'A {{CELLS}}', m: 'M {{CELLS}}' }, cards: [
                    { type: 'number', query: 'a', field: 'n', label: 'All land', when: { manager: 'all' } },
                    { type: 'number', query: 'm', field: 'n', label: "Manager's land", when: { manager: ['federal', 'state'] } },
                    { type: 'bar', query: 'a', category: 'k', series: [{ field: 'n', label: 'Area' }, { field: 'n', label: 'California', when: { kind: 'county' } }] },
                ] },
                { id: 'statewide', when: { kind: 'region' }, queries: { s: 'S' }, cards: [{ type: 'number', query: 's', field: 'n', label: 'Statewide' }] },
            ],
        }, { base: 'https://app.test/', fetchText });
        let listener;
        const params = { params: [{ id: 'manager', options: ['all', 'federal', 'state'], default: 'all' }], values: { manager: 'all' }, tokens: () => ({}), subscribe: (fn) => { listener = fn; } };
        const query = vi.fn(async (sql) => (sql === 'COUNTIES' ? [{ id: '1', name: 'Alpine County' }] : [{ n: 5, k: 'x' }]));
        const report = new Report({ spec, query, params, pane });
        await report.start();
        await vi.waitFor(() => expect(query.mock.calls.map(c => c[0]).sort()).toEqual(['A STATE', 'S']));
        const shown = () => [...pane.querySelectorAll('.report-card:not([hidden]) .report-number-label, .report-card:not([hidden]) .report-card-title:not([hidden])')].map(e => e.textContent);
        await vi.waitFor(() => expect(shown()).toEqual(['All land', 'Statewide']));
        expect(pane.querySelector('[data-group=statewide]').hidden).toBe(false);
        expect(pane.querySelector('[data-group=all] .report-card--bar').textContent).not.toMatch(/California/);

        params.values.manager = 'federal';
        listener(new Set(['MANAGER']));
        await vi.waitFor(() => expect(query).toHaveBeenCalledWith('M STATE'));
        await vi.waitFor(() => expect(shown()).toEqual(["Manager's land", 'Statewide']));

        report.choose('county:1');
        await vi.waitFor(() => expect(report.current?.kind).toBe('county'));
        expect(pane.querySelector('[data-group=statewide]').hidden).toBe(true);
        expect(report.describe().sections.map(x => x.id)).toEqual(['all']);
        await vi.waitFor(() => expect(pane.querySelector('[data-group=all] .report-card--bar').textContent).toMatch(/California/));
    });
});

describe('references', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    const reportValues = {
        source: 'The 2025 assessment',
        url: 'https://report.test/report.pdf',
        land: { frac_gap12: 0.261, frac_gap34: 0.255 },
        features: { 'cwhr:52': { pct: 14 } },
    };
    const refFiles = { ...files, 'https://app.test/data/report.json': JSON.stringify(reportValues) };
    const refFetch = async (url) => {
        if (!(url in refFiles)) throw new Error(`no ${url}`);
        return refFiles[url];
    };
    const manager = { id: 'manager', token: 'MANAGER', options: ['all', 'federal'] };
    const config = {
        subject: {
            label: 'Area',
            region: { id: 'CA', label: 'California', cells: 'STATE' },
            kinds: [{ id: 'county', label: 'Counties', singular: 'County', list: 'COUNTIES', cells: "COUNTY '{{ID}}'" }],
        },
        references: [
            { id: 'state', label: 'California', subject: 'region' },
            { id: 'report', label: 'Report', chart_label: 'Report (2025)', values: 'data/report.json', when: { manager: 'all' } },
        ],
        sections: [{
            id: 'land',
            queries: { land: 'LAND {{CELLS}} {{MANAGER}}', habitat: 'HABITAT {{CELLS}}' },
            cards: [
                { type: 'number', query: 'land', field: 'frac_gap12', format: 'pct', label: 'In 30x30', references: { state: true, report: 'land.frac_gap12' } },
                { type: 'number', query: 'land', field: 'acres', label: 'Land area', references: false },
                { type: 'bar', query: 'land', category: '__label', series: [{ field: 'frac_gap12' }, { field: 'frac_gap34' }], references: { state: true, report: 'land' } },
                { type: 'number', query: 'habitat', field: 'pct', label: 'Hardwood', references: { report: 'features.{feature}.pct' } },
            ],
        }],
    };
    const answers = {
        'COUNTIES': [{ id: '06037', name: 'Los Angeles County' }],
        "LAND COUNTY '06037' all": [{ frac_gap12: 0.1, frac_gap34: 0.2, acres: 5 }],
        "LAND COUNTY '06037' federal": [{ frac_gap12: 0.05, frac_gap34: 0.1, acres: 5 }],
        "LAND STATE all": [{ frac_gap12: 0.26, frac_gap34: 0.25, acres: 100 }],
        "LAND STATE federal": [{ frac_gap12: 0.2, frac_gap34: 0.15, acres: 100 }],
        "HABITAT COUNTY '06037'": [{ feature: 'cwhr:52', pct: 9 }],
        'HABITAT STATE': [{ feature: 'cwhr:52', pct: 15 }],
    };
    async function make() {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText: refFetch });
        const params = new ParamBus([manager]);
        const query = vi.fn(async (sql) => answers[sql] || []);
        const report = new Report({ spec, query, params, pane });
        await report.start();
        return { spec, query, report, params };
    }
    const settle = () => new Promise(r => setTimeout(r, 0));
    const figText = (i) => pane.querySelectorAll('.report-card')[i].textContent;

    it('reads a subject reference and a values reference, and refuses one with neither', async () => {
        const { spec } = await make();
        expect(spec.references.map(r => [r.id, r.kind])).toEqual([['state', 'subject'], ['report', 'values']]);
        expect(spec.references[1]).toMatchObject({ citation: 'The 2025 assessment', url: 'https://report.test/report.pdf' });
        await expect(loadReport({ references: [{ id: 'x' }] }, { base: 'https://app.test/', fetchText })).rejects.toThrow(/needs "subject" or "values"/);
        await expect(loadReport({ references: [{ id: 'x', subject: 'region' }] }, { base: 'https://app.test/', fetchText })).rejects.toThrow(/no region/);
    });

    it('finds a value by path, filling {field} from the subject\'s row', () => {
        expect(valueAt(reportValues, 'land.frac_gap12')).toBe(0.261);
        expect(valueAt(reportValues, 'features.{feature}.pct', { feature: 'cwhr:52' })).toBe(14);
        expect(valueAt(reportValues, 'features.{feature}.pct', {})).toBeUndefined();
        expect(valueAt(reportValues, 'land.nope')).toBeUndefined();
    });

    it('shows no subject reference on the region itself, and runs the region\'s queries beside a county\'s', async () => {
        const { report, query } = await make();
        await settle();
        expect(figText(0)).not.toMatch(/California:/);
        expect(figText(0)).toMatch(/Report: 26%/);
        report.choose('06037', { kind: 'county' });
        await settle(); await settle();
        expect(query.mock.calls.map(c => c[0])).toContain("LAND STATE all");
        // the region's habitat query runs only for cards that show the region
        expect(query.mock.calls.filter(c => c[0] === 'HABITAT STATE')).toHaveLength(1);
        expect(figText(0)).toMatch(/10%.*California: 26%.*Report: 26%/);
        expect(figText(1)).not.toMatch(/California/);
        expect(figText(3)).toMatch(/Report: 14/);
    });

    it('draws a bar row for the subject and each reference', async () => {
        const { report } = await make();
        report.choose('06037', { kind: 'county' });
        await settle(); await settle();
        const labels = [...pane.querySelectorAll('.report-card')[2].querySelectorAll('text')].map(t => t.textContent);
        expect(labels).toEqual(expect.arrayContaining(['Los Angeles County', 'California', 'Report (2025)']));
    });

    it('keeps a reference off a view whose when it does not match, and re-runs the region\'s query with the controls', async () => {
        const { report, params, query } = await make();
        report.choose('06037', { kind: 'county' });
        await settle(); await settle();
        params.set('manager', 'federal');
        await settle(); await settle();
        expect(query.mock.calls.map(c => c[0])).toContain("LAND STATE federal");
        expect(figText(0)).toMatch(/5%.*California: 20%/);
        expect(figText(0)).not.toMatch(/Report:/);
    });

    it('gives the agent the reference values beside a number', async () => {
        const { report } = await make();
        report.choose('06037', { kind: 'county' });
        await settle(); await settle();
        const v = report.describe().sections[0].values[0];
        expect(v).toEqual({ label: 'In 30x30', value: 0.1, references: [{ label: 'California', value: 0.26 }, { label: 'Report', value: 0.261 }] });
    });
});

describe('custom card types and code tokens', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        document.head.innerHTML = '';
        pane = document.getElementById('pane');
    });
    const manager = { id: 'manager', token: 'MANAGER', options: ['all', 'federal'] };
    const config = {
        subject: {
            label: 'Area',
            region: { id: 'CA', label: 'California', cells: 'STATE' },
            kinds: [{ id: 'county', label: 'Counties', singular: 'County', list: 'COUNTIES', cells: "COUNTY '{{ID}}'" }],
        },
        references: [{ id: 'state', label: 'California', subject: 'region' }],
        sections: [
            { id: 'overview', queries: { protection: 'PROTECTION {{LAND}}' }, cards: [{ type: 'number', query: 'protection', field: 'v' }] },
            {
                id: 'habitat',
                queries: { features: 'FEATURES {{LAND}}' },
                cards: [
                    { type: 'representation', query: 'features', title: 'Habitats' },
                    { type: 'plain', query: 'features' },
                ],
            },
        ],
    };
    const answers = {
        COUNTIES: [{ id: '06037', name: 'Los Angeles County' }],
        'PROTECTION LAND(STATE)': [{ v: 0.26 }],
        "PROTECTION LAND(COUNTY '06037')": [{ v: 0.1 }],
        "PROTECTION LAND(COUNTY '06037') federal": [{ v: 0.05 }],
        'FEATURES LAND(STATE)': [{ f: 'oak', pct: 0.3 }],
        "FEATURES LAND(COUNTY '06037')": [{ f: 'oak', pct: 0.2 }],
    };
    async function make({ load = true } = {}) {
        const extensions = { cards: new Map(), tokens: new Map() };
        // a token built in code, as ca-30x30's {{LAND}} with its manager filter
        extensions.tokens.set('LAND', ({ subject, settings }) => (subject ? `LAND({{CELLS}})${settings.manager === 'federal' ? ' federal' : ''}` : null));
        const seen = [];
        extensions.cards.set('representation', {
            ...(load && {
                async load({ card, run, subject, references }) {
                    const state = references.find(r => r.id === 'state');
                    const [rows, level, stateRows] = await Promise.all([
                        run(card.query),
                        run('overview/protection', { subject: 'region' }),
                        state.isSubject ? null : run(card.query, { subject: 'region' }),
                    ]);
                    return { rows, level: level[0].v, stateRows, name: subject.name };
                },
            }),
            render(el, card, data, { format }) {
                seen.push(data);
                el.innerHTML = load
                    ? `<p class="rep">${data.name}: ${data.rows[0].f} ${format(data.rows[0].pct, 'pct')}, state level ${format(data.level, 'pct')}${data.stateRows ? `, state ${format(data.stateRows[0].pct, 'pct')}` : ''}</p>`
                    : `<p class="rep">${data.length} rows</p>`;
            },
            describe: (card, data) => [{ label: card.title, value: data.rows[0].pct }],
            css: '.rep { color: red }',
        });
        extensions.cards.set('plain', { render(el, card, rows) { el.textContent = `plain ${rows.length}`; } });
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const params = new ParamBus([manager]);
        const query = vi.fn(async (sql) => answers[sql] || []);
        const report = new Report({ spec, query, params, pane, extensions });
        await report.start();
        return { report, query, params, seen };
    }
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
    const card = (i) => pane.querySelectorAll('.report-card')[i];

    it('fills a code token from the subject and the controls', async () => {
        const { report, query, params } = await make();
        await settle();
        expect(query.mock.calls.map(c => c[0])).toContain('PROTECTION LAND(STATE)');
        report.choose('06037', { kind: 'county' });
        await settle();
        expect(query.mock.calls.map(c => c[0])).toContain("PROTECTION LAND(COUNTY '06037')");
        params.set('manager', 'federal');
        await settle();
        expect(query.mock.calls.map(c => c[0])).toContain("PROTECTION LAND(COUNTY '06037') federal");
    });

    it('loads a custom card\'s rows for the subject and the region, and draws it in a frame like the others', async () => {
        const { report } = await make();
        await settle();
        expect(card(1).textContent).toMatch(/California: oak 30%, state level 26%$/);
        report.choose('06037', { kind: 'county' });
        await settle();
        expect(card(1).textContent).toMatch(/Los Angeles County: oak 20%, state level 26%, state 30%/);
        expect(card(1).getAttribute('aria-busy')).toBe('false');
        expect(document.head.querySelector('style[data-report-card=representation]').textContent).toBe('.rep { color: red }');
    });

    it('sends each SQL once, whether a section, a reference or a custom card asks, and none for a subject chosen again', async () => {
        const { report, query } = await make();
        await settle();
        const counts = () => query.mock.calls.reduce((m, [sql]) => m.set(sql, (m.get(sql) || 0) + 1), new Map());
        expect(Math.max(...counts().values())).toBe(1);
        report.choose('06037', { kind: 'county' });
        await settle();
        expect(Math.max(...counts().values())).toBe(1);
        const sent = query.mock.calls.length;
        report.choose('CA', { kind: 'region' });
        await settle();
        report.choose('06037', { kind: 'county' });
        await settle();
        expect(query.mock.calls.length).toBe(sent);
        expect(card(1).textContent).toMatch(/Los Angeles County: oak 20%/);
    });

    it('gives a custom card with no load its query\'s rows', async () => {
        await make();
        await settle();
        expect(card(2).textContent).toBe('plain 1');
    });

    it('lets a custom card say what it shows to the agent', async () => {
        const { report } = await make();
        await settle();
        const habitat = report.describe().sections.find(s => s.id === 'habitat');
        expect(habitat.values).toEqual([{ label: 'Habitats', value: 0.3 }]);
    });

    it('shows a custom card\'s error in its frame', async () => {
        const { report } = await make();
        await settle();
        report.ext.cards.get('representation').render = () => { throw new Error('bad data'); };
        report.choose('06037', { kind: 'county' });
        await settle();
        expect(card(1).textContent).toMatch(/This did not draw: bad data/);
    });
});

describe('the section menu', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });
    const config = {
        report: { section_menu: true },
        sections: [
            { id: 'overview', label: 'Overview', in_menu: false, queries: { a: 'A' }, cards: [{ type: 'number', query: 'a', field: 'v' }] },
            { id: 'habitat', label: 'Habitats', color: '#8a6d1f', queries: { h: 'H' }, cards: [{ type: 'number', query: 'h', field: 'v' }] },
            { id: 'water', label: 'Freshwater', queries: { w: 'W', rank: { sql: 'RANK', peers: true } }, cards: [{ type: 'number', query: 'w', field: 'v' }] },
        ],
    };
    async function make(cfg = config) {
        const spec = await loadReport(cfg, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async () => [{ v: 1, id: 'x' }]);
        const report = new Report({ spec, query, pane });
        await report.start();
        return { report, query };
    }
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
    const chips = () => [...pane.querySelectorAll('.report-menu-chips button')];
    const sent = (query) => query.mock.calls.map(c => c[0]);

    it('offers a chip per section but those kept out, all on at first', async () => {
        await make();
        expect(chips().map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Habitats', 'true'], ['Freshwater', 'true']]);
        expect(chips()[0].style.getPropertyValue('--report-c')).toBe('#8a6d1f');
        expect(pane.querySelector('.report-menu-label').textContent).toBe('Sections');
    });

    it('shows no menu without report.section_menu', async () => {
        await make({ ...config, report: null });
        expect(pane.querySelector('.report-menu')).toBeNull();
    });

    it('hides a section turned off and runs none of its cards\' queries, and runs them when it comes back', async () => {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async () => [{ v: 1, id: 'x' }]);
        const report = new Report({ spec, query, pane });
        report.showSections(['overview']);   // not in the menu: ignored, so both go off
        await report.start();
        await settle();
        expect(sent(query)).not.toContain('H');
        expect(report.shownSections()).toEqual([]);
        expect(pane.querySelector('[data-group=habitat]').hidden).toBe(true);
        expect(pane.querySelector('[data-group=overview]').hidden).toBe(false);
        expect(pane.querySelector('.report-menu-note').hidden).toBe(false);
        query.mockClear();
        chips()[0].click();
        await settle();
        expect(chips()[0].getAttribute('aria-pressed')).toBe('true');
        expect(pane.querySelector('.report-menu-note').hidden).toBe(true);
        expect(pane.querySelector('[data-group=habitat]').hidden).toBe(false);
        expect(sent(query)).toContain('H');
    });

    it('starts with only the link\'s sections, and keeps the ranking\'s query running for a section off', async () => {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async () => [{ v: 1, id: 'x' }]);
        const report = new Report({ spec, query, pane });
        const heard = [];
        report.onSections(ids => heard.push(ids));
        report.showSections(parseSectionsLink(report, 'habitat,nope'), { source: 'start' });
        await report.start();
        await settle();
        expect(heard).toEqual([['habitat']]);
        expect(sent(query)).toEqual(expect.arrayContaining(['A', 'H', 'RANK']));
        expect(sent(query)).not.toContain('W');
        expect(report.describe?.() ?? null).toBeNull();   // no subject: nothing to describe
    });

    it('writes the link only when some are off', async () => {
        const { report } = await make();
        expect(sectionsLinkValue(report, ['habitat', 'water'])).toBeNull();
        expect(sectionsLinkValue(report, ['water'])).toBe('water');
        expect(sectionsLinkValue(report, [])).toBe('none');
        expect(parseSectionsLink(report, 'none')).toEqual([]);
        expect(parseSectionsLink(report, 'nope')).toBeNull();
        expect(parseSectionsLink(report, null)).toBeNull();
    });
});

describe('a drawn or uploaded area (SchmidtDSE/glen#585)', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    const SQUARE = { type: 'Polygon', coordinates: [[[-120, 37], [-119.9, 37], [-119.9, 37.1], [-120, 37.1], [-120, 37]]] };
    const config = {
        subject: {
            label: 'Area',
            region: { id: 'CA', label: 'California', cells: 'STATE CELLS' },
            kinds: [
                { id: 'county', label: 'Counties', singular: 'County', list: 'COUNTIES', cells: "COUNTY CELLS '{{ID}}'" },
                { id: 'area', label: 'Your area', singular: 'Area', pick: ['draw', 'upload'], cells: 'LAND JOIN ({{SHAPE}})' },
            ],
        },
        sections: [{ id: 'land', queries: { land: 'LAND OF {{CELLS}}' }, cards: [{ type: 'number', query: 'land', field: 'n', label: 'Cells' }] }],
    };
    async function make({ compact = [{ c: '617733120275513343' }] } = {}) {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => (/h3_compact_cells/.test(sql) ? compact : sql === 'COUNTIES' ? [] : [{ n: 1 }]));
        return { spec, query, report: new Report({ spec, query, pane }) };
    }

    it('needs no list, and its cells default to the area itself', async () => {
        const spec = await loadReport({ subject: { kinds: [{ id: 'a', pick: ['draw'] }] } }, { base: 'https://app.test/', fetchText });
        expect(spec.subject.kinds[0]).toMatchObject({ list: null, cells: '{{SHAPE}}', shape: true });
    });

    it('fills the area once, and the sections read its listed cells', async () => {
        // a list of 200 cells is longer SQL than the square, so it is filled in each query
        const { report, query } = await make({ compact: Array.from({ length: 200 }, (_, i) => ({ c: String(617733120275513343n + BigInt(i)) })) });
        await report.start();
        report.setKind('area');
        const row = await report.chooseShape([SQUARE, { type: 'Point', coordinates: [0, 0] }], { name: 'parcels' });
        expect(row).toMatchObject({ kind: 'area', name: 'parcels', xmin: -120, ymax: 37.1 });
        expect(report.current).toBe(row);
        const sent = query.mock.calls.map(c => c[0]);
        expect(sent.filter(s => /h3_compact_cells/.test(s))).toHaveLength(1);
        await vi.waitFor(() => expect(query.mock.calls.map(c => c[0]).some(s => s.startsWith('LAND OF LAND JOIN ('))).toBe(true));
        const land = query.mock.calls.map(c => c[0]).find(s => s.startsWith('LAND OF LAND JOIN ('));
        expect(land).toMatch(/h3_polygon_wkt_to_cells/);
        expect(pane.querySelector('.report-subject').textContent).toBe('parcels');
        // the drawing itself is under the link's `drawn` (SchmidtDSE/glen#506)
        expect(subjectLinkValue(report, row)).toBe('area:drawn');
    });

    it('lists the cells when that is shorter than the polygons, and keeps filling when listing fails', async () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ type: 'Polygon', coordinates: [[[-120 + i, 37], [-119.99 + i, 37], [-119.99 + i, 37.01], [-120 + i, 37.01], [-120 + i, 37]]] }));
        const { report, query } = await make();
        await report.start();
        await report.chooseShape(many, { name: 'sites' });
        expect(report.tokens().SHAPE).toMatch(/\[617733120275513343\]::UBIGINT\[\]/);
        const failing = await make();
        failing.query.mockImplementation(async (sql) => { if (/h3_compact_cells/.test(sql)) throw new Error('timeout'); return [{ n: 1 }]; });
        await failing.report.start();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await failing.report.chooseShape(many, { name: 'sites' });
        warn.mockRestore();
        expect(failing.report.tokens().SHAPE).toMatch(/h3_polygon_wkt_to_cells/);
        expect(query).toHaveBeenCalled();
    });

    const sq = (x, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[[x, 37], [x + 0.1, 37], [x + 0.1, 37.1], [x, 37.1], [x, 37]]] } });
    const FILE = [
        sq(-120, { year: 2019, treatment: 'Burn', id: 'a' }),
        sq(-119, { year: 2021, treatment: 'Thin', id: 'b' }),
        sq(-118, { year: 2023, treatment: 'Burn', id: 'c' }),
    ];
    const ATTRS = [{ name: 'year', type: 'number' }, { name: 'treatment', type: 'string' }, { name: 'id', type: 'string' }];

    it('filters an upload\'s features by a column, in the browser, and names the filter', async () => {
        // 200 listed cells are longer SQL than three squares, so SHAPE fills them and shows which
        const { report } = await make({ compact: Array.from({ length: 200 }, (_, i) => ({ c: String(617733120275513343n + BigInt(i)) })) });
        await report.start();
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
        const all = report.tokens().SHAPE;
        const attrs = pane.querySelector('.report-shape-attrs');
        expect(attrs.hidden).toBe(false);
        // an id column, all different, offers nothing
        expect([...attrs.querySelectorAll('.report-attr-filter option')].map(o => o.value)).toEqual(['', 'year', 'treatment']);

        const sel = attrs.querySelector('.report-attr-filter select');
        sel.value = 'treatment';
        sel.dispatchEvent(new Event('change'));
        const boxes = [...pane.querySelectorAll('.report-attr-values input[type=checkbox]')];
        expect(boxes.map(b => [b.value, b.checked])).toEqual([['Burn', true], ['Thin', true]]);
        boxes[0].checked = false;
        boxes[0].dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(report.current.name).toBe('fires (treatment: Thin)'));
        expect(report.tokens().SHAPE).not.toBe(all);
        expect(report.tokens().SHAPE).toMatch(/-119\.000000 37/);
        expect(report.tokens().SHAPE).not.toMatch(/-120\.000000 37/);

        await report.setShapeFilter({ column: 'year', min: 2020 });
        expect(report.current.name).toBe('fires (year \u2265 2020)');
        // nothing passes: the last area stays, with a note
        const before = report.current;
        expect(await report.setShapeFilter({ column: 'year', min: 3000 })).toBeNull();
        expect(report.current).toBe(before);
        expect(pane.querySelector('.report-attr-note').hidden).toBe(false);
        await report.setShapeFilter(null);
        expect(report.current.name).toBe('fires');
    });

    it('breaks an upload down by a column into {{SHAPE_GROUPS}}, and shows grouped cards only then', async () => {
        const cfg = JSON.parse(JSON.stringify(config));
        cfg.sections[0].queries.by = 'BY {{SHAPE_GROUPS}}';
        cfg.sections[0].cards.push({ type: 'bar', query: 'by', title: 'Land by {group}', category: 'grp', when: { grouped: true }, series: [{ field: 'n' }] });
        const spec = await loadReport(cfg, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => (/h3_compact_cells/.test(sql) ? (/GROUP BY grp/.test(sql) ? [{ grp: 'Burn', c: '617733120275513343' }, { grp: 'Thin', c: '617733120275513344' }] : [{ c: '617733120275513343' }]) : [{ n: 1, grp: 'Burn' }]));
        const report = new Report({ spec, query, pane });
        await report.start();
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
        const card = [...pane.querySelectorAll('.report-card')].find(f => /Land by/.test(f.textContent));
        expect(card.hidden).toBe(true);
        expect(query.mock.calls.some(c => c[0].startsWith('BY '))).toBe(false);
        // year has three values and treatment two, so both can break it down
        expect([...pane.querySelectorAll('.report-attr-group option')].map(o => o.value)).toEqual(['', 'year', 'treatment']);
        const g = pane.querySelector('.report-attr-group select');
        g.value = 'treatment';
        g.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(report.current.group_by).toBe('treatment'));
        expect(report.tokens().SHAPE_GROUPS).toMatch(/VALUES \('Burn', \[617733120275513343\]::UBIGINT\[\]\), \('Thin'/);
        await vi.waitFor(() => expect(query.mock.calls.some(c => c[0].startsWith('BY SELECT'))).toBe(true));
        expect(card.hidden).toBe(false);
        expect(card.querySelector('.report-card-title').textContent).toBe('Land by treatment');
        await report.setShapeGroupBy(null);
        expect(report.current.shape_groups).toBeUndefined();
        expect(card.hidden).toBe(true);
    });

    it('filters the upload\'s layer on the map as the report filters it, and clears it for another area', async () => {
        const { report } = await make();
        await report.start();
        const calls = [];
        report.onShapeFilter((id, f) => calls.push([id, f]));
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires', layerId: 'upload-a' });
        expect(calls).toEqual([]);
        await report.setShapeFilter({ column: 'treatment', values: ['Thin'] });
        expect(calls.pop()).toEqual(['upload-a', ['in', ['to-string', ['get', 'treatment']], ['literal', ['Thin']]]]);
        await report.setShapeFilter({ column: 'year', min: 2020 });
        expect(calls.pop()).toEqual(['upload-a', ['all', ['==', ['typeof', ['get', 'year']], 'number'], ['>=', ['get', 'year'], 2020]]]);
        // nothing passes: the map keeps what the report keeps
        await report.setShapeFilter({ column: 'year', min: 3000 });
        expect(calls).toEqual([]);
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires 2', layerId: 'upload-b' });
        expect(calls.pop()).toEqual(['upload-a', null]);
        await report.setShapeFilter({ column: 'treatment', values: ['Burn'] });
        await report.chooseShape([SQUARE], { name: 'Drawn area' });
        expect(calls.pop()).toEqual(['upload-b', null]);
    });

    describe('stored on the query server (SchmidtDSE/geo-query#586)', () => {
        const PATH = 's3://glen-tiles/uploads/public/abc.parquet';
        const COLUMNS = ['h0', 'h8', 'h10', 'feature', 'part', 'year', 'treatment', 'id'].map(name => ({ name, type: null }));
        async function stored({ table = async () => ({ path: PATH, rows: 9, columns: COLUMNS }), cfg = config } = {}) {
            const spec = await loadReport(cfg, { base: 'https://app.test/', fetchText });
            const query = vi.fn(async () => [{ n: 1, grp: 'Burn' }]);
            const uploadTable = vi.fn(table);
            return { query, uploadTable, report: new Report({ spec, query, pane, uploadTable }) };
        }

        it('reads the area\'s cells from the stored file, and lists nothing', async () => {
            const { report, query, uploadTable } = await stored();
            await report.start();
            const row = await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires', text: '{"the":"file"}' });
            expect(uploadTable).toHaveBeenCalledWith('{"the":"file"}');
            expect(row).toMatchObject({ name: 'fires', kind: 'area', xmin: -120 });
            expect(report.tokens().SHAPE).toBe(`SELECT DISTINCT h0::UBIGINT AS h0, h8::UBIGINT AS h8, h10::UBIGINT AS h10 FROM read_parquet('${PATH}') WHERE h10 IS NOT NULL`);
            expect(query.mock.calls.some(c => /h3_compact_cells|h3_polygon_wkt_to_cells/.test(c[0]))).toBe(false);
        });

        it('filters and breaks the file down there, naming values as the browser does', async () => {
            const cfg = JSON.parse(JSON.stringify(config));
            cfg.sections[0].queries.by = 'BY {{SHAPE_GROUPS}}';
            const { report, uploadTable } = await stored({ cfg });
            await report.start();
            await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
            // with no text given, the features go up as a FeatureCollection
            expect(JSON.parse(uploadTable.mock.calls[0][0])).toMatchObject({ type: 'FeatureCollection', features: [{ properties: { id: 'a' } }, {}, {}] });
            await report.setShapeFilter({ column: 'treatment', values: ['Thin', "O'Neil"] });
            expect(report.current.name).toBe('fires (treatment: Thin, O\'Neil)');
            expect(report.tokens().SHAPE).toMatch(/WHERE h10 IS NOT NULL AND CAST\("treatment" AS VARCHAR\) IN \('Thin', 'O''Neil'\)$/);
            await report.setShapeFilter({ column: 'year', min: 2020, max: 2023 });
            expect(report.tokens().SHAPE).toMatch(/TRY_CAST\("year" AS DOUBLE\) >= 2020 AND TRY_CAST\("year" AS DOUBLE\) <= 2023$/);
            await report.setShapeGroupBy('year');
            const groups = report.tokens().SHAPE_GROUPS;
            expect(groups).toMatch(/CAST\(CAST\("year" AS BIGINT\) AS VARCHAR\) ELSE CAST\("year" AS VARCHAR\) END AS grp FROM read_parquet/);
            expect(groups).toMatch(/TRY_CAST\("year" AS DOUBLE\) >= 2020/);
            // the file went up once, whatever the filter
            expect(uploadTable).toHaveBeenCalledTimes(1);
        });

        it('fills in the browser when the server has no store, fails, or lacks a column', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const unsupported = Object.assign(new Error('no store'), { name: 'UploadUnsupported' });
            for (const table of [async () => { throw unsupported; }, async () => { throw new Error('HTTP 500'); }, () => null]) {
                const { report } = await stored({ table });
                await report.start();
                await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
                expect(report.tokens().SHAPE).not.toMatch(/read_parquet/);
            }
            // a server without the store says so once, quietly; a failure is worth a warning
            expect(warn.mock.calls.filter(c => /could not store/i.test(c[0]))).toHaveLength(1);
            const { report } = await stored({ table: async () => ({ path: PATH, rows: 1, columns: COLUMNS.filter(c => c.name !== 'treatment') }) });
            await report.start();
            await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
            expect(report.tokens().SHAPE).toMatch(/read_parquet/);
            await report.setShapeFilter({ column: 'treatment', values: ['Thin'] });
            expect(report.tokens().SHAPE).not.toMatch(/read_parquet/);
            warn.mockRestore();
        });

        it('stores no drawn area', async () => {
            const { report, uploadTable } = await stored();
            await report.start();
            await report.chooseShape([SQUARE], { name: 'Drawn area' });
            expect(uploadTable).not.toHaveBeenCalled();
            expect(report.tokens().SHAPE).not.toMatch(/read_parquet/);
        });
    });

    it('drops an upload\'s columns for a drawn area or another subject', async () => {
        const { report } = await make();
        await report.start();
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
        expect(pane.querySelector('.report-shape-attrs').hidden).toBe(false);
        await report.chooseShape([SQUARE], { name: 'Drawn area' });
        expect(pane.querySelector('.report-shape-attrs').hidden).toBe(true);
        await report.chooseShape(null, { features: FILE, attributes: ATTRS, name: 'fires' });
        report.clear();
        expect(report.shape).toBeNull();
        expect(pane.querySelector('.report-shape-attrs').hidden).toBe(true);
    });

    it('keeps only the newest area when two arrive at once, and ignores a file with no polygon', async () => {
        const { report } = await make();
        await report.start();
        const [a, b] = await Promise.all([report.chooseShape([SQUARE], { name: 'first' }), report.chooseShape([SQUARE], { name: 'second' })]);
        expect(a).toBeNull();
        expect(b.name).toBe('second');
        expect(await report.chooseShape([{ type: 'Point', coordinates: [0, 0] }])).toBeNull();
    });

    it('shows Draw and Upload when their plugins are on the page, with the kind on show', async () => {
        const { report } = await make();
        await report.start();
        const draw = vi.fn();
        report.setShapeSources({ draw });
        const btn = id => pane.querySelector(`.report-shape-btn[data-source=${id}]`);
        expect(pane.querySelector('.report-shape-actions').hidden).toBe(true);
        report.setKind('area');
        expect(pane.querySelector('.report-shape-actions').hidden).toBe(false);
        expect(btn('draw').hidden).toBe(false);
        expect(btn('upload').hidden).toBe(true);
        expect(pane.querySelector('.report-hint').textContent).toBe('Draw an area on the map.');
        btn('draw').click();
        expect(draw).toHaveBeenCalled();
    });

    it('opens a link to a drawn area on the area kind, and waits for the draw plugin to draw it (SchmidtDSE/glen#506)', async () => {
        const { report } = await make();
        const choose = vi.spyOn(report, 'choose');
        await report.start({ initial: 'area:drawn' });
        expect(report.kind).toBe('area');
        expect(choose).not.toHaveBeenCalled();
        const win = new EventTarget();
        const off = wireShapes({ draw: { getGeometries: () => [SQUARE] } }, report, win);
        const sources = [];
        report.subscribe((row, { source }) => sources.push([row?.kind, source]));
        win.dispatchEvent(new CustomEvent('region-drawn', { detail: { source: 'link' } }));
        await vi.waitFor(() => expect(report.current.kind).toBe('area'));
        // as the start's own subject, so a link's view is kept
        expect(sources.at(-1)).toEqual(['area', 'start']);
        // an upload is not in the link
        const row = await report.chooseShape(null, { features: [{ type: 'Feature', properties: {}, geometry: SQUARE }], name: 'parcels' });
        expect(subjectLinkValue(report, row)).toBeNull();
        off();
    });

    it('takes a drawing or an upload as the subject while the area kind is on show', async () => {
        const { report } = await make();
        await report.start();
        const win = new EventTarget();
        const ctx = {
            draw: { startDrawing: vi.fn(), getGeometries: () => [SQUARE] },
            uploads: { open: vi.fn() },
        };
        const off = wireShapes(ctx, report, win);
        // not on show: an upload stays the chat's only
        const rec = { kind: 'polygon', displayName: 'parcels', geojson: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { owner: 'BLM' }, geometry: SQUARE }] } };
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: rec }));
        await new Promise(r => setTimeout(r, 0));
        expect(report.current.kind).toBe('region');

        report.setKind('area');
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: rec }));
        await vi.waitFor(() => expect(report.current).toMatchObject({ kind: 'area', name: 'parcels' }));
        win.dispatchEvent(new CustomEvent('region-drawn'));
        await vi.waitFor(() => expect(report.current.name).toBe('Drawn area'));
        win.dispatchEvent(new CustomEvent('region-cleared'));
        expect(report.current.kind).toBe('region');
        // a file of points is a subject too; one with no points is not
        report.setKind('area');
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: { kind: 'point', geojson: { features: [] } } }));
        await new Promise(r => setTimeout(r, 0));
        expect(report.current.kind).toBe('region');
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: { kind: 'point', geojson: { features: [pt(-120, 37, {})] } } }));
        await vi.waitFor(() => expect(report.current).toMatchObject({ kind: 'area', name: 'Uploaded points' }));
        off();
    });

    const pt = (x, y, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [x, y] } });

    it('takes an upload of points as the cells they fall in, with their columns to filter and break down by', async () => {
        const { report, query } = await make({ compact: Array.from({ length: 200 }, (_, i) => ({ c: String(617733120275513343n + BigInt(i)) })) });
        await report.start();
        const pts = [
            pt(-120.5, 37.25, { species: 'Rana draytonii', n: 3 }),
            pt(-120.4, 37.3, { species: 'Rana draytonii', n: 1 }),
            pt(-119.9, 36.8, { species: 'Ambystoma californiense', n: 2 }),
        ];
        const row = await report.chooseShape(null, { features: pts, attributes: [{ name: 'species', type: 'string' }, { name: 'n', type: 'number' }], name: 'frogs' });
        expect(row).toMatchObject({ kind: 'area', name: 'frogs', xmin: -120.5, xmax: -119.9, ymin: 36.8, ymax: 37.3 });
        expect(row.id).toMatch(/^pts:/);
        const shape = report.tokens().SHAPE;
        expect(shape).toMatch(/h3_latlng_to_cell\(lat, lng, 10\)/);
        expect(shape).toMatch(/\(37\.250000, -120\.500000\)/);
        expect(shape).not.toMatch(/h3_polygon_wkt_to_cells/);
        expect(pane.querySelector('.report-attr-filter span').textContent).toBe('Only points where');
        await report.setShapeFilter({ column: 'species', values: ['Ambystoma californiense'] });
        expect(report.current.name).toBe('frogs (species: Ambystoma californiense)');
        expect(report.tokens().SHAPE).not.toMatch(/-120\.500000/);
        await report.setShapeFilter(null);
        await report.setShapeGroupBy('species');
        expect(report.current.group_by).toBe('species');
        const grouped = query.mock.calls.map(c => c[0]).find(s => /GROUP BY grp/.test(s));
        expect(grouped).toMatch(/'Rana draytonii' AS grp FROM \(SELECT DISTINCT .*h3_latlng_to_cell/);
    });
});

describe('review fixes for the report (SchmidtDSE/glen#583)', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });

    it('matches peers rows only for the first kind, whose ids they hold', async () => {
        const spec = await loadReport({
            subject: { kinds: [
                { id: 'county', singular: 'County', list: 'COUNTIES', cells: 'C {{ID}}' },
                { id: 'cd', singular: 'District', list: 'DISTRICTS', cells: 'D {{ID}}' },
            ] },
            sections: [{ id: 's', queries: { p: { sql: 'PEERS', peers: true } }, cards: [{ type: 'number', query: 'p', field: 'n', label: 'Score' }] }],
        }, { base: 'https://app.test/', fetchText });
        const query = async (sql) => (sql === 'COUNTIES' ? [{ id: '1', name: 'Alameda' }] : sql === 'DISTRICTS' ? [{ id: '1', name: 'CD 1' }] : sql === 'PEERS' ? [{ id: '1', n: 42 }] : [{ n: 1 }]);
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        report.choose('1', { kind: 'county' });
        await vi.waitFor(() => expect(report.current?.kind).toBe('county'));
        expect(report.peerId()).toBe('1');
        report.choose('1', { kind: 'cd' });
        await vi.waitFor(() => expect(report.current?.kind).toBe('cd'));
        expect(report.peerId()).toBeNull();
        await vi.waitFor(() => expect(report._cardData(spec.sections[0], spec.sections[0].queries.p)).toMatchObject({ state: 'ready', rows: [] }));
    });

    it('writes a subject name with $ as it is', () => {
        const body = document.createElement('div');
        renderCard(body, { type: 'number', field: 'n', label: 'Land', area_template: 'of {}' }, { rows: [{ n: 1 }], subjectName: 'Parcels$&2024' });
        expect(body.textContent).toContain('of Parcels$&2024');
    });
});

describe('a kind found by search, too large to list (SchmidtDSE/glen#585)', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });
    const SPECIES = [
        { id: '12520', name: 'Lynx pardinus', label: 'Iberian Lynx · VU' },
        { id: '12519', name: 'Lynx lynx', label: 'Eurasian Lynx · LC' },
        { id: '219', name: 'Lynx rufus', label: 'Bobcat · LC' },
    ];
    const config = {
        subject: { kinds: [{ id: 'species', singular: 'Species', plural: 'Species', search: "SEARCH '%{{QUERY}}%'", lookup: "LOOKUP '{{ID}}'", cells: 'RANGE {{ID}}' }] },
        sections: [{ id: 'range', queries: { r: 'AREA OF {{CELLS}}' }, cards: [{ type: 'number', query: 'r', field: 'n', label: 'Range' }] }],
    };
    async function make() {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => {
            const s = sql.match(/^SEARCH '%(.*)%'$/);
            if (s) return SPECIES.filter(r => r.name.toLowerCase().includes(s[1].toLowerCase()));
            const l = sql.match(/^LOOKUP '(.*)'$/);
            if (l) return SPECIES.filter(r => r.id === l[1]);
            return [{ n: 1 }];
        });
        return { spec, query, report: new Report({ spec, query, pane }) };
    }

    it('needs a lookup query beside its search, and is picked by search', async () => {
        const { spec } = await make();
        expect(spec.subject.kinds[0]).toMatchObject({ pick: ['search'], list: null });
        await expect(loadReport({ subject: { kinds: [{ id: 's', search: 'S {{QUERY}}' }] } }, { base: 'https://app.test/', fetchText }))
            .rejects.toThrow('no lookup query');
        expect(searchText("Lynx'; DROP TABLE x;--")).toBe("Lynx'' DROP TABLE x --");
        expect(lookupId("1'2")).toBe("1''2");
    });

    it('lists the matches as the reader types, and chooses one by name', async () => {
        const { report, query } = await make();
        await report.start();
        const input = pane.querySelector('.report-picker-input');
        expect(input.disabled).toBe(false);
        expect(input.placeholder).toBe('Search for a Species by name');
        input.value = 'lynx';
        input.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(pane.querySelectorAll('#report-picker-list option')).toHaveLength(3));
        expect(pane.querySelector('#report-picker-list option').label).toBe('Iberian Lynx · VU');
        input.value = 'Lynx rufus';
        input.dispatchEvent(new Event('change'));
        expect(report.current).toMatchObject({ id: '219', kind: 'species' });
        expect(query.mock.calls.map(c => c[0])).toContain('AREA OF RANGE 219');
    });

    it('finds a subject by id from a link or the agent, and by a name no search has seen', async () => {
        const { report } = await make();
        report.choose('12520');                // from the link, before start
        await report.start();
        await vi.waitFor(() => expect(report.current?.name).toBe('Lynx pardinus'));
        const tool = createChooseSubjectTool(report);
        expect(await tool.execute({ subject: 'lynx' })).toMatchObject({ success: false, error: expect.stringMatching(/matches several: Lynx pardinus \(12520: Iberian Lynx · VU\)/) });
        expect(await tool.execute({ subject: 'bobcat' })).toMatchObject({ success: false, error: expect.stringMatching(/No .* matches "bobcat"/) });
        expect(await tool.execute({ subject: 'Lynx lynx' })).toMatchObject({ success: true });
        expect(report.current.id).toBe('12519');
        // a server answer that comes back after the reader chose another subject changes nothing
        const late = report.choose('bobcat lynx');
        report.choose('Lynx pardinus');
        expect(report.current.id).toBe('12520');
        expect(await late.promise).toMatchObject({ row: null, superseded: true });
        expect(report.current.id).toBe('12520');
    });
});

describe('a search kind beside a listed kind, and what shows for each kind (SchmidtDSE/glen#628, SchmidtDSE/glen#627)', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });
    const config = {
        report: { section_menu: true },
        subject: {
            region: { id: 'world', name: 'World', cells: 'WORLD' },
            kinds: [
                { id: 'province', singular: 'Province', plural: 'Provinces', list: 'PROVINCES', cells: 'PROVINCE {{ID}}' },
                { id: 'species', singular: 'Species', plural: 'Species', search: "SEARCH '%{{QUERY}}%'", lookup: "LOOKUP '{{ID}}'", cells: 'RANGE {{ID}}' },
            ],
        },
        sections: [
            { id: 'area', label: 'Protection', when: { kind: ['region', 'province'] }, queries: { a: 'AREA {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] },
            { id: 'sp', label: 'Protection', when: { kind: 'species' }, queries: { p: 'SP {{CELLS}}' }, cards: [{ type: 'number', query: 'p', field: 'n' }] },
            { id: 'habitat', label: 'Habitat', blurb: 'The area of habitat in the range. Second sentence left out.', when: { kind: 'species' }, queries: { h: 'HAB {{CELLS}}' }, cards: [{ type: 'number', query: 'h', field: 'n' }] },
            { id: 'people', label: 'People', queries: { q: 'PEOPLE {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n' }] },
        ],
    };
    async function make(params = null) {
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => {
            if (sql === 'PROVINCES') return [{ id: 'US-CA', name: 'California' }];
            if (sql.startsWith('LOOKUP')) return sql.includes('22705874') ? [{ id: '22705874', name: 'Gulo gulo' }] : [];
            return [{ n: 1 }];
        });
        const report = new Report({ spec, query, pane, params });
        report.choose('province:US-CA');
        await report.start();
        await vi.waitFor(() => expect(report.current?.id).toBe('US-CA'));
        return { report, query };
    }
    const offered = () => [...pane.querySelectorAll('.report-menu-chips button')].filter(b => !b.hidden).map(b => b.dataset.section);

    it('chooses a subject of a search kind not yet opened on the first call', async () => {
        const { report } = await make();
        const got = report.choose('22705874', { kind: 'species', source: 'table' });
        expect(got.promise).toBeDefined();
        await got.promise;
        expect(report.current).toMatchObject({ id: '22705874', kind: 'species' });
    });

    it("tells the agent in choose_subject what each kind's sections show (SchmidtDSE/glen#684)", async () => {
        const { report } = await make();
        expect(report.kindsOfSection(config.sections[0])).toEqual(['region', 'province']);
        expect(report.kindsOfSection(config.sections[3])).toEqual(['region', 'province', 'species']);
        const { description } = createChooseSubjectTool(report);
        expect(description).toContain('The page shows these sections for it: Protection (not species); Protection (species); Habitat (species): The area of habitat in the range; People.');
    });

    it('offers in the section menu only the sections for the subject\'s kind', async () => {
        const { report } = await make();
        expect(offered()).toEqual(['area', 'people']);
        await report.choose('22705874', { kind: 'species' }).promise;
        expect(offered()).toEqual(['sp', 'habitat', 'people']);
        report.choose('region');
        expect(offered()).toEqual(['area', 'people']);
    });

    it('shows a control with when.kind only for that kind of subject, and keeps its value', async () => {
        const bus = new ParamBus([
            { id: 'range', label: 'Range', token: 'RANGE', options: ['iucn', 'model'], when: { kind: 'species' } },
            { id: 'year', label: 'Year', token: 'YEAR', options: [2020, 2025] },
        ]);
        const { report } = await make(bus);
        const range = bus.get('range');
        expect(bus.active(range)).toBe(false);
        expect(bus.active(bus.get('year'))).toBe(true);
        expect(bus.set('range', 'model').success).toBe(false);
        await report.choose('22705874', { kind: 'species' }).promise;
        expect(bus.active(range)).toBe(true);
        expect(bus.set('range', 'model').success).toBe(true);
        report.choose('province:US-CA');
        expect(bus.active(range)).toBe(false);
        expect(bus.values.range).toBe('model');
        expect(bus.describe().find(c => c.id === 'range')).toMatchObject({ applies: false });
    });
});

describe('subject tabs (SchmidtDSE/glen#627)', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });
    const kinds = [
        { id: 'species', singular: 'Species', plural: 'Species', search: "SEARCH '%{{QUERY}}%'", lookup: "LOOKUP '{{ID}}'", cells: 'RANGE {{ID}}' },
        { id: 'country', singular: 'Country', plural: 'Countries', list: 'COUNTRIES', cells: 'COUNTRY {{ID}}' },
        { id: 'province', singular: 'Province', plural: 'Provinces', list: 'PROVINCES', cells: 'PROVINCE {{ID}}' },
    ];
    const tabs = [{ id: 'species', label: 'Species', kinds: ['species'] }, { id: 'region', label: 'Region', kinds: ['country', 'province'], region: true }];
    const config = {
        report: { section_menu: true },
        subject: { region: { id: 'world', name: 'World', cells: 'WORLD' }, tabs, kinds },
        sections: [
            { id: 'sp', label: 'Range', when: { kind: 'species' }, queries: { p: 'SP {{CELLS}}' }, cards: [{ type: 'number', query: 'p', field: 'n' }] },
            { id: 'habitat', label: 'Habitat', when: { kind: 'species' }, queries: { h: 'HAB {{CELLS}}' }, cards: [{ type: 'number', query: 'h', field: 'n' }] },
            { id: 'area', label: 'Protection', when: { kind: ['region', 'country', 'province'] }, queries: { a: 'AREA {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] },
            { id: 'people', label: 'People', when: { kind: ['region', 'country', 'province'] }, queries: { q: 'PEOPLE {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n' }] },
        ],
    };
    const load = (cfg = config) => loadReport(cfg, { base: 'https://app.test/', fetchText });
    async function make({ initial = null, params = null } = {}) {
        const spec = await load();
        const query = vi.fn(async (sql) => {
            if (sql === 'COUNTRIES') return [{ id: 'BR', name: 'Brazil' }, { id: 'KE', name: 'Kenya' }];
            if (sql === 'PROVINCES') return [{ id: 'US-CA', name: 'California' }];
            if (sql.startsWith('LOOKUP')) return sql.includes('12520') ? [{ id: '12520', name: 'Lynx pardinus' }] : [];
            return [{ n: 1 }];
        });
        const report = new Report({ spec, query, pane, params });
        const heard = [];
        report.onTab(t => heard.push(t));
        await report.start({ initial });
        return { report, query, heard };
    }
    const kindsShown = () => [...pane.querySelectorAll('.report-kind')].filter(b => !b.hidden).map(b => b.dataset.kind);
    const chips = () => [...pane.querySelectorAll('.report-menu-chips button')].filter(b => !b.hidden).map(b => b.dataset.section);
    const sent = (query) => query.mock.calls.map(c => c[0]);
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };

    it('checks the tabs: every kind in one, the region in one marked, no sidebar tab\'s id', async () => {
        const spec = await load();
        expect(spec.subject.tabs).toEqual([
            { id: 'species', label: 'Species', kinds: ['species'], region: false },
            { id: 'region', label: 'Region', kinds: ['country', 'province'], region: true },
        ]);
        const bad = (t, extra = {}) => load({ ...config, subject: { ...config.subject, tabs: t, ...extra } });
        await expect(bad([tabs[0]])).rejects.toThrow('two or more');
        await expect(bad([tabs[0], { ...tabs[1], kinds: ['country'] }])).rejects.toThrow('"province" are in no subject tab');
        await expect(bad([tabs[0], { ...tabs[1], kinds: ['country', 'province', 'species'] }])).rejects.toThrow('in two subject tabs');
        await expect(bad([tabs[0], { ...tabs[1], kinds: ['country', 'province', 'lake'] }])).rejects.toThrow('does not have');
        await expect(bad([tabs[0], { ...tabs[1], region: false }])).rejects.toThrow('"region": true');
        await expect(bad([{ ...tabs[0], id: 'chat' }, tabs[1]])).rejects.toThrow('sidebar');
        await expect(bad(tabs, { region: null })).rejects.toThrow('has none');
        expect((await load({ ...config, subject: { ...config.subject, tabs: undefined } })).subject.tabs).toBeNull();
    });

    it("opens on the region's tab with its kinds alone, and runs only its sections", async () => {
        const { report, query, heard } = await make();
        await settle();
        expect(report.tab).toBe('region');
        expect(heard).toEqual(['region']);
        expect(kindsShown()).toEqual(['region', 'country', 'province']);
        expect(chips()).toEqual(['area', 'people']);
        expect(sent(query)).toEqual(expect.arrayContaining(['AREA WORLD', 'PEOPLE WORLD']));
        expect(sent(query).some(q => q.startsWith('SP '))).toBe(false);
    });

    it('a tab with no subject of its own shows its picker alone, runs nothing and leaves the subject', async () => {
        const { report, query, heard } = await make();
        await settle();
        query.mockClear();
        expect(report.openTab('species')).toBe(true);
        expect(report.tab).toBe('species');
        expect(heard.at(-1)).toBe('species');
        expect(report.current).toMatchObject({ id: 'world' });
        expect(report.subjectInTab()).toBe(false);
        expect(kindsShown()).toEqual(['species']);
        expect(pane.querySelector('.report-kinds').hidden).toBe(true);   // one kind: no row of buttons
        expect(pane.querySelector('.report-picker-input').hidden).toBe(false);
        expect(chips()).toEqual([]);
        expect(pane.querySelector('.report-menu').hidden).toBe(true);
        expect(pane.querySelector('[data-group=area]').hidden).toBe(true);
        expect(pane.querySelector('.report-subject').hidden).toBe(true);
        await settle();
        expect(sent(query)).toEqual([]);
        expect(report.openTab('nope')).toBe(false);
    });

    it("follows a subject to its tab, and brings back each tab's last subject", async () => {
        const { report, heard } = await make();
        report.choose('BR', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('BR'));
        expect(report.tab).toBe('region');
        await report.choose('12520', { kind: 'species' }).promise;
        expect(report.tab).toBe('species');
        expect(heard.at(-1)).toBe('species');
        expect(chips()).toEqual(['sp', 'habitat']);
        report.openTab('region');
        expect(report.current).toMatchObject({ id: 'BR', kind: 'country' });
        expect(report.kind).toBe('country');
        report.openTab('species');
        expect(report.current).toMatchObject({ id: '12520', kind: 'species' });
    });

    it("shows the tab's own kind on return, and drops a search left behind in the other tab", async () => {
        const { report } = await make();
        report.openTab('species');
        expect(report.kind).toBe('species');
        const late = report.choose('12520', { kind: 'species' });   // still being found
        report.openTab('region');
        expect(report.kind).toBe('region');
        expect(pane.querySelector('.report-picker-input').hidden).toBe(true);
        expect(await late.promise).toMatchObject({ superseded: true });
        expect(report.current).toMatchObject({ id: 'world' });
        expect(report.tab).toBe('region');
    });

    it("opens on a linked subject's tab, without running the region's sections", async () => {
        const { report, query } = await make({ initial: 'species:12520' });
        expect(report.tab).toBe('species');
        await vi.waitFor(() => expect(report.current?.id).toBe('12520'));
        await settle();
        expect(sent(query).some(q => q.endsWith('WORLD'))).toBe(false);
        expect(sent(query)).toContain('SP RANGE 12520');
    });

    // SchmidtDSE/glen#665: whoever sent the link chose the subject for the reader to see
    it("asks the sidebar to open on a linked subject's tab, as the app's own opening tab", async () => {
        const opened = [];
        const tabs = { openAppTab: (t) => { opened.push(t); return true; } };
        const { report } = await make({ initial: 'species:12520' });
        expect(openLinkedSubject(report, tabs)).toBe(true);
        expect(opened).toEqual(['species']);
        const { report: regional } = await make({ initial: 'region' });
        openLinkedSubject(regional, tabs);
        expect(opened.at(-1)).toBe('region');
        // a report with no subject tabs opens Explore; one with no subject, nothing
        const flat = new Report({ spec: await loadReport({ subject: { kinds: [{ id: 'park', singular: 'Park', plural: 'Parks', list: 'L' }] }, sections: [] }, { base: 'https://app.test/', fetchText }), query: async () => [], pane });
        openLinkedSubject(flat, tabs);
        expect(opened.at(-1)).toBe('report');
        const none = new Report({ spec: await loadReport({ sections: [{ id: 's', queries: { q: 'Q' }, cards: [{ type: 'number', query: 'q', field: 'n' }] }] }, { base: 'https://app.test/', fetchText }), query: async () => [], pane });
        expect(openLinkedSubject(none, tabs)).toBe(false);
        expect(opened).toHaveLength(3);
    });

    it('keeps kind-bound controls to the tab with its own subject', async () => {
        const bus = new ParamBus([{ id: 'range', label: 'Range', token: 'RANGE', options: ['a', 'b'], when: { kind: 'species' } }]);
        const { report } = await make({ params: bus });
        await report.choose('12520', { kind: 'species' }).promise;
        expect(bus.active(bus.get('range'))).toBe(true);
        report.openTab('region');
        expect(bus.active(bus.get('range'))).toBe(false);
    });

    it('wires the sidebar: the reader\'s tab opens its subject, and the sidebar follows the subject', async () => {
        const { report } = await make();
        const calls = [];
        const fake = { splitView: (v, list) => calls.push(['split', v, list.map(t => t.id)]), followView: (v, t) => calls.push(['follow', v, t]) };
        const off = wireSubjectTabs(report, fake, document);
        expect(calls).toEqual([['split', 'report', ['species', 'region']], ['follow', 'report', 'region']]);
        document.dispatchEvent(new CustomEvent('glen:sidebar-tab', { detail: { tab: 'species', view: 'report', chosen: false } }));
        expect(report.tab).toBe('region');   // the sidebar restoring a tab does not change the subject
        document.dispatchEvent(new CustomEvent('glen:sidebar-tab', { detail: { tab: 'species', view: 'report', chosen: true } }));
        expect(report.tab).toBe('species');
        expect(calls.at(-1)).toEqual(['follow', 'report', 'species']);
        expect(reportReady(report)).toBe(false);   // nothing of its own to save
        off();
    });
});

describe('tokens the controls and the config both define', () => {
    it('warns that the controls\' value is used', async () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const spec = await loadReport({ tokens: { RANGE: 'h0s AS (…)' }, sections: [{ id: 's', queries: { q: 'SELECT 1 AS n' }, cards: [{ type: 'number', query: 'q', field: 'n' }] }] }, { base: 'https://app.test/', fetchText });
        const params = { tokens: () => ({ RANGE: 'likely' }), subscribe: () => () => {}, values: {}, params: [] };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await new Report({ spec, query: async () => [{ n: 1 }], params, pane: document.getElementById('pane') }).start();
        expect(warn.mock.calls.flat().join(' ')).toMatch(/The controls set \{\{RANGE\}\}/);
        warn.mockRestore();
    });
});

describe('sections that load when they come into view', () => {
    let pane, io;
    // a stand-in IntersectionObserver: the test says which sections are in view
    class FakeIO {
        constructor(cb) { this.cb = cb; this.targets = new Set(); io = this; }
        observe(el) { this.targets.add(el); }
        unobserve(el) { this.targets.delete(el); }
        show(...ids) { this.cb([...this.targets].map(t => ({ target: t, isIntersecting: ids.includes(t.dataset.group) }))); }
    }
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
        window.IntersectionObserver = FakeIO;
    });
    const config = (lazy) => ({
        subject: { label: 'Area', list: 'LIST', cells: 'CELLS {{ID}}' },
        report: { lazy },
        sections: [
            { id: 'top', lazy: false, queries: { a: 'TOP {{ID}}' }, cards: [{ type: 'number', query: 'a', field: 'n', label: 'Top' }] },
            { id: 'deep', queries: { b: 'DEEP {{ID}}' }, cards: [{ type: 'number', query: 'b', field: 'n', label: 'Deep' }] },
            { id: 'ranked', queries: { p: { sql: 'PEERS', peers: true } }, cards: [{ type: 'number', query: 'p', field: 'n', label: 'Peers' }] },
        ],
    });
    async function make(lazy = true) {
        const spec = await loadReport(config(lazy), { base: 'https://app.test/', fetchText });
        const query = vi.fn(async (sql) => (sql === 'LIST' ? [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }] : sql === 'PEERS' ? [{ id: 'a', n: 7 }, { id: 'b', n: 8 }] : [{ n: 1 }]));
        const report = new Report({ spec, query, pane });
        await report.start();
        return { report, sent: () => query.mock.calls.map(c => c[0]) };
    }
    const card = label => pane.querySelector(`[data-group="${label.toLowerCase()}"] .report-card`);

    it('runs a section only once it comes into view, and again only in view for the next subject', async () => {
        const { report, sent } = await make();
        report.choose('a');
        await vi.waitFor(() => expect(sent()).toContain('TOP a'));
        expect(sent()).not.toContain('DEEP a');
        // the Table tab's peers query runs whether or not its section is in view
        expect(sent()).toContain('PEERS');
        expect(card('Deep').textContent).toMatch('Loads when you scroll to it.');
        expect(card('Deep').getAttribute('aria-busy')).not.toBe('true');
        expect(report.describe().sections.find(s => s.id === 'deep')).toMatchObject({ not_loaded: true });
        io.show('deep');
        await vi.waitFor(() => expect(card('Deep').querySelector('.report-number-value')?.textContent).toBe('1'));
        expect(sent()).toContain('DEEP a');
        // a new subject: only what is in view now runs
        report.choose('b');
        io.show();
        await vi.waitFor(() => expect(sent()).toContain('TOP b'));
        expect(sent()).not.toContain('DEEP b');
        report.loadSections(['deep']);
        await vi.waitFor(() => expect(sent()).toContain('DEEP b'));
    });

    it('runs the sections for the agent whether or not they are in view, and returns their numbers (SchmidtDSE/glen#675)', async () => {
        const { report, sent } = await make();
        const tool = createChooseSubjectTool(report, { settle: { pollMs: 5 } });
        const res = await tool.execute({ subject: 'Beta' });
        expect(res.success).toBe(true);
        expect(sent()).toContain('DEEP b');
        expect(res.sections.find(s => s.id === 'deep')).toMatchObject({ id: 'deep', values: [{ label: 'Deep', value: 1 }] });
        expect(res.note).toBeUndefined();
    });

    it('waits for a list still loading rather than refusing, and says when sections still run (SchmidtDSE/glen#675)', async () => {
        const spec = await loadReport(config(true), { base: 'https://app.test/', fetchText });
        let release;
        const list = new Promise(r => { release = r; });
        const query = vi.fn(async (sql) => (sql === 'LIST' ? list : sql === 'DEEP b' ? new Promise(() => {}) : [{ n: 1 }]));
        const report = new Report({ spec, query, pane });
        const started = report.start();
        await vi.waitFor(() => expect(query).toHaveBeenCalledWith('LIST'));
        const tool = createChooseSubjectTool(report, { settle: { pollMs: 5, timeoutMs: 50 } });
        const pending = tool.execute({ subject: 'Beta' });
        release([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]);
        const res = await pending;
        await started;
        expect(res).toMatchObject({ success: true, id: 'b' });
        expect(res.sections.find(s => s.id === 'deep')).toMatchObject({ loading: true });
        expect(res.note).toMatch(/still running.*does not start them again/);
    });

    it('gives the agent a bar card\'s values and a failed query\'s error (SchmidtDSE/glen#675)', async () => {
        const spec = await loadReport({
            subject: { label: 'Area', list: 'LIST', cells: 'CELLS {{ID}}' },
            sections: [
                { id: 'shares', queries: { a: 'SHARES {{ID}}' }, cards: [{ type: 'bar', query: 'a', category: 'label', series: [{ field: 'strict', label: 'Strictly protected' }, { field: 'oecm', label: 'OECMs' }] }] },
                { id: 'broken', queries: { b: 'BROKEN {{ID}}' }, cards: [{ type: 'number', query: 'b', field: 'n' }] },
            ],
        }, { base: 'https://app.test/', fetchText });
        const query = async (sql) => {
            if (sql === 'LIST') return [{ id: 'br', name: 'Brazil' }];
            if (sql.startsWith('BROKEN')) throw new Error('read_parquet: file not found');
            return [{ label: 'Land', strict: 0.078, oecm: 0.01 }];
        };
        const report = new Report({ spec, query, pane });
        await report.start();
        const res = await createChooseSubjectTool(report, { settle: { pollMs: 5 } }).execute({ subject: 'Brazil' });
        expect(res.sections.find(x => x.id === 'shares').values).toEqual([{ label: 'Strictly protected', value: 0.078 }, { label: 'OECMs', value: 0.01 }]);
        expect(res.sections.find(x => x.id === 'broken')).toMatchObject({ error: expect.stringContaining('file not found'), values: [] });
    });

    it('runs every section at once without report.lazy, or with no IntersectionObserver', async () => {
        const off = await make(false);
        off.report.choose('a');
        await vi.waitFor(() => expect(off.sent()).toContain('DEEP a'));
        delete window.IntersectionObserver;
        const none = await make(true);
        none.report.choose('a');
        await vi.waitFor(() => expect(none.sent()).toContain('DEEP a'));
    });
});

describe('a boundary filter that follows the controls (SchmidtDSE/glen#600)', () => {
    const filter = ['all', ['<=', ['get', 'dist_max_km'], '{{WIDTH}}'], ['==', ['get', 'realm'], '{{REALM}}'], ['in', 'band {{WIDTH}} km', ['literal', ['x']]]];

    it('puts the tokens in, a number as a number, and leaves tokens it does not know', () => {
        expect(expandFilter(filter, { WIDTH: '50', REALM: 'Temperate' })).toEqual(
            ['all', ['<=', ['get', 'dist_max_km'], 50], ['==', ['get', 'realm'], 'Temperate'], ['in', 'band 50 km', ['literal', ['x']]]]);
        expect(expandFilter(filter, {})).toEqual(filter);
        expect(filterUsesTokens(filter)).toBe(true);
        expect(filterUsesTokens(['==', ['get', 'a'], 1])).toBe(false);
        expect(filterUsesTokens(null)).toBe(false);
    });

    it('redraws the outlines and the chosen one with a new filter', () => {
        const set = [];
        const map = {
            addSource() {}, addLayer() {}, on() {}, getLayer: () => true,
            setFilter: (id, f) => set.push([id, f]), getCanvas: () => ({ style: {} }),
        };
        const boundary = { url: 'https://x/b.pmtiles', source_layer: 'b', id_prop: 'id', filter };
        const o = addSubjectBoundary(map, boundary, { filter: expandFilter(filter, { WIDTH: '50', REALM: 'T' }) });
        o.select('7');
        const next = expandFilter(filter, { WIDTH: '100', REALM: 'T' });
        set.length = 0;
        o.setFilter(next);
        const ids = boundaryIds().layers;
        expect(set).toEqual([
            [ids.fill, next], [ids.line, next], [ids.point, ['all', next, POINTS]],
            [ids.selected, selectedFilter(boundary, '7', next)], [ids.selectedPoint, ['all', selectedFilter(boundary, '7', next), POINTS]],
        ]);
        expect(set[3][1][0]).toBe('all');
    });
});

describe('a drawn area ranked among the first kind (SchmidtDSE/glen#599)', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });
    const SQUARE = { type: 'Polygon', coordinates: [[[-120, 37], [-119.9, 37], [-119.9, 37.1], [-120, 37.1], [-120, 37]]] };
    const cfg = {
        subject: { kinds: [
            { id: 'eco', label: 'Ecoregions', singular: 'Ecoregion', list: 'LIST', cells: 'ECO {{ID}}' },
            { id: 'area', label: 'Your area', singular: 'Area', pick: ['draw'] },
        ] },
        sections: [{ id: 'bio', queries: {
            peers: { sql: 'PEERS', peers: true, subject_rows: 'one', not_comparable: ['total'] },
            one: 'ONE {{CELLS}}',
        }, cards: [{ type: 'strip', query: 'peers', key: 'variable', value: 'value', title: 'Where it sits' }] }],
    };
    const PEERS = ['a', 'b', 'c'].flatMap((id, i) => [{ id, variable: 'rich', value: i + 1 }, { id, variable: 'total', value: 100 * (i + 1) }]);

    it('runs the area\'s own rows only for an area, and places them among the peers on a strip', async () => {
        const spec = await loadReport(cfg, { base: 'https://app.test/', fetchText });
        const sent = [];
        const query = async (sql) => {
            sent.push(sql);
            if (sql === 'LIST') return [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
            if (sql === 'PEERS') return PEERS;
            if (sql.startsWith('ONE')) return [{ variable: 'rich', value: 2.5 }, { variable: 'total', value: 9999 }];
            return [{ c: '617733120275513343' }];
        };
        const pane = document.getElementById('pane');
        const report = new Report({ spec, query, pane });
        await report.start();
        report.choose('a', { kind: 'eco' });
        await vi.waitFor(() => expect(pane.querySelector('.report-strip')).not.toBeNull());
        expect(sent.some(s => s.startsWith('ONE'))).toBe(false);
        report.setKind('area');
        await report.chooseShape([SQUARE], { name: 'My area' });
        await vi.waitFor(() => expect(sent.some(s => s.startsWith('ONE'))).toBe(true));
        await vi.waitFor(() => expect(pane.querySelector('.report-strip-rank')?.textContent).toBe('67th percentile'));
        const ranks = [...pane.querySelectorAll('.report-strip-rank')].map(t => t.textContent);
        expect(ranks).toEqual(['67th percentile', 'not compared']);
        expect(pane.querySelectorAll('.report-strip-me')).toHaveLength(1);
        expect(pane.querySelector('.report-card-note').textContent).toMatch(/placed among them/);
        expect(report.peersResults()['bio/peers'].subjectRows).toHaveLength(2);
    });

    it('checks that subject_rows names a query of the section, on a peers query', async () => {
        const bad = JSON.parse(JSON.stringify(cfg));
        bad.sections[0].queries.peers.subject_rows = 'nope';
        await expect(loadReport(bad, { base: 'https://app.test/', fetchText })).rejects.toThrow('which the section does not define');
        bad.sections[0].queries.peers = { sql: 'PEERS', subject_rows: 'one' };
        await expect(loadReport(bad, { base: 'https://app.test/', fetchText })).rejects.toThrow('is not a peers query');
    });
});

describe('the Table\'s peers queries with another kind chosen (SchmidtDSE/glen#599)', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });

    it('run whatever kind is chosen, as the Table ranks the first kind', async () => {
        const cfg = {
            subject: { kinds: [
                { id: 'eco', label: 'Ecoregions', singular: 'Ecoregion', list: 'LIST', cells: 'ECO {{ID}}' },
                { id: 'area', label: 'Your area', singular: 'Area', pick: ['draw'] },
            ] },
            sections: [{ id: 'bio', when: { kind: 'eco' }, queries: { peers: { sql: 'PEERS', peers: true } },
                cards: [{ type: 'strip', query: 'peers', key: 'variable', value: 'value', when: { kind: 'eco' } }] }],
        };
        const spec = await loadReport(cfg, { base: 'https://app.test/', fetchText });
        const sent = [];
        const query = async (sql) => { sent.push(sql); return sql === 'LIST' ? [{ id: 'a', name: 'A' }] : sql === 'PEERS' ? [{ id: 'a', variable: 'v', value: 1 }] : [{ c: '617733120275513343' }]; };
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        report.setKind('area');
        await report.chooseShape([{ type: 'Polygon', coordinates: [[[-120, 37], [-119.9, 37], [-119.9, 37.1], [-120, 37]]] }], { name: 'My area' });
        await vi.waitFor(() => expect(sent).toContain('PEERS'));
        await vi.waitFor(() => expect(report.peersResults()['bio/peers'].rows).toHaveLength(1));
    });
});

describe('map clicks on every kind of subject (SchmidtDSE/glen#647)', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; history.replaceState(null, '', '/'); });

    it('picks the smallest of overlapping outlines by the tiles\' area, then the listed boxes, then the top one', () => {
        const big = { id: 'big', properties: { AREA: '900' } };
        const small = { id: 'small', properties: { AREA: 4 } };
        expect(pickOutline([big, small], { areaProp: 'AREA' })).toBe('small');
        const rows = [{ id: 'big', xmin: 0, ymin: 0, xmax: 10, ymax: 10 }, { id: 'small', xmin: 2, ymin: 2, xmax: 3, ymax: 3 }];
        expect(pickOutline([{ id: 'big' }, { id: 'small' }], { rows })).toBe('small');
        // a search kind has no rows and its tiles no area: the outline drawn on top
        expect(pickOutline([{ id: 'top' }, { id: 'under' }])).toBe('top');
        expect(pickOutline([{ id: 'top', properties: {} }, { id: 'under', properties: {} }], { areaProp: 'AREA' })).toBe('top');
        expect(pickOutline([])).toBeNull();
    });

    const kinds = [
        { id: 'country', singular: 'Country', plural: 'Countries', pick: ['list', 'map'], list: 'COUNTRIES', cells: 'COUNTRY {{ID}}',
          boundary: { url: 'https://x/c.pmtiles', source_layer: 'countries', id_prop: 'country' } },
        { id: 'pa', singular: 'Protected area', plural: 'Protected areas', pick: ['search', 'map'], search: "SEARCH '%{{QUERY}}%'", lookup: "LOOKUP '{{ID}}'", cells: 'PA {{ID}}',
          boundary: { url: 'https://x/pa.pmtiles', source_layer: 'pa', id_prop: 'SITE_ID', area_prop: 'REP_AREA' } },
    ];
    const config = {
        subject: { region: { id: 'world', label: 'World', cells: 'WORLD', pick: { map: 'country' } }, kinds },
        sections: [{ id: 's', queries: { a: 'AREA {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] }],
    };
    const load = (cfg) => loadReport(cfg, { base: 'https://app.test/', fetchText });

    it("checks the region's map pick: a kind the subject has, with a boundary, in the region's tab", async () => {
        expect((await load(config)).subject.region.map_kind).toBe('country');
        expect((await load({ ...config, subject: { ...config.subject, region: { id: 'world', cells: 'W' } } })).subject.region.map_kind).toBeNull();
        const region = (pick) => load({ ...config, subject: { ...config.subject, region: { id: 'world', cells: 'W', pick } } });
        await expect(region({ map: 'lake' })).rejects.toThrow('does not have');
        const noOutline = { ...config, subject: { ...config.subject, kinds: [{ ...kinds[0], boundary: undefined, pick: ['list'] }, kinds[1]] } };
        await expect(load(noOutline)).rejects.toThrow('no boundary');
        const tabs = [{ id: 'countries', kinds: ['country'] }, { id: 'region', kinds: ['pa'], region: true }];
        await expect(load({ ...config, subject: { ...config.subject, tabs } })).rejects.toThrow('not in the region\'s tab');
    });

    async function start() {
        const clicks = new Map();
        const visible = new Map();
        const map = {
            addSource() {}, addLayer() {}, getLayer: () => true, setFilter() {}, getCanvas: () => ({ style: {} }),
            on(event, layer, fn) { if (event === 'click') clicks.set(layer, fn); },
            setLayoutProperty(id, prop, v) { if (prop === 'visibility') visible.set(id, v); },
            fitBounds() {}, easeTo() {}, flyTo() {},
        };
        const query = vi.fn(async (sql) => {
            if (sql === 'COUNTRIES') return [{ id: 'KE', name: 'Kenya', xmin: 34, ymin: -5, xmax: 42, ymax: 5 }];
            if (sql.startsWith('LOOKUP')) return sql.includes("'555'") ? [{ id: '555', name: 'Tsavo East' }] : [];
            return [{ n: 1 }];
        });
        let ready;
        const mapReady = new Promise(r => { ready = r; });
        const ctx = { config, query, tools: { registerLocal() {} }, layout: { menuMountId: 'pane' }, map: { map, ready: mapReady, addStateSection() {} } };
        const report = await startReport(ctx, { base: 'https://app.test/', fetchText });
        ready();
        await vi.waitFor(() => expect(clicks.size).toBe(4));
        const click = (kind, features) => clicks.get(boundaryIds(kind === 'country' ? null : kind).layers.fill)({ features });
        const shown = (kind) => visible.get(boundaryIds(kind === 'country' ? null : kind).layers.fill);
        return { report, click, shown };
    }

    it("chooses a search kind's subject from a click, through its lookup", async () => {
        const { report, click } = await start();
        report._selectKind('pa');
        click('pa', [{ properties: { SITE_ID: 999, REP_AREA: 5000 } }, { properties: { SITE_ID: 555, REP_AREA: 12 } }]);
        await vi.waitFor(() => expect(report.current).toMatchObject({ id: '555', name: 'Tsavo East', kind: 'pa' }));
    });

    it("shows the region's map-pick kind with the region on show, and a click there chooses in that kind", async () => {
        const { report, click, shown } = await start();
        await vi.waitFor(() => expect(report.current?.id).toBe('world'));
        expect(outlinesShown(report, 'country')).toBe(true);
        expect(outlinesShown(report, 'pa')).toBe(false);
        expect(shown('country')).toBe('visible');
        expect(shown('pa')).toBe('none');
        click('country', [{ properties: { country: 'KE' } }]);
        await vi.waitFor(() => expect(report.current).toMatchObject({ id: 'KE', kind: 'country' }));
        expect(report.kind).toBe('country');
    });
});
