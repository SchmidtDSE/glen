/**
 * upload-table.js — A visitor's file stored once on the query server, for
 * later queries to read by path (SchmidtDSE/geo-query#586).
 *
 * geo-query's `PUT /uploads` takes a GeoJSON, GeoParquet or parquet file as
 * the request body, with the caller's bearer token, and converts it to a
 * parquet file in the server's private tile bucket under the token's own
 * prefix. Polygons become one row per H3 res-10 cell (h0, h8, h10, `feature`,
 * `part` and the file's columns, no geometry); points keep their geometry and
 * gain h0, h8 and h10. Queries then read it with `read_parquet('<path>')`, so
 * the report sends a short path with every query instead of the area's cells
 * (SchmidtDSE/glen#585), and the chat's uploads stay off the public bucket.
 *
 * Only servers with a private tile bucket and upload keys have the route; a
 * server without it answers 404 or 405, and callers then do what they did
 * before. The route sits beside the server's MCP endpoint: `…/mcp` becomes
 * `…/uploads`, which for an app behind its own proxy is `/api/uploads`.
 */

/** The server has no upload store, so callers keep their own way. */
export class UploadUnsupported extends Error {
    constructor(message) {
        super(message);
        this.name = 'UploadUnsupported';
    }
}

/**
 * The upload route beside an MCP endpoint: `https://host/api/mcp` →
 * `https://host/api/uploads`, `https://host/mcp/` → `https://host/uploads`.
 * Null for a URL that does not end in `mcp`, whose uploads route cannot be
 * guessed (give the server's `uploads_url` instead).
 * @param {string} mcpUrl
 * @returns {string|null}
 */
export function uploadsUrl(mcpUrl) {
    let u;
    try { u = new URL(mcpUrl); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const m = u.pathname.match(/^(.*\/)mcp\/?$/);
    if (!m) return null;
    u.pathname = `${m[1]}uploads`;
    u.search = '';
    u.hash = '';
    return u.href;
}

/**
 * A stored file's path, checked before it goes into SQL as a quoted literal:
 * an s3:// URL of a .parquet file, with no quote or space in it.
 */
export const STORED_PATH = /^s3:\/\/[A-Za-z0-9._-]+\/[A-Za-z0-9._\-/=]+\.parquet$/;

/** The response's columns as `{name, type}`, from names, objects or a name → type map. */
export function columnList(columns) {
    if (Array.isArray(columns)) {
        return columns.map(c => (typeof c === 'string' ? { name: c, type: null }
            : c && typeof c.name === 'string' ? { name: c.name, type: c.type ?? null } : null)).filter(Boolean);
    }
    if (columns && typeof columns === 'object') return Object.entries(columns).map(([name, type]) => ({ name, type: type ?? null }));
    return [];
}

/**
 * How long one try at sending a file may take: a minute, and 10 s more per
 * MB for a slow connection. Without a limit, a server that takes the file and
 * never answers leaves it storing for good (SchmidtDSE/glen#734).
 */
export const uploadLimitMs = (text) => 60_000 + Math.ceil(text.length / 1e6) * 10_000;

/**
 * PUT a file, trying once more when no answer comes in time, the connection
 * fails, or a proxy says that its server did not answer. Stores name a file
 * by its content, so sending it twice stores it once.
 */
export async function putFile(fetchImpl, url, { headers, body }, limitMs = uploadLimitMs(body)) {
    const put = () => fetchImpl(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(limitMs) });
    try {
        const res = await put();
        if (![502, 503, 504].includes(res.status)) return res;
    } catch (err) {
        console.warn('[upload] Trying again:', err?.message || err);
    }
    try {
        return await put();
    } catch (err) {
        throw err?.name === 'TimeoutError' ? new Error('the server did not answer in time') : err;
    }
}

/** How many files the store remembers, so the same file is not sent twice. */
const REMEMBERED = 4;

/**
 * A function that stores a file's text on the server and resolves to
 * `{ path, rows, columns }`. The same text given again resolves to the same
 * result without sending it (the server also keeps one copy per file). A
 * server without the route throws UploadUnsupported, then and on every later
 * call without asking again.
 *
 * @param {Object} opts
 * @param {string} opts.url - the server's uploads route
 * @param {() => Object} [opts.headers] - the MCP connection's headers now, with its token
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {number} [opts.limitMs] - the time for one try, by default uploadLimitMs
 * @returns {(text: string) => Promise<{path: string, rows: number, columns: {name: string, type: ?string}[]}>}
 */
export function createUploadTable({ url, headers = () => ({}), fetchImpl = (...a) => fetch(...a), limitMs }) {
    const done = new Map();   // text → its upload, most recent last
    let unsupported = null;
    const send = async (text) => {
        const res = await putFile(fetchImpl, url, {
            headers: { ...(headers() || {}), 'Content-Type': 'application/geo+json' },
            body: text,
        }, limitMs);
        if (res.status === 404 || res.status === 405 || res.status === 501) {
            unsupported = new UploadUnsupported(`${url} does not store uploads (HTTP ${res.status})`);
            throw unsupported;
        }
        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(res.status === 413 ? 'the file is larger than the server takes'
                : `HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
        }
        const body = await res.json();
        if (!STORED_PATH.test(body?.path || '')) throw new Error('the server gave no usable path for the file');
        return { path: body.path, rows: Number(body.rows) || 0, columns: columnList(body.columns) };
    };
    return function uploadTable(text) {
        if (unsupported) return Promise.reject(unsupported);
        if (done.has(text)) return done.get(text);
        const p = send(text);
        done.set(text, p);
        p.catch(() => done.delete(text));
        while (done.size > REMEMBERED) done.delete(done.keys().next().value);
        return p;
    };
}
