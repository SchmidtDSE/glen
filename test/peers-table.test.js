// @vitest-environment jsdom
/**
 * The Table tab (SchmidtDSE/glen#572): every subject ranked by a score the
 * reader can re-weight, from the report's peers queries.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    midRank, SIG, clampW, defaultState, stateString, parseState, tableData, score, scoreArea, rampColor, scoreFill, PeersTable,
    subjectPoint, inArea,
} from '../app/peers-table.js';
import { createRankingTool, wireTableArea, wireShapes } from '../core/report.js';

const subjects = [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
    { id: 'c', name: 'Gamma' },
];
const row = (id, variable, value, dir = 1) => ({ id, variable, label: variable, value, dir });
const results = () => ({
    'bio/bio': {
        section: { id: 'bio', label: 'Biodiversity', color: '#4caf6a' },
        query: { id: 'id' },
        rows: [row('a', 'rich', 1), row('b', 'rich', 2), row('c', 'rich', 3), row('a', 'area', 0.5), row('b', 'area', 0.5), row('c', 'area', null)],
    },
    'press/press': {
        section: { id: 'press', label: 'Pressures' },
        query: { id: 'id' },
        rows: [row('a', 'fishing', 10, -1), row('b', 'fishing', 20, -1), row('c', 'fishing', 30, -1)],
    },
    'zone/zone': {
        section: { id: 'zone', label: 'Jurisdiction' },
        query: { id: 'id' },
        rows: [{ id: 'a', zone: 'High seas', share_hs: 0.9 }, { id: 'a', zone: 'X', share_hs: 0.9 }, { id: 'b', share_hs: 0.2 }, { id: 'c', share_hs: 0.6 }],
    },
});
const spec = { sections: ['bio', 'press'], scope: { section: 'zone', field: 'share_hs', min: 0.5, label: 'High seas' } };

describe('scoring', () => {
    it('gives tied values the midpoint of their ranks, as the SQL does', () => {
        const pcts = midRank([{ id: 'a', x: 1 }, { id: 'b', x: 1 }, { id: 'c', x: 3 }]);
        expect([...pcts]).toEqual([['a', 25], ['b', 25], ['c', 100]]);
    });

    it("rounds values to 6 digits so DuckDB's last-digit noise does not break ties", () => {
        expect(SIG(0.9999999999999998)).toBe(SIG(1.0000000000000002));
        const noisy = { ...results() };
        noisy['bio/bio'].rows[0].value = 0.9999999999999998;
        noisy['bio/bio'].rows[1].value = 1.0000000000000002;
        const d = tableData({ sections: ['bio'] }, subjects, noisy);
        const s = score(d, defaultState({}, d));
        expect(s.rows.find(r => r.id === 'a').pct['bio.rich']).toBe(s.rows.find(r => r.id === 'b').pct['bio.rich']);
    });

    it('scores sections and the overall, with direction, weights and scope', () => {
        const d = tableData(spec, subjects, results());
        expect(d.pillars.map(p => p.id)).toEqual(['bio', 'press']);
        expect(d.rows.find(r => r.id === 'a')).toMatchObject({ share: 0.9, inScope: true });
        const state = defaultState(spec, d);
        let s = score(d, state);
        const by = id => s.rows.find(r => r.id === id);
        // fishing is lower-is-better, so Alpha leads on pressures
        expect(by('a').pillars.press).toBe(100);
        expect(by('c').pillars.bio).toBe(100);
        // Alpha: (25 + 100) / 2; Beta and Gamma tie at 50 and share a rank
        expect(by('a').overall).toBe(62.5);
        expect([by('a').rank, by('b').rank, by('c').rank]).toEqual([1, 2, 2]);

        state.sections.bio = 0;
        s = score(d, state);
        expect(by('a').rank).toBe(1);
        expect(by('a').overall).toBe(100);

        state.vars['press.fishing'].rev = true;
        s = score(d, state);
        expect(by('c').rank).toBe(1);

        state.scope = true;
        s = score(d, state);
        expect(s.inView).toBe(2);
        expect(by('b').inView).toBe(false);
    });

    it('keeps the scoring in a link string, and reads it back', () => {
        const d = tableData({ ...spec, weights: { press: 2 } }, subjects, results());
        const state = defaultState({ ...spec, weights: { press: 2 } }, d);
        expect(stateString(state, { ...spec, weights: { press: 2 } }, d)).toBe('');
        state.scope = true;
        state.sections.bio = 0.5;
        state.vars['press.fishing'] = { w: 1, rev: true };
        const str = stateString(state, spec, d);
        expect(str).toBe('scope;bio=0.5;press=2;press.fishing=-1');
        expect(parseState(str, spec, d)).toEqual(state);
        expect(parseState('nope=2;bio=9', spec, d).sections.bio).toBe(3);
        expect(clampW(1.1)).toBe(1);
    });

    it('colours each subject by its score on the ramp', () => {
        expect(rampColor(['#000000', '#ffffff'], 50)).toBe('#808080');
        expect(rampColor(['#000000', '#ffffff'], null)).toBeNull();
        const fill = scoreFill('GID', [{ id: 'a', inView: true, overall: 0 }, { id: 'b', inView: false, overall: 90 }], ['#000000', '#ffffff']);
        expect(fill).toEqual(['match', ['to-string', ['get', 'GID']], 'a', '#000000', 'rgba(0,0,0,0)']);
    });
});

describe('the table', () => {
    let pane, report;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
        const listeners = new Set();
        report = {
            spec: { subject: { label: 'Site', plural: 'Sites' }, sections: [{ id: 'bio' }, { id: 'press' }] },
            subjects,
            current: null,
            peersResults: () => results(),
            choose: vi.fn(),
            subscribe: (fn) => listeners.add(fn),
        };
    });

    it('ranks every subject, and chooses one from its name', () => {
        const onState = vi.fn();
        const table = new PeersTable({ spec, report, pane, onState });
        table.refresh();
        const rows = [...pane.querySelectorAll('.peers-table tbody tr')];
        expect(rows.map(tr => tr.dataset.id)).toEqual(['a', 'b', 'c']);
        expect(rows.map(tr => tr.cells[0].textContent)).toEqual(['1', '2', '2']);
        expect(pane.querySelector('.peers-count').textContent).toBe('3 Sites ranked');
        rows[2].querySelector('.peers-name').click();
        expect(report.choose).toHaveBeenCalledWith('c', { source: 'table' });

        pane.querySelector('.peers-scope-btn[data-scope="true"]').click();
        expect([...pane.querySelectorAll('.peers-table tbody tr')].map(tr => tr.dataset.id)).toEqual(['a', 'c']);
        expect(onState).toHaveBeenLastCalledWith('scope');
    });

    it('opens on the scope when the config says so, and keeps every subject in the link', async () => {
        const onSpec = { ...spec, scope: { ...spec.scope, default: true } };
        const onState = vi.fn();
        const table = new PeersTable({ spec: onSpec, report, pane, onState });
        table.refresh();
        expect([...pane.querySelectorAll('.peers-table tbody tr')].map(tr => tr.dataset.id)).toEqual(['a', 'c']);
        expect(pane.querySelector('.peers-scope-btn[data-scope="true"]').getAttribute('aria-pressed')).toBe('true');
        expect((await table.describe()).scope).toBe('High seas');
        pane.querySelector('.peers-scope-btn[data-scope="false"]').click();
        expect([...pane.querySelectorAll('.peers-table tbody tr')].map(tr => tr.dataset.id)).toEqual(['a', 'b', 'c']);
        expect(onState).toHaveBeenLastCalledWith('all');

        const d = tableData(onSpec, subjects, results());
        expect(stateString(defaultState(onSpec, d), onSpec, d)).toBe('');
        expect(parseState('all', onSpec, d).scope).toBe(false);
        expect(parseState('', onSpec, d).scope).toBe(true);
        expect(defaultState(spec, d).scope).toBe(false);
    });

    it('starts with the scoring open, unless the config folds it', () => {
        new PeersTable({ spec, report, pane }).refresh();
        expect(pane.querySelector('.peers-scoring').open).toBe(true);
        pane.innerHTML = '';
        new PeersTable({ spec: { ...spec, scoring_open: false }, report, pane }).refresh();
        expect(pane.querySelector('.peers-scoring').open).toBe(false);
    });

    it('sorts by a column heading', () => {
        const table = new PeersTable({ spec, report, pane });
        table.refresh();
        pane.querySelector('th[data-sort="name"]').click();
        expect([...pane.querySelectorAll('.peers-table tbody tr')].map(tr => tr.dataset.id)).toEqual(['a', 'b', 'c']);
    });

    it('opens a section from its caret, and keeps it open while its weights change', () => {
        const onState = vi.fn();
        const table = new PeersTable({ spec, report, pane, onState });
        table.refresh();
        const bio = pane.querySelector('.peers-pillar[data-pillar="bio"]');
        const caret = bio.querySelector('.peers-expand');
        expect(caret.getAttribute('aria-expanded')).toBe('false');
        expect(bio.querySelector('.peers-vars').hidden).toBe(true);
        caret.click();
        expect(bio.querySelector('.peers-vars').hidden).toBe(false);

        const range = bio.querySelector('.peers-var input[type=range]');
        range.value = '2';
        range.dispatchEvent(new Event('input'));
        range.dispatchEvent(new Event('change'));
        expect(pane.querySelector('.peers-pillar[data-pillar="bio"] .peers-vars').hidden).toBe(false);
        expect(range.isConnected).toBe(true);
        expect(onState).toHaveBeenCalled();

        // a rebuild from a link keeps it open too
        table.setState('');
        expect(pane.querySelector('.peers-pillar[data-pillar="bio"] .peers-expand').getAttribute('aria-expanded')).toBe('true');
    });

    it('switches a variable off and back on at its old weight from its checkbox', () => {
        const table = new PeersTable({ spec, report, pane });
        table.refresh();
        const row = pane.querySelector('.peers-pillar[data-pillar="bio"] .peers-var');
        const box = row.querySelector('input[type=checkbox]');
        const range = row.querySelector('input[type=range]');
        expect(box.checked).toBe(true);
        range.value = '2';
        range.dispatchEvent(new Event('input'));
        box.checked = false;
        box.dispatchEvent(new Event('change'));
        expect(row.classList.contains('off')).toBe(true);
        expect(range.value).toBe('0');
        expect(table.state.vars[box.dataset.on].w).toBe(0);
        expect(pane.querySelector('.peers-reset').disabled).toBe(false);
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        expect(table.state.vars[box.dataset.on].w).toBe(2);
        expect(row.classList.contains('off')).toBe(false);
        // a slider dragged to 0 unticks the box
        range.value = '0';
        range.dispatchEvent(new Event('input'));
        expect(box.checked).toBe(false);
    });

    it('gives the agent the ranking, by section and scope, and says nothing of the layout', async () => {
        const table = new PeersTable({ spec, report, pane });
        table.refresh();
        const tool = createRankingTool(table, report.spec);
        expect(tool.description).not.toMatch(/tab|sidebar|panel/i);
        const res = await tool.execute({ section: 'press', limit: 1 });
        expect(res).toMatchObject({ success: true, ranked_by: 'Pressures score', of: 3, rows: [{ id: 'a', press: 100 }] });
        const high = await tool.execute({ scope: true, order: 'bottom' });
        expect(high.of).toBe(2);
        expect(high.scope).toBe('High seas');
    });
});

describe('a drawn area ranked among the peers (SchmidtDSE/glen#599)', () => {
    const withArea = (subjectRows, notComparable = []) => {
        const r = results();
        r['bio/bio'].query = { id: 'id', not_comparable: notComparable };
        r['bio/bio'].subjectRows = subjectRows;
        r['press/press'].subjectRows = [row('x', 'fishing', 15, -1)];
        return r;
    };

    it('places each of its values among the peers, without changing theirs', () => {
        const d = tableData(spec, subjects, withArea([row('x', 'rich', 2.5), row('x', 'area', 0.7)]));
        const state = defaultState(spec, d);
        const before = score(tableData(spec, subjects, results()), state);
        const a = scoreArea(d, state);
        // rich 2.5 sits between Beta (2) and Gamma (3); fishing 15 between Alpha (10) and Beta (20), lower is better
        expect(a.pct['bio.rich']).toBe(66.7);
        expect(a.pct['press.fishing']).toBe(66.7);
        expect(score(d, state).rows.map(r => r.pct)).toEqual(before.rows.map(r => r.pct));
        expect(a.rank).toBeGreaterThanOrEqual(1);
        expect(a.of).toBe(3);
    });

    it('leaves out variables that do not compare, for it and for the peers it is ranked against', () => {
        const d = tableData(spec, subjects, withArea([row('x', 'rich', 2.5), row('x', 'area', 1e9)], ['area']));
        const a = scoreArea(d, defaultState(spec, d));
        expect(a.pct['bio.area']).toBeUndefined();
        expect(a.pillars.bio).toBe(66.7);
        expect([...d.area.skip]).toEqual(['bio.area']);
    });

    it('has no area while the subject is one of the peers, and says when its rows are loading', () => {
        expect(tableData(spec, subjects, results()).area).toBeNull();
        expect(scoreArea(tableData(spec, subjects, results()), defaultState(spec, tableData(spec, subjects, results())))).toBeNull();
        const loading = tableData(spec, subjects, withArea(null));
        expect(loading.area.loading).toBe(true);
    });
});

describe('the table with a drawn area chosen', () => {
    it('pins the area first with the rank it would take, says so, and tells the agent', () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const pane = document.getElementById('pane');
        const r = results();
        r['bio/bio'].query = { id: 'id', not_comparable: ['area'] };
        r['bio/bio'].subjectRows = [row('x', 'rich', 2.5), row('x', 'area', 1e9)];
        r['press/press'].subjectRows = [row('x', 'fishing', 15, -1)];
        const report = {
            spec: { subject: { label: 'Site', plural: 'Sites' }, sections: [{ id: 'bio' }, { id: 'press' }] },
            subjects, current: { id: 'poly:1', name: 'My area', kind: 'area' }, peerId: () => null,
            peersResults: () => r, choose: vi.fn(), subscribe: () => {},
            kindOf: (k) => (k === 'area' ? { id: 'area', label: 'Your area', singular: 'Area' } : null),
        };
        const table = new PeersTable({ spec, report, pane });
        table.refresh();
        const rows = [...pane.querySelectorAll('.peers-table tbody tr')];
        expect(rows[0].classList.contains('peers-area')).toBe(true);
        expect(rows[0].textContent).toContain('My area');
        expect(rows[0].querySelector('.peers-area-kind').textContent).toBe('· Your area');
        expect(rows[0].cells[0].textContent).toMatch(/^≈\d$/);
        // the peers' own rows and ranks are unchanged
        expect(rows.slice(1).map(tr => tr.dataset.id)).toEqual(['a', 'b', 'c']);
        expect(pane.querySelector('.peers-table tbody').textContent).not.toContain('is-chosen"');
        expect([...pane.querySelectorAll('.report-card-note')].at(-1).textContent).toMatch(/My area, is not one of the Sites: ≈\d of 3 is the rank it would take among them.*leaving out area/);
        const d = table.describe();
        expect(d.chosen_area).toMatchObject({ name: 'My area', of: 3, not_compared: ['bio.area'] });
    });
});

describe('the ranking limited to an area (SchmidtDSE/glen#687)', () => {
    // a: a point, b: a box, c: a point outside; the square covers x 0–10, y 0–10
    const placed = [
        { id: 'a', name: 'Alpha', x: 2, y: 2 },
        { id: 'b', name: 'Beta', xmin: 4, ymin: 4, xmax: 8, ymax: 8 },
        { id: 'c', name: 'Gamma', x: 20, y: 20 },
    ];
    const square = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] };
    let pane, report, sources;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
        report = {
            spec: { subject: { label: 'Parcel', plural: 'Parcels' }, sections: [{ id: 'bio' }, { id: 'press' }] },
            subjects: placed, current: null, peersResults: () => results(), choose: vi.fn(), subscribe: () => {},
        };
        sources = { draw: vi.fn(), upload: vi.fn(), clearDraw: vi.fn() };
    });
    const areaSpec = { sections: ['bio', 'press'], area: true };
    const ids = () => [...pane.querySelectorAll('.peers-table tbody tr')].map(tr => tr.dataset.id);

    it("takes a subject's x, y, else its box's centre, across the antimeridian too", () => {
        expect(subjectPoint({ x: 1, y: 2, xmin: 50, ymin: 50, xmax: 60, ymax: 60 })).toEqual([1, 2]);
        expect(subjectPoint({ xmin: 0, ymin: 0, xmax: 10, ymax: 4 })).toEqual([5, 2]);
        expect(subjectPoint({ xmin: 170, ymin: 0, xmax: -170, ymax: 2 })).toEqual([180, 1]);
        expect(subjectPoint({ xmin: 160, ymin: 0, xmax: -140, ymax: 2 })).toEqual([-170, 1]);
        expect(subjectPoint({ id: 'x' })).toBeNull();
        expect(subjectPoint({ x: '', y: '' })).toBeNull();
    });

    it('tests points in polygons, holes and multipolygons', () => {
        const holed = { type: 'Polygon', coordinates: [square.coordinates[0], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
        expect(inArea([2, 2], [square])).toBe(true);
        expect(inArea([5, 5], [holed])).toBe(false);
        expect(inArea([2, 2], [holed])).toBe(true);
        expect(inArea([25, 25], [{ type: 'MultiPolygon', coordinates: [square.coordinates, [[[20, 20], [30, 20], [30, 30], [20, 30], [20, 20]]]] }])).toBe(true);
        expect(inArea([25, 25], [square])).toBe(false);
        expect(inArea(null, [square])).toBe(false);
    });

    it('ranks only the subjects inside, with percentiles among them, and every subject again once cleared', () => {
        const scores = [];
        const table = new PeersTable({ spec: areaSpec, report, pane, areaSources: sources, onScores: rows => scores.push(rows) });
        table.refresh();
        expect(ids()).toEqual(['a', 'b', 'c']);
        pane.querySelector('.peers-limit-draw').click();
        expect(sources.draw).toHaveBeenCalled();
        expect(table.takes('draw')).toBe(true);
        table.setArea([square], { name: 'the drawn area', from: 'draw' });
        expect(ids()).toEqual(['a', 'b']);
        const res = table.result.rows;
        // percentiles among the two inside: c's higher richness no longer counts
        expect(res.find(r => r.id === 'b').pct['bio.rich']).toBe(100);
        expect(res.find(r => r.id === 'a').pct['bio.rich']).toBe(0);
        expect(res.find(r => r.id === 'a')).toMatchObject({ rank: 1, inView: true });
        expect(res.find(r => r.id === 'c')).toMatchObject({ inView: false, rank: null });
        // the map colours only those inside
        expect(scoreFill('id', scores.at(-1), ['#000000', '#ffffff'])).not.toContain('c');
        expect(pane.querySelector('.peers-count').textContent).toBe('2 Parcels ranked inside the drawn area');
        expect(pane.querySelector('.peers-limit-note').textContent).toBe('the drawn area: 2 Parcels inside');
        expect(table.note.textContent).toContain('Only the Parcels inside the drawn area are ranked');
        const d = table.describe();
        expect(d).toMatchObject({ of: 2, area: { name: 'the drawn area', inside: 2 } });
        expect(d.rows.map(r => r.id)).toEqual(['a', 'b']);
        // choosing a subject leaves the area as it is
        pane.querySelector('tr[data-id="a"] .peers-name').click();
        expect(table.limit).not.toBeNull();
        const clear = pane.querySelector('.peers-limit-clear');
        expect(clear.hidden).toBe(false);
        clear.click();
        expect(sources.clearDraw).toHaveBeenCalled();
        expect(ids()).toEqual(['a', 'b', 'c']);
        expect(clear.hidden).toBe(true);
        expect(table.describe().area).toBeUndefined();
    });

    it('combines with the scope', () => {
        const table = new PeersTable({ spec: { ...spec, area: true }, report, pane, areaSources: sources });
        table.refresh();
        table.setState('scope');
        table.setArea([square]);
        // a (share 0.9) is in the scope and the square; b is inside but out of scope; c in scope but outside
        expect(ids()).toEqual(['a']);
    });

    it('keeps the area when the rows come in later', () => {
        const table = new PeersTable({ spec: areaSpec, report, pane, areaSources: sources });
        table.setArea([square]);
        table.refresh();
        expect(ids()).toEqual(['a', 'b']);
    });

    it('offers no area without the draw or uploads plugin, or without area in the config', () => {
        new PeersTable({ spec: areaSpec, report, pane }).refresh();
        expect(pane.querySelector('.peers-limit')).toBeNull();
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
        new PeersTable({ spec, report, pane, areaSources: sources }).refresh();
        expect(pane.querySelector('.peers-limit')).toBeNull();
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
        new PeersTable({ spec: { ...areaSpec, area: { label: 'Rank inside' } }, report, pane, areaSources: { upload: sources.upload } }).refresh();
        expect(pane.querySelector('.peers-limit-label').textContent).toBe('Rank inside');
        expect(pane.querySelector('.peers-limit-draw')).toBeNull();
    });

    it("takes the draw plugin's drawing after its button, and the uploads plugin's file, leaving the report's area kind alone", async () => {
        const win = new EventTarget();
        const table = new PeersTable({ spec: areaSpec, report, pane, areaSources: sources });
        table.refresh();
        let geoms = [square];
        const ctx = { table, draw: { getGeometries: () => geoms, startDrawing: vi.fn() }, uploads: { open: vi.fn() } };
        // the report's drawn or uploaded area kind, on show
        const shapeReport = { setShapeSources: vi.fn(), shapeKinds: [{ id: 'area', pick: ['draw', 'upload'] }], kind: 'area', chooseShape: vi.fn(async () => ({})) };
        wireShapes(ctx, shapeReport, win);
        wireTableArea(ctx, table, win);
        // a drawing the table did not start is not its own
        win.dispatchEvent(new Event('region-drawn'));
        expect(table.limit).toBeNull();
        expect(shapeReport.chooseShape).toHaveBeenCalledTimes(1);
        pane.querySelector('.peers-limit-draw').click();
        win.dispatchEvent(new Event('region-drawn'));
        expect(table.limit).toMatchObject({ from: 'draw', name: 'the drawn area' });
        expect(shapeReport.chooseShape).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        // a new drawing while it limits the table replaces the area
        geoms = [{ type: 'Polygon', coordinates: [[[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]] }];
        win.dispatchEvent(new Event('region-drawn'));
        expect(ids()).toEqual(['a']);
        win.dispatchEvent(new Event('region-cleared'));
        expect(table.limit).toBeNull();
        // a file after the Upload button
        pane.querySelector('.peers-limit-upload').click();
        const file = (features) => new CustomEvent('geojson-read', { detail: { kind: 'polygon', displayName: 'parcels.geojson', geojson: { features } } });
        win.dispatchEvent(file([{ type: 'Feature', geometry: square }]));
        expect(table.limit).toMatchObject({ from: 'upload', name: 'parcels.geojson' });
        expect(shapeReport.chooseShape).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        // a file without the button is the report's
        win.dispatchEvent(file([{ type: 'Feature', geometry: square }]));
        expect(shapeReport.chooseShape).toHaveBeenCalledTimes(2);
        // a file of points limits nothing and says so
        pane.querySelector('.peers-limit-clear').click();
        pane.querySelector('.peers-limit-upload').click();
        win.dispatchEvent(file([{ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 1] } }]));
        expect(table.limit).toBeNull();
        expect(pane.querySelector('.peers-limit-note').textContent).toMatch(/no polygons/);
    });
});
