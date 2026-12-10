// @vitest-environment jsdom
/**
 * Controls that take several picks (glen-charts' `multiple`), for menus such
 * as ca-30x30's managing agencies (SchmidtDSE/glen#572).
 */
import { describe, it, expect, vi } from 'vitest';
import {
    ParamBus, multiValue, paramDefault, paramTokens, matchesWhen, paramValueLabel, controlKind,
    toggleValue, toggleGroup, paramsToLink, paramsFromLink, resolveParams, normalizeParam,
} from '../app/params.js';
import { ControlPanel } from '../app/control-panel.js';

const manager = { id: 'manager', token: 'MANAGER', options: ['all', 'federal', 'state'], default: 'all' };
const agency = {
    id: 'agency', label: 'Federal manager', token: 'AGENCY', multiple: true, any: 'all', default: 'all',
    when: { manager: 'federal' },
    options: [
        { value: 'all', label: 'All federal' },
        { value: 'blm', label: 'BLM' },
        { value: 'usfs', label: 'Forest Service' },
        { value: 'nps', label: 'National Park Service', group: 'Interior' },
        { value: 'fws', label: "O'Brien Fish and Wildlife", group: 'Interior' },
    ],
};

describe('several picks', () => {
    it('keeps the picks in option order, drops any beside others, and refuses a value that is not an option', () => {
        expect(multiValue(agency, 'usfs,blm')).toEqual(['blm', 'usfs']);
        expect(multiValue(agency, ['all', 'nps'])).toEqual(['nps']);
        expect(multiValue(agency, 'blm,zzz')).toBeNull();
        expect(paramDefault(agency)).toEqual(['all']);
        expect(paramDefault({ ...agency, any: undefined, default: undefined })).toEqual(['all']);
    });

    it('binds a SQL list, quoting text and leaving numbers bare', () => {
        expect(paramTokens([agency], { agency: ['blm', 'fws'] })).toEqual({ AGENCY: "'blm', 'fws'" });
        const years = { id: 'y', token: 'Y', multiple: true, options: [2020, 2021] };
        expect(paramTokens([years], { y: [2020, 2021] })).toEqual({ Y: '2020, 2021' });
        const quoted = { id: 'q', token: 'Q', multiple: true, options: ["O'Brien", 'x'] };
        expect(paramTokens([quoted], { q: ["O'Brien"] })).toEqual({ Q: "'O''Brien'" });
    });

    it('toggles: any clears the others, another clears any, and the last falls back to any', () => {
        expect(toggleValue(agency, ['all'], 'blm')).toEqual(['blm']);
        expect(toggleValue(agency, ['blm'], 'usfs')).toEqual(['blm', 'usfs']);
        expect(toggleValue(agency, ['blm', 'usfs'], 'all')).toEqual(['all']);
        expect(toggleValue(agency, ['blm'], 'blm')).toEqual(['all']);
        const noAny = { ...agency, any: undefined, default: 'blm' };
        expect(toggleValue(noAny, ['blm'], 'blm')).toEqual(['blm']);
    });

    it('chooses a whole group, and clears it when all of it is chosen', () => {
        expect(toggleGroup(agency, ['blm'], 'Interior')).toEqual(['blm', 'nps', 'fws']);
        expect(toggleGroup(agency, ['nps', 'fws'], 'Interior')).toEqual(['all']);
    });

    it('labels the choice: one name, two names, a whole group, or the first and how many more', () => {
        expect(paramValueLabel(agency, ['all'])).toBe('All federal');
        expect(paramValueLabel(agency, ['blm', 'usfs'])).toBe('BLM, Forest Service');
        expect(paramValueLabel(agency, ['nps', 'fws'])).toBe('Interior (2)');
        expect(paramValueLabel(agency, ['blm', 'usfs', 'nps'])).toBe('BLM +2');
    });

    it('is drawn as pills up to eight options and a menu past them', () => {
        expect(controlKind(agency)).toBe('pills');
        const many = { ...agency, options: Array.from({ length: 9 }, (_, i) => `o${i}`), any: undefined, default: undefined };
        expect(controlKind(many)).toBe('menu');
        expect(controlKind({ ...many, control: 'pills' })).toBe('pills');
        expect(() => normalizeParam({ ...agency, control: 'slider' })).toThrow(/pills or menu/);
        expect(() => normalizeParam({ ...agency, options: ['a,b'] , any: undefined, default: undefined })).toThrow(/comma/);
        expect(() => normalizeParam({ ...agency, any: 'none' })).toThrow(/not one of its options/);
    });

    it('matches a when naming a multiple param only when every pick is named', () => {
        const params = [agency];
        expect(matchesWhen({ agency: ['blm', 'usfs'] }, params, { agency: ['blm'] })).toBe(true);
        expect(matchesWhen({ agency: ['blm', 'usfs'] }, params, { agency: ['blm', 'nps'] })).toBe(false);
    });

    it('keeps the picks in the link, comma-separated, and reads them back', () => {
        const params = [manager, agency];
        expect(paramsToLink(params, { manager: 'federal', agency: ['blm', 'usfs'] })).toEqual({ manager: 'federal', agency: 'blm,usfs' });
        expect(paramsToLink(params, { manager: 'all', agency: ['all'] })).toEqual({ manager: null, agency: null });
        const given = paramsFromLink(params, new URLSearchParams('manager=federal&agency=usfs,blm'));
        expect(resolveParams(params, given)).toEqual({ manager: 'federal', agency: ['blm', 'usfs'] });
        // a drill-down whose when does not match stays at its default
        expect(resolveParams(params, { manager: 'state', agency: 'blm' }).agency).toEqual(['all']);
    });

    it('lets the agent set several picks as text, and says how when it fails', () => {
        const bus = new ParamBus([manager, agency]);
        bus.set('manager', 'federal');
        const seen = vi.fn();
        bus.subscribe(seen);
        expect(bus.set('agency', 'blm,usfs')).toEqual({ success: true, value: ['blm', 'usfs'] });
        expect(seen.mock.calls[0][0].has('AGENCY')).toBe(true);
        expect(bus.set('agency', 'zzz').error).toMatch(/one or more of its options/);
    });
});

describe('several picks in the panel', () => {
    it('draws pills under group headings, toggled by click', () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const bus = new ParamBus([manager, agency]);
        bus.set('manager', 'federal');
        new ControlPanel(bus, { mount: document.getElementById('pane') });
        const row = document.querySelector('[data-param-id=agency]');
        expect(row.hidden).toBe(false);
        expect(row.querySelector('.param-group-btn').textContent).toBe('Interior');
        const pill = (t) => [...row.querySelectorAll('.seg button')].find(b => b.textContent === t);
        expect(pill('All federal').getAttribute('aria-pressed')).toBe('true');
        pill('BLM').click();
        pill('Forest Service').click();
        expect(bus.values.agency).toEqual(['blm', 'usfs']);
        expect(pill('All federal').getAttribute('aria-pressed')).toBe('false');
        row.querySelector('.param-group-btn').click();
        expect(bus.values.agency).toEqual(['blm', 'usfs', 'nps', 'fws']);
    });

    it('draws a menu past eight options, with a filter box past twelve and group counts', () => {
        document.body.innerHTML = '<div id="pane"></div>';
        const opts = [{ value: 'all', label: 'All local' }, ...Array.from({ length: 13 }, (_, i) => ({ value: `c${i}`, label: `City ${i}`, group: i < 5 ? 'Cities' : 'Districts' }))];
        const bus = new ParamBus([{ id: 'local', token: 'LOCAL', multiple: true, any: 'all', options: opts }]);
        new ControlPanel(bus, { mount: document.getElementById('pane') });
        const row = document.querySelector('[data-param-id=local]');
        const summary = row.querySelector('.param-menu-btn');
        expect(summary.textContent).toBe('All local');
        const boxes = [...row.querySelectorAll('.param-menu-item input')];
        boxes[2].checked = true;
        boxes[2].dispatchEvent(new Event('change'));
        expect(bus.values.local).toEqual(['c1']);
        expect(summary.textContent).toBe('City 1');
        expect([...row.querySelectorAll('.param-group-btn')].map(b => b.textContent)).toEqual(['Cities (1 of 5)', 'Districts']);
        const filter = row.querySelector('.param-menu-filter');
        filter.value = 'city 12';
        filter.dispatchEvent(new Event('input'));
        expect([...row.querySelectorAll('.param-menu-item:not([hidden])')].map(l => l.textContent)).toEqual(['City 12']);
        expect(row.querySelector('.param-group-btn').hidden).toBe(true);
    });
});
