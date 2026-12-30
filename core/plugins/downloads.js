/**
 * downloads.js — glen core plugin: `offer_download`, which puts CSV and
 * GeoJSON buttons under the agent's answer when the user asks for a file
 * (SchmidtDSE/glen#464, SchmidtDSE/glen#741).
 *
 * An agent runs many queries for one answer, so nothing is offered for a query
 * as such: only for the SQL the agent names when asked for the data, and only
 * once the turn has ended.
 *
 * The model sees at most 50 rows of a query. A button runs the SQL through the
 * app's `query` tool (another plugin's, such as plugins/mcp.js), with the
 * call's S3 endpoint and scope, and writes the file in the browser, so the
 * rows never pass through the model. A download holds at most `max_rows` rows
 * (100,000 by default) and says so when the result had more.
 *
 *   "plugins": [
 *     { "url": "…/core/plugins/mcp.js", "options": { … } },
 *     { "url": "…/core/plugins/downloads.js", "options": { "max_rows": 100000 } }
 *   ]
 *
 * The buttons need glen-harness v0.6.0 or later (ChatUI.addResultAction).
 */

import { runQuery } from '../run-query.js';
import { exportGuard, restrictedIn } from '../restricted-data.js';
import { fillSqlArgs, scopeOf } from '../../app/scope.js';

/** The rows of the app's `query` tool, with the S3 arguments a call named. */
const fetcher = (tools, lib, args) => lib.rowFetcher(tools.tools.get('query'), (sql, extra) => runQuery(tools, sql, extra),
    { s3_endpoint: args?.s3_endpoint, s3_scope: args?.s3_scope });

/**
 * The tool, and what it has offered: the SQL as given → the SQL to run (its
 * tokens filled in when it was offered) and whether it has a geometry.
 *
 * @param {Object} deps
 * @param {Object} deps.ctx - the plugin context
 * @param {Object} deps.lib - app/query-download.js
 * @param {number} deps.limit
 * @param {string[]} [deps.restricted] - titles of datasets whose terms allow no download
 * @returns {{tool: Object, offers: Map<string, {sql: string, geometry: boolean}>}}
 */
export function createOfferTool({ ctx, lib, limit, restricted = [] }) {
    const offers = new Map();
    const guard = exportGuard(ctx);
    const tool = {
        name: 'offer_download',
        description: 'Put download buttons (CSV, and GeoJSON when the result has a GEOMETRY column) under your answer, for the rows of one SELECT. '
            + 'Call it only when the user asks to download, export or save data, once for each file they want, never on your own initiative. '
            + `The file has every row, not only those you see, up to ${limit.toLocaleString('en-US')}. The SELECT need not have been run before: give the columns the user would want, with no LIMIT unless they asked for one. `
            + 'The buttons appear when you finish your answer, so mention them there and write no link.'
            + (restricted.length ? ` The terms of ${restricted.join(' and ')} do not allow downloading ${restricted.length > 1 ? 'their' : 'its'} records, only a summary such as counts or areas by group.` : ''),
        inputSchema: {
            type: 'object',
            properties: {
                sql: { type: 'string', description: 'The SELECT whose rows the file holds.' },
                title: { type: 'string', description: 'What the file holds, in a few words, shown beside the buttons.' },
                s3_endpoint: { type: 'string', description: 'Only when `query` needed one for this data: the same value.' },
                s3_scope: { type: 'string', description: 'As s3_endpoint.' },
            },
            required: ['sql', 'title'],
        },
        execute: async (args = {}) => {
            const given = args.sql;
            if (typeof given !== 'string' || !given.trim()) return 'Error: give the SELECT whose rows the file should hold as `sql`.';
            offers.delete(given);
            if (!ctx.tools.tools?.get?.('query')) return 'Error: the query tool is not available now, so no file can be made. Tell the user so.';
            try {
                const { sql } = fillSqlArgs(scopeOf(ctx), { sql: given });
                guard?.({ sql });
                const { columns, geometry } = await lib.describeQuery(fetcher(ctx.tools, lib, args), sql);
                if (!columns.length) return 'Error: the query has no columns.';
                offers.set(given, { sql, geometry: !!geometry });
                return `Download buttons for ${geometry ? 'CSV and GeoJSON' : 'CSV'} will appear under your answer. Columns: ${columns.map(c => c.column_name).join(', ')}.`
                    + (geometry ? '' : ' There is no GEOMETRY column, so no GeoJSON.');
            } catch (err) {
                return `Error: ${err?.message || err}`;
            }
        },
    };
    return { tool, offers };
}

/**
 * The buttons for one offer_download result, or null for anything else.
 *
 * @param {Object} result - a tool result as ChatUI shows it
 * @param {Object} deps
 * @param {Object} deps.tools - the tool registry
 * @param {Map} deps.offers - from createOfferTool
 * @param {Object} deps.lib - app/query-download.js
 * @param {Document} deps.doc
 * @param {(text: string, filename: string, mime: string) => void} deps.save
 * @param {number} [deps.limit]
 * @param {() => Date} [deps.now]
 * @returns {Element[]|null}
 */
export function downloadButtons(result, { tools, offers, lib, doc, save, limit, now = () => new Date() }) {
    if (result?.name !== 'offer_download' || result.success === false) return null;
    const offer = offers.get(result.args?.sql);
    if (!offer || !tools.tools?.get?.('query')) return null;
    const fetchRows = fetcher(tools, lib, result.args);
    const title = String(result.args.title || '').trim() || 'query results';
    const name = doc.createElement('span');
    name.className = 'download-title';
    name.textContent = title;
    const note = doc.createElement('span');
    note.className = 'download-note';
    note.setAttribute('role', 'status');

    const button = (kind, label) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'download-button';
        b.textContent = label;
        b.title = `Download as ${label}: ${title}`;
        b.addEventListener('click', async () => {
            if (b.disabled) return;
            b.disabled = true;
            note.textContent = 'Preparing…';
            const opts = limit ? { limit } : {};
            const handOver = canHandOver(tools, result.args);
            let res = await lib.buildDownload(fetchRows, offer.sql, kind, handOver ? { ...opts, maxBytes: HAND_OVER_BYTES } : opts);
            if (res.tooLarge) {
                note.textContent = 'A large result: saving it as a file…';
                const file = await saveOnServer(tools, offer.sql, kind, title);
                if (file?.refused) {
                    note.textContent = file.refused;
                    return;
                }
                if (file) {
                    b.disabled = false;
                    const a = doc.createElement('a');
                    a.href = file.url;
                    a.target = '_blank';
                    a.rel = 'noopener';
                    a.textContent = `Download the ${label} file${file.rows ? ` (${file.rows})` : ''}`;
                    note.replaceChildren(a, `. ${file.signedIn ? 'Only people signed in to this app' : 'Anyone with this link'} can open it${file.expires ? `; it expires in ${file.expires}` : ''}.`);
                    return;
                }
                note.textContent = 'Preparing…';
                res = await lib.buildDownload(fetchRows, offer.sql, kind, opts);
            }
            b.disabled = false;
            if (!res.ok) {
                note.textContent = res.error;
                return;
            }
            save(res.text, `${fileStem(now())}.${res.ext}`, res.mime);
            const n = res.rows.toLocaleString('en-US');
            note.textContent = res.truncated
                ? `The first ${n} rows; the result has more.`
                : `${n} ${res.rows === 1 ? 'row' : 'rows'}.`;
        });
        return b;
    };
    return [name, button('csv', 'CSV'), ...(offer.geometry ? [button('geojson', 'GeoJSON')] : []), note];
}

/**
 * The largest result, as JSON, that a file is built from in the page where the
 * server can save it instead. geo-query answers in a table padded to its
 * widest cell, three times the data, so 44 MB took two minutes to arrive when
 * the server saved the same rows in 2 s.
 */
export const HAND_OVER_BYTES = 5e6;

/**
 * Whether this result can go to the server's export tool: the tool is on the
 * server that `query` is on, and the call named no S3 endpoint of its own,
 * which the tool does not take.
 */
export function canHandOver(tools, args = {}) {
    const tool = tools.tools?.get?.('export_results');
    return !!tool && tool.mcpClient === tools.tools.get('query')?.mcpClient
        && !Object.entries(args || {}).some(([k, v]) => k.startsWith('s3_') && v);
}

/**
 * Save a query's result with the server's export tool (geo-query's
 * export_results, SchmidtDSE/geo-query#388).
 * @returns {Promise<{url: string, signedIn: boolean, rows: ?string, expires: ?string}|{refused: string}|null>}
 *   `refused` when the data's terms do not allow it; null when the tool fails
 *   or refuses for another reason, as for an app with private data
 */
export async function saveOnServer(tools, sql, format, title = 'query results') {
    const res = await tools.execute('export_results', { sql, format, title }).catch(() => null);
    const text = res?.success && typeof res.result === 'string' ? res.result : '';
    if (/\bterms do not allow downloads\b/.test(text)) return { refused: text.replace(/^SQL Error:\s*/, '') };
    const url = /^Saved\b[^\n]*?(https?:\/\/[^\s<>"]+)/.exec(text)?.[1];
    if (!url) return null;
    // a private app's file is served behind its sign-in (SchmidtDSE/geo-query#388)
    return { url, signedIn: /\bonly people signed in\b/i.test(text), rows: /^Saved ([\d,]+ rows?)/.exec(text)?.[1] ?? null, expires: /expires in ([^.\n]+)/.exec(text)?.[1] ?? null };
}

/**
 * What `query` says of files. It says outright what offer_download replaces: a
 * server's own description tells the model to write files (with COPY, or with
 * geo-query's export_results, SchmidtDSE/geo-query#388), and a milder note
 * lost to it.
 * @param {number} limit
 * @param {boolean} [exportTool] - whether the server has export_results
 */
export function downloadsNote(limit, exportTool = false) {
    const n = limit.toLocaleString('en-US');
    return '## Giving the user data\n\nWhen the user asks to export, download or save data, call offer_download with a SELECT that returns it. '
        + `In this app, do not ${exportTool ? 'call export_results or write a file with COPY' : 'write a file with COPY'} for that. `
        + (exportTool ? `Use export_results only when they need more than ${n} rows, another format, or a link to share.`
            : `When they need more than ${n} rows, offer a filtered or summarised result, or several smaller ones.`);
}

/** The same in export_results' own description, which asks to be used for any file. */
export function exportToolNote(limit) {
    return 'In this app, offer_download gives the user a CSV or GeoJSON file, so do not use this tool for one. '
        + `Use it only for more than ${limit.toLocaleString('en-US')} rows, another format, or a link to share.`;
}

/** "query-2026-11-24-1830": the file name, from the time of the download. */
export function fileStem(date) {
    const p = (n) => String(n).padStart(2, '0');
    return `query-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

/** Offer text as a file to save. */
export function saveText(text, filename, mime, doc = document) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

const plugin = {
    name: 'downloads',

    async setup(ctx, options = {}) {
        // the app's one switch for taking data away, the server's export tool with it (plugins/mcp.js)
        if (ctx.config?.downloads === false) return;
        const lib = await import('../../app/query-download.js');
        const limit = Number.isFinite(options.max_rows) && options.max_rows > 0 ? Math.floor(options.max_rows) : lib.DOWNLOAD_ROW_LIMIT;
        ctx.onReady?.(({ ui }) => {
            if (!ui) return; // no chat, so no query results to download
            if (typeof ui.addResultAction !== 'function') {
                console.warn('[downloads] This glen-harness has no ChatUI.addResultAction (v0.6.0 or later); no download buttons.');
                return;
            }
            const doc = typeof document !== 'undefined' ? document : null;
            if (!doc) return;
            const { tool, offers } = createOfferTool({ ctx, lib, limit, restricted: restrictedIn(ctx).map(d => d.title) });
            ctx.tools.registerLocal(tool);
            ctx.addToolNote?.('query', (has) => downloadsNote(limit, has('export_results')));
            ctx.addToolNote?.('export_results', exportToolNote(limit));
            // The chat asks for a result's buttons twice: in the steps as the
            // agent works, and under the answer once the turn has ended. Only
            // the second is an offer to the user.
            ui.addResultAction((result) => (ui.currentTurn ? null : downloadButtons(result, {
                tools: ctx.tools, offers, lib, doc, limit, save: (text, name, mime) => saveText(text, name, mime, doc),
            })));
        });
    },
};

export default plugin;
