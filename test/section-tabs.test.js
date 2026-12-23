// @vitest-environment jsdom
// The section menu one section at a time, as tabs inside Explore
// (SchmidtDSE/glen#651): one section on show, the others only out of view,
// `when: { section }` for controls, cards and anything the scope serves.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { ParamBus, matchesWhen, unmetWhen } from '../app/params.js';
import { Scope } from '../app/scope.js';
import { sectionsLinkValue, parseSectionsLink, createReportExport } from '../core/report.js';
import { reportTurns } from '../app/report-export.js';

const fetchText = async (url) => { throw new Error(`no file ${url}`); };
const load = (cfg) => loadReport(cfg, { base: 'https://app.test/', fetchText });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };

const config = {
    report: { section_menu: { label: 'Measures', one_at_a_time: true } },
    subject: { label: 'Plot', list: 'PLOTS', cells: 'CELLS {{ID}}' },
    sections: [
        { id: 'overview', label: 'Overview', in_menu: false, queries: { q: 'OVERVIEW {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n', label: 'All' }] },
        { id: 'eudr', label: 'EUDR', queries: { q: 'EUDR {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n', label: 'Deforested' }] },
        { id: 'msa', label: 'GLOBIO MSA', queries: { q: 'MSA {{CELLS}}', rank: { sql: 'MSA RANK', peers: true } },
          cards: [{ type: 'number', query: 'q', field: 'n', label: 'MSA' }, { type: 'number', query: 'q', field: 'n', label: 'Only with EUDR on show', when: { section: 'eudr' } }] },
        { id: 'carbon', label: 'Carbon', queries: { q: 'CARBON {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n', label: 'Carbon' }] },
    ],
};

describe('the section menu one at a time', () => {
    let pane;
    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        pane = document.getElementById('pane');
    });

    async function make(cfg = config, { params = null } = {}) {
        const spec = await load(cfg);
        const query = vi.fn(async (sql) => (sql === 'PLOTS' ? [{ id: 'p1', name: 'Plot one' }, { id: 'p2', name: 'Plot two' }] : [{ n: 1, id: 'p1' }]));
        const report = new Report({ spec, query, pane, params });
        await report.start();
        return { report, query };
    }
    const tabs = () => [...pane.querySelectorAll('.report-menu-chips button')];
    const sent = (query) => query.mock.calls.map(c => c[0]);
    const shownGroups = () => [...pane.querySelectorAll('.report-group')].filter(g => !g.hidden).map(g => g.dataset.group);

    it('offers the sections as tabs, the first on show and the overview in every view', async () => {
        const { report, query } = await make();
        report.choose('p1');
        await settle();
        expect(pane.querySelector('.report-menu').classList.contains('report-menu--tabs')).toBe(true);
        expect(pane.querySelector('.report-menu-chips').getAttribute('role')).toBe('tablist');
        expect(tabs().map(b => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-selected'), b.tabIndex]))
            .toEqual([['EUDR', 'tab', 'true', 0], ['GLOBIO MSA', 'tab', 'false', -1], ['Carbon', 'tab', 'false', -1]]);
        expect(report.shownSections()).toEqual(['eudr']);
        expect(shownGroups()).toEqual(['overview', 'eudr']);
        // only the section on show runs, and the Table's peers query whichever is
        expect(sent(query)).toEqual(expect.arrayContaining(['OVERVIEW CELLS p1', 'EUDR CELLS p1', 'MSA RANK']));
        expect(sent(query).filter(s => /^(MSA|CARBON) CELLS/.test(s))).toEqual([]);
        expect(pane.querySelector('.report-menu-note').hidden).toBe(true);
    });

    it('shows another section when its tab is chosen, and runs it then', async () => {
        const { report, query } = await make();
        report.choose('p1');
        await settle();
        const heard = vi.fn();
        report.onSections(heard);
        tabs()[2].click();
        await settle();
        expect(report.shownSections()).toEqual(['carbon']);
        expect(shownGroups()).toEqual(['overview', 'carbon']);
        expect(tabs().map(b => b.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
        expect(sent(query)).toContain('CARBON CELLS p1');
        expect(heard).toHaveBeenCalledWith(['carbon'], { source: 'reader' });
        // the same tab again changes nothing
        heard.mockClear();
        tabs()[2].click();
        expect(heard).not.toHaveBeenCalled();
    });

    it('moves between the tabs with the arrow keys', async () => {
        const { report } = await make();
        tabs()[0].focus();
        tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(report.shownSections()).toEqual(['carbon']);
        expect(document.activeElement).toBe(tabs()[2]);
        tabs()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(report.shownSections()).toEqual(['eudr']);
    });

    it('keeps the section on show in the link, and none for the first', async () => {
        const { report } = await make();
        expect(sectionsLinkValue(report, ['eudr'])).toBeNull();
        expect(sectionsLinkValue(report, ['msa'])).toBe('msa');
        expect(parseSectionsLink(report, 'msa')).toEqual(['msa']);
        report.showSections(parseSectionsLink(report, 'carbon,msa'));
        expect(report.shownSections()).toEqual(['msa']);
        // a section not in the menu changes nothing
        report.showSections(['overview']);
        expect(report.shownSections()).toEqual(['msa']);
    });

    it('lists the sections out of view for the agent as not loaded, and runs them when it asks', async () => {
        const { report, query } = await make();
        report.choose('p1');
        await settle();
        const d = report.describe();
        expect(d.sections.map(s => [s.id, Boolean(s.not_loaded)])).toEqual([['overview', false], ['eudr', false], ['msa', true], ['carbon', true]]);
        expect(await report.settled({ timeoutMs: 2000, pollMs: 5 })).toBe(true);
        expect(sent(query)).toEqual(expect.arrayContaining(['MSA CELLS p1', 'CARBON CELLS p1']));
        expect(report.describe().sections.every(s => !s.not_loaded)).toBe(true);
        // still out of view
        expect(shownGroups()).toEqual(['overview', 'eudr']);
        // a new subject runs only the section on show again
        query.mockClear();
        report.choose('p2');
        await settle();
        expect(sent(query)).toContain('EUDR CELLS p2');
        expect(sent(query).filter(s => /^(MSA|CARBON) CELLS/.test(s))).toEqual([]);
    });

    it('puts every section in the saved report, running those not yet run', async () => {
        const { report, query } = await make();
        report.choose('p1');
        await settle();
        const exp = createReportExport({ config: {} }, report, { fetchCss: async () => '', load: async () => ({ reportTurns, figureCss: () => '' }) });
        const turns = await exp.sections();
        expect(sent(query)).toEqual(expect.arrayContaining(['MSA CELLS p1', 'CARBON CELLS p1']));
        const text = turns.map(t => `${t.prompt || ''} ${t.html || ''} ${t.text || ''}`).join('\n');
        for (const label of ['EUDR', 'GLOBIO MSA', 'Carbon']) expect(text).toContain(label);
    });

    it('sets `section` in the when context: cards, controls and the scope follow it', async () => {
        const params = new ParamBus([
            { id: 'threshold', label: 'Threshold', options: [{ value: 'a' }, { value: 'b' }], when: { section: 'msa' } },
        ]);
        const { report } = await make(config, { params });
        const scope = new Scope({ params, report });
        const heard = vi.fn();
        scope.subscribe(heard);
        report.choose('p1');
        await settle();
        const msa = report.spec.sections[2];
        expect(report.context().section).toBe('eudr');
        expect(params.active(params.get('threshold'))).toBe(false);
        expect(report.cardsOf(msa).map(c => c.label)).toEqual(['MSA', 'Only with EUDR on show']);
        expect(scope.applies({ section: 'eudr' })).toBe(true);
        heard.mockClear();
        report.showSections(['msa']);
        expect(heard).toHaveBeenCalled();
        expect(report.context().section).toBe('msa');
        expect(params.active(params.get('threshold'))).toBe(true);
        expect(report.cardsOf(msa).map(c => c.label)).toEqual(['MSA']);
        expect(scope.applies({ section: 'eudr' })).toBe(false);
    });

    it('leaves `section` out of the context when the menu shows several at once', async () => {
        const { report } = await make({ ...config, report: { section_menu: true } });
        expect(report.oneAtATime()).toBe(false);
        expect(report.context()).not.toHaveProperty('section');
        expect(report.shownSections()).toEqual(['eudr', 'msa', 'carbon']);
        expect(tabs()[0].getAttribute('aria-pressed')).toBe('true');
    });

    it('refuses a when naming a section the report does not have', async () => {
        const bad = { ...config, sections: [...config.sections, { id: 'x', label: 'X', queries: { q: 'X' }, cards: [{ type: 'number', query: 'q', field: 'n', when: { section: 'nope' } }] }] };
        await expect(load(bad)).rejects.toThrow('Card 1 in section "x" names the section "nope"');
    });
});

describe('matching a section', () => {
    it('matches the section on show, and holds when the caller does not know one', () => {
        expect(matchesWhen({ section: 'msa' }, [], {}, { section: 'msa' })).toBe(true);
        expect(matchesWhen({ section: ['eudr', 'msa'] }, [], {}, { section: 'carbon' })).toBe(false);
        expect(matchesWhen({ section: 'msa' }, [], {}, { kind: 'plot' })).toBe(true);
        expect(matchesWhen({ not: { section: 'msa' } }, [], {}, { section: 'msa' })).toBe(false);
    });
    it('says which section it wants', () => {
        expect(unmetWhen({ section: 'msa' }, [], {}, { section: 'eudr' })).toBe('the section on show is msa; it is eudr');
        expect(unmetWhen({ not: { section: 'msa' } }, [], {}, { section: 'msa' })).toBe('the section on show is not msa');
    });
});

describe('a lazy report one at a time', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });
    it('runs the section on show whether or not it is in view, and leaves the overview lazy', async () => {
        const spec = await load({ ...config, report: { ...config.report, lazy: true } });
        const query = vi.fn(async (sql) => (sql === 'PLOTS' ? [{ id: 'p1', name: 'Plot one' }] : [{ n: 1, id: 'p1' }]));
        // an observer that never reports anything in view
        window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
        try {
            const report = new Report({ spec, query, pane: document.getElementById('pane') });
            await report.start();
            report.choose('p1');
            await settle();
            const sent = query.mock.calls.map(c => c[0]);
            expect(sent).toContain('EUDR CELLS p1');
            expect(sent).not.toContain('OVERVIEW CELLS p1');
            report.showSections(['carbon']);
            await settle();
            expect(query.mock.calls.map(c => c[0])).toContain('CARBON CELLS p1');
        } finally {
            delete window.IntersectionObserver;
        }
    });
});
