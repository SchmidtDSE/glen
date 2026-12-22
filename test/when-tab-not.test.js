// @vitest-environment jsdom
// `when: { tab }` and `when: { not }` (SchmidtDSE/glen#648): a section, card
// or control kept to a subject tab, and kinds left out of it, so a new kind
// in a tab needs no other edit.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { matchesWhen, unmetWhen, ParamBus } from '../app/params.js';
import { createChooseSubjectTool } from '../core/report.js';

const fetchText = async (url) => { throw new Error(`no file ${url}`); };
const load = (cfg) => loadReport(cfg, { base: 'https://app.test/', fetchText });

describe('matching a tab and a not', () => {
    const params = [{ id: 'counted', options: [{ value: 'pa' }, { value: 'oecm' }], value: 'pa' }];
    it('matches the tab the caller gives, and leaves it aside when the caller does not know it', () => {
        expect(matchesWhen({ tab: 'region' }, params, {}, { kind: 'country', tab: 'region' })).toBe(true);
        expect(matchesWhen({ tab: 'region' }, params, {}, { kind: 'species', tab: 'species' })).toBe(false);
        expect(matchesWhen({ tab: ['species', 'region'] }, params, {}, { tab: 'species' })).toBe(true);
        expect(matchesWhen({ tab: 'region' }, params, {})).toBe(true);
    });
    it('applies unless its not matches, and a not of what the caller cannot know excludes nothing', () => {
        const when = { tab: 'region', not: { kind: 'region' } };
        expect(matchesWhen(when, params, {}, { kind: 'country', tab: 'region' })).toBe(true);
        expect(matchesWhen(when, params, {}, { kind: 'region', tab: 'region' })).toBe(false);
        expect(matchesWhen(when, params, {})).toBe(true);
        expect(matchesWhen({ not: { kind: ['pa', 'region'] } }, params, {}, { kind: 'pa' })).toBe(false);
        // a control's value in a not, alone or beside the subject
        expect(matchesWhen({ not: { counted: 'oecm' } }, params, { counted: 'oecm' })).toBe(false);
        expect(matchesWhen({ not: { counted: 'oecm' } }, params, {})).toBe(true);
        expect(matchesWhen({ not: { kind: 'pa', counted: 'oecm' } }, params, { counted: 'oecm' }, { kind: 'country' })).toBe(true);
        expect(matchesWhen({ not: { kind: 'pa', counted: 'oecm' } }, params, { counted: 'oecm' }, { kind: 'pa' })).toBe(false);
        // the caller does not know the kind: only the control decides
        expect(matchesWhen({ not: { kind: 'pa', counted: 'oecm' } }, params, { counted: 'oecm' })).toBe(false);
    });
    it('says which clause of a when fails, what it wants and what it found (SchmidtDSE/glen#683)', () => {
        const when = { kind: ['forest', 'huc12', 'plan_area'] };
        expect(unmetWhen(when, params, {}, { kind: 'forest' })).toBeNull();
        expect(unmetWhen(when, params, {}, { kind: 'nf' })).toBe("the subject's kind is forest, huc12 or plan_area; it is nf");
        expect(unmetWhen(when, params, {}, { kind: null })).toBe("the subject's kind is forest, huc12 or plan_area; it is none, no subject is chosen");
        expect(unmetWhen({ tab: 'region' }, params, {}, { tab: 'species' })).toBe("the subject's tab is region; it is species");
        expect(unmetWhen({ tab: 'region', not: { kind: 'region' } }, params, {}, { kind: 'region', tab: 'region' })).toBe("the subject's kind is not region");
        expect(unmetWhen({ counted: 'oecm' }, params, {})).toBe('"counted" is oecm; it is "pa"');
    });
});

const kinds = [
    { id: 'species', singular: 'Species', plural: 'Species', search: "SEARCH '%{{QUERY}}%'", lookup: "LOOKUP '{{ID}}'", cells: 'RANGE {{ID}}' },
    { id: 'country', singular: 'Country', plural: 'Countries', list: 'COUNTRIES', cells: 'COUNTRY {{ID}}' },
    { id: 'pa', singular: 'Protected area', plural: 'Protected areas', list: 'PAS', cells: 'PA {{ID}}' },
];
const tabs = [{ id: 'species', label: 'Species', kinds: ['species'] }, { id: 'region', label: 'Region', kinds: ['country', 'pa'], region: true }];
const config = {
    report: { section_menu: true },
    subject: { region: { id: 'world', label: 'World', cells: 'WORLD' }, tabs, kinds },
    sections: [
        { id: 'people', label: 'People', when: { tab: 'region' }, queries: { q: 'PEOPLE {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n' }] },
        { id: 'eco', label: 'Ecosystems', when: { tab: 'region', not: { kind: 'region' } }, queries: { q: 'ECO {{CELLS}}' },
          cards: [{ type: 'number', query: 'q', field: 'n' }, { type: 'number', query: 'q', field: 'n', label: 'Countries only', when: { not: { kind: 'pa' } } }] },
        { id: 'protection', label: 'Protection', when: { tab: 'region', not: { kind: 'pa' } }, queries: { q: 'PROT {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n' }] },
        { id: 'range', label: 'Range', when: { tab: 'species' }, queries: { q: 'RANGE OF {{CELLS}}' }, cards: [{ type: 'number', query: 'q', field: 'n' }] },
    ],
};

describe('a tab and a not in the config', () => {
    it('refuses a tab the subject does not have, a tab with no tabs, and a not that is not an object', async () => {
        await expect(load(config)).resolves.toBeTruthy();
        const section = (when, extra = {}) => load({ ...config, ...extra, sections: [{ id: 's', when, queries: { q: 'Q' }, cards: [{ type: 'number', query: 'q', field: 'n' }] }] });
        await expect(section({ tab: 'lakes' })).rejects.toThrow(`Section "s" names the tab "lakes"`);
        await expect(section({ tab: 'region' }, { subject: { ...config.subject, tabs: undefined } })).rejects.toThrow('has no tabs');
        await expect(section({ not: 'region' })).rejects.toThrow('"not"');
        await expect(section({ not: { tab: 'lakes' } })).rejects.toThrow('"lakes"');
        const card = (when) => load({ ...config, sections: [{ id: 's', queries: { q: 'Q' }, cards: [{ type: 'bar', query: 'q', series: [{ field: 'n', when }] }] }] });
        await expect(card({ tab: 'lakes' })).rejects.toThrow('Series 1 of card 1 in section "s"');
    });
});

describe('sections, cards and controls kept to a tab', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; });

    async function make(cfg = config) {
        const spec = await load(cfg);
        const query = vi.fn(async (sql) => {
            if (sql === 'COUNTRIES') return [{ id: 'KE', name: 'Kenya' }];
            if (sql === 'PAS') return [{ id: '555', name: 'Tsavo East' }];
            if (sql.startsWith('LOOKUP')) return [{ id: '12520', name: 'Lynx pardinus' }];
            return [{ n: 1 }];
        });
        const params = new ParamBus([
            { id: 'scope', label: 'Species counted', options: [{ value: 'all' }, { value: 'threatened' }], when: { tab: 'region', not: { kind: 'region' } } },
        ]);
        const report = new Report({ spec, query, params, pane: document.getElementById('pane') });
        await report.start();
        return { report, query, params };
    }
    const applying = (report) => report.spec.sections.filter(s => report.applies(s, { menu: false })).map(s => s.id);
    const chips = () => [...document.querySelectorAll('.report-menu-chips button')].filter(b => !b.hidden).map(b => b.dataset.section);

    it('shows the region tab\'s sections by tab, leaving out the kinds a not names', async () => {
        const { report, params } = await make();
        await vi.waitFor(() => expect(report.current?.id).toBe('world'));
        expect(applying(report)).toEqual(['people', 'protection']);
        expect(chips()).toEqual(['people', 'protection']);
        expect(params.active(params.get('scope'))).toBe(false);

        report.choose('KE', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('KE'));
        expect(applying(report)).toEqual(['people', 'eco', 'protection']);
        expect(chips()).toEqual(['people', 'eco', 'protection']);
        expect(report.cardsOf(report.spec.sections[1])).toHaveLength(2);
        expect(params.active(params.get('scope'))).toBe(true);

        report.choose('555', { kind: 'pa' });
        await vi.waitFor(() => expect(report.current?.id).toBe('555'));
        expect(applying(report)).toEqual(['people', 'eco']);
        expect(report.cardsOf(report.spec.sections[1])).toHaveLength(1);

        report.choose('12520', { kind: 'species' });
        await vi.waitFor(() => expect(report.current?.id).toBe('12520'));
        expect(applying(report)).toEqual(['range']);
        expect(params.active(params.get('scope'))).toBe(false);
        expect(params.set('scope', 'all')).toMatchObject({ success: false, error: `Control "scope" applies only while the subject's tab is region; it is species.` });
    });

    it('names each kind\'s tab in choose_subject, so kinds of one plural are told apart (SchmidtDSE/glen#683)', async () => {
        const { report } = await make();
        expect(createChooseSubjectTool(report).description).toContain('The kinds are region (World, Region tab), species (Species, Species tab), country (Countries, Region tab), pa (Protected areas, Region tab);');
    });

    it('takes a new kind in the tab with no other edit', async () => {
        const basin = { id: 'basin', singular: 'Basin', plural: 'Basins', list: 'BASINS', cells: 'BASIN {{ID}}' };
        const cfg = {
            ...config,
            subject: { ...config.subject, kinds: [...kinds, basin], tabs: [tabs[0], { ...tabs[1], kinds: [...tabs[1].kinds, 'basin'] }] },
        };
        const { report, query } = await make(cfg);
        query.mockImplementation(async (sql) => (sql === 'BASINS' ? [{ id: '106', name: 'Congo' }] : [{ n: 1 }]));
        report.choose('106', { kind: 'basin' });
        await vi.waitFor(() => expect(report.current?.id).toBe('106'));
        expect(applying(report)).toEqual(['people', 'eco', 'protection']);
    });
});
