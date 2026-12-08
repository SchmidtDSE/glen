/**
 * convert-config.js — Turn a v3 app's layers-input.json into glen core's
 * (SchmidtDSE/glen#441, the move to glen v4).
 *
 * glen core reads the full app's layer settings by the same names, including
 * `collection_id` and `collection_url`, so collections pass through as they
 * are. What changes is that the opt-in features became plugins: the MCP
 * server (always on in v3, which fell back to duckdb-mcp), charts, drawing
 * and uploads. A few v3 keys have no use in core and are dropped, with a
 * note for each. Pure: no fetching, no DOM.
 *
 * Deploy-time secrets stay in config.json: plugins/mcp.js reads
 * `mcp_server_url` and `mcp_auth_token` from it for the primary server, as
 * the full app does.
 */

/** The v3 full app's MCP server when an app named none. */
export const DEFAULT_MCP_URL = 'https://duckdb-mcp.nrp-nautilus.io/mcp';

// v3 keys glen core has no use for, and why.
const DROPPED = Object.freeze({
    catalog_index_threshold: 'glen core\'s prompt is always a compact index of collections and layers; describe_layer and get_schema give their columns',
    client_header_hosts: 'the harness sends its client header itself',
    mcp_url: 'now an option of plugins/mcp.js',
    mcp_servers: 'now options of plugins/mcp.js',
    mcp_auth_token: 'now the primary server\'s auth_token in plugins/mcp.js',
    charts: 'now plugins/charts.js',
    draw_enabled: 'now plugins/draw.js',
    upload_enabled: 'now plugins/uploads.js',
    upload: 'now the options of plugins/uploads.js',
    geolocate: 'now plugins/geolocate.js',
});

/**
 * @param {Object} v3 - the app's layers-input.json
 * @param {Object} [options]
 * @param {string} [options.pluginBase] - where the plugin modules are served,
 *   e.g. `https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@v4.0.0/core/plugins`
 * @returns {{config: Object, notes: string[]}} glen core's layers-input.json,
 *   and what changed, for the person running the conversion
 */
export function convertConfig(v3, { pluginBase = 'https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins' } = {}) {
    if (!v3 || typeof v3 !== 'object' || Array.isArray(v3)) throw new Error('convertConfig: expected a layers-input.json object');
    const base = pluginBase.replace(/\/$/, '');
    const notes = [];
    const config = {};
    for (const [k, v] of Object.entries(v3)) {
        if (k in DROPPED) continue;
        config[k] = v;
    }
    const plugins = Array.isArray(v3.plugins) ? [...v3.plugins] : [];

    // MCP: every v3 app had a server, the default one if none was named.
    const servers = Array.isArray(v3.mcp_servers) && v3.mcp_servers.length
        ? v3.mcp_servers.map(s => ({ ...s }))
        : [{ url: v3.mcp_url || DEFAULT_MCP_URL }];
    if (v3.mcp_url && Array.isArray(v3.mcp_servers) && v3.mcp_servers.length) servers[0].url = v3.mcp_url;
    if (v3.mcp_auth_token && !servers[0].auth_token) servers[0].auth_token = v3.mcp_auth_token;
    // The full app appends the primary server's analyst prompt.
    if (!servers[0].prompt) servers[0].prompt = 'geospatial-analyst';
    if (!v3.mcp_url && !(Array.isArray(v3.mcp_servers) && v3.mcp_servers.length)) {
        notes.push(`No MCP server was named, so the v3 default (${DEFAULT_MCP_URL}) is written out; a deploy-time mcp_server_url still replaces it.`);
    }
    plugins.push({ url: `${base}/mcp.js`, options: servers.length === 1 ? servers[0] : { servers } });

    // Every v3 app had the hex tile tools.
    plugins.push(`${base}/hex.js`);
    if (v3.charts?.enabled) plugins.push(`${base}/charts.js`);
    if (v3.draw_enabled) plugins.push(`${base}/draw.js`);
    if (v3.geolocate) {
        const g = v3.geolocate === true ? { button: true } : v3.geolocate;
        plugins.push({ url: `${base}/geolocate.js`, options: { button: !!g.button, agent_tool: !!g.agent_tool } });
    }
    if (v3.upload_enabled) {
        const opts = typeof v3.upload_enabled === 'object' ? v3.upload_enabled : (v3.upload || {});
        plugins.push({ url: `${base}/uploads.js`, options: opts });
    }
    config.plugins = plugins;

    // The v3 full app saved sessions unless an app turned it off; glen core
    // leaves the export off unless the config turns it on.
    if (v3.export === undefined) {
        config.export = true;
        notes.push('export is set to true: the v3 full app offered session export by default, and glen core does not.');
    }

    for (const k of Object.keys(v3)) {
        if (k in DROPPED && !/^(mcp_|charts$|draw_enabled$|upload|geolocate$)/.test(k)) notes.push(`Dropped ${k}: ${DROPPED[k]}.`);
    }
    const preload = (v3.collections || []).filter(c => c && typeof c === 'object' && c.preload).map(c => c.collection_id || c.id);
    if (preload.length) notes.push(`preload is ignored in glen core (${preload.join(', ')}): no collection's columns are in its prompt, and get_schema and describe_layer give them on demand.`);
    notes.push('index.html must load glen core (core/main.js) instead of app/main.js; see core/README.md.');
    return { config, notes };
}

/** The libraries glen core loads itself (core/boot.js, glen-harness's CHAT_SCRIPTS, app/h3-grid.js). */
const CORE_LIBRARIES = /\/(maplibre-gl|pmtiles|h3-js|marked|dompurify|highlight\.js)(?=[@/])/i;
const GLEN_STYLESHEET = /\/gh\/(?:SchmidtDSE|boettiger-lab)\/(?:glen|geo-agent)@[^/"']+\/app\/(?:style|chat|sidebar)\.css\b/;
// A <script src=…></script> or <link …>, with an HTML comment just before it.
const TAG = /(?:[ \t]*<!--(?:(?!-->)[\s\S])*-->[ \t]*\r?\n)?[ \t]*(<script\b[^>]*>\s*<\/script>|<link\b[^>]*>)[ \t]*\r?\n?/gi;
const urlOf = (tag) => tag.match(/\b(?:src|href)\s*=\s*["']([^"']+)["']/i)?.[1] || '';

/**
 * Whether glen at `ref` adds the libraries itself: v4.5.0 and later
 * (SchmidtDSE/glen#537). A commit or an older tag keeps the page's tags,
 * which work with every release.
 */
export function loadsOwnLibraries(ref) {
    return atLeast(ref, 4, 5);
}

/** Whether `ref` is a release tag at or after major.minor; false for a commit. */
function atLeast(ref, major, minor = 0) {
    const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(ref || ''));
    if (!m) return false;
    const [maj, min] = [Number(m[1]), Number(m[2])];
    return maj > major || (maj === major && min >= minor);
}

/**
 * Point a v3 app's index.html at glen core: its module script loads
 * `core/main.js` instead of `app/main.js`, and its other glen URLs, `core/`
 * ones included, move to the release `ref`. A page already on glen core is
 * upgraded the same way. The tags for the libraries glen core now adds itself
 * (MapLibre, PMTiles, h3-js, marked, DOMPurify, highlight.js) and for glen's
 * three stylesheets are removed, with the comment just before each, when
 * `ref` is v4.5.0 or later (docs/design/page-dependencies.md). A page that needs another version of a
 * library can list it again; glen core leaves it alone. From v5 the empty
 * `<div id="menu">` of the floating layout goes too. The other element ids
 * stay as they are; glen core uses the same ones.
 *
 * @param {string} html
 * @param {string} ref - the glen release to pin, e.g. "v4.5.0"
 * @returns {{html: string, changed: number, removed: string[]}} the page, how
 *   many glen URLs changed, and the URLs of the tags removed
 */
export function convertIndexHtml(html, ref) {
    const removed = [];
    let out = !loadsOwnLibraries(ref) ? String(html) : String(html).replace(TAG, (m, tag) => {
        const url = urlOf(tag);
        const isScriptOrSheet = /^<script/i.test(tag) || /\brel\s*=\s*["']stylesheet["']/i.test(tag);
        if (!isScriptOrSheet || !(CORE_LIBRARIES.test(url) || GLEN_STYLESHEET.test(url))) return m;
        removed.push(url);
        return '';
    });
    // v3 pages mapped the MCP SDK for app/mcp-client.js; glen core bundles
    // its own (glen-harness), so an import map of only that goes.
    out = out.replace(/[ \t]*<script\s+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>[ \t]*\r?\n?/gi, (m, body) => {
        let imports;
        try { imports = Object.keys(JSON.parse(body).imports || {}); } catch { return m; }
        if (!imports.length || !imports.every(k => k.startsWith('@modelcontextprotocol/'))) return m;
        removed.push('importmap (@modelcontextprotocol/sdk)');
        return '';
    });
    // v5 builds the layer panel in the sidebar, so the floating layout's empty
    // #menu goes, with a comment just before it that names it.
    if (atLeast(ref, 5)) {
        out = out.replace(/(?:[ \t]*<!--(?:(?!-->)[\s\S])*?(?:menu|layer controls)(?:(?!-->)[\s\S])*?-->[ \t]*\r?\n)?[ \t]*<div\s+id=["']menu["']\s*>\s*<\/div>[ \t]*\r?\n?/i, () => {
            removed.push('<div id="menu">');
            return '';
        });
    }
    // Where tags were removed, leave at most one blank line.
    if (removed.length) out = out.replace(/\n(?:[ \t]*\r?\n){2,}/g, '\n\n');
    let changed = 0;
    out = out.replace(/(https:\/\/cdn\.jsdelivr\.net\/gh\/(?:SchmidtDSE|boettiger-lab)\/(?:glen|geo-agent))@[^/"']+\/(app|core)\/(main\.js|[\w./-]+)/g, (m, repo, dir, path) => {
        changed++;
        return `https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@${ref}/${dir === 'app' && path === 'main.js' ? 'core/main.js' : `${dir}/${path}`}`;
    });
    return { html: out, changed, removed };
}
