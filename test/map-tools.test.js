import { describe, it, expect, vi, afterEach } from 'vitest';
import { extractJsonArray, createRenderChartTool } from '../app/chart-tool.js';
import { createMapControlTools, createProjectionTool, PICK_LAYER_NUDGE } from '../app/map-control-tools.js';
import { createHexTileTools, hexBuildWaiter, statsFromGeoJson } from '../app/hex-tools.js';
import { createFilterByQueryTool } from '../app/query-filter-tool.js';
import { createCoreMapTools } from '../core/map-tools.js';

/**
 * The shared map tools, composed as the full app's createMapTools did, so
 * these tests outlive app/map-tools.js (#441, v4). glen core adds the same
 * factories through createCoreMapTools and its plugins.
 */
function sharedTools(mapManager, mcpClient = null, geocoder = null, options = {}) {
    return [
        ...createMapControlTools(mapManager, { geocoder, geolocateTool: options.geolocateTool }),
        ...createHexTileTools(mapManager, mcpClient ? {
            waitForBuild: hexBuildWaiter((args) => mcpClient.callTool('get_hex_tile_status', args)),
        } : {}),
        ...(mcpClient ? [createFilterByQueryTool(mapManager, mcpClient, PICK_LAYER_NUDGE)] : []),
        createProjectionTool(mapManager),
    ];
}

describe('extractJsonArray', () => {
    it('parses to_json(array_agg(...)) output', () => {
        expect(extractJsonArray('[1,2,3]')).toEqual([1, 2, 3]);
    });

    it('parses array wrapped in markdown table cell', () => {
        const text = '| ids |\n|-----|\n| [10,20,30] |';
        expect(extractJsonArray(text)).toEqual([10, 20, 30]);
    });

    it('parses string IDs', () => {
        expect(extractJsonArray('["a","b","c"]')).toEqual(['a', 'b', 'c']);
    });

    it('handles empty array', () => {
        expect(extractJsonArray('[]')).toEqual([]);
    });

    // Pin down the bug fixed by #180: DuckDB's native array display format
    // (space-separated, no commas) is not valid JSON. The fix wraps SQL in
    // to_json(); this test ensures the parser correctly rejects the raw form
    // so a future regression in the SQL wrapping layer surfaces here.
    it('returns null on DuckDB native array display (space-separated, no commas)', () => {
        expect(extractJsonArray('[ 1  2  3]')).toBeNull();
    });

    it('returns null when no brackets present', () => {
        expect(extractJsonArray('no array here')).toBeNull();
    });

    it('returns null on malformed JSON between brackets', () => {
        expect(extractJsonArray('[1, 2, ]')).toBeNull();
    });
});

describe('filter_by_query', () => {
    const stubMapManager = () => {
        const setFilterCalls = [];
        return {
            setFilter: vi.fn((layerId, filter) => {
                setFilterCalls.push({ layerId, filter });
                return { success: true, featuresInView: 42 };
            }),
            getLayerSummaries: () => [
                { id: 'parcels', displayName: 'Parcels', type: 'vector' },
            ],
            _setFilterCalls: setFilterCalls,
        };
    };

    const stubCatalog = () => ({
        records: new Map(),
    });

    const getFilterTool = (mapManager, mcpClient) => {
        const tools = sharedTools(mapManager, mcpClient);
        return tools.find(t => t.name === 'filter_by_query');
    };

    it('returns success with idCount: 0 and does not call setFilter when query returns null', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => '| ids |\n|------|\n| NULL |') };
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'id' });
        const result = JSON.parse(raw);

        expect(result.success).toBe(true);
        expect(result.idCount).toBe(0);
        expect(mapManager.setFilter).not.toHaveBeenCalled();
    });

    it('reads an empty cell as no features, and ids that hold the word null as ids', async () => {
        const run = async (text) => {
            const mapManager = stubMapManager();
            const tool = getFilterTool(mapManager, { callTool: async () => text });
            return JSON.parse(await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'id' }));
        };
        expect(await run('| ids   |\n|:------|\n|       |')).toMatchObject({ success: true, idCount: 0 });
        expect(await run('| ids |\n|---|\n| ["Null Island","b"] |')).toMatchObject({ success: true, idCount: 2 });
    });

    it('calls setFilter with [in, [get, col], [literal, ids]] on valid JSON array result', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => '[100,200,300]') };
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'OBJECTID' });
        const result = JSON.parse(raw);

        expect(result.success).toBe(true);
        expect(result.idCount).toBe(3);
        expect(mapManager.setFilter).toHaveBeenCalledOnce();
        const [layerId, filter] = mapManager.setFilter.mock.calls[0];
        expect(layerId).toBe('parcels');
        expect(filter).toEqual(['in', ['get', 'OBJECTID'], ['literal', [100, 200, 300]]]);
    });

    it('returns success with idCount: 0 when query returns empty array', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => '[]') };
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'id' });
        const result = JSON.parse(raw);

        expect(result.success).toBe(true);
        expect(result.idCount).toBe(0);
        expect(mapManager.setFilter).not.toHaveBeenCalled();
    });

    it('returns {success: false, error} when MCP throws', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => { throw new Error('MCP timeout'); }) };
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'id' });
        const result = JSON.parse(raw);

        expect(result.success).toBe(false);
        expect(result.error).toContain('MCP timeout');
        expect(mapManager.setFilter).not.toHaveBeenCalled();
    });

    it('returns parse error when raw result is unparseable (e.g., wrong column name)', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => '[ 1  2  3]') }; // DuckDB native format
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: 'BAD_COL' });
        const result = JSON.parse(raw);

        expect(result.success).toBe(false);
        expect(result.error).toContain('Could not parse ID list');
        expect(mapManager.setFilter).not.toHaveBeenCalled();
    });

    it('rejects id_property containing SQL metacharacters without calling MCP', async () => {
        const mapManager = stubMapManager();
        const mcpClient = { callTool: vi.fn(async () => '[1]') };
        const tool = getFilterTool(mapManager, mcpClient);

        const raw = await tool.execute({
            layer_id: 'parcels',
            sql: 'SELECT id FROM x',
            id_property: 'id") IS NOT NULL)) AS ids FROM evil --',
        });
        const result = JSON.parse(raw);

        expect(result.success).toBe(false);
        expect(result.error).toContain('id_property');
        expect(mcpClient.callTool).not.toHaveBeenCalled();
        expect(mapManager.setFilter).not.toHaveBeenCalled();
    });

    it('accepts underscore-prefixed and uppercase identifiers (_cng_fid, OBJECTID)', async () => {
        for (const col of ['_cng_fid', 'OBJECTID', 'GEOID20']) {
            const mapManager = stubMapManager();
            const mcpClient = { callTool: vi.fn(async () => '[1,2]') };
            const tool = getFilterTool(mapManager, mcpClient);

            const raw = await tool.execute({ layer_id: 'parcels', sql: 'SELECT id FROM x', id_property: col });
            const result = JSON.parse(raw);

            expect(result.success).toBe(true);
            expect(mcpClient.callTool).toHaveBeenCalledOnce();
        }
    });
});

describe('set_projection', () => {
    it('forwards the requested type to mapManager.setProjection', () => {
        const calls = [];
        const stubMapManager = {
            getLayerSummaries: () => [], setFilter: () => ({}),
            setProjection: (t) => { calls.push(t); },
        };
        const tools = sharedTools(stubMapManager);
        const tool = tools.find(t => t.name === 'set_projection');
        const result = JSON.parse(tool.execute({ type: 'globe' }));
        expect(calls).toEqual(['globe']);
        expect(result.projection).toBe('globe');
    });
});

describe('set_legend / reset_legend', () => {
    const stubMapManager = () => ({
        setLegend: vi.fn((layerId, opts) => ({ success: true, layer: layerId, opts })),
        resetLegend: vi.fn((layerId) => ({ success: true, layer: layerId })),
        getLayerSummaries: () => [{ id: 'hex-abc', displayName: 'Taxa', type: 'vector' }],
    });
    const stubCatalog = { records: new Map() };
    const getTool = (name) => {
        const mapManager = stubMapManager();
        const tools = sharedTools(mapManager);
        return { tool: tools.find(t => t.name === name), mapManager };
    };

    it('forwards labels / title / units / visible as an options object', () => {
        const { tool, mapManager } = getTool('set_legend');
        const result = JSON.parse(tool.execute({
            layer_id: 'hex-abc',
            labels: { 1: 'Amphibians', 2: 'Reptiles' },
            title: 'Dominant taxon',
            units: 'species',
            visible: true,
        }));
        expect(result.success).toBe(true);
        expect(mapManager.setLegend).toHaveBeenCalledWith('hex-abc', {
            labels: { 1: 'Amphibians', 2: 'Reptiles' },
            title: 'Dominant taxon',
            units: 'species',
            visible: true,
        });
    });

    it('leaves omitted fields undefined so they are not cleared', () => {
        const { tool, mapManager } = getTool('set_legend');
        tool.execute({ layer_id: 'hex-abc', labels: { 1: 'Amphibians' } });
        const opts = mapManager.setLegend.mock.calls[0][1];
        expect(opts.title).toBeUndefined();
        expect(opts.units).toBeUndefined();
        expect(opts.visible).toBeUndefined();
    });

    it('reset_legend forwards layer_id', () => {
        const { tool, mapManager } = getTool('reset_legend');
        expect(JSON.parse(tool.execute({ layer_id: 'hex-abc' })).success).toBe(true);
        expect(mapManager.resetLegend).toHaveBeenCalledWith('hex-abc');
    });

    it('declares a typed labels schema so grammar-constrained servers can fill it (#243)', () => {
        // An under-specified object/array param is what made set_filter emit `[]`
        // once servers began constraining tool args to the schema.
        const { tool } = getTool('set_legend');
        expect(tool.inputSchema.properties.labels.type).toBe('object');
        expect(tool.inputSchema.properties.labels.additionalProperties).toEqual({ type: 'string' });
        expect(tool.inputSchema.required).toEqual(['layer_id']);
    });

    it('steers away from posting the color key in chat', () => {
        const { tool } = getTool('set_legend');
        expect(tool.description).toMatch(/color key in chat/i);
    });
});

describe('set_tooltip / reset_tooltip', () => {
    const stubMapManager = () => ({
        setTooltip: vi.fn((layerId, fields) => ({ success: true, layer: layerId, tooltipFields: fields })),
        resetTooltip: vi.fn((layerId) => ({ success: true, layer: layerId, tooltipFields: ['name'] })),
        getLayerSummaries: () => [
            { id: 'parcels', displayName: 'Parcels', type: 'vector' },
            { id: 'irrecoverable', displayName: 'Irrecoverable Carbon', type: 'raster' },
        ],
    });
    const stubCatalog = { records: new Map() };

    const getTool = (name) => {
        const mapManager = stubMapManager();
        const tools = sharedTools(mapManager);
        return { tool: tools.find(t => t.name === name), mapManager };
    };

    it('set_tooltip forwards (layer_id, fields) to mapManager.setTooltip', () => {
        const { tool, mapManager } = getTool('set_tooltip');
        const result = JSON.parse(tool.execute({ layer_id: 'parcels', fields: ['name', 'gap_code'] }));
        expect(result.success).toBe(true);
        expect(mapManager.setTooltip).toHaveBeenCalledWith('parcels', ['name', 'gap_code']);
    });

    it('set_tooltip with empty array disables the tooltip', () => {
        const { tool, mapManager } = getTool('set_tooltip');
        tool.execute({ layer_id: 'parcels', fields: [] });
        expect(mapManager.setTooltip).toHaveBeenCalledWith('parcels', []);
    });

    it('reset_tooltip forwards layer_id to mapManager.resetTooltip', () => {
        const { tool, mapManager } = getTool('reset_tooltip');
        const result = JSON.parse(tool.execute({ layer_id: 'parcels' }));
        expect(result.success).toBe(true);
        expect(mapManager.resetTooltip).toHaveBeenCalledWith('parcels');
    });

    it('tool descriptions do NOT embed the layer list (#225)', () => {
        // The live roster is injected once via the system-prompt catalog, not
        // re-embedded per tool. Descriptions must not name any layer.
        for (const name of ['set_tooltip', 'show_layer', 'set_filter', 'set_style', 'filter_by_query']) {
            const { tool } = getTool(name);
            if (!tool) continue;
            expect(tool.description, name).not.toMatch(/Parcels/);
            expect(tool.description, name).not.toMatch(/Irrecoverable Carbon/);
            expect(tool.description, name).not.toMatch(/Available layers:|Vector layers:/);
        }
    });

    it('disambiguation nudge stays on layer-targeting tools', () => {
        const { tool } = getTool('set_tooltip');
        expect(tool.description).toMatch(/displayName semantic match/);
    });
});

describe('render_chart (#277)', () => {
    const stubRenderer = () => {
        const calls = [];
        return { render: vi.fn(async (spec, rows) => { calls.push({ spec, rows }); return { id: 'chart-1' }; }), _calls: calls };
    };

    it('renders directly from an inline data array', async () => {
        const renderer = stubRenderer();
        const tool = createRenderChartTool(renderer, null);
        const data = [{ country: 'Brazil', pct: 31 }];
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'country', y: 'pct', data }));
        expect(result.success).toBe(true);
        expect(result.chart_id).toBe('chart-1');
        expect(result.points).toBe(1);
        expect(renderer.render).toHaveBeenCalledOnce();
        expect(renderer.render.mock.calls[0][1]).toBe(data);
    });

    it('runs the sql path through MCP and parses rows', async () => {
        const renderer = stubRenderer();
        const mcpClient = { callTool: vi.fn(async () => '[{"country":"Brazil","pct":31},{"country":"Peru","pct":22}]') };
        const tool = createRenderChartTool(renderer, mcpClient);
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'country', y: 'pct', sql: 'SELECT country, pct FROM t' }));
        expect(result.success).toBe(true);
        expect(result.points).toBe(2);
        // SQL is wrapped to aggregate rows to a JSON array
        expect(mcpClient.callTool.mock.calls[0][1].sql_query).toMatch(/to_json\(array_agg/);
    });

    it('errors when neither data nor sql is provided', async () => {
        const tool = createRenderChartTool(stubRenderer(), null);
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'country', y: 'pct' }));
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/No data/);
    });

    it('errors on the sql path when no MCP client is available', async () => {
        const tool = createRenderChartTool(stubRenderer(), null);
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'c', y: 'v', sql: 'SELECT 1' }));
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/No SQL engine available/);
    });

    it('reports a render failure instead of throwing', async () => {
        const renderer = { render: vi.fn(async () => { throw new Error('boom'); }) };
        const tool = createRenderChartTool(renderer, null);
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'c', y: 'v', data: [{ c: 'a', v: 1 }] }));
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Could not render chart/);
    });

    it('rejects an invalid spec before running any SQL', async () => {
        const renderer = stubRenderer();
        const mcpClient = { callTool: vi.fn() };
        const tool = createRenderChartTool(renderer, mcpClient);
        // bar with no y → invalid; must not reach the MCP query
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'c', sql: 'SELECT 1' }));
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/requires a y/);
        expect(mcpClient.callTool).not.toHaveBeenCalled();
    });

    it('keeps rows that hold a null, or the word in their text', async () => {
        for (const rows of ['[{"country":"Brazil","pct":31},{"country":"Peru","pct":null}]', '[{"country":"Null Island","pct":1},{"country":"x","pct":2}]']) {
            for (const text of [rows, `| rows |\n|---|\n| ${rows} |`]) {
                const tool = createRenderChartTool(stubRenderer(), { callTool: async () => text });
                const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'country', y: 'pct', sql: 'SELECT 1' }));
                expect(result).toMatchObject({ success: true, points: 2 });
            }
        }
    });

    it('reads an empty cell, as geo-query sends for no rows, as "no rows"', async () => {
        for (const text of ['| rows   |\n|:-------|\n|        |', '| rows |\n|---|\n|  |', '| rows |\n|---|\n| null |', 'No results found.']) {
            const tool = createRenderChartTool(stubRenderer(), { callTool: async () => text });
            const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'c', y: 'v', sql: 'SELECT 1' }));
            expect(result.error).toMatch(/no rows/i);
        }
    });

    it('reports an empty SQL result as "no rows", not a parse error', async () => {
        const renderer = stubRenderer();
        // DuckDB array_agg over zero rows → NULL
        const mcpClient = { callTool: vi.fn(async () => '| rows |\n|------|\n| NULL |') };
        const tool = createRenderChartTool(renderer, mcpClient);
        const result = JSON.parse(await tool.execute({ chart_type: 'bar', x: 'c', y: 'v', sql: 'SELECT c, v FROM t WHERE false' }));
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/no rows/i);
        expect(renderer.render).not.toHaveBeenCalled();
    });

    it('requires chart_type in its schema, and offers number and table (SchmidtDSE/glen#669)', () => {
        const tool = createRenderChartTool(stubRenderer(), null);
        expect(tool.inputSchema.required).toEqual(['chart_type']);
        expect(tool.inputSchema.properties.chart_type.enum).toEqual(['bar', 'line', 'scatter', 'histogram', 'number', 'table']);
    });
});

describe('create_slider', () => {
    const stubMapManager = () => ({
        createSlider: vi.fn((args) => ({ success: true, layer: args.layer_id, field: args.field, min: args.min, max: args.max, mode: args.mode === 'step' ? 'step' : 'cumulative' })),
        getLayerSummaries: () => [{ id: 'fires', displayName: 'Fires', type: 'vector' }],
    });
    const stubCatalog = { records: new Map() };

    const getTool = () => {
        const mapManager = stubMapManager();
        const tool = sharedTools(mapManager).find(t => t.name === 'create_slider');
        return { tool, mapManager };
    };

    it('asks for a two-handle range unless the agent names another mode', async () => {
        const { tool, mapManager } = getTool();
        await tool.execute({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025 });
        expect(mapManager.createSlider).toHaveBeenLastCalledWith({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, mode: 'range' });
        await tool.execute({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, mode: '>=' });
        expect(mapManager.createSlider.mock.calls.at(-1)[0].mode).toBe('>=');
    });

    it('starts the handles at value, and never animates', async () => {
        const { tool, mapManager } = getTool();
        const result = JSON.parse(await tool.execute({ layer_id: 'fires', field: 'YEAR_', min: 1878, max: 2025, value: '2015,2025', animate: true }));
        expect(result.success).toBe(true);
        const sent = mapManager.createSlider.mock.calls.at(-1)[0];
        expect(sent.default).toBe('2015,2025');
        expect(sent).not.toHaveProperty('animate');
        expect(sent).not.toHaveProperty('value');
        expect(tool.inputSchema.properties).not.toHaveProperty('animate');
    });

    it('requires layer_id, field, min, and max in its schema', () => {
        const { tool } = getTool();
        expect(tool.inputSchema.required).toEqual(['layer_id', 'field', 'min', 'max']);
    });

    it('offers a range and the three comparisons', () => {
        const { tool } = getTool();
        expect(tool.inputSchema.properties.mode.enum).toEqual(['range', '>=', '<=', '==']);
    });
});

describe('geocode tool', () => {
    const stubMap = { getLayerSummaries: () => [] };
    const stubCatalog = { records: new Map() };
    const getTool = (geocoder) =>
        sharedTools(stubMap, null, geocoder).find(t => t.name === 'geocode');

    it('is only registered when a geocoder is provided', () => {
        expect(getTool(undefined)).toBeUndefined();
        expect(getTool({ forwardGeocode: vi.fn() })).toBeDefined();
    });

    it('returns ranked candidates and the source on success', async () => {
        const results = [{ lat: 37.8, lon: -119.5, bbox: null, display_name: 'Yosemite', match_quality: 'high', source: 'nominatim' }];
        const forwardGeocode = vi.fn(async () => results);
        const out = JSON.parse(await getTool({ forwardGeocode }).execute({ query: 'Yosemite' }));
        expect(out).toMatchObject({ success: true, count: 1, source: 'nominatim', results });
        // default limit applied
        expect(forwardGeocode).toHaveBeenCalledWith('Yosemite', { limit: 5 });
    });

    it('passes a custom limit through', async () => {
        const forwardGeocode = vi.fn(async () => []);
        await getTool({ forwardGeocode }).execute({ query: 'x', limit: 3 });
        expect(forwardGeocode).toHaveBeenCalledWith('x', { limit: 3 });
    });

    it('returns a no-match message (success:true, count:0) when nothing is found', async () => {
        const out = JSON.parse(await getTool({ forwardGeocode: async () => [] }).execute({ query: 'asdfqwer' }));
        expect(out).toMatchObject({ success: true, count: 0, results: [] });
        expect(out.message).toMatch(/No location found/);
    });

    it('surfaces backend failures as success:false with the error message', async () => {
        const forwardGeocode = async () => { throw new Error('HTTP 429'); };
        const out = JSON.parse(await getTool({ forwardGeocode }).execute({ query: 'x' }));
        expect(out).toMatchObject({ success: false });
        expect(out.error).toMatch(/429/);
    });
});

describe('get_user_location tool', () => {
    const stubMap = { getLayerSummaries: () => [] };
    const stubCatalog = { records: new Map() };
    const getTool = (options) =>
        sharedTools(stubMap, null, null, options).find(t => t.name === 'get_user_location');

    const origNavigator = globalThis.navigator;
    afterEach(() => {
        if (origNavigator === undefined) delete globalThis.navigator;
        else Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true });
    });
    const setGeolocation = (geo) => {
        Object.defineProperty(globalThis, 'navigator', { value: { geolocation: geo }, configurable: true });
    };

    it('is only registered when geolocateTool is opted in', () => {
        expect(getTool({})).toBeUndefined();
        expect(getTool({ geolocateTool: false })).toBeUndefined();
        expect(getTool({ geolocateTool: true })).toBeDefined();
    });

    it('returns the coordinate on success', async () => {
        setGeolocation({
            getCurrentPosition: (ok) => ok({ coords: { latitude: 37.87, longitude: -122.27, accuracy: 12 } }),
        });
        const out = JSON.parse(await getTool({ geolocateTool: true }).execute({}));
        expect(out).toEqual({ success: true, latitude: 37.87, longitude: -122.27, accuracy_m: 12 });
    });

    it('reports a permission denial as success:false with a clear reason', async () => {
        setGeolocation({ getCurrentPosition: (_ok, err) => err({ code: 1, message: 'User denied Geolocation' }) });
        const out = JSON.parse(await getTool({ geolocateTool: true }).execute({}));
        expect(out.success).toBe(false);
        expect(out.error).toMatch(/denied/i);
    });

    it('reports gracefully when geolocation is unavailable', async () => {
        setGeolocation(undefined);
        const out = JSON.parse(await getTool({ geolocateTool: true }).execute({}));
        expect(out.success).toBe(false);
        expect(out.error).toMatch(/not available/i);
    });
});

describe('shared map tools smoke test', () => {
    const stubMapManager = {
        getLayerSummaries: () => [],
        setFilter: () => ({ success: true }),
    };
    const stubCatalog = { records: new Map() };

    it('returns expected tool names without mcpClient', () => {
        const tools = sharedTools(stubMapManager);
        const names = tools.map(t => t.name).sort();
        expect(names).toEqual([
            'add_hex_tile_layer',
            'clear_filter',
            'create_slider',
            'fly_to',
            'get_map_state',
            'hide_layer',
            'move_layer',
            'remove_hex_tile_layer',
            'reset_filter',
            'reset_legend',
            'reset_style',
            'reset_tooltip',
            'set_filter',
            'set_legend',
            'set_projection',
            'set_style',
            'set_tooltip',
            'show_layer',
        ]);
    });

    it('adds filter_by_query when mcpClient is provided', () => {
        const tools = sharedTools(stubMapManager, { callTool: () => null });
        const names = tools.map(t => t.name);
        expect(names).toContain('filter_by_query');
    });

    it('every tool has an execute function', () => {
        const tools = sharedTools(stubMapManager, { callTool: () => null });
        for (const tool of tools) {
            expect(typeof tool.execute).toBe('function');
        }
    });

    // Regression guard for #243: an array-typed param with no `items` compiles,
    // under grammar-constrained tool decoding, to a grammar that can only emit
    // `[]` — which silently collapsed every set_filter call to an empty filter.
    // Every array param MUST declare `items` (even `{}`) so the grammar permits
    // content. This invariant catches the bug for set_filter and any future tool.
    it('every array-typed tool param declares items (constrained-decoding safety, #243)', () => {
        const tools = sharedTools(stubMapManager, { callTool: () => null });
        for (const tool of tools) {
            const props = tool.inputSchema?.properties || {};
            for (const [name, schema] of Object.entries(props)) {
                if (schema.type === 'array') {
                    expect(schema.items, `${tool.name}.${name} must declare 'items'`).toBeDefined();
                }
            }
        }
    });

    it('every array-typed param of glen core\'s own map tools declares items too (#243)', () => {
        const catalog = { layers: new Map([['pop', { id: 'pop', kind: 'raster', series: { frames: [] } }]]) };
        const tools = createCoreMapTools(stubMapManager, catalog, { geolocateTool: true });
        expect(tools.map(t => t.name)).toContain('set_time');
        for (const tool of tools) {
            for (const [name, schema] of Object.entries(tool.inputSchema?.properties || {})) {
                if (schema.type === 'array' || (Array.isArray(schema.type) && schema.type.includes('array'))) {
                    expect(schema.items, `${tool.name}.${name} must declare 'items'`).toBeDefined();
                }
            }
        }
    });

    it('set_style types its number-valued paint properties as number or expression (#409)', () => {
        const tools = sharedTools(stubMapManager);
        const style = tools.find(t => t.name === 'set_style').inputSchema.properties.style;
        for (const prop of ['fill-opacity', 'line-width', 'line-opacity', 'circle-radius', 'circle-opacity', 'fill-extrusion-opacity', 'raster-opacity']) {
            expect(style.properties[prop].type, prop).toEqual(['number', 'array']);
            expect(style.properties[prop].items, prop).toBeDefined();
        }
        // Colors stay untyped: a color is a string or an expression.
        expect(style.properties['fill-color'].type).toBeUndefined();
    });

    it('set_filter.filter declares items so it is not grammar-collapsed to [] (#243)', () => {
        const tools = sharedTools(stubMapManager);
        const setFilter = tools.find(t => t.name === 'set_filter');
        expect(setFilter.inputSchema.properties.filter.type).toBe('array');
        expect(setFilter.inputSchema.properties.filter.items).toBeDefined();
    });
});

describe('add_hex_tile_layer — fetch color-scale metadata by hash (#276)', () => {
    afterEach(() => { vi.restoreAllMocks(); delete global.fetch; });

    const META = {
        finest_res: 8, min_res: 2, agg: 'AVG', zoom_offset: 2,
        value_columns: ['conserved_hw_frac'],
        value_stats: { conserved_hw_frac: {
            by_res: { '2': { min: 0.46, max: 9.45 }, '8': { min: 0, max: 49 } },
            suggested_scale: 'linear',
        } },
        layer_name: 'layer',
        bounds: [-124.4, 32.5, -114.3, 42.1],
        feature_count_finest: 216305,
    };
    const TILE_URL = 'https://duckdb-mcp.nrp-nautilus.io/tiles/hex/abc123/{z}/{x}/{y}.pbf';

    const getTool = () => {
        const mapManager = { addHexTileLayer: vi.fn(() => ({ success: true, layer_id: 'hex-abc123' })) };
        const tool = sharedTools(mapManager).find(t => t.name === 'add_hex_tile_layer');
        return { tool, mapManager };
    };

    it('requires only tile_url', () => {
        const { tool } = getTool();
        expect(tool.inputSchema.required).toEqual(['tile_url']);
    });

    it('fetches metadata.json by hash and forwards the resolved fields', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => META });
        const { tool, mapManager } = getTool();

        const out = JSON.parse(await tool.execute({ tile_url: TILE_URL }));

        expect(global.fetch).toHaveBeenCalledWith('https://duckdb-mcp.nrp-nautilus.io/tiles/hex/abc123/metadata.json');
        expect(mapManager.addHexTileLayer).toHaveBeenCalledWith(expect.objectContaining({
            tileUrl: TILE_URL,
            valueColumn: 'conserved_hw_frac',
            // An AVG tileset: every level over the finest level's range (SchmidtDSE/glen#521).
            valueStats: { by_res: { '2': { min: 0, max: 49 }, '8': { min: 0, max: 49 } }, suggested_scale: 'linear' },
            bounds: META.bounds,
            layerName: 'layer',
        }));
        expect(out.success).toBe(true);
    });

    it('colours a COUNT or SUM tileset per level, and an AVG, MIN or MAX one over its finest level (SchmidtDSE/glen#521)', async () => {
        for (const [agg, perLevel] of [['COUNT', true], ['SUM', true], ['AVG', false], ['min', false], ['MAX', false]]) {
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...META, agg }) });
            const { tool, mapManager } = getTool();
            await tool.execute({ tile_url: TILE_URL });
            const drawn = mapManager.addHexTileLayer.mock.calls[0][0].valueStats.by_res;
            expect(drawn['2']).toEqual(perLevel ? { min: 0.46, max: 9.45 } : { min: 0, max: 49 });
            expect(drawn['8']).toEqual({ min: 0, max: 49 });
        }
    });

    it('draws every level over a range the call gives (SchmidtDSE/glen#520)', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...META, agg: 'COUNT' }) });
        const { tool, mapManager } = getTool();
        await tool.execute({ tile_url: TILE_URL, range: [0, 0.65] });
        expect(mapManager.addHexTileLayer.mock.calls[0][0].valueStats).toEqual({
            by_res: { '2': { min: 0, max: 0.65 }, '8': { min: 0, max: 0.65 } }, suggested_scale: 'linear',
        });
    });

    it('refuses a range that is not [min, max] rather than ignoring it (SchmidtDSE/glen#520)', async () => {
        for (const range of [[1], [2, 1], [0, 'x'], 'big']) {
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => META });
            const { tool, mapManager } = getTool();
            const out = JSON.parse(await tool.execute({ tile_url: TILE_URL, range }));
            expect(out.success).toBe(false);
            expect(out.error).toMatch(/range must be \[min, max\]/);
            expect(mapManager.addHexTileLayer).not.toHaveBeenCalled();
        }
    });

    it('honors a value_column override while still fetching stats for it', async () => {
        const meta = { ...META, value_columns: ['count', 'conserved_hw_frac'],
            value_stats: { ...META.value_stats, count: { by_res: { '8': { min: 1, max: 99 } } } } };
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => meta });
        const { tool, mapManager } = getTool();

        await tool.execute({ tile_url: TILE_URL, value_column: 'count' });

        expect(mapManager.addHexTileLayer).toHaveBeenCalledWith(expect.objectContaining({
            valueColumn: 'count',
            valueStats: meta.value_stats.count,
        }));
    });

    it('uses caller-supplied values without fetching (fast path / back-compat)', async () => {
        global.fetch = vi.fn();
        const { tool, mapManager } = getTool();
        const stats = { by_res: { '8': { min: 0, max: 49 } } };

        await tool.execute({ tile_url: TILE_URL, value_column: 'count', value_stats: stats, bounds: [1, 2, 3, 4] });

        expect(global.fetch).not.toHaveBeenCalled();
        expect(mapManager.addHexTileLayer).toHaveBeenCalledWith(expect.objectContaining({
            valueColumn: 'count', valueStats: stats, bounds: [1, 2, 3, 4],
        }));
    });

    it('errors clearly (no silent blank layer) when the fetch fails and nothing was provided', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
        const { tool, mapManager } = getTool();

        // A 404 is retried for about ten seconds (a tileset can become readable
        // a moment after register_hex_tiles returns); fake timers skip the waits.
        vi.useFakeTimers();
        const pending = tool.execute({ tile_url: TILE_URL });
        await vi.runAllTimersAsync();
        const out = JSON.parse(await pending);
        vi.useRealTimers();

        expect(global.fetch).toHaveBeenCalledTimes(6);
        expect(out.success).toBe(false);
        expect(out.error).toMatch(/value_stats/);
        expect(mapManager.addHexTileLayer).not.toHaveBeenCalled();
    });

    it('does not force the model to transcribe value_stats in its description', () => {
        const { tool } = getTool();
        expect(tool.description).toMatch(/value_stats, bounds and layer_name are fetched/);
        expect(tool.description).toMatch(/leave them out rather than copying them/);
    });
});

describe('add_hex_tile_layer — a GeoJSON layer the page cannot read (SchmidtDSE/glen#522)', () => {
    const BASE = 'https://s3.example.org/public-output/sdm/tiles/hex/run1';
    const ARGS = { tile_url: `${BASE}/{z}/{x}/{y}.pbf`, format: 'geojson', geojson_url: `${BASE}/data.geojson`, value_column: 'suitability' };
    const hex = (lng, lat, v) => ({ type: 'Feature', properties: { suitability: v }, geometry: { type: 'Polygon', coordinates: [[[lng, lat], [lng + 1, lat], [lng + 1, lat + 1], [lng, lat]]] } });
    const FC = { type: 'FeatureCollection', features: [hex(-9, 35, 0.1), hex(-3, 40, 0.9)] };
    const META = { value_columns: ['suitability'], value_stats: { suitability: { by_res: { 6: { min: 0, max: 1 } } } }, bounds: [-9.2, 35.1, -2.4, 40.6] };
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    const corsError = () => { throw new TypeError('Failed to fetch'); };

    /** A fetch answering metadata.json and data.geojson separately. */
    const tool = ({ meta, geojson, waitForBuild = null }) => {
        const fetchFn = vi.fn(async (url) => (url.endsWith('metadata.json') ? meta() : geojson()));
        const mapManager = { addHexTileLayer: vi.fn(() => ({ success: true, layer_id: 'hex-run1' })) };
        const t = createHexTileTools(mapManager, { fetchFn, retryDelays: [], waitForBuild }).find(x => x.name === 'add_hex_tile_layer');
        return { run: async (args = ARGS) => JSON.parse(await t.execute(args)), mapManager, fetchFn };
    };

    it('reports a GeoJSON file blocked by CORS instead of drawing a blank layer', async () => {
        const { run, mapManager } = tool({ meta: () => ok(META), geojson: corsError });
        const out = await run();
        expect(out.success).toBe(false);
        expect(out.error).toContain(`${BASE}/data.geojson`);
        expect(out.error).toMatch(/CORS/);
        expect(mapManager.addHexTileLayer).not.toHaveBeenCalled();
    });

    it('reports a status, a body that is not a FeatureCollection, and an empty one', async () => {
        for (const [answer, pattern] of [
            [() => ({ ok: false, status: 403, json: async () => ({}) }), /returned 403/],
            [() => ok({ type: 'Feature' }), /not a GeoJSON FeatureCollection/],
            [() => ok({ type: 'FeatureCollection', features: [] }), /no features/],
        ]) {
            const out = await tool({ meta: () => ok(META), geojson: answer }).run();
            expect(out.success).toBe(false);
            expect(out.error).toMatch(pattern);
        }
    });

    it('hands the features it read to the map, with the metadata\'s range', async () => {
        const { run, mapManager } = tool({ meta: () => ok(META), geojson: () => ok(FC) });
        expect((await run()).success).toBe(true);
        expect(mapManager.addHexTileLayer).toHaveBeenCalledWith(expect.objectContaining({
            geojsonData: FC, valueStats: META.value_stats.suitability, bounds: META.bounds,
        }));
    });

    it('takes the range and bounds from the features when metadata.json cannot be read', async () => {
        const { run, mapManager } = tool({ meta: corsError, geojson: () => ok(FC) });
        expect((await run({ ...ARGS, value_column: undefined })).success).toBe(true);
        expect(mapManager.addHexTileLayer).toHaveBeenCalledWith(expect.objectContaining({
            valueColumn: 'suitability',
            valueStats: { by_res: { 0: { min: 0.1, max: 0.9, mean: 0.5 } } },
            bounds: [-9, 35, -2, 41],
            geojsonData: FC,
        }));
    });

    it('does not wait on register_hex_tiles\' build for a missing metadata.json', async () => {
        const waitForBuild = vi.fn();
        const { run } = tool({ meta: () => ({ ok: false, status: 404, json: async () => ({}) }), geojson: () => ok(FC), waitForBuild });
        expect((await run()).success).toBe(true);
        expect(waitForBuild).not.toHaveBeenCalled();
    });

    it('refuses a vector layer of a tileset whose metadata says it is GeoJSON only', async () => {
        const { run, mapManager } = tool({ meta: () => ok({ ...META, format: 'geojson' }), geojson: () => ok(FC) });
        const out = await run({ tile_url: ARGS.tile_url, value_column: 'suitability' });
        expect(out.success).toBe(false);
        expect(out.error).toMatch(/format "geojson"/);
        expect(mapManager.addHexTileLayer).not.toHaveBeenCalled();
        expect((await run()).success).toBe(true);
    });

    it('says a vector layer\'s metadata fetch failed, and asks the model not to make values up', async () => {
        const { run } = tool({ meta: corsError, geojson: corsError });
        const out = await run({ tile_url: ARGS.tile_url });
        expect(out.success).toBe(false);
        expect(out.error).toContain(`${BASE}/metadata.json failed (Failed to fetch)`);
        expect(out.error).toMatch(/CORS/);
        expect(out.error).toMatch(/do not make these values up/);
        expect(out.error).not.toMatch(/mcp-data-server/);
    });
});

describe('statsFromGeoJson (SchmidtDSE/glen#522)', () => {
    it('picks the first numeric property and spans MultiPolygons', () => {
        const fc = { type: 'FeatureCollection', features: [
            { type: 'Feature', properties: { name: 'a', in_range: 1 }, geometry: { type: 'MultiPolygon', coordinates: [[[[10, -5], [12, -5], [12, -3], [10, -5]]], [[[20, 1], [21, 1], [21, 2], [20, 1]]]] } },
            { type: 'Feature', properties: { name: 'b', in_range: 0 }, geometry: null },
        ] };
        expect(statsFromGeoJson(fc)).toEqual({
            valueColumn: 'in_range',
            valueStats: { by_res: { 0: { min: 0, max: 1, mean: 0.5 } } },
            bounds: [10, -5, 21, 2],
        });
    });

    it('gives no range for a column with no numbers', () => {
        expect(statsFromGeoJson({ features: [{ properties: { x: 'a' }, geometry: null }] }, 'x').valueStats).toBeUndefined();
    });
});

describe('render_chart endpoint arguments', () => {
    it('are off by default, so the tool text is unchanged', () => {
        const tool = createRenderChartTool({ render: async () => ({ id: 'x' }) }, null);
        expect(tool.inputSchema.properties).not.toHaveProperty('s3_endpoint');
        expect(tool.description).not.toContain('s3_endpoint');
    });
});
