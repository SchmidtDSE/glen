// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { buildQueryStyle, createStyleByQueryTool, rampColor, styleSql, CATEGORY_COLORS, NO_VALUE_COLOR, STYLE_ROW_LIMIT } from '../app/query-style-tool.js';
import { PALETTES } from '../app/hex-layer-helpers.js';

/** style_by_query (SchmidtDSE/glen#159). */

const opts = { idProperty: 'GEOID', label: 'Mean carbon' };
const rows = [{ k: '06001', v: 0 }, { k: '06003', v: 50 }, { k: '06005', v: 100 }];

/** The colour a `match` expression gives an id. */
function colorOf(expr, id) {
    for (let i = 2; i + 1 < expr.length; i += 2) if (expr[i].includes(id)) return expr[i + 1];
    return expr.at(-1);
}

function manager(overrides = {}, features = []) {
    const painted = {};
    const handlers = {};
    const state = {
        layerId: 'counties', mapLayerId: 'layer-counties', sourceId: 'src', sourceLayer: 'c', displayName: 'Counties',
        visible: true, type: 'vector', defaultPaint: { 'fill-color': '#2E7D32', 'fill-opacity': 0.5 },
        columns: [{ name: 'GEOID', type: 'String' }], columnsFromTiles: true, filter: null, defaultFilter: null, ...overrides,
    };
    const mm = Object.create(MapManager.prototype);
    mm.layers = new Map([[state.layerId, state]]);
    mm._legendItems = new Map();
    mm._legendGroups = new Map();
    mm._hexLegendRefs = new Map();
    mm._legendContent = document.createElement('div');
    mm._legendEl = document.createElement('div');
    mm._legendEl.appendChild(mm._legendContent);
    mm._tooltip = document.createElement('div');
    mm.map = {
        on: (type, a, b) => { if (b) handlers[type] = b; }, off: () => {},
        setPaintProperty: (id, prop, value) => { painted[prop] = value; },
        getLayer: () => ({ type: overrides.mapType || 'fill' }),
        getCanvas: () => ({ style: {} }),
        querySourceFeatures: (src, { filter } = {}) => (filter
            ? features.filter(f => filter[2].includes(String(f.properties.GEOID))) : features),
    };
    return { mm, state, painted, handlers };
}

const run = async (mm, result, args = {}) => {
    const query = vi.fn(async () => result);
    const tool = createStyleByQueryTool(mm, query, 'NUDGE');
    const out = JSON.parse(await tool.execute({ layer_id: 'counties', sql: 'SELECT GEOID, c FROM t;', id_property: 'GEOID', value_column: 'c', ...args }));
    return { out, query };
};

afterEach(() => { document.body.innerHTML = ''; });

describe('styleSql', () => {
    it('takes ids as text, leaves out nulls, infinities and NaN, and closes over a trailing comment', () => {
        const sql = styleSql('SELECT id, c FROM t -- all of it\n;', 'id', 'my "c"');
        expect(sql).toContain('CAST("id" AS VARCHAR) AS k, "my ""c""" AS v');
        expect(sql).toContain('-- all of it\n) _style_subquery');
        expect(sql).toContain("NOT IN ('inf', '-inf', 'nan')");
        expect(sql).toContain(`LIMIT ${STYLE_ROW_LIMIT + 1}`);
    });
});

describe('buildQueryStyle', () => {
    it('draws numbers on a ramp, end to end, with grey for the rest', () => {
        const s = buildQueryStyle(rows, opts);
        expect(s).toMatchObject({ kind: 'continuous', range: [0, 100], scale: 'linear' });
        expect(s.color.slice(0, 2)).toEqual(['match', ['to-string', ['get', 'GEOID']]]);
        expect(colorOf(s.color, '06001')).toBe(PALETTES.viridis[0]);
        expect(colorOf(s.color, '06005')).toBe(PALETTES.viridis.at(-1));
        expect(colorOf(s.color, '99999')).toBe(NO_VALUE_COLOR);
    });

    it('takes the end colours beyond a range, and a log scale only where one is defined', () => {
        const s = buildQueryStyle(rows, { ...opts, range: [10, 50] });
        expect(s.range).toEqual([10, 50]);
        expect(colorOf(s.color, '06005')).toBe(colorOf(s.color, '06003'));
        expect(buildQueryStyle(rows, { ...opts, scale: 'log' }).scale).toBe('log');
        expect(buildQueryStyle([{ k: 'a', v: -5 }, { k: 'b', v: 5 }], { ...opts, scale: 'log' }).scale).toBe('linear');
    });

    it('draws text as categories, the commonest first, and refuses more than it can tell apart', () => {
        const s = buildQueryStyle([{ k: '1', v: 'Forest' }, { k: '2', v: 'Crop' }, { k: '3', v: 'Crop' }], opts);
        expect(s.classes).toEqual([
            { value: 'Crop', features: 2, color: CATEGORY_COLORS[0] }, { value: 'Forest', features: 1, color: CATEGORY_COLORS[1] },
        ]);
        expect(colorOf(s.color, '3')).toBe(CATEGORY_COLORS[0]);
        expect(buildQueryStyle(Array.from({ length: 10 }, (_, i) => ({ k: `${i}`, v: `v${i}` })), opts).error).toMatch(/10 different values/);
    });

    it('gives one number everywhere one swatch', () => {
        expect(buildQueryStyle([{ k: '1', v: 7 }, { k: '2', v: 7 }], opts)).toMatchObject({ kind: 'categorical', classes: [{ value: '7' }] });
    });

    it('reads a DOUBLE id as the tiles write it, and refuses two rows for one feature', () => {
        expect(buildQueryStyle([{ k: '6001.0', v: 1 }, { k: '6003.0', v: 2 }], opts).values.get('6001')).toBe(1);
        expect(buildQueryStyle([{ k: '1', v: 1 }, { k: '1', v: 2 }], opts).error).toMatch(/GROUP BY GEOID/);
    });

    it('refuses a bad palette or range', () => {
        expect(buildQueryStyle(rows, { ...opts, palette: 'rainbow' }).error).toMatch(/viridis/);
        expect(buildQueryStyle(rows, { ...opts, range: [5, 5] }).error).toMatch(/min below max/);
    });

    it('blends ramp stops', () => {
        expect(rampColor(['#000000', '#ffffff'], 0.5)).toBe('#808080');
        expect(rampColor(['#000000', '#ffffff'], 2)).toBe('#ffffff');
    });
});

describe('style_by_query', () => {
    const features = ['06001', '06003', '07000'].map(GEOID => ({ properties: { GEOID } }));

    it('colours the layer, with a legend that names the value and its range', async () => {
        const { mm, painted } = manager({}, features);
        const { out, query } = await run(mm, rows, { label: 'Mean carbon (t/ha)' });
        expect(query.mock.calls[0][0]).toContain('SELECT GEOID, c FROM t\n)');
        expect(out).toMatchObject({
            success: true, featuresWithValue: 3, range: [0, 100], values: { min: 0, median: 50, max: 100 },
            featuresInView: 3, featuresInViewWithValue: 2,
        });
        expect(out.warning).toBeUndefined();
        expect(painted['fill-color'][0]).toBe('match');
        expect(painted['fill-opacity']).toBeUndefined();
        await Promise.resolve();
        expect(mm._legendContent.querySelector('h4').textContent).toBe('Counties: Mean carbon (t/ha)');
        expect([...mm._legendContent.querySelectorAll('.legend-labels span')].map(s => s.textContent)).toEqual(['0', '100']);
        expect(mm._legendContent.textContent).toContain('grey: no value');
        expect(mm.describeLegend('counties').legend).toMatchObject({ type: 'continuous', units: 'Mean carbon (t/ha)', range: [0, 100] });
    });

    it('gives categories swatches that set_legend can rename', async () => {
        const { mm } = manager({}, features);
        const { out } = await run(mm, [{ k: '06001', v: 'a' }, { k: '06003', v: 'b' }]);
        expect(out.categories.map(c => c.value)).toEqual(['a', 'b']);
        mm.setLegend('counties', { labels: { a: 'Forest' }, units: 'Main cover' });
        const legend = mm.describeLegend('counties').legend;
        expect(legend).toMatchObject({ type: 'categorical', units: 'Main cover' });
        expect(legend.classes.map(c => c.label)).toEqual(['Forest', 'b']);
    });

    it('shows the value on hover, and stops once another style replaces the colours', async () => {
        const { mm, handlers } = manager({}, features);
        mm._wireTooltip('layer-counties', 'counties');
        await run(mm, rows);
        const hover = (GEOID) => handlers.mousemove({ features: [{ properties: { GEOID } }], originalEvent: { clientX: 0, clientY: 0 } });
        hover('06003');
        expect(mm._tooltip.textContent).toBe('c50');
        hover('07000');
        expect(mm._tooltip.style.display).toBe('none');
        // Opacity leaves the colours be; a new colour ends the query's.
        mm.setStyle('counties', { 'fill-opacity': 0.9 });
        expect(mm._queryStyle(mm.layers.get('counties'))).not.toBeNull();
        mm.resetStyle('counties');
        expect(mm._queryStyle(mm.layers.get('counties'))).toBeNull();
        expect(mm.describeLegend('counties').legend.type).toBeNull();
    });

    it('fills a layer drawn as outlines, and colours lines and points by their own property', async () => {
        const clear = manager({ defaultPaint: { 'fill-color': '#000', 'fill-opacity': 0 } });
        await run(clear.mm, rows);
        expect(clear.painted['fill-opacity']).toBe(0.7);
        const line = manager({ mapType: 'line', defaultPaint: { 'line-color': '#000' } });
        await run(line.mm, rows);
        expect(line.painted['line-color'][0]).toBe('match');
    });

    it('shows both ways of writing the ids when none in view match', async () => {
        const { mm } = manager({}, features);
        const { out } = await run(mm, [{ k: '6001', v: 1 }, { k: '6003', v: 2 }]);
        expect(out.warning).toMatch(/No feature in view has a value/);
        expect(out.layerIdExamples).toEqual(['06001', '06003', '07000']);
        expect(out.queryIdExamples).toEqual(['6001', '6003']);
    });

    it('refuses a wrong layer or property before running the SQL, and leaves the layer be on an error', async () => {
        const { mm, painted } = manager();
        for (const [args, error] of [
            [{ layer_id: 'nope' }, /Unknown layer/], [{ id_property: 'fips' }, /no "fips" property.*GEOID/], [{ value_column: '' }, /value_column is required/],
        ]) {
            const { out, query } = await run(mm, rows, args);
            expect(out.error).toMatch(error);
            expect(query).not.toHaveBeenCalled();
        }
        const hex = await run(manager({ legendType: 'hex' }).mm, rows);
        expect(hex.out.error).toMatch(/cannot be colored by a query/);
        expect((await run(mm, [])).out.error).toMatch(/no feature a value/);
        const tool = createStyleByQueryTool(mm, async () => { throw new Error('boom'); }, '');
        expect(JSON.parse(await tool.execute({ layer_id: 'counties', sql: 's', id_property: 'GEOID', value_column: 'c' })).error).toBe('SQL execution failed: boom');
        expect(painted).toEqual({});
    });
});
