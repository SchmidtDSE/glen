// The raster tile server and its backups (SchmidtDSE/glen#449).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { TileServers, followTileServers, redrawRaster, titilerUrls, DEFAULT_BACKUP, DEFAULT_TITILER, HEALTH_FRESH_MS } from '../app/tile-servers.js';
import { PortolanCatalog } from '../core/portolan-catalog.js';

const A = 'https://a.org', B = 'https://b.org', C = 'https://c.org';
const TILE = `${A}/cog/tiles/WebMercatorQuad/3/1/2.png?url=x.tif`;

/** Servers whose health is `up[url]`: true, a status, or false for no answer. */
function servers(up, urls = [A, B], o = {}) {
    const asked = [];
    const fetch = vi.fn(async (url) => {
        asked.push(url);
        const s = up[new URL(url).origin];
        if (s === false) throw new TypeError('Failed to fetch');
        return { status: s === true ? 200 : s, ok: s === true };
    });
    return { s: new TileServers(urls, { fetch, ...o }), asked };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('titiler_url', () => {
    it('is one URL or a list, and the default server has a backup unless a list leaves it out', () => {
        expect(titilerUrls(`${A}/`)).toEqual([A]);
        expect(titilerUrls([A, `${B}/`, A, '', 3])).toEqual([A, B]);
        for (const none of [undefined, null, '', []]) expect(titilerUrls(none)).toEqual([DEFAULT_TITILER, DEFAULT_BACKUP]);
        expect(titilerUrls(`${DEFAULT_TITILER}/`)).toEqual([DEFAULT_TITILER, DEFAULT_BACKUP]);
        expect(titilerUrls([DEFAULT_TITILER])).toEqual([DEFAULT_TITILER]);
    });
});

describe('the server in use', () => {
    it('is the first while it answers', async () => {
        for (const ok of [true, 404, 401]) {   // a proxy with no /healthz still answers
            const { s, asked } = servers({ [A]: ok, [B]: true });
            expect(await s.check()).toBe(false);
            expect(s.active).toBe(A);
            expect(asked).toEqual([`${A}/healthz`]);
        }
    });

    it('is the first backup that answers when it does not, and the first again when the backup fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const up = { [A]: 503, [B]: false, [C]: true };
        const { s } = servers(up, [A, B, C]);
        s.onSwitch = vi.fn();
        expect(await s.check()).toBe(true);
        expect(s.active).toBe(C);
        expect(s.onSwitch).toHaveBeenCalledWith(C);
        expect(s.rewrite(TILE)).toBe(TILE.replace(A, C));
        Object.assign(up, { [A]: true, [B]: true, [C]: false });
        await s.check();
        expect(s.active).toBe(A);
        expect(s.rewrite(TILE)).toBe(TILE);
    });

    it('stays when nothing answers, or there is no backup', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { s } = servers({ [A]: false, [B]: false });
        expect(await s.check()).toBe(false);
        expect(s.active).toBe(A);
        const alone = servers({ [A]: false }, [A]);
        expect(await alone.s.check()).toBe(false);
        expect(alone.asked).toEqual([]);
    });

    it('is checked at the first tile, then only for failures that could be the server\'s, spaced out', async () => {
        vi.useFakeTimers();
        const { s, asked } = servers({ [A]: true, [B]: true });
        expect(s.transformRequest('https://elsewhere.org/1.png')).toBeUndefined();
        expect(asked).toHaveLength(0);
        expect(s.transformRequest(TILE)).toEqual({ url: TILE });
        s.transformRequest(TILE);
        await vi.advanceTimersByTimeAsync(0);
        s.transformRequest(TILE);
        expect(asked).toHaveLength(1);
        s.tileFailed(404);
        await vi.advanceTimersByTimeAsync(HEALTH_FRESH_MS * 2);
        expect(asked).toHaveLength(1);
        s.tileFailed(503); s.tileFailed(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toHaveLength(2);
        // failures just after a check that passed are looked into a little later
        s.tileFailed(503); s.tileFailed(503);
        await vi.advanceTimersByTimeAsync(HEALTH_FRESH_MS - 1);
        expect(asked).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(asked).toHaveLength(3);
    });
});

describe('a backup without the catalog\'s named colormaps', () => {
    const layer = { url: 'https://data.org/x.tif', band: { classes: [{ value: 1, 'color-hint': 'FF0000' }], classColormap: 'cover--x', nodata: 0 } };

    it('gets the classes\' colours', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const cat = new PortolanCatalog();
        cat.titilerUrl = A;
        cat.tileServers = servers({ [A]: 503, [B]: true }).s;
        const named = cat.rasterTileUrl(layer);
        expect(named).toContain('colormap_name=cover--x');
        expect(cat.tileServers.rewrite(named)).toBe(named);
        await cat.tileServers.check();
        const q = new URL(cat.tileServers.rewrite(named));
        expect(q.origin).toBe(B);
        expect(q.searchParams.get('colormap_name')).toBeNull();
        expect(JSON.parse(q.searchParams.get('colormap'))).toEqual({ 1: [255, 0, 0, 255] });
        expect(q.searchParams.get('nodata')).toBe('0');
    });

    it('gets every class in the data, as the name means, unless there are too many', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const many = (n) => Array.from({ length: n }, (_, value) => ({ value, color_hint: '00FF00' }));
        for (const [n, sent] of [[2, 2], [900, 1]]) {
            const { s } = servers({ [A]: 503, [B]: true });
            const url = `${TILE}&colormap_name=cover--x`;
            s.addInline(url, layer.band.classes, many(n));
            await s.check();
            expect(Object.keys(JSON.parse(new URL(s.rewrite(url)).searchParams.get('colormap')))).toHaveLength(sent);
        }
    });
});

describe('on the map', () => {
    it('draws every raster from these servers again after a switch, and nothing else', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { s, asked } = servers({ [A]: 503, [B]: true });
        const handlers = {};
        const sources = {
            cog: { type: 'raster', tiles: [TILE] },
            base: { type: 'raster', tiles: ['https://tiles.org/{z}.png'] },
            parks: { type: 'vector', url: 'pmtiles://x' },
        };
        const map = { on: (t, f) => { handlers[t] = f; }, getStyle: () => ({ sources, layers: [] }), getSource: (id) => sources[id], removeSource: vi.fn(), addSource: vi.fn() };
        followTileServers(map, s);
        handlers.error({ error: { status: 500 }, sourceId: 'base' });
        handlers.error({ error: new Error('a style error') });
        expect(asked).toEqual([]);
        handlers.error({ error: { status: 503 }, sourceId: 'cog' });
        await vi.waitFor(() => expect(map.addSource.mock.calls).toEqual([['cog', sources.cog]]));
    });

    it('puts a raster\'s layers back where they were', () => {
        const style = { sources: { s: { type: 'raster', tiles: ['old'], tileSize: 256 } }, layers: [{ id: 'base' }, { id: 'one', source: 's' }, { id: 'two', source: 's' }, { id: 'top', source: 'v' }] };
        const calls = [];
        const log = (n) => (...a) => calls.push([n, ...a]);
        redrawRaster({ getStyle: () => style, removeLayer: log('-layer'), removeSource: log('-source'), addSource: log('+source'), addLayer: log('+layer') }, 's', ['new']);
        expect(calls).toEqual([['-layer', 'one'], ['-layer', 'two'], ['-source', 's'], ['+source', 's', { type: 'raster', tiles: ['new'], tileSize: 256 }],
            ['+layer', style.layers[1], 'top'], ['+layer', style.layers[2], 'top']]);
    });

    it('fetches a colormap again from the backup', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { s, asked } = servers({ [A]: false, [B]: true });
        expect((await s.fetch('/colorMaps/reds')).status).toBe(200);
        expect(asked.at(-1)).toBe(`${B}/colorMaps/reds`);
        await expect(servers({ [A]: false, [B]: false }).s.fetch('/colorMaps/reds')).rejects.toThrow();
    });
});
