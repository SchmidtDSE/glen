/**
 * plugins/sdm.js — An SDM tab: species distribution models fitted on the
 * hexsdm MCP server, from GBIF or OBIS records or an uploaded file of points
 * (SchmidtDSE/glen#585).
 *
 * Written only against the extension API (docs/design/v5-extensions.md):
 * the server's tools through `ctx.callTool`, so the app lists the SDM server
 * in the `mcp` plugin's `servers` and the agent can fit models too; SQL
 * through `ctx.query`; a tab through `ctx.addTab`; uploaded points from the
 * uploads plugin's `geojson-read`. Nothing here names an app's data: the
 * datasets come from the options, and a comparison whose dataset is not
 * given is left out.
 *
 *   {
 *     "url": ".../core/plugins/sdm.js",
 *     "options": {
 *       "label": "SDM",
 *       "methods_url": "https://schmidtdse.github.io/hexsdm/",
 *       "gbif": { "index": "s3://…/species-h0-index.parquet", "hex": "s3://…/hex/h0=*\/data_0.parquet" },
 *       "obis": { "hex": "s3://…" },                        // offers marine species
 *       "land": "s3://…/hex/h0=*\/data_0.parquet",           // land cells, to warn of offshore species
 *       "iucn": { "hex": "…", "index": "…", "taxonomy": "…" },
 *       "protected_areas": [{ "label": "WDPA", "hex": "s3://…" }],
 *       "protected_label": "In protected areas or OECMs"
 *     }
 *   }
 */

import { SdmTab } from '../../app/sdm-tab.js';
import { parseLinkSpec } from '../../app/sdm.js';
import { loadH3 } from '../../app/h3-grid.js';
import { updateLink, linkParams } from '../../app/link-state.js';
import { glenStylesheets } from '../boot.js';

/** The page link's key for a fitted request. */
export const SDM_LINK_KEY = 'sdm';

/** The options with the dataset blocks checked: a block missing a path is dropped. */
export function sdmOptions(options = {}) {
    const has = (o, keys) => o && typeof o === 'object' && keys.every(k => typeof o[k] === 'string' && o[k]);
    return {
        label: typeof options.label === 'string' && options.label.trim() ? options.label.trim() : 'SDM',
        methods_url: /^https:\/\//.test(options.methods_url || '') ? options.methods_url : null,
        server_url: typeof options.server_url === 'string' ? options.server_url : null,
        gbif: has(options.gbif, ['index', 'hex']) ? options.gbif : null,
        obis: has(options.obis, ['hex']) ? options.obis : null,
        land: typeof options.land === 'string' && options.land ? options.land : null,
        iucn: has(options.iucn, ['hex', 'index', 'taxonomy']) ? options.iucn : null,
        protected_areas: (options.protected_areas || []).filter(p => has(p, ['hex'])),
        protected_label: typeof options.protected_label === 'string' ? options.protected_label : null,
    };
}

/**
 * What the agent hears of the tab, with fit_sdm (SchmidtDSE/glen#716).
 * @param {string} label - the tab's name on the page
 * @param {Object} o - sdmOptions
 * @param {boolean} uploads - whether the page takes uploads
 */
export function sdmTabNote(label, o, uploads) {
    const from = [
        o.gbif ? 'GBIF records' : '',
        o.obis ? 'OBIS records of a marine species' : '',
        uploads ? 'a file of points they upload' : '',
    ].filter(Boolean).join(' or ');
    return `## The ${label} tab\n\nThe user can also fit models without you, in the "${label}" tab of the sidebar${from ? `, from ${from}` : ''}. `
        + 'It draws the suitability and range on the map and shows the scores. Point them to it when they want to choose the settings themselves'
        + `${uploads ? ' or to model their own points' : ''}. A model you fit does not appear there, and you are not told of one they fit there: `
        + 'to discuss it, ask for its species and settings and call this tool with the same ones.';
}

export default {
    name: 'sdm',

    async setup(ctx, options = {}, { win = globalThis.window, TabClass = SdmTab } = {}) {
        const o = sdmOptions(options);
        const pane = ctx.addTab?.('sdm', o.label);
        if (!pane) {
            console.warn('[sdm plugin] No sidebar to add the SDM tab to.');
            return;
        }
        // asked each time: the uploads plugin may be listed after this one
        const tabName = typeof ctx.config?.tabs?.sdm === 'string' && ctx.config.tabs.sdm.trim() ? ctx.config.tabs.sdm.trim() : o.label;
        ctx.addToolNote?.('fit_sdm', () => sdmTabNote(tabName, o, Boolean(ctx.uploads?.open)));
        const tab = new TabClass(pane, {
            callTool: ctx.callTool,
            query: ctx.query,
            map: ctx.map?.map || null,
            loadH3,
            options: o,
            // the address the code to refit sends to: the app's, or the server the tool came from
            serverUrl: () => o.server_url || ctx.tools?.tools?.get?.('fit_sdm')?.mcpClient?.serverUrl || '',
            setLink: (spec) => updateLink({ [SDM_LINK_KEY]: spec }, win),
            // looked up when used: the uploads plugin may be listed after this one
            canUpload: () => Boolean(ctx.uploads?.open),
            openUpload: () => ctx.uploads?.open?.(),
            news: () => ctx.noteTabNews?.('sdm'),
        });
        win?.addEventListener?.('geojson-read', (e) => tab.setUpload(e.detail));
        // the server's menus, then a model from the link
        const start = (async () => {
            await tab.loadOptions();
            const spec = parseLinkSpec(linkParams(win).get(SDM_LINK_KEY));
            if (spec && tab.ready && tab.applySpec(spec)) return tab.fit();
            return null;
        })();
        // the fitted model in the export, after the report (no .zip: SchmidtDSE/glen#585)
        if (ctx.addExport) ctx.addExport(sdmExportPart(tab, { win }));
        ctx.sdm = { tab, ready: start };
    },
};

/**
 * The SDM tab's part of the export: its section, and its card's styles from
 * glen's stylesheet over the export's light palette (app/report-export.js).
 */
export function sdmExportPart(tab, {
    win = globalThis.window,
    fetchCss = (url) => fetch(url).then(r => (r.ok ? r.text() : '')),
    cssUrl = glenStylesheets(import.meta.url)[0].href,
} = {}) {
    const part = tab.exportPart({ pageUrl: () => win?.location?.href || '' });
    let cssText = null;
    let css = '';
    return {
        ready: part.ready,
        async sections() {
            const turns = await part.sections();
            const { figureCss } = await import('../../app/report-export.js');
            cssText ??= await fetchCss(cssUrl).catch(() => '');
            css = turns.length ? figureCss(turns, cssText) : '';
            return turns;
        },
        css: () => css,
    };
}
