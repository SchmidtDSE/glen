/**
 * download-terms.js — Datasets whose terms do not allow downloading their
 * records (SchmidtDSE/geo-query#388).
 *
 * A STAC collection says so with `"glen:download": false`. The page then
 * offers no download of a query's result when it is the dataset's own rows; a
 * summary of it, such as counts or areas by country, may still be downloaded.
 * This respects a provider's terms. It is not access control: the rows are in
 * the chat for whoever can ask for them. An app behind a sign-in may set it
 * aside with `"downloads": "private"` (plugins/downloads.js).
 *
 * Two readings of a query decide, and either can say no:
 *   - `readsRows` here, for every collection the app loads. It is crude: SQL
 *     with no GROUP BY and no aggregate function anywhere gives rows.
 *   - geo-query's `POST /exports/check`, which parses the SQL, for the public
 *     collections that server knows.
 */

import { DEFAULT_S3_SOURCES, rewriteHref, routeHint } from './stac-details.js';

/** Aggregate functions, by name: DuckDB's common ones and the spatial extension's. */
const AGGREGATE = /\b(count(?:_if|_star)?|sum(?:_no_overflow)?|fsum|avg|mean|favg|min|max|min_by|max_by|arg_min|arg_max|median|mode|mad|std(?:dev)?(?:_pop|_samp)?|var(?:iance|_pop|_samp)|quantile(?:_cont|_disc)?|percentile_(?:cont|disc)|approx_\w+|list|array_agg|string_agg|group_concat|listagg|first|last|any_value|histogram|entropy|kurtosis|skewness|corr|covar_\w+|regr_\w+|product|geomean|bool_and|bool_or|bit_\w+|st_\w+_agg)\s*\(/gi;

/** SQL without its comments, and with every string and quoted name emptied; and the strings. */
function splitSql(sql) {
    const strings = [];
    const code = String(sql || '').replace(/'((?:[^']|'')*)'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => {
        if (s !== undefined) { strings.push(s.replace(/''/g, "'")); return "''"; }
        return m[0] === '"' ? '""' : ' ';
    });
    return { code, strings };
}

/** Where the bracket opened at `open` closes. */
function closing(code, open) {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
        if (code[i] === '(') depth++;
        else if (code[i] === ')' && --depth === 0) return i;
    }
    return code.length;
}

/**
 * Whether a query gives rows rather than a summary: no GROUP BY and no
 * aggregate function anywhere. A window function (`… OVER`) keeps every row,
 * so it does not count.
 * @param {string} sql
 */
export function readsRows(sql) {
    const { code } = splitSql(sql);
    if (/\bgroup\s+by\b/i.test(code)) return false;
    for (const m of code.matchAll(AGGREGATE)) {
        let rest = code.slice(closing(code, m.index + m[0].length - 1) + 1);
        const filter = /^\s*filter\s*\(/i.exec(rest);
        if (filter) rest = rest.slice(closing(rest, filter[0].length - 1) + 1);
        if (!/^\s*over\b/i.test(rest)) return false;
    }
    return true;
}

const fixed = (path) => path.split(/[*?[]/)[0];

/** Whether a string in the SQL names a file, or a folder or glob holding it. Either may be a glob. */
function names(literal, asset) {
    if (!literal.includes('://')) return false;
    if (/[*?[]/.test(literal)) return fixed(asset).startsWith(fixed(literal)) || fixed(literal).startsWith(fixed(asset));
    return asset.startsWith(literal) || (fixed(asset) !== asset && literal.startsWith(fixed(asset)));
}

/**
 * The collections whose rows the app may not offer as files.
 * @param {Array<{id: string, title?: string, assets?: Object}>} collections - raw STAC, with absolute hrefs
 * @param {Object[]} [s3Sources] - the app's `s3_sources`
 * @returns {{id: string, title: string, paths: string[]}[]}
 */
export function restrictedDatasets(collections, s3Sources = null) {
    const sources = [...(s3Sources || []), ...DEFAULT_S3_SOURCES];
    return collections.filter(c => c?.['glen:download'] === false).map(c => ({
        id: c.id,
        title: c.title || c.id,
        paths: Object.values(c.assets || {}).filter(a => a?.href)
            .flatMap(a => [rewriteHref(a.href, sources), routeHint(a.href)?.path]).filter(Boolean),
    }));
}

/** The first of these datasets a query reads, or null. */
export function datasetRead(sql, datasets, s3Sources = null) {
    if (!datasets.length) return null;
    const sources = [...(s3Sources || []), ...DEFAULT_S3_SOURCES];
    const strings = splitSql(sql).strings.flatMap(s => [rewriteHref(s, sources), routeHint(s)?.path]).filter(Boolean);
    return datasets.find(d => d.paths.some(p => strings.some(s => names(s, p)))) || null;
}

/** The check's route beside an MCP endpoint: `https://host/api/mcp` → `https://host/api/exports/check`. */
export function exportCheckUrl(mcpUrl) {
    try {
        const u = new URL(mcpUrl);
        const m = /^(.*\/)mcp\/?$/.exec(u.pathname);
        return m ? `${u.origin}${m[1]}exports/check` : null;
    } catch { return null; }
}

/**
 * Ask geo-query whether a query's result may be downloaded. True unless the
 * server says no: one without the route, or an app whose proxy does not pass
 * it, leaves the page's own reading to decide.
 * @param {Object} opts
 * @param {string} opts.url
 * @param {() => Object} [opts.headers] - the MCP connection's headers now, with its token
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {(sql: string) => Promise<boolean>}
 */
export function createExportCheck({ url, headers = () => ({}), fetchImpl = (...a) => fetch(...a) }) {
    return async (sql) => {
        try {
            const res = await fetchImpl(url, {
                method: 'POST',
                headers: { ...(headers() || {}), 'Content-Type': 'application/json' },
                body: JSON.stringify({ sql }),
            });
            return !res.ok || (await res.json())?.allowed !== false;
        } catch { return true; }
    };
}
