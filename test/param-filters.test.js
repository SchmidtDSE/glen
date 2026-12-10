/**
 * Map layers that follow the controls (param_filters, SchmidtDSE/glen#572).
 */
import { describe, it, expect, vi } from 'vitest';
import { paramFilterExpr, bindParamFilters } from '../app/param-filters.js';
import { ParamBus } from '../app/params.js';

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
        bindParamFilters(map, bus);
        expect(map.applyParamFilter).toHaveBeenCalledTimes(1);
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('cpad', null);
        bus.set('manager', 'federal');
        expect(map.applyParamFilter).toHaveBeenLastCalledWith('cpad', ['in', ['get', 'MNG_AG_LEV'], ['literal', ['Federal']]]);
    });
});
