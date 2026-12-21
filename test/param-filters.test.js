/**
 * Map layers that follow the controls (param_filters, SchmidtDSE/glen#572).
 */
import { describe, it, expect, vi } from 'vitest';
import { paramFilterExpr, bindParamFilters } from '../app/param-filters.js';
import { ParamBus } from '../app/params.js';
import { Scope } from '../app/scope.js';

const manager = {
    id: 'manager', token: 'MANAGER', default: 'all',
    options: [
        { value: 'all', label: 'All' },
        { value: 'federal', label: 'Federal', levels: ['Federal'] },
        { value: 'nonfed', label: 'State and local', levels: ['State', 'County', 'City'] },
    ],
};
const agency = {
    id: 'agency', token: 'AGENCY', multiple: true, any: 'all', default: 'all', when: { manager: 'federal' },
    options: ['all', 'BLM', 'USFS'],
};
const entries = [
    { param: 'manager', property: 'MNG_AG_LEV', values: 'levels' },
    { param: 'agency', property: 'MNG_AGENCY' },
];

describe('param_filters', () => {
    it('shows every feature at the controls\' defaults', () => {
        expect(paramFilterExpr(entries, [manager, agency], { manager: 'all', agency: ['all'] })).toBeNull();
    });

    it('keeps features whose property is among the chosen options\' values', () => {
        expect(paramFilterExpr(entries, [manager, agency], { manager: 'nonfed', agency: ['all'] }))
            .toEqual(['in', ['get', 'MNG_AG_LEV'], ['literal', ['State', 'County', 'City']]]);
    });

    it('combines the entries that apply, and skips a drill-down whose when does not', () => {
        expect(paramFilterExpr(entries, [manager, agency], { manager: 'federal', agency: ['BLM', 'USFS'] })).toEqual(['all',
            ['in', ['get', 'MNG_AG_LEV'], ['literal', ['Federal']]],
            ['in', ['get', 'MNG_AGENCY'], ['literal', ['BLM', 'USFS']]],
        ]);
        expect(paramFilterExpr(entries, [manager, agency], { manager: 'nonfed', agency: ['BLM'] }))
            .toEqual(['in', ['get', 'MNG_AG_LEV'], ['literal', ['State', 'County', 'City']]]);
    });

    it('ignores an entry for a control that does not exist', () => {
        expect(paramFilterExpr([{ param: 'nope', property: 'X' }], [manager], { manager: 'federal' })).toBeNull();
    });

    it('filters every layer that has them, now and on each change', () => {
        const bus = new ParamBus([manager, agency]);
        const map = {
            layers: new Map([['cpad', { paramFilters: entries }], ['other', {}]]),
            applyParamFilter: vi.fn(),
        };
        bindParamFilters(map, new Scope({ params: bus }));
        expect(map.applyParamFilter).toHaveBeenCalledTimes(1);
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('cpad', null);
        bus.set('manager', 'federal');
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('cpad', ['in', ['get', 'MNG_AG_LEV'], ['literal', ['Federal']]]);
    });
});

describe('a layer\'s default_filter with the controls\' tokens (SchmidtDSE/glen#604)', () => {
    const width = { id: 'width', token: 'WIDTH', default: '10', options: ['5', '10', '50'] };

    it('is filled in with the controls\' values, joins the param filters, and follows the controls', () => {
        const map = {
            layers: new Map([
                ['band', { tokenFilter: ['<=', ['get', 'dist_max_km'], '{{WIDTH}}'] }],
                ['cpad', { paramFilters: entries, tokenFilter: ['>=', ['get', 'acres'], '{{WIDTH}}'] }],
                ['plain', {}],
            ]),
            applyParamFilter: vi.fn(),
        };
        const bus = new ParamBus([width, manager, agency]);
        bindParamFilters(map, new Scope({ params: bus }));
        const last = id => map.applyParamFilter.mock.calls.filter(c => c[0] === id).at(-1)[1];
        expect(last('band')).toEqual(['<=', ['get', 'dist_max_km'], 10]);
        expect(last('cpad')).toEqual(['>=', ['get', 'acres'], 10]);
        expect(map.applyParamFilter.mock.calls.some(c => c[0] === 'plain')).toBe(false);
        bus.set('width', '50');
        expect(last('band')).toEqual(['<=', ['get', 'dist_max_km'], 50]);
        bus.set('manager', 'federal');
        expect(last('cpad')).toEqual(['all', ['in', ['get', 'MNG_AG_LEV'], ['literal', ['Federal']]], ['>=', ['get', 'acres'], 50]]);
    });
});
