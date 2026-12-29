/**
 * downloads.js — glen core plugin: buttons under each `query` result in the
 * chat that download its rows as CSV or GeoJSON (SchmidtDSE/glen#464).
 *
 * The model sees at most 50 rows of a query. A button re-runs the same SQL
 * through the app's `query` tool (another plugin's, such as plugins/mcp.js),
 * with the call's S3 endpoint and scope, and writes the file in the browser,
 * so the rows never pass through the model. A download holds at most
 * `max_rows` rows (100,000 by default) and says so when the result had more.
 *
 *   "plugins": [
 *     { "url": "…/core/plugins/mcp.js", "options": { … } },
 *     { "url": "…/core/plugins/downloads.js", "options": { "max_rows": 100000 } }
 *   ]
 *
 * The agent hears of the buttons in the `query` tool's description (SchmidtDSE/glen#716).
 *
 * GeoJSON needs a GEOMETRY column in the result; the button says so when there
 * is none. The buttons need glen-harness v0.6.0 or later (ChatUI.addResultAction).
 */

import { runQuery } from '../run-query.js';
import { withAbsoluteHrefs } from '../portolan.js';
import { datasetRead, readsRows, restrictedDatasets } from '../../app/download-terms.js';

/**
 * The buttons for one tool result, or null when it is not a query with rows.
 *
 * @param {Object} result - a tool result as ChatUI shows it
 * @param {Object} deps
 * @param {Object} deps.tools - the tool registry
 * @param {Object} deps.lib - app/query-download.js
 * @param {Document} deps.doc
 * @param {(text: string, filename: string, mime: string) => void} deps.save
 * @param {number} [deps.limit]
 * @param {() => Date} [deps.now]
 * @param {(sql: string) => boolean|Promise<boolean>} [deps.mayDownload] - whether
 *   the data's terms allow it. False gives no buttons; while a promise is
 *   pending they are hidden, and they are taken away when it says no.
 * @returns {Element[]|null}
 */
export function downloadButtons(result, { tools, lib, doc, save, limit, now = () => new Date(), mayDownload = () => true }) {
    if (!lib.isDownloadable(result)) return null;
    const allowed = mayDownload(result.sqlQuery);
    if (allowed === false) return null;
    const queryTool = tools.tools?.get?.('query');
    if (!queryTool) return null;
    const fetchRows = lib.rowFetcher(queryTool, (sql, extra) => runQuery(tools, sql, extra), result.args || {});
    const note = doc.createElement('span');
    note.className = 'download-note';
    note.setAttribute('role', 'status');

    const button = (kind, label) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'download-button';
        b.textContent = label;
        b.title = `Download every row of this query as ${label}`;
        b.addEventListener('click', async () => {
            if (b.disabled) return;
            b.disabled = true;
            note.textContent = 'Preparing…';
            const opts = limit ? { limit } : {};
            const handOver = canHandOver(tools, result.args);
            let res = await lib.buildDownload(fetchRows, result.sqlQuery, kind, handOver ? { ...opts, maxBytes: HAND_OVER_BYTES } : opts);
            if (res.tooLarge) {
                note.textContent = 'A large result: saving it as a file…';
                const file = await saveOnServer(tools, result.sqlQuery, kind);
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
                res = await lib.buildDownload(fetchRows, result.sqlQuery, kind, opts);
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
    const els = [button('csv', 'CSV'), button('geojson', 'GeoJSON'), note];
    if (typeof allowed?.then === 'function') {
        for (const el of els) el.style.display = 'none';
        allowed.then((yes) => {
            for (const el of els) el.style.display = '';
            if (yes) return;
            // the bar the chat put them in goes too, with its label
            (els[0].closest('.tool-result-actions') || note).remove();
            for (const el of els) el.remove();
        });
    }
    return els;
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
export async function saveOnServer(tools, sql, format) {
    const res = await tools.execute('export_results', { sql, format, title: 'query results' }).catch(() => null);
    const text = res?.success && typeof res.result === 'string' ? res.result : '';
    if (/\bterms do not allow downloads\b/.test(text)) return { refused: text.replace(/^SQL Error:\s*/, '') };
    const url = /^Saved\b[^\n]*?(https?:\/\/[^\s<>"]+)/.exec(text)?.[1];
    if (!url) return null;
    // a private app's file is served behind its sign-in (SchmidtDSE/geo-query#388)
    return { url, signedIn: /\bonly people signed in\b/i.test(text), rows: /^Saved ([\d,]+ rows?)/.exec(text)?.[1] ?? null, expires: /expires in ([^.\n]+)/.exec(text)?.[1] ?? null };
}

/**
 * What the agent is told of the buttons, in the `query` tool's description.
 * It says outright what they replace: a server's own description tells the
 * model to write files (with COPY, or with geo-query's export_results,
 * SchmidtDSE/geo-query#388), and a milder note lost to it.
 * @param {number} limit
 * @param {boolean} [exportTool] - whether the server has export_results
 * @param {string[]} [restricted] - titles of datasets whose terms allow no download
 */
export function downloadsNote(limit, exportTool = false, restricted = []) {
    const n = limit.toLocaleString('en-US');
    return `## Giving the user data\n\nIn this app, do not ${exportTool ? 'call export_results or write a file with COPY' : 'write a file with COPY'} when the user asks to export, download or save data. `
        + 'Under each result of this tool the user already has CSV and GeoJSON buttons, which download all of that query\'s rows '
        + `(up to ${n}), not only those you see. If a result in this conversation already holds what they want, point them to its buttons; `
        + 'otherwise run a SELECT that returns it, then point them to the buttons under it. GeoJSON needs a GEOMETRY column. '
        + (exportTool ? `Use export_results only when they need more than ${n} rows, another format, or a link to share.`
            : `When they need more than ${n} rows, offer a filtered or summarised result, or several smaller ones.`)
        + (restricted.length ? ` The terms of ${restricted.join(' and ')} do not allow downloading ${restricted.length > 1 ? 'their' : 'its'} records, so a result that lists them has no buttons: `
            + 'say so if asked. A summary, such as counts or areas by country, has them.' : '');
}

/** The same in export_results' own description, which asks to be used for any file. */
export function exportToolNote(limit) {
    return 'In this app, each `query` result already has CSV and GeoJSON buttons for the user, so do not use this tool for a file they can make: '
        + `point them to the buttons. Use it only for more than ${limit.toLocaleString('en-US')} rows, another format, or a link to share.`;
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
            const s3Sources = ctx.config?.s3_sources;
            // A private app's readers may save any of its data, as geo-query lets
            // them (SchmidtDSE/geo-query#671). The app says so itself: a wrong
            // guess would offer restricted data in a public app.
            const restricted = ctx.config?.downloads === 'private' ? [] : restrictedDatasets((ctx.catalog?.getAll?.() || []).map(d => withAbsoluteHrefs(d._rawStac, d.url)), s3Sources);
            const asked = new Map();   // a result's buttons are made twice, under it and under the answer
            const mayDownload = (sql) => {
                if (!datasetRead(sql, restricted, s3Sources)) return true;
                if (readsRows(sql)) return false;
                if (!ctx.checkExport) return true;
                if (!asked.has(sql)) asked.set(sql, ctx.checkExport(sql));
                return asked.get(sql);
            };
            ctx.addToolNote?.('query', (has) => downloadsNote(limit, has('export_results'), restricted.map(d => d.title)));
            ctx.addToolNote?.('export_results', exportToolNote(limit));
            ui.addResultAction((result) => downloadButtons(result, {
                tools: ctx.tools, lib, doc, limit, mayDownload, save: (text, name, mime) => saveText(text, name, mime, doc),
            }));
        });
    },
};

export default plugin;
