/**
 * restricted-data.js — The app's collections whose terms do not allow
 * downloading their records, for the download buttons (plugins/downloads.js)
 * and the agent's export tool (plugins/mcp.js) alike. The collections' STAC
 * is what says so (`"glen:download": false`, app/download-terms.js).
 */

import { withAbsoluteHrefs } from './portolan.js';
import { datasetRead, readsRows, restrictedDatasets } from '../app/download-terms.js';

/**
 * None in an app that says its readers may save any of its data
 * (`"downloads": "private"`). The app says so itself: a wrong guess would
 * offer restricted data in a public app.
 */
export function restrictedIn(ctx) {
    if (ctx.config?.downloads === 'private') return [];
    return restrictedDatasets((ctx.catalog?.getAll?.() || []).map(d => withAbsoluteHrefs(d._rawStac, d.url)), ctx.config?.s3_sources);
}

/**
 * A check on the arguments of a server's `export_results` call: it throws,
 * telling the agent why, when the SQL gives a restricted dataset's own rows.
 * Null when the app has no such dataset.
 * @returns {((args: Object) => void)|null}
 */
export function exportGuard(ctx) {
    const restricted = restrictedIn(ctx);
    if (!restricted.length) return null;
    return (args) => {
        for (const sql of [args?.sql, args?.sql_query]) {
            if (typeof sql !== 'string' || !readsRows(sql)) continue;
            const d = datasetRead(sql, restricted, ctx.config?.s3_sources);
            if (d) {
                throw new Error(`Not exported: this reads the records of ${d.title}, whose terms do not allow downloads. `
                    + 'Tell the user so. Its records may be shown in the chat, and a summary, such as counts or areas by group, may be exported.');
            }
        }
    };
}
