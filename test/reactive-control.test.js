import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildControlAction, comparison, rangePair, ReactiveControl } from '../app/reactive-control.js';

describe('buildControlAction', () => {
    it('cumulative filter binds field <= value', () => {
        const action = buildControlAction({ bind: 'filter', mode: 'cumulative', field: 'YEAR_' }, 1990);
        expect(action).toEqual({ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 1990] });
    });

    it('step filter binds field == value', () => {
        const action = buildControlAction({ bind: 'filter', mode: 'step', field: 'YEAR_' }, 1990);
        expect(action).toEqual({ kind: 'filter', expr: ['==', ['get', 'YEAR_'], 1990] });
    });

    it('>= filter binds field >= value, for a threshold (#362)', () => {
        const action = buildControlAction({ bind: 'filter', mode: '>=', field: 'bio5' }, 40);
        expect(action).toEqual({ kind: 'filter', expr: ['>=', ['get', 'bio5'], 40] });
    });

    it('takes the comparison operators as modes', () => {
        expect(buildControlAction({ mode: '<=', field: 'y' }, 1).expr[0]).toBe('<=');
        expect(buildControlAction({ mode: '==', field: 'y' }, 1).expr[0]).toBe('==');
    });

    it('defaults to cumulative when mode is omitted', () => {
        const action = buildControlAction({ bind: 'filter', field: 'depth' }, 50);
        expect(action).toEqual({ kind: 'filter', expr: ['<=', ['get', 'depth'], 50] });
    });

    it('returns null when the filter bind has no field', () => {
        expect(buildControlAction({ bind: 'filter' }, 5)).toBeNull();
    });

    it('returns null for unimplemented bind kinds (style/query reserved)', () => {
        expect(buildControlAction({ bind: 'style', field: 'x' }, 5)).toBeNull();
        expect(buildControlAction({ bind: 'query', field: 'x' }, 5)).toBeNull();
    });
});

describe('comparison', () => {
    it('maps the older names to operators', () => {
        expect(comparison('cumulative')).toBe('<=');
        expect(comparison('step')).toBe('==');
    });

    it('falls back to <= for a missing or unknown mode', () => {
        expect(comparison(undefined)).toBe('<=');
        expect(comparison('>')).toBe('<=');
    });
});

describe('ReactiveControl (no-DOM core)', () => {
    // doc:null skips panel construction so the value→action pipeline can be
    // tested without faking the DOM. The browser-bound _build / autoplay paths
    // are verified manually in a deployed app (per the module-coverage policy).
    const makeControl = (config) => {
        const actions = [];
        const ctrl = new ReactiveControl({
            layerId: 'fires',
            displayName: 'Fires',
            config,
            apply: (a) => actions.push(a),
            doc: null,
        });
        return { ctrl, actions };
    };

    it('applies an initial action on construction at the default value', () => {
        const { actions } = makeControl({ field: 'YEAR_', min: 1835, max: 2024, mode: 'cumulative' });
        // cumulative default = max → reveals everything up front
        expect(actions).toEqual([{ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 2024] }]);
    });

    it('step mode defaults the initial value to min', () => {
        const { actions } = makeControl({ field: 'YEAR_', min: 1835, max: 2024, mode: 'step' });
        expect(actions[0]).toEqual({ kind: 'filter', expr: ['==', ['get', 'YEAR_'], 1835] });
    });

    it('>= mode defaults the initial value to min, so every feature shows', () => {
        const { actions } = makeControl({ field: 'bio5', min: 30, max: 50, mode: '>=' });
        expect(actions[0]).toEqual({ kind: 'filter', expr: ['>=', ['get', 'bio5'], 30] });
    });

    it('== mode stays on the step grid like step mode', () => {
        const { ctrl, actions } = makeControl({ field: 'y', min: 0, max: 10, step: 1, mode: '==' });
        ctrl.setValue(3.4);
        expect(actions.at(-1).expr).toEqual(['==', ['get', 'y'], 3]);
    });

    it('>= mode keeps a fractional value', () => {
        const { ctrl, actions } = makeControl({ field: 'y', min: 0, max: 10, step: 1, mode: '>=' });
        ctrl.setValue(3.4);
        expect(actions.at(-1).expr).toEqual(['>=', ['get', 'y'], 3.4]);
    });

    it('honours an explicit default value', () => {
        const { actions } = makeControl({ field: 'YEAR_', min: 1835, max: 2024, default: 1990 });
        expect(actions[0]).toEqual({ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 1990] });
    });

    it('setValue recomputes and re-applies the action', () => {
        const { ctrl, actions } = makeControl({ field: 'YEAR_', min: 1835, max: 2024 });
        ctrl.setValue(2000);
        expect(actions.at(-1)).toEqual({ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 2000] });
    });

    it('setValue clamps to [min, max]', () => {
        const { ctrl, actions } = makeControl({ field: 'YEAR_', min: 1835, max: 2024 });
        ctrl.setValue(5000);
        expect(actions.at(-1)).toEqual({ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 2024] });
        ctrl.setValue(0);
        expect(actions.at(-1)).toEqual({ kind: 'filter', expr: ['<=', ['get', 'YEAR_'], 1835] });
    });

    it('throws when min/max are missing', () => {
        expect(() => makeControl({ field: 'YEAR_' })).toThrow(/min and max/);
    });

    it('destroy is safe with no DOM panel', () => {
        const { ctrl } = makeControl({ field: 'YEAR_', min: 1835, max: 2024 });
        expect(() => ctrl.destroy()).not.toThrow();
        expect(ctrl.destroyed).toBe(true);
    });
});

describe('step-slider autoplay stays on the step grid (#360)', () => {
    let raf;
    beforeEach(() => {
        raf = [];
        globalThis.requestAnimationFrame = (cb) => { raf.push(cb); return raf.length; };
        globalThis.cancelAnimationFrame = () => {};
    });
    afterEach(() => {
        delete globalThis.requestAnimationFrame;
        delete globalThis.cancelAnimationFrame;
    });

    const make = (config) => {
        const actions = [];
        const ctrl = new ReactiveControl({ layerId: 'h', config: { animate: true, ...config }, apply: (a) => actions.push(a), doc: null });
        return { ctrl, actions };
    };
    // Run frames `ms` apart and return every value the binding received.
    const run = (ctrl, actions, frames, ms) => {
        const from = actions.length;
        ctrl.play();
        for (let i = 0, t = 0; i < frames && raf.length; i++, t += ms) raf.shift()(t);
        return actions.slice(from).map(a => a.expr[2]);
    };

    it('setValue snaps a step slider to the nearest step', () => {
        const { ctrl, actions } = make({ field: 'SEASON', min: 1851, max: 2026, step: 1, mode: 'step' });
        ctrl.setValue(2024.37);
        expect(actions.at(-1).expr).toEqual(['==', ['get', 'SEASON'], 2024]);
    });

    it('autoplay binds only whole steps and advances through them', () => {
        const { ctrl, actions } = make({ field: 'SEASON', min: 1851, max: 2026, step: 1, mode: 'step', duration_seconds: 1 });
        // 1 s over a 175-year range, frames 1 ms apart: ~0.175 years per frame.
        const values = run(ctrl, actions, 60, 1);
        expect(values.length).toBeGreaterThan(3);
        expect(values.every(Number.isInteger)).toBe(true);
        expect(Math.max(...values)).toBeGreaterThan(1851);
        // Each value is bound once, not re-applied every frame.
        expect(new Set(values).size).toBe(values.length);
    });

    it('fractional steps snap cleanly', () => {
        const { ctrl, actions } = make({ field: 'x', min: 0, max: 1, step: 0.1, mode: 'step' });
        ctrl.setValue(0.3000001);
        expect(actions.at(-1).expr[2]).toBe(0.3);
    });

    it('cumulative autoplay still advances smoothly', () => {
        const { ctrl, actions } = make({ field: 'SEASON', min: 1851, max: 2026, mode: 'cumulative', default: 1851, duration_seconds: 1 });
        const values = run(ctrl, actions, 20, 1);
        expect(values.some(v => !Number.isInteger(v))).toBe(true);
    });
});

describe('range filter (two handles)', () => {
    const make = (config) => {
        const actions = [];
        const ctrl = new ReactiveControl({ layerId: 'fires', config: { field: 'YEAR_', min: 1878, max: 2025, mode: 'range', ...config }, apply: (a) => actions.push(a), doc: null });
        return { ctrl, actions };
    };
    const between = (lo, hi) => ['all', ['>=', ['get', 'YEAR_'], lo], ['<=', ['get', 'YEAR_'], hi]];

    it('binds the field between the two ends', () => {
        expect(buildControlAction({ mode: 'range', field: 'YEAR_' }, [2000, 2025]).expr).toEqual(between(2000, 2025));
        expect(comparison('range')).toBe('range');
        expect(comparison('between')).toBe('range');
    });

    it('starts showing everything, or at its default', () => {
        expect(make().actions[0].expr).toEqual(between(1878, 2025));
        expect(make({ default: '2015,2025' }).actions[0].expr).toEqual(between(2015, 2025));
        expect(make({ default: [2025, 2015] }).actions[0].expr).toEqual(between(2015, 2025));
    });

    it('holds a set value to the slider, in order', () => {
        const { ctrl, actions } = make();
        ctrl.setValue([1700, 2010]);
        expect(actions.at(-1).expr).toEqual(between(1878, 2010));
        ctrl.setValue('2020,2000');
        expect(actions.at(-1).expr).toEqual(between(2000, 2020));
        ctrl.setValue('nonsense');
        expect(actions.at(-1).expr).toEqual(between(1878, 2025));
    });

    it('never plays', () => {
        const { ctrl } = make({ animate: true });
        ctrl.play();
        expect(ctrl.playing).toBe(false);
    });

    it('reads a pair from an array or "low,high"', () => {
        expect(rangePair('2000, 2010')).toEqual([2000, 2010]);
        expect(rangePair([5, 1])).toEqual([1, 5]);
        expect(rangePair('2000')).toBeNull();
        expect(rangePair(['a', 1])).toBeNull();
    });
});
