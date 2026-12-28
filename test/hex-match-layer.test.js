// A hex layer in a raster layer's colours: add_hex_tile_layer's match_layer (SchmidtDSE/glen#540).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MapManager } from '../app/map-manager.js';
import { createHexTileTools } from '../app/hex-tools.js';
import { LiveHexLayers } from '../app/live-hex.js';
import { PALETTES } from '../app/hex-layer-helpers.js';

const TILES = 'https://mcp/tiles/hex/abc/{z}/{x}/{y}.pbf';
const META = { value_columns: ['n'], value_stats: { n: { by_res: { 5: { min: 0, max: 70 }, 6: { min: 0, max: 10 } }, suggested_scale: 'log' } }, bounds: [0, 0, 1, 1], agg: 'SUM' };
const table = (f) => Object.fromEntries(Array.from({ length: 256 }, (_, i) => [i, f(i)]));
const MAPS = { 'test-greens': table(i => [0, i, 0, 255]), 'test-classes': table(i => [i % 2 * 255, 0, 0, 255]) };

let mm, tool;
beforeEach(() => {
    mm = Object.create(MapManager.prototype);
    const raster = (o) => ({ type: 'raster', legendType: null, colormap: 'ylorrd', rescale: '0,0.65', ...o });
    mm.layers = new Map(Object.entries({
        rbr: raster(), green: raster({ colormap: 'test-greens', rescale: '-1,1' }), steps: raster({ colormap: 'test-classes' }),
        gone: raster({ colormap: 'test-gone' }), cover: raster({ legendType: 'categorical' }), photo: raster({ rgb: true }),
        plain: raster({ rescale: null }), parks: { type: 'vector' },
    }));
    mm.tileServers = { fetch: vi.fn(async (p) => { const t = MAPS[p.split('/').pop()]; return { ok: !!t, status: t ? 200 : 404, json: async () => t }; }) };
    mm.addHexTileLayer = vi.fn(() => ({ success: true }));
    [tool] = createHexTileTools(mm, { fetchFn: async () => ({ ok: true, status: 200, json: async () => structuredClone(META) }) });
});
afterEach(() => { delete PALETTES['test-greens']; });

const add = async (args) => JSON.parse(await tool.execute({ tile_url: TILES, ...args }));

describe('match_layer', () => {
    it('takes the raster\'s colour map and range for every level, on a linear scale', async () => {
        expect(await add({ match_layer: 'rbr' })).toEqual({ success: true });
        expect(mm.addHexTileLayer.mock.calls[0][0]).toMatchObject({
            palette: 'ylorrd', scale: 'linear',
            valueStats: { by_res: { 5: { min: 0, max: 0.65 }, 6: { min: 0, max: 0.65 } } },
        });
        expect(mm.tileServers.fetch).not.toHaveBeenCalled();
    });

    it('gives way to the call\'s own palette, range and scale', async () => {
        await add({ match_layer: 'rbr', palette: 'viridis', range: [0, 2], scale: 'log' });
        expect(mm.addHexTileLayer.mock.calls[0][0]).toMatchObject({ palette: 'viridis', scale: 'log', valueStats: { by_res: { 5: { min: 0, max: 2 } } } });
    });

    it('reads any other colour map from the tile server, once', async () => {
        await add({ match_layer: 'green' });
        await add({ match_layer: 'green' });
        expect(mm.addHexTileLayer.mock.calls[1][0]).toMatchObject({ palette: 'test-greens', valueStats: { by_res: { 6: { min: -1, max: 1 } } } });
        expect(PALETTES['test-greens'].at(-1)).toBe('#00ff00');
        expect(mm.tileServers.fetch.mock.calls).toEqual([['/colorMaps/test-greens']]);
    });

    it('says why a layer cannot be matched, and draws nothing', async () => {
        const why = { nope: /no layer 'nope'/, parks: /not a raster/, cover: /by class/, photo: /no colour map and range/, plain: /no colour map and range/, steps: /jumps between colours/, gone: /could not be read \(HTTP 404\)/ };
        for (const [id, text] of Object.entries(why)) {
            const res = await add({ match_layer: id });
            expect(res.success).toBe(false);
            expect(res.error).toMatch(text);
        }
        expect(mm.addHexTileLayer).not.toHaveBeenCalled();
    });

    it('works for a live layer', async () => {
        const live = new LiveHexLayers({
            map: mm, register: async () => ({ tile_url_template: TILES }),
            resolve: async () => ({ valueColumn: 'n', valueStats: META.value_stats.n, bounds: META.bounds }),
        });
        expect((await live.add({ layer_id: 'x', sql: 'SELECT h6', match_layer: 'rbr' })).success).toBe(true);
        expect(mm.addHexTileLayer.mock.calls[0][0]).toMatchObject({ layerId: 'hex-x', palette: 'ylorrd', scale: 'linear', valueStats: { by_res: { 5: { min: 0, max: 0.65 } } } });
        expect((await live.add({ layer_id: 'y', sql: 'SELECT h6', match_layer: 'parks' })).error).toMatch(/not a raster/);
    });
});
