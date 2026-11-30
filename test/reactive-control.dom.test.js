// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { ReactiveControl } from '../app/reactive-control.js';

describe('a range filter slider in the Settings section', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="sidebar-layers-pane"><div id="layer-controls-container"></div></div>';
    });

    const make = (config = {}) => {
        const actions = [];
        const ctrl = new ReactiveControl({
            layerId: 'fires', displayName: 'Fire year',
            config: { field: 'YEAR_', min: 1878, max: 2025, mode: 'range', ...config },
            apply: (a) => actions.push(a),
        });
        return { ctrl, actions, panel: document.querySelector('.reactive-controls') };
    };
    const drag = (input, v) => { input.value = String(v); input.dispatchEvent(new Event('input')); };
    const frame = () => new Promise(r => requestAnimationFrame(() => r()));

    it('draws two handles and no play button, and shows the span', () => {
        const { panel } = make({ default: '2015,2025', animate: true });
        const [lo, hi] = panel.querySelectorAll('.pr-track input[type="range"]');
        expect([lo.value, hi.value]).toEqual(['2015', '2025']);
        expect(lo.getAttribute('aria-label')).toBe('Fire year: from');
        expect(panel.querySelector('.rc-play')).toBeNull();
        expect(panel.querySelector('.rc-value').textContent).toBe('2015 – 2025');
    });

    it('filters to the span as a handle moves, and keeps the handles in order', async () => {
        const { panel, actions } = make();
        const [lo, hi] = panel.querySelectorAll('.pr-track input[type="range"]');
        drag(lo, 2000);
        expect(panel.querySelector('.rc-value').textContent).toBe('2000 – 2025');
        await frame();
        expect(actions.at(-1).expr).toEqual(['all', ['>=', ['get', 'YEAR_'], 2000], ['<=', ['get', 'YEAR_'], 2025]]);
        drag(hi, 1990);   // can't pass the low handle
        await frame();
        expect(hi.value).toBe('2000');
        expect(actions.at(-1).expr).toEqual(['all', ['>=', ['get', 'YEAR_'], 2000], ['<=', ['get', 'YEAR_'], 2000]]);
    });

    it('redraws the map once a frame, not once per input event', async () => {
        const { panel, actions } = make();
        const [lo] = panel.querySelectorAll('.pr-track input[type="range"]');
        const before = actions.length;
        for (const v of [1900, 1950, 2000, 2010]) drag(lo, v);
        await frame();
        expect(actions.length - before).toBe(1);
        expect(actions.at(-1).expr[1]).toEqual(['>=', ['get', 'YEAR_'], 2010]);
    });
});
