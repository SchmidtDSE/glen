import { describe, it, expect, vi } from 'vitest';
import { uploadsUrl, createUploadTable, columnList, UploadUnsupported, STORED_PATH, uploadLimitMs } from '../app/upload-table.js';

const PATH = 's3://glen-tiles/uploads/public/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.parquet';
const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const status = (n, text = '') => ({ ok: false, status: n, json: async () => ({}), text: async () => text });

describe('the uploads route beside an MCP endpoint (SchmidtDSE/geo-query#586)', () => {
    it('replaces the endpoint\'s last segment, mcp, with uploads', () => {
        expect(uploadsUrl('https://tpl.nrp-nautilus.io/api/mcp')).toBe('https://tpl.nrp-nautilus.io/api/uploads');
        expect(uploadsUrl('https://duckdb-mcp.nrp-nautilus.io/mcp/')).toBe('https://duckdb-mcp.nrp-nautilus.io/uploads');
        expect(uploadsUrl('https://host/mcp?x=1#y')).toBe('https://host/uploads');
    });

    it('gives none for an endpoint whose route it cannot guess', () => {
        expect(uploadsUrl('https://host/api/sql')).toBeNull();
        expect(uploadsUrl('worker:./worker.js')).toBeNull();
        expect(uploadsUrl('not a url')).toBeNull();
        expect(uploadsUrl('https://host/mcpx')).toBeNull();
    });
});

describe('a file stored on the query server', () => {
    it('PUTs the text with the connection\'s headers and gives the path, rows and columns', async () => {
        const fetchImpl = vi.fn(async () => ok({ path: PATH, rows: 12, columns: ['h0', 'h8', 'h10', 'feature', 'part', 'year'], existed: false }));
        let token = 'a';
        const upload = createUploadTable({ url: 'https://host/api/uploads', headers: () => ({ Authorization: `Bearer ${token}` }), fetchImpl });
        const out = await upload('{"type":"FeatureCollection","features":[]}');
        expect(out).toEqual({ path: PATH, rows: 12, columns: ['h0', 'h8', 'h10', 'feature', 'part', 'year'].map(name => ({ name, type: null })) });
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://host/api/uploads');
        expect(init).toMatchObject({ method: 'PUT', body: '{"type":"FeatureCollection","features":[]}' });
        expect(init.headers).toEqual({ Authorization: 'Bearer a', 'Content-Type': 'application/geo+json' });
        // the headers are read at each upload, so a visitor's new token is sent
        token = 'b';
        await upload('{"other":1}');
        expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe('Bearer b');
    });

    it('sends the same file once', async () => {
        const fetchImpl = vi.fn(async () => ok({ path: PATH, rows: 1, columns: [] }));
        const upload = createUploadTable({ url: 'https://host/uploads', fetchImpl });
        const [a, b] = await Promise.all([upload('{"x":1}'), upload('{"x":1}')]);
        expect(a).toBe(b);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('says once that a server has no store, and does not ask again', async () => {
        const fetchImpl = vi.fn(async () => status(404));
        const upload = createUploadTable({ url: 'https://host/uploads', fetchImpl });
        await expect(upload('{"x":1}')).rejects.toBeInstanceOf(UploadUnsupported);
        await expect(upload('{"y":2}')).rejects.toBeInstanceOf(UploadUnsupported);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const method = createUploadTable({ url: 'https://host/uploads', fetchImpl: async () => status(405) });
        await expect(method('{}')).rejects.toMatchObject({ name: 'UploadUnsupported' });
    });

    it('fails a file the server refuses, and tries it again next time', async () => {
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(status(413))
            .mockResolvedValueOnce(status(415, 'not GeoJSON or parquet'))
            .mockResolvedValueOnce(ok({ path: PATH, rows: 1, columns: [] }));
        const upload = createUploadTable({ url: 'https://host/uploads', fetchImpl });
        await expect(upload('{}')).rejects.toThrow(/larger than the server takes/);
        await expect(upload('{}')).rejects.toThrow(/HTTP 415: not GeoJSON or parquet/);
        await expect(upload('{}')).resolves.toMatchObject({ path: PATH });
    });

    it('gives up on a server that never answers, after one more try (SchmidtDSE/glen#734)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const hang = (url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
        const silent = vi.fn(hang);
        await expect(createUploadTable({ url: 'https://host/uploads', fetchImpl: silent, limitMs: 5 })('{}')).rejects.toThrow('the server did not answer in time');
        expect(silent).toHaveBeenCalledTimes(2);
        // a second try that is answered stores the file: another pod, say
        for (const first of [hang, async () => status(504), async () => { throw new TypeError('Failed to fetch'); }]) {
            const fetchImpl = vi.fn().mockImplementationOnce(first).mockResolvedValueOnce(ok({ path: PATH, rows: 1, columns: [] }));
            await expect(createUploadTable({ url: 'https://host/uploads', fetchImpl, limitMs: 5 })('{}')).resolves.toMatchObject({ path: PATH });
        }
        warn.mockRestore();
        expect(uploadLimitMs('{}')).toBe(70_000);
        expect(uploadLimitMs('x'.repeat(20_000_000))).toBe(260_000);
    });

    it('refuses a path it could not put in SQL safely', async () => {
        for (const path of ["s3://b/uploads/x'; DROP.parquet", 'https://b/x.parquet', 's3://b/x.csv', '']) {
            const upload = createUploadTable({ url: 'https://host/uploads', fetchImpl: async () => ok({ path, rows: 1 }) });
            await expect(upload('{}')).rejects.toThrow(/no usable path/);
        }
        expect(STORED_PATH.test(PATH)).toBe(true);
    });

    it('reads the columns as names, objects or a map', () => {
        expect(columnList(['a'])).toEqual([{ name: 'a', type: null }]);
        expect(columnList([{ name: 'a', type: 'BIGINT' }, 7])).toEqual([{ name: 'a', type: 'BIGINT' }]);
        expect(columnList({ a: 'VARCHAR' })).toEqual([{ name: 'a', type: 'VARCHAR' }]);
        expect(columnList(null)).toEqual([]);
    });
});
