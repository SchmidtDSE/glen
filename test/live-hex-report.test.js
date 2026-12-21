// @vitest-environment jsdom
// Live hex layers that take the report's tokens (SchmidtDSE/glen#626): the
// subject's {{CELLS}}, the app's own tokens and the controls', built again
// whenever the SQL comes out different, with `when` naming the subject's kind.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LiveHexLayers } from '../app/live-hex.js';
import { ParamBus } from '../app/params.js';
import { Scope } from '../app/scope.js';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';

const stats = { by_res: { 8: { min: 0, max: 1 } } };
const resolve = async (args) => ({ valueColumn: 'rank', valueStats: stats, bounds: args.bounds, layerName: 'layer' });

function fakeMap() {
    const layers = new Map();
    return {
        layers,
        rowHidden: new Map(),
        addHexTileLayer: vi.fn((o) => { layers.set(o.layerId, { visible: true }); return { success: true, layer_id: o.layerId }; }),
        updateHexTileLayer: vi.fn((id) => ({ success: true, layer_id: id })),
        setLayerStatus() {},
        hideLayer(id) { layers.get(id).visible = false; },
        showLayer(id) { layers.get(id).visible = true; },
        setLayerRowHidden(id, h) { this.rowHidden.set(id, h); },
    };
}

const config = {
    // an app token that reads the subject's cells, as wildfire's {{PLAN_UNITS}}
    tokens: { UNITS: 'SELECT * FROM units WHERE h8 IN ({{CELLS}})' },
    subject: {
        kinds: [
            { id: 'forest', singular: 'Forest', plural: 'Forests', list: 'FORESTS', cells: 'FOREST {{ID}}' },
            { id: 'huc', singular: 'Watershed', plural: 'Watersheds', list: 'HUCS', cells: 'HUC {{ID}}' },
        ],
    },
    sections: [{ id: 'plan', queries: { a: 'PLAN {{UNITS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] }],
};

const rows = { FORESTS: [{ id: 'f1', name: 'Tahoe' }, { id: 'f2', name: 'Eldorado' }], HUCS: [{ id: 'h1', name: 'Upper Yuba' }] };

describe('live hex layers over the report (SchmidtDSE/glen#626)', () => {
    let report, bus, map, register, live;
    beforeEach(async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="pane"></div>';
        bus = new ParamBus([{ id: 'budget', token: 'BUDGET', options: [10, 20] }]);
        const spec = await loadReport(config, { base: 'https://app.test/', fetchText: async () => '' });
        report = new Report({ spec, params: bus, query: async (sql) => rows[sql] || [{ n: 1 }], pane: document.getElementById('pane') });
        await report.start();
        map = fakeMap();
        register = vi.fn(async (sql) => ({ status: 'done', tile_url_template: `https://x/${register.mock.calls.length}/{z}/{x}/{y}.pbf`, sql }));
        live = new LiveHexLayers({ map, register, resolve, scope: new Scope({ params: bus, report }), debounceMs: 50 });
    });
    afterEach(() => vi.useRealTimers());

    const plan = { layer_id: 'projects', sql: 'SELECT h8, rank FROM ({{UNITS}}) WHERE cost < {{BUDGET}}', agg: 'MIN', value_column: 'rank' };

    it('waits for a subject, then builds from its cells and rebuilds for a new subject or control', async () => {
        const res = await live.add(plan);
        expect(res).toMatchObject({ success: true, deferred: true });
        expect(res.note).toContain('{{CELLS}}');
        expect(register).not.toHaveBeenCalled();

        report.choose('f1', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(60);
        expect(register).toHaveBeenLastCalledWith('SELECT h8, rank FROM (SELECT * FROM units WHERE h8 IN (FOREST f1)) WHERE cost < 10', 'MIN');
        expect(map.addHexTileLayer).toHaveBeenCalledTimes(1);

        report.choose('f2', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(60);
        expect(register).toHaveBeenLastCalledWith(expect.stringContaining('FOREST f2'), 'MIN');
        expect(map.updateHexTileLayer).toHaveBeenCalledTimes(1);

        bus.set('budget', 20);
        await vi.advanceTimersByTimeAsync(60);
        expect(register).toHaveBeenLastCalledWith(expect.stringContaining('cost < 20'), 'MIN');
        expect(register).toHaveBeenCalledTimes(3);

        // a change its SQL does not read builds nothing
        report.choose('f2', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(60);
        expect(register).toHaveBeenCalledTimes(3);
    });

    it("hides with its `when` as a section does, by the subject's kind, and builds what it missed when it shows again", async () => {
        report.choose('f1', { kind: 'forest' });
        await live.add({ ...plan, when: { kind: 'forest' } });
        expect(register).toHaveBeenCalledTimes(1);

        report.choose('h1', { kind: 'huc' });
        await vi.advanceTimersByTimeAsync(60);
        expect(map.rowHidden.get('hex-projects')).toBe(true);
        expect(map.layers.get('hex-projects').visible).toBe(false);
        expect(register).toHaveBeenCalledTimes(1);

        report.choose('f2', { kind: 'forest' });
        await vi.advanceTimersByTimeAsync(60);
        expect(map.rowHidden.get('hex-projects')).toBe(false);
        expect(map.layers.get('hex-projects').visible).toBe(true);
        expect(register).toHaveBeenLastCalledWith(expect.stringContaining('FOREST f2'), 'MIN');
    });

    it('refuses a token nothing can bind in an app with no report', async () => {
        const solo = new LiveHexLayers({ map, register, resolve, scope: new Scope({ params: bus }), debounceMs: 50 });
        expect(await solo.add({ ...plan, layer_id: 'x' })).toMatchObject({ success: false, error: expect.stringContaining('{{UNITS}}') });
        expect(solo.has('x')).toBe(false);
    });
});
