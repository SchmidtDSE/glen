/**
 * glen core — a map, a Portolan catalog, and an agent that drives the map.
 *
 *   config → Portolan catalog + map → map tools → plugins → agent → chat
 *
 * The core assumes no MCP server, SQL engine or tile server of its own. The
 * agent's tools act on the page (show, hide, filter, style, legend, fly to).
 * Everything else glen does (DuckDB over MCP, hex layers, charts, drawing,
 * uploads, session export) is meant to arrive as a plugin.
 *
 * A downstream app serves index.html, layers-input.json and (optionally) a
 * config.json, and loads this module from the CDN:
 *
 *   <script type="module" src="https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/main.js"></script>
 *
 * Plugins are ES modules listed in layers-input.json:
 *
 *   "plugins": ["https://…/my-plugin.js", { "url": "https://…/other.js", "options": { … } }]
 *
 * and export a default object `{ name, setup(ctx, options) }`. See
 * core/README.md for the context a plugin receives.
 */

import { MapManager } from '../app/map-manager.js';
import { buildLayout, sidebarHooks, chatStarted } from '../app/layout-manager.js';
import { SHEET_EVENT } from '../app/mobile-sheet.js';
import { createGeocoder } from '../app/geocoder.js';
import { mountDataPage, dataFooterLinks } from '../app/data-page.js';
import { layerDetails } from '../app/layer-info.js';
import { mountH3GridToggle } from '../app/h3-grid.js';
import { chatEnabled, loadHarness } from './chat.js';
import { createQuery, createCallTool, queryLimit } from './run-query.js';
import { PortolanCatalog, exportCatalogView } from './portolan-catalog.js';
import { TileServers, titilerUrls } from '../app/tile-servers.js';
import { createCoreMapTools } from './map-tools.js';
import { loadPrompts } from './prompt.js';
import { ensurePanelActions } from '../app/panel-actions.js';
import { giveExportIcon } from '../app/footer-controls.js';
import { initialView, loadHighlighter, loadStylesheets, addScripts, addStylesheets, addFavicon, glenStylesheets, PAGE_SCRIPTS, PAGE_STYLESHEETS, mergeRuntimeConfig, withAgentDefaults, resolveModels, runReadyHooks } from './boot.js';
import { createBootProgress } from '../app/boot-progress.js';
import { createExportParts, exportPrompt } from './export-parts.js';
import { createToolNotes } from './tool-notes.js';
import { bindMapLink, linkParams, parseMapView } from '../app/link-state.js';

// glen-harness comes from jsDelivr at the release tag in harness.js, as apps
// load glen itself, once the config says whether the app has a chat
// (core/chat.js). A page with no chat loads only the harness's tool
// registry. A page may point harness.js at an unreleased harness to try it
// (SchmidtDSE/glen#511).
// The start-up overlay goes up at once, so the page is never blank while
// the rest loads, and says so if it cannot (SchmidtDSE/glen#512).
const AUTO_START = typeof window !== 'undefined' && !window.GLEN_CORE_MANUAL_START;
let earlyProgress = AUTO_START ? createBootProgress() : null;
// MapLibre, PMTiles and glen's stylesheets, unless the page already has them
// (SchmidtDSE/glen#511). They start downloading now, beside the config.
// GLEN's mark in the browser tab, unless the app's page sets its own icon
if (typeof document !== 'undefined') addFavicon();
const pageDeps = typeof document !== 'undefined'
    ? Promise.all([addStylesheets([...PAGE_STYLESHEETS, ...glenStylesheets()]), addScripts(PAGE_SCRIPTS)])
    : Promise.resolve();

/**
 * The harness's chat, with Export in the panel's action row beside Globe and
 * Upload, where v3 had it. The harness alone puts a bare icon in the chat
 * footer, which people did not find. The export starts with the app's report,
 * when it has one (core/report.js). The footer links the data sources page,
 * as in v3, unless the app header's nav already does.
 */
function glenChatUI(ChatUI, ctx) {
    return class GlenChatUI extends ChatUI {
        /** The report's sections, then the plugins' parts, before the questions (export-parts.js). */
        exportSections() {
            return ctx.exportParts.sections(ctx.reportExport);
        }

        exportCss() {
            return ctx.exportParts.css(ctx.reportExport);
        }

        /** A report with a subject chosen, or a plugin's result, is worth exporting before any question. */
        hasExportSections() {
            const r = ctx.report;
            return Boolean(r && (r.current || !r.spec.subject)) || ctx.exportParts.ready();
        }

        exportRow() {
            const controls = document.getElementById('layer-controls-container');
            return controls ? ensurePanelActions(controls) : null;
        }

        initExportButton() {
            super.initExportButton();
            giveExportIcon(document.getElementById('panel-actions'));
        }

        footerLinks(links) {
            return [...super.footerLinks(links), ...dataFooterLinks(links, { absorbed: this.linksAbsorbed })];
        }

        /** glen's own tag in the export, not the harness's. */
        appVersion() {
            return CORE_VERSION;
        }
    };
}

/** The ref this module was loaded at (a tag or SHA on jsDelivr), or 'dev'. */
export const CORE_VERSION = import.meta.url.match(/glen@([^/]+)/)?.[1] || 'dev';

/**
 * Start a glen core app.
 * @param {Object} [options]
 * @param {Array<Object>} [options.plugins] - plugin objects, in addition to
 *   the module URLs named in the config's `plugins`
 * @param {Object} [options.config] - the app's config, in place of the
 *   `layers-input.json` beside the page (the hosted app, hosted/runtime.js)
 * @param {Object|null} [options.runtimeConfig] - the deploy-time config, in
 *   place of the `config.json` beside the page; null for none
 * @returns {Promise<Object>} the plugin context, for scripts and tests
 */
export async function start({ plugins: extraPlugins = [], config, runtimeConfig } = {}) {
    // The overlay until the map is drawn, then a bar until the chat is ready.
    // On load it is already up, from when this module was evaluated.
    const progress = earlyProgress ?? createBootProgress();
    earlyProgress = null;
    try {
        return await boot(extraPlugins, progress, { config, runtimeConfig });
    } catch (err) {
        progress.fail(err.message);
        throw err;
    }
}

async function boot(extraPlugins, progress, given = {}) {
    /* ── 1. Config ─────────────────────────────────────────────────────── */
    progress.step('Loading settings\u2026', 0.1);
    const [appConfig, runtimeConfig] = await Promise.all([
        given.config ? structuredClone(given.config) : fetchJson('layers-input.json'),
        given.runtimeConfig !== undefined ? given.runtimeConfig : fetchJson('config.json').catch(() => null),
    ]);
    // The config says whether the app has a chat; only then is the agent and
    // chat code loaded (core/chat.js).
    const hasChat = chatEnabled(appConfig);
    let harness;
    try {
        harness = await loadHarness(appConfig);
    } catch (err) {
        throw new Error(`could not load glen-harness (${err.message})`);
    }
    const { ToolRegistry, chat } = harness;
    // The chat's stylesheet comes from the harness, so the chat is styled
    // before the layout builds it (SchmidtDSE/glen#510).
    await Promise.all([
        chat ? loadStylesheets(chat.chatStylesheets({ docked: false })) : null,
        pageDeps,
    ]);
    if (typeof maplibregl === 'undefined') throw new Error('MapLibre GL JS did not load');
    // marked and DOMPurify, which the chat renders the model's answers with.
    const chatScripts = chat ? addScripts(chat.CHAT_SCRIPTS.filter((x) => !x.src.includes('/highlight.js/'))) : null;
    mergeRuntimeConfig(appConfig, runtimeConfig);
    // The model service's /models gives the model list (SchmidtDSE/glen#542),
    // or the visitor brings their own key (glen#443). This runs beside the
    // catalog and map, and the agent waits for it.
    const modelsP = chat ? resolveModels(appConfig, chat) : null;
    // Plugins' modules load beside the catalog and map, and a plugin may
    // start work that needs only the config (plugin.prepare: the SQL
    // server's connection). A report's config and SQL files are fetched now
    // too, so its first queries go out as soon as the plugins are set up.
    const pluginsP = loadPluginModules(appConfig.plugins || []).then((list) => {
        for (const { plugin, options } of list) {
            try {
                plugin.prepare?.({ config: appConfig, runtimeConfig }, options || {});
            } catch (err) {
                console.warn(`[core] Plugin ${plugin.name || '(unnamed)'} could not prepare:`, err);
            }
        }
        return list;
    });
    const hasReportConfig = Boolean(appConfig.subject || appConfig.sections?.length);
    const reportP = hasReportConfig
        ? import('./report.js').then((m) => ({ m, spec: m.prepareReport(appConfig) }))
        : null;

    /* ── 2. Chrome, catalog and map (catalog and map load in parallel) ── */
    const layoutRefs = buildLayout(appConfig, { chat: hasChat });
    progress.holdInput(layoutRefs.chatMount?.input);
    progress.step('Loading the map and data\u2026', 0.3);
    // Core's base prompt, then the app's own (system_prompt_url, or a
    // system-prompt.md beside the page).
    const promptP = chat
        ? loadPrompts(appConfig, { baseUrl: new URL('./system-prompt.md', import.meta.url).href, pageUrl: document.baseURI })
        : null;
    const catalog = new PortolanCatalog();
    // The raster tile server and its backups (SchmidtDSE/glen#449)
    catalog.tileServers = new TileServers(titilerUrls(appConfig.titiler_url));
    // highlight.js colours the SQL in tool calls; the page need not load it.
    if (chat) loadHighlighter(chat.CHAT_SCRIPTS).catch(err => console.warn('[core] highlight.js failed:', err.message));
    // A link's view (?map=, SchmidtDSE/glen#506) takes over from the app's.
    const linkView = parseMapView(linkParams().get('map'));
    const mapManager = new MapManager('map', {
        ...initialView(linkView || appConfig.view),
        tileServers: catalog.tileServers,
        maptilerKey: runtimeConfig?.maptiler_key || '',
        defaultBasemap: appConfig.default_basemap || 'natgeo',
        customBasemap: appConfig.custom_basemap || null,
        groupOrder: appConfig.groups,
        layersNote: appConfig.layers_note || null,
        hillshade: appConfig.hillshade,
    });
    let finished = 0;
    const loaded = (p) => p.then((v) => { progress.step(null, 0.3 + 0.25 * ++finished); return v; });
    await Promise.all([loaded(catalog.load(appConfig)), loaded(mapManager.ready)]);
    progress.step('Drawing the layers\u2026', 0.9);

    // The data sources page (#data): every collection with its citation and license.
    // Where a collection's full record opens: the Portolan browser unless the
    // app names another, or none with `links.catalog_browser: false` (#563)
    const catalogBrowser = appConfig.links?.catalog_browser;
    try { mountDataPage(catalog, { browser: catalogBrowser, basemaps: () => mapManager.basemapCredits() }); } catch (err) { console.error('[core] Data page failed to mount:', err); }
    sidebarHooks.onResizeTick = () => mapManager.map.resize();
    sidebarHooks.onResizeEnd = () => mapManager.map.resize();
    mapManager.generateMenu(layoutRefs.menuMountId);
    mapManager.addLayersFromCatalog(catalog.getMapLayerConfigs());
    // A tile file that answered too late to be waited for: its layer is corrected in place
    catalog.onLayerRefined = (id) => {
        const config = catalog.getMapLayerConfigs().find(c => c.layerId === id);
        if (config) mapManager.refineLayer(config);
    };
    // What each layer is, behind an ⓘ on its row (#563)
    mapManager.setLayerInfo(id => {
        const l = catalog.layers.get(id);
        return l ? layerDetails(catalog.datasets.get(l.datasetId), { browser: catalogBrowser }) : null;
    });
    mapManager.generateControls('layer-controls-container');
    // Under the phone sheet each layer's legend sits under its row (#562)
    mapManager.setLegendInline(document.body.classList.contains('sheet-mode'));
    document.addEventListener(SHEET_EVENT, e => mapManager.setLegendInline(e.detail.on));
    // The H3 grid, a reference for what size of cell a pixel or feature is.
    try { mountH3GridToggle(mapManager.map); } catch (err) { console.error('[core] Hex grid button failed:', err); }
    // With no view configured, open on the data.
    if (!appConfig.view && !linkView) fitToCatalog(mapManager, catalog);
    // The link shows the layers it names, and follows the view and layers
    // from here on; the opening view is not written until the map moves.
    try {
        bindMapLink(mapManager, catalog.getMapLayerConfigs().map(c => c.layerId));
    } catch (err) { console.error('[core] Link state failed:', err); }
    progress.step(null, 1);
    progress.mapReady();
    progress.step(null, 0.2);

    /* ── 3. Map tools ──────────────────────────────────────────────────── */
    const tools = new ToolRegistry();
    // One geocoder serves the `geocode` tool (on unless `enabled: false`) and
    // the search box (off unless `search_box: true`).
    const geoCfg = appConfig.geocoder || {};
    const geocodeTool = geoCfg.enabled !== false;
    let geocoder = null;
    if (geocodeTool || geoCfg.search_box) {
        try {
            geocoder = createGeocoder({ ...geoCfg, maptiler_key: geoCfg.maptiler_key || runtimeConfig?.maptiler_key });
        } catch (err) {
            console.warn('[core] Geocoder off:', err.message);
        }
    }
    if (geocoder && geoCfg.search_box) {
        // The library loads only for apps that show the box.
        import('../app/map-geocoder.js')
            .then(({ addSearchBox }) => addSearchBox(mapManager.map, geocoder, {
                position: geoCfg.search_box_position,
                placeholder: geoCfg.search_box_placeholder,
            }))
            .catch(err => console.warn('[core] Search box failed:', err.message));
    }
    for (const t of createCoreMapTools(mapManager, catalog, { geocoder: geocodeTool ? geocoder : null })) tools.registerLocal(t);

    /* ── 4. Plugins ────────────────────────────────────────────────────── */
    const promptParts = [];
    const addToolNote = createToolNotes(tools);
    const readyHooks = [];
    const reportExt = { cards: new Map(), tokens: new Map() };
    const exportParts = createExportParts();
    const ctx = {
        version: CORE_VERSION,
        config: appConfig,
        runtimeConfig,
        map: mapManager,
        catalog,
        tools,
        /** Whether the app has a chat; with none, agent and ui stay null. */
        chat: hasChat,
        /** Run a SELECT outside the chat and get its rows (run-query.js). */
        query: createQuery(tools, { maxInFlight: queryLimit(appConfig) }),
        /** Call a tool a plugin registered (an MCP server's), outside the chat; resolves to its text (run-query.js). */
        callTool: createCallTool(tools),
        layout: layoutRefs,
        /** Add a section to the system prompt (keep it static per deployment). */
        addPrompt: (text) => { if (text) promptParts.push(String(text)); },
        /**
         * Add a note to a tool's description, whichever plugin or server
         * registers it and whenever (tool-notes.js): for a part of the page
         * the agent should know of and that has no tool of its own.
         */
        addToolNote,
        /** Run once start-up is done: fn({ agent, ui }), both null with no chat. */
        onReady: (fn) => readyHooks.push(fn),
        /**
         * The report's extensions (SchmidtDSE/glen#572): a card type an app
         * draws itself, cardType(name, { load?, render, css? }), and a token
         * built by code, reportToken(name, ({ subject, settings }) => text).
         * See app/report.js.
         */
        reportExtensions: reportExt,
        // the type joins glen's one figure registry too, so a chart may be one (SchmidtDSE/glen#669)
        cardType: (name, def) => {
            reportExt.cards.set(String(name), def);
            import('../app/figures.js').then(f => f.registerFigure(String(name), def)).catch(err => console.warn('[core] card type not added to charts:', err.message));
        },
        reportToken: (name, fn) => { reportExt.tokens.set(String(name), fn); },
        /**
         * A sidebar tab of the plugin's own, before Chat (SchmidtDSE/glen#585):
         * addTab(name, label) gives its pane to fill, or null when the name
         * is taken or the page has no sidebar; noteTabNews(name) marks it.
         */
        addTab: (name, label) => sidebarHooks.tabs?.addTab(name, label) ?? null,
        /** h3-js, the page's one copy, loaded with SRI on first use (app/h3-grid.js). */
        loadH3: () => import('../app/h3-grid.js').then(m => m.loadH3()),
        noteTabNews: (name) => sidebarHooks.tabs?.noteNews(name),
        /**
         * A plugin's part of the export, after the report's and before the
         * chat's questions (core/export-parts.js): addExport({ ready,
         * sections, css }) returns a function that removes it.
         */
        exportParts,
        addExport: (part) => exportParts.add(part),
        agent: null,
        ui: null,
    };
    const plugins = [...await pluginsP, ...extraPlugins.map(p => ({ plugin: p, options: {} }))];
    for (const [i, { plugin, options }] of plugins.entries()) {
        progress.step(null, 0.2 + 0.7 * (i / plugins.length));
        try {
            await plugin.setup?.(ctx, options || {});
            console.log(`[core] Plugin ready: ${plugin.name || '(unnamed)'}`);
        } catch (err) {
            console.error(`[core] Plugin ${plugin.name || '(unnamed)'} failed; continuing without it:`, err);
        }
    }

    /* ── 4b. Report: subject and sections of cards (SchmidtDSE/glen#572) ── */
    // Loaded only for an app whose config has them; their queries start now.
    if (hasReportConfig) {
        // A report is worth exporting with or without a chat; an app can
        // still turn the export off.
        appConfig.export ??= true;
        try {
            const { m, spec } = await reportP;
            await m.startReport(ctx, { spec });
        } catch (err) {
            console.error('[core] Report failed; continuing without it:', err);
        }
    }

    // Layers that follow the scope's tokens: param_filters, a default_filter's
    // tokens and an imagery date window (app/param-filters.js, SchmidtDSE/glen#667).
    // get_map_state names the tokens SQL may use now, without their values (SchmidtDSE/glen#668).
    if (ctx.scope) {
        mapManager.addStateSection?.('tokens', () => {
            const names = ctx.scope.boundNames();
            return names.length ? names : null;
        });
        const state = tools.tools?.get?.('get_map_state');
        if (state) state.description += ' Under `tokens` it names the {{TOKEN}}s that SQL given to this app\'s tools may use now; glen fills them in.';
    }
    if (ctx.scope && mapManager.applyParamFilter) {
        Promise.resolve(mapManager.ready).then(() => import('../app/param-filters.js'))
            .then(({ bindParamFilters }) => bindParamFilters(mapManager, ctx.scope))
            .catch(err => console.error('[core] Layer filters failed:', err));
    }

    // The tab the app opens on (sidebar.open) showed from the first frame; a
    // plugin's tab exists only now. An opening view whose content never came
    // (the report failed) is dropped.
    // A link that names a subject opens on the subject's tab instead (core/report.js openLinkedSubject).
    const linkedSubject = ctx.report?.spec?.subject && linkParams().has('subject');
    if (appConfig.sidebar?.open && !linkedSubject) sidebarHooks.tabs?.openAppTab(appConfig.sidebar.open);
    sidebarHooks.tabs?.settle();

    /* ── 5. Agent and chat ─────────────────────────────────────────────── */
    if (!chat) {
        // No agent: the plugins' tools serve ctx.query and the page itself.
        progress.done();
        await runReadyHooks(readyHooks, { agent: null, ui: null });
        console.log(`[core] Ready, with no chat: ${catalog.layers.size} layers, ${tools.getNames().length} tools`);
        return ctx;
    }
    const systemPrompt = [await promptP, catalog.generatePrompt(), ...promptParts, exportPrompt(appConfig, ctx.report)].filter(Boolean).join('\n\n');
    const models = await modelsP;
    if (models.tier) console.log(`[core] Models from the proxy (${models.tier} tier): ${appConfig.llm_models.length}`);
    progress.step(null, 0.95);
    const agent = new chat.Agent(withAgentDefaults(appConfig), tools, { clientName: `glen-core/${CORE_VERSION}` });
    agent.setSystemPrompt(systemPrompt);
    // The session export documents SQL sessions; a map-only app leaves it off
    // unless its config turns it on, and then the harness loads it on first use.
    // It redraws the session's charts with the charts plugin's renderer.
    appConfig.export ??= false;
    progress.done();
    await chatScripts;
    const GlenChatUI = glenChatUI(chat.ChatUI, ctx);
    const ui = new GlenChatUI(agent, appConfig, layoutRefs.chatMount, mapManager, ctx.charts || null);
    chatStarted(layoutRefs.chatMount);
    ui.catalog = exportCatalogView(catalog);
    ctx.agent = agent;
    ctx.ui = ui;
    ctx.report?.subscribe(() => ui.refreshExport?.());
    if (models.notice) ui.addMessage('system', models.notice);
    await runReadyHooks(readyHooks, { agent, ui });
    console.log(`[core] Ready: ${catalog.layers.size} layers, ${tools.getNames().length} tools`);
    return ctx;
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

async function loadPluginModules(specs) {
    // fetched side by side; set up later in the config's order
    const loaded = await Promise.all(specs.map(async (spec) => {
        const url = typeof spec === 'string' ? spec : spec?.url;
        if (!url) return null;
        try {
            const mod = await import(new URL(url, document.baseURI).href);
            const plugin = mod.default || mod.plugin;
            if (!plugin) throw new Error('module has no default export');
            return { plugin, options: (typeof spec === 'object' && spec.options) || {} };
        } catch (err) {
            console.error(`[core] Plugin ${url} failed to load; continuing without it:`, err);
            return null;
        }
    }));
    return loaded.filter(Boolean);
}

/** Frame every collection's extent when the config sets no view. */
function fitToCatalog(mapManager, catalog) {
    const boxes = catalog.getAll().map(d => d.bbox).filter(b => Array.isArray(b) && b.length >= 4)
        .map(b => (b.length === 6 ? [b[0], b[1], b[3], b[4]] : b));
    if (!boxes.length) return;
    const w = Math.min(...boxes.map(b => b[0])), s = Math.min(...boxes.map(b => b[1]));
    const e = Math.max(...boxes.map(b => b[2])), n = Math.max(...boxes.map(b => b[3]));
    mapManager.map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 0, maxZoom: 14 });
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
    return res.json();
}

/* ── Boot ─────────────────────────────────────────────────────────────── */

// Start on load unless the page asks to call start() itself (for plugins
// passed as objects, or tests).
if (AUTO_START) {
    // start() shows the failure on the overlay or the bar; the chat says it too.
    start().catch(err => {
        console.error('[core] Fatal boot error:', err);
        const msg = document.getElementById('chat-messages');
        if (msg) {
            const div = document.createElement('div');
            div.className = 'chat-message error';
            div.textContent = `Failed to start: ${err.message}`;
            msg.replaceChildren(div);
        }
    });
}
