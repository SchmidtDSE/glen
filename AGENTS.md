# Project Context & Instructions

## Overview
Library for map-based applications with LLM-powered data analysis: glen core, an interactive MapLibre GL JS map with an agent that controls it, and plugins that add SQL queries, charts, drawing, uploads and hex layers. Individual apps (different datasets, branding, deployments) load it from the CDN and provide their own configuration.

## Key Technologies
- **Frontend**: MapLibre GL JS, PMTiles (vectors), COG + TiTiler (rasters), ES modules
- **Data**: Portolan or STAC collections → map layers, with the data's Parquet assets for SQL
- **Analytics** (MCP plugin): SQL queries via MCP (Model Context Protocol) to DuckDB on H3-indexed parquet, on a server or in the browser
- **LLM**: OpenAI-compatible Chat Completions API (multiple models via proxy)
- **Deployment**: App JS/CSS is loaded from jsDelivr CDN. **Every downstream app pins a version tag or commit SHA** — `@main` is no longer used in production or demos. Downstream apps only need a static HTML file — see the [glen-template](https://github.com/SchmidtDSE/glen-template) repo.

## Architecture

Since v4, glen is **glen core** (`core/`) and its plugins (`core/plugins/`), built on a library of shared modules in `app/`. The agent loop, tool registry, chat and session export come from [glen-harness](https://github.com/SchmidtDSE/glen-harness), which `core/main.js` loads from jsDelivr at a release tag. The v3 full app (`app/main.js`, `app/index.html` and 15 modules of its own) was deleted at v4 (SchmidtDSE/glen#441); v3 apps keep loading it from their v3 tags, and `release-v3.x` takes v3 fixes. See `docs/design/v4-layout.md` and `core/README.md`.

### glen core (core/)

A map of the layers in [Portolan](https://www.portolan-sdi.org/) or STAC collections, and an agent whose tools act on the map. It assumes no MCP server or SQL engine; those come from plugins.

- `core/main.js` — Bootstrap: config → catalog + map → map tools → plugins → agent → chat
- `core/chat.js` — Whether the app has a chat (`"chat": false` turns it off), and which glen-harness modules the page loads: only the tool registry with no chat, so a page with no chat loads no LLM code (SchmidtDSE/glen#572)
- `core/portolan.js` — Pure rules for reading a Portolan collection (PMTiles links, style assets, COG band statistics)
- `core/portolan-catalog.js` — Fetches collections, styles and PMTiles metadata; builds MapManager layer configs and the layer list in the prompt. It waits at most 5 s in all for the PMTiles files (`TILE_WAIT_MS`); a layer whose file is late starts from its catalog record and is corrected through `MapManager#refineLayer`
- `core/map-tools.js` — The core's map tools: the shared map-control tools plus `apply_style` (published styles), `set_raster_colormap` and `describe_layer`
- `core/boot.js` — The testable pieces of the bootstrap: the opening view and loading highlight.js
- `core/prompt.js` / `core/system-prompt.md` — The prompt's opening: core's short base prompt, then the app's own (`system_prompt_url`, or a `system-prompt.md` beside the page)
- `core/convert-config.js` / `scripts/convert-to-core.mjs` — Converts a v3 app's `layers-input.json` and `index.html` to glen core
- `core/tool-notes.js` — What a tool's description says in this app (SchmidtDSE/glen#716): `ctx.addToolNote(name, text)`, for a part of the page the agent should know of and that has no tool of its own (the download buttons), added when the agent asks for its tools, so plugin order and late servers do not matter; and the server's hex tile tools offered only with the hex plugin
- `core/restricted-data.js` — The app's collections whose STAC says `"glen:download": false`, for the download buttons and for the agent's `export_results` calls, which are refused for their rows before they reach the server
- `core/plugins/mcp.js` — MCP servers' tools (over HTTP or in a Web Worker), the local catalog tools, `filter_by_query` and `style_by_query`
- `core/plugins/charts.js`, `controls.js`, `draw.js`, `uploads.js`, `hex.js`, `geolocate.js`, `downloads.js` — `render_chart` and the chart cards; the Settings section, whose controls set the `{{TOKEN}}`s chart SQL re-runs on (`create_control`, `remove_widget`); the draw button and `get_drawn_region`; GeoJSON upload and `get_uploaded_dataset`, to the browser's SQL worker or the query server, and to a public bucket only when the options ask for it (SchmidtDSE/glen#463); hex tile layers; the locate-me button and `get_user_location`; `offer_download`, for a user who asks for a file: CSV and GeoJSON buttons once, under the finished answer, never beside a query (`ChatUI.addResultAction`, glen-harness v0.6.0; SchmidtDSE/glen#741)
- `core/plugins/sdm.js` — The SDM tab (SchmidtDSE/glen#585): species distribution models on the hexsdm server from GBIF or OBIS records or uploaded points, through `ctx.callTool`, `ctx.query` and `ctx.addTab`, its datasets all options; its rules in `app/sdm.js`, its UI in `app/sdm-tab.js`, a fitted model's section of the export in `app/sdm-export.js` (no .zip download: the export is the one way to take a result away)

**Prompts stay minimal.** A prompt says what the app and its data are. What a tool does, when to call it and what it returns belong in the tool's own description, never repeated in a prompt, where they go stale. Don't list what the agent cannot do; a plugin that adds a capability should not have to contradict the base prompt.

### Hosted app (hosted/)

glen as a service rather than a toolkit: a builder writes an app config (data, look, prompt, plugin names), and one deployment serves every app at `/a/<slug>/` with its own models and MCP servers. GitHub Pages (`/glen/maps/`, a visitor's own key, SQL in the browser) and NRP (`k8s/`, NRP models and the shared MCP server) differ only in `deployment.json`. An app config never names a script: all apps share an origin and, on Pages, the visitor's saved key. See `hosted/README.md`.

- `hosted/hosted-config.js` — What an app may set, how it joins the deployment's settings, and the `?c=` link encoding
- `hosted/runtime.js`, `hosted/map/index.html` — The app page: finds the config (`/a/<slug>/`, `?app=`, `?config=`, `?c=`) and calls core's `start({ config, runtimeConfig })`
- `hosted/index.html`, `builder.js`, `catalog-browse.js` — The builder
- `hosted/apps/` — Published apps, added by pull request; `scripts/stage-hosted.sh` writes their pages

### Shared modules (app/)

`app/` is glen core's library: map, layout, layer tools and catalog code, plus the stylesheets apps load from the CDN (`style.css`, `chat.css`, `sidebar.css`). `app/` never imports from `core/` (`test/app-imports.test.js`), and every `app/` module must be reached from core or a plugin (`test/core-module-graph.test.js`).

- `map-manager.js` — Creates the MapLibre map, manages layers, filters, styles, legend and tooltips
- `map-control-tools.js` — The agent tools that act only on the map; glen core adds its own beside them
- `basemap-tools.js` — `set_basemap` and `get_basemap_imagery_date` (SchmidtDSE/glen#579): the agent switches the basemap, and reads when Esri's World Imagery at a point was taken for the zoom on show. Which basemap is on show, what it shows and that it cannot be queried are in `get_map_state` (`MapManager#describeBasemap`).
- `catalog-tree.js` — Finds collections by id at any depth, through Catalogs and Collections, so both our current STAC and the Portolan layout resolve (#441)
- `published-styles.js` — A collection's published MapLibre styles: finding them, matching each to its PMTiles file, turning one into the layer glen draws, describing its colours. `core/portolan.js` re-exports them.
- `cog-tiles.js` — How a COG is drawn: band settings (`bidx`, nodata, classes, `unscale` for scaled bands) and the TiTiler tile URL
- `catalog-tools.js` / `stac-details.js` — `get_schema` and `get_stac_details`, answered in the browser from the loaded STAC (registered by `plugins/mcp.js`). Ported from geo-query's `stac.py`, but now the reference: STAC handling is moving out of geo-query and geo-query-wasm into these local tools, so they gain features (such as a collection's STAC items, #462) that `stac.py` does not have. The MCP server's catalog tools are never registered (#441).
- `tile-servers.js` — The TiTiler server and its backups (`titiler_url` as a list, or the default server's own backup, SchmidtDSE/glen#449): tile URLs are always written for the first server, and MapLibre's `transformRequest` sends them to the one in use, with a categorical raster's colours in place of a colormap name only the first server holds. Fetch anything else from TiTiler through `MapManager.tileServers.fetch`.
- `stac-imagery.js` — True-colour imagery found by a STAC API search (SchmidtDSE/glen#641): a collection entry's `imagery` block searches the view and a date window under a cloud limit, and draws each scene through TiTiler as a raster bounded to its footprint, clearest on top, with no library added. With `mosaic_url`, a titiler-stacapi server searches and mosaics instead, and the layer is one tile URL (SchmidtDSE/glen#658). MapManager hosts it as one row (`type: 'imagery'`); `set_time` moves its window, and the controls' tokens may set it.
- `raster-frames.js` / `frame-player.js` — Raster time series (#421): find a series' dated COGs (STAC frame-list asset, bucket listing or items) and play them, preloading the next frames
- `hex-tools.js`, `query-filter-tool.js`, `query-style-tool.js`, `chart-tool.js`, `draw-tools.js`, `upload-tools.js` — The tools behind the plugins
- `upload-reader.js` — The one reader for a file the visitor brings (SchmidtDSE/glen#585): GeoJSON polygons or points, or a CSV of points, with their attribute columns, Web Mercator converted, polygons simplified at the H3 fill resolution. The uploads plugin, the report's drawn or uploaded area (`shape-area.js`, which fills an area with cells once) and the SDM tab all use it.
- `upload-table.js` — A visitor's file stored once on the query server (geo-query's `PUT /uploads`, SchmidtDSE/geo-query#586), at the route beside the first server's MCP endpoint: `ctx.uploadTable`, set by `plugins/mcp.js`. The report's uploaded area reads its cells from the stored file, and the uploads plugin stores the chat's files there; both keep their old way on a server without the route.
- `download-terms.js` — Which query results may be offered as files: a collection's `"glen:download": false`, and whether a query reads it and gives rows rather than a summary. STAC is the one record of a dataset's terms; no server keeps a list
- `query-download.js` — The files behind the downloads plugin: a query's columns from DESCRIBE, its rows with 64-bit integers as text and geometry as GeoJSON or WKT, then CSV or a FeatureCollection
- `scope.js` — The page's one token source and one `when` (SchmidtDSE/glen#667, `docs/design/interfaces.md`): `ctx.scope`, which the controls plugin and the report attach to. Charts, layer filters, imagery and live hex layers read `scope.tokens()`, `scope.fill()` and `scope.applies(when)`, and rerun when `scope.subscribe` fires and their filled-in text changed. The agent's SQL takes the same tokens: `plugins/mcp.js` fills a server tool's `sql`, `sql_query` or `*_sql` arguments (SchmidtDSE/glen#697) through glen-harness's `argsRewriter` (`fillSqlArgs`), and `get_map_state` names them under `tokens` (`scope.boundNames()`, names only; SchmidtDSE/glen#668). A new part that runs SQL reads it too, never the bus or the report directly.
- `figures.js`, `plot-figures.js` — glen's one set of figure types (SchmidtDSE/glen#669): the report's cards (`report-cards.js`), line, scatter and histogram through Observable Plot (`plot-figures.js`, loaded on first use), and an app's `ctx.cardType`. Report sections, configured charts and `render_chart` all draw through `drawFigure`, in the report card's names; `figureFromChart` turns `render_chart`'s `chart_type`, `x`, `y` and `series` into them. A new figure type goes here, never into one of its callers. `card-frame.js` is the one card around every figure (SchmidtDSE/glen#669 step 2): title, subtitle, note, the busy, message and status states, fold, remove and enlarge, as `figure.report-card`; the report and `chart-renderer.js` place it. `run-step.js` is the one run step under every figure over SQL (SchmidtDSE/glen#669 step 3): it fills the SQL in, runs it only when the text came out different, can wait for settings to settle, and drops a run a newer one overtook. The report's queries and references and `LiveCharts` run through it; each decides whether to run and shows its own state.
- `params.js`, `control-panel.js`, `chart-renderer.js`, `svg-bar-chart.js`, `chart-format.js` — Settings and charts in the side panel (#391, #426). Controls may take several picks (`multiple`, as menus with checklists), and `param-filters.js` keeps a vector layer's features to the chosen options (`param_filters`, SchmidtDSE/glen#572) and fills the controls' tokens into its `default_filter` (`filter-tokens.js`, shared with subject boundaries, SchmidtDSE/glen#604). Params, the controls' markup and styles, the SVG bar chart and its number formats were ported from glen-charts, not imported, and now change separately: keeping specs compatible with glen-charts is not a goal, so port a glen-charts feature only when glen needs it. Charts and controls never float over the map.
- `param-base.js` — The number a control is relative to, read from a report query for the subject (`base`, SchmidtDSE/glen#626). A control over a span of numbers gives `min`, `max` and `step` in place of `options`; with a `base` its value and token are the difference, and the panel shows the two together.
- `panel-sections.js` — The layer panel's sections in their fixed order (Settings, Charts, Basemap, Layers), each with a heading that folds it (SchmidtDSE/glen#559), and its two views, which are the sidebar's View tab (Basemap and Layers) and Explore tab (Settings and Charts) (SchmidtDSE/glen#562, SchmidtDSE/glen#572). A plugin mounts into a named section, never onto the panel itself. A layer's own controls, and on a phone its legend, sit under its row. See `docs/design/panel-sections.md`.
- `settings-section.js` — The Settings section, first in the panel's Analysis view. Params mount here (#426); a layer's filter slider, time-series player and trajectory playback go under that layer's row instead, and come here only for a layer with no row (SchmidtDSE/glen#562). New controls go here, not over the map.
- `overlay-rail.js` — Shared bottom-left rail for what stays on the map (the legend, the H3 resolution badge), and the fallback for Settings rows on a page with no layer panel. Don't add floating panels.
- `app-header.js` — Optional app chrome band (logos, top-level nav) in `scrim` or `solid` mode. App-level UI goes here; controls go in Settings (`settings-section.js`).
- `layout-manager.js` / `sidebar-tabs.js` / `mobile-sheet.js` — glen's one layout since v5 (SchmidtDSE/glen#572, `docs/design/v5-layout.md`): a sidebar of tabs (View, Explore, Table, Chat; ids `layers`, `report`, `table`, `chat`) beside the map, one on show at a time, which an app may relabel (`tabs`); below 700px the sidebar becomes a bottom sheet with peek/half/full detents and the same tabs. The agent never switches tabs; a tab that gains something gets a dot. No gesture is bound to the map.
- `link-state.js` — The page's link keeps the view, the layers shown, the controls' settings and the area drawn on the map (`drawn`, up to 100 corners) (SchmidtDSE/glen#506), in the query string and rewritten in place. Everything read from a link is checked against the app's own layers and the controls' options.
- `report-config.js`, `report.js`, `report-cards.js`, `subject-map.js`, `peers-table.js` — The v5 report (SchmidtDSE/glen#572, `docs/design/v5-blocks.md`), loaded by `core/report.js` only when the config has `subject` or `sections`: tokens, a subject the reader chooses (list, search or map, with its outlines on the map), sections of cards over the sections' queries (`peers: true` rows filtered by id in the browser), and the Table tab ranking every subject by a score the reader re-weights. A subject may group its kinds into sidebar tabs in Explore's place (`subject.tabs`, SchmidtDSE/glen#627, `docs/design/v5-subject-tabs.md`; `splitView` and `followView` in `sidebar-tabs.js`). Agent tools: `choose_subject`, `get_ranking`. `report-export.js` puts the chosen subject's sections and the ranking first in glen-harness's export (`ChatUI#exportSections`, or `buildExport` for an app with no chat), with each peers query's code filtered to the subject and glen's card styles over a light palette.
- `boot-progress.js` — What a visitor sees while glen core starts (SchmidtDSE/glen#512): an overlay naming each step until the map is drawn, then a thin bar along the bottom until the agent is ready, with the chat input held until then. `core/main.js` reports the steps.
- `h3-grid.js` — The "Hex grid" button and the H3 grid it draws, with h3-js loaded on first use
- `geocoder.js` / `map-geocoder.js` — The geocoder behind the `geocode` tool, and the optional search box (`geocoder.search_box`), loaded only when an app shows it
- `icons.js` — The few inline SVGs shared by the header nav, the chat footer's links and its icon buttons.
- `footer-controls.js` — The chat footer's buttons as one set: solid icons, all in the button colour, for the harness's own (and its Export button), and a fixed order with the reasoning and model menus side by side.
- `theme.js` — Selects the chrome colour scheme (light/dark/auto) as a body class and applies per-app colour overrides inline; the tokens themselves live in `style.css`. Button text keeps 7:1 against its fill (SchmidtDSE/glen-template#13): an app's `primary` is darkened for the light palette and lightened for the dark one as far as that needs (`primaryTokens`).
- `dataset-citations.js` — How a dataset is cited, from its STAC record. Used by the data page and the local catalog tools.
- `data-page.js` — The data sources page (#433): every dataset the app loads with its citation, a `<dialog>` opened on the `#data` fragment and linked by default from the header nav and chat footer.
- `layer-info.js` — A layer's details under its row in the layer panel (SchmidtDSE/glen#563): summary, citation, columns on demand and a catalog browser link, built on first open.

Changes to the shared modules reach every app, so check `/core/` and the preview fixture when they touch layer registration, styling or the layout.

## Design decisions

Settled architectural calls are recorded in `docs/design/` so they aren't re-litigated. Read the relevant note before reopening one of these questions.

- [`docs/design/tool-call-parsing.md`](docs/design/tool-call-parsing.md) — why tool-call dialect recovery (`parseEmbeddedToolCalls` / `looksLikeAttemptedToolCall`, now in glen-harness's `src/agent.js`) lives in the harness and is kept, not moved to the server/proxy or replaced by a library.
- [`docs/design/data-scope.md`](docs/design/data-scope.md) — why which-data-exists is a deployment property rather than a model-supplied tool argument, why the prompt's `discovery` flag is read off the tool registry instead of app config, and why the `query` escape hatch was deliberately left open.
- [`docs/design/prompt-prefix-stability.md`](docs/design/prompt-prefix-stability.md) — why dynamic content stays out of the leading bytes of the request, so prompt-prefix caching keeps paying off.
- [`docs/design/panel-sections.md`](docs/design/panel-sections.md) — the layer panel's named sections and their order, why Map stays above Layers, how toggles and actions are told apart, and the Map and Analysis views that replaced the Legend tab.
- [`docs/design/v5-extensions.md`](docs/design/v5-extensions.md) — what is config, what is app code in the app's repo, and what earns a glen plugin (no app's data paths, more than one app); the extension API app code is written against (`ctx.callTool`, `ctx.addTab`, `cardType`, `reportToken`, `ctx.query`, the uploads event).
- [`docs/design/v5-subject-tabs.md`](docs/design/v5-subject-tabs.md) — a subject's kinds grouped into sidebar tabs (Species and Region): one subject, the sidebar following its tab, a tab opening on its last subject, and the agent never moving the reader off View, Table or Chat.
- [`docs/design/interfaces.md`](docs/design/interfaces.md) — the interfaces every part meets through (one set of tokens, one `when`, one path for layers, one subject, outside components doing the heavy work), which parts still read their own, and the rules for new work. Read it before adding a part or a config key.
- [`docs/design/v4-layout.md`](docs/design/v4-layout.md) — why glen core's shared modules stay in `app/`, and why v4 deletes the full app's own modules instead of moving the shared ones.

## Configuration
- `layers-input.json` — An app's static config: catalog, collections, plugins, map view. `core/layers-input.json` is glen core's example; `preview/layers-input.json` is the preview fixture.
- `config.json` — Generated at deploy time by k8s (LLM models + API keys from secrets)
- Both are merged by `core/main.js` at startup; runtime config overrides static config
- **Full configuration reference:** `docs/guide/configuration.md` (the VitePress site is the canonical user docs)

### Asset formats in `layers-input.json`

Each collection's `assets` array supports three formats:

**1. Simple string** — include a STAC asset by ID, using defaults:
```json
"assets": ["cpad-holdings-pmtiles"]
```

**2. Object** — override display name, style, filters, etc.:
```json
"assets": [
  {
    "id": "irrecoverable-total-2018-cog",
    "display_name": "Irrecoverable Carbon (2018)"
  }
]
```

**3. Versioned** — multiple STAC assets behind one logical layer, selectable via dropdown:
```json
"assets": [
  {
    "id": "watersheds",
    "display_name": "Watersheds",
    "versions": [
      { "label": "L3 – Major Basins",   "asset_id": "hydrobasins_level_03" },
      { "label": "L4",                   "asset_id": "hydrobasins_level_04" },
      { "label": "L5",                   "asset_id": "hydrobasins_level_05" },
      { "label": "L6 – Sub-catchments",  "asset_id": "hydrobasins_level_06" }
    ],
    "default_version": "L6 – Sub-catchments"
  }
]
```

When `versions` is present, the layer panel shows one checkbox + a `<select>` dropdown. Switching versions swaps the visible map asset without adding/removing layer entries. The `default_version` matches by label (falls back to first entry if not found). All per-asset config options (`default_style`, `default_filter`, `colormap`, etc.) apply to every version uniformly.

Works for both PMTiles (vector) and COG (raster) assets. All versions must share the same layer type.

## Git workflow — branch protection

The `main` branch is protected: **direct pushes are rejected**. All changes must go through a pull request.

**Committing and pushing changes:**
1. Make changes, then commit:
   ```bash
   git add <files>
   git commit -m "<message>"
   ```
2. Create a feature branch and push:
   ```bash
   git checkout -b <branch-name>
   git push -u origin <branch-name>
   ```
3. The push output includes a PR URL — open it to create the pull request:
   ```
   remote: Create a pull request ... by visiting:
   remote:   https://github.com/SchmidtDSE/glen/pull/new/<branch-name>
   ```
4. After the PR is merged, **always clean up**:
   ```bash
   git checkout main
   git pull
   git branch -d <branch-name>
   ```

> If the user confirms the PR has been merged and asks to "clean up" or "switch back to main", run all three cleanup commands together.

## Deployment

Downstream apps pin a specific jsDelivr ref — either a release tag (`@vX.Y.Z`, preferred) or a commit SHA. `@main` is **not** used by any deployed app; merging a PR here does *not* propagate to downstream apps until those apps bump their pin. Coordinating that bump across the fleet is the job of the private [geo-agent-ops](https://github.com/boettiger-lab/geo-agent-ops) repo.

**Release flow:**
1. Merge feature PRs to `main` here.
2. Cut a release with `gh release create vX.Y.Z --target main --generate-notes` (or edit notes for migration-relevant changes).
3. geo-agent-ops opens PRs against each downstream app to bump its pin.

Because every consumer is pinned, `jsdelivr.net` cache purges are normally unnecessary; the only situation that needs them is a SHA-pinned demo where a force-push rewrote the SHA's content (don't do this).

**Live deployments:**
- [SchmidtDSE/glen-template](https://github.com/SchmidtDSE/glen-template) → canonical starting point for new apps; deployed to GitHub Pages as live demo (pinned to a tag).

Downstream apps serve a static HTML file that loads the pinned app code from jsDelivr at runtime. Two cases are easy to conflate:

- **The library ships a new version here.** Pinned downstream apps are unaffected and need no action — that's the whole point of pinning. Nothing to roll out.
- **A downstream app bumps its own pin.** This *edits the app's `index.html`*, so the new file must be re-served. How depends on the deployment:
  - **GitHub Pages** (e.g. the glen-template demo) — auto-rebuilds on push; nothing further needed.
  - **k8s pods that `git clone` at pod start** (initContainer, e.g. the `padus` deployment of glen-template) — the running pod keeps serving the `index.html` it cloned at startup, so you **must** `kubectl -n biodiversity rollout restart deployment/<name>` for the initContainer to re-clone the new pin. No `kubectl apply` is needed when `index.html` comes from the clone rather than a ConfigMap.
  - **k8s pods serving content from a ConfigMap** (private configmap-based apps) — regenerate and `kubectl apply` the ConfigMap, *then* rollout restart.

## Development
- Local: `python -m http.server 8000` from the repository root, then open `http://localhost:8000/core/`
- Create a local `core/config.json` with LLM model configs for development
- `config.json` is in `.gitignore` — never committed (contains API keys)

### Development dependencies (pnpm)

Node packages are for development only — tests, the docs site, and rebuilding
the vendored bundle. None is served to users. They are installed with pnpm
(version pinned in `package.json`'s `packageManager`; `corepack pnpm install`
fetches it), never npm, because of the supply-chain settings in
`pnpm-workspace.yaml`:

- no dependency runs an install script (`allowBuilds`; a new dependency that
  wants one fails the install until someone decides);
- a version must be a week old before it can be installed (`minimumReleaseAge`);
- a release with weaker provenance than earlier ones is refused (`trustPolicy`).

Don't loosen these to get past an install error; say why in the PR if one has
to change. CI installs with `--frozen-lockfile`.

### Vendored dependencies

glen core loads glen-harness from `cdn.jsdelivr.net/gh/SchmidtDSE/glen-harness@<tag>`; there is no copy here. The tag is `HARNESS_TAG` in `core/harness.js`, the one place a harness URL is written (`core/main.js` and `core/plugins/mcp.js` take theirs from it). Change glen-harness, tag a release, and bump that line. To try an unreleased harness, set `window.GLEN_HARNESS_URL` in the page before `main.js` loads, or on localhost add `?harness=<base url>` to the address (SchmidtDSE/glen#511).

`app/vendor/hyparquet.js` is a **committed build artifact**, pre-bundled with
esbuild so apps have no runtime dependency on a third-party ESM host (#343).
Rebuild with `pnpm run build:vendor`; CI fails if the committed file doesn't
match a fresh build. Never hand-edit it, and see `app/vendor/README.md` before
bumping its version. Every other third-party library loads from its CDN as
an SRI-hashed page-global `<script>` tag, which glen core adds itself unless
the page already has one: MapLibre and PMTiles from `PAGE_SCRIPTS` in
`core/boot.js`, the chat's libraries from glen-harness's `CHAT_SCRIPTS`, h3-js
from `app/h3-grid.js`. See `docs/design/page-dependencies.md` (which amends
#344).

## Testing

- `pnpm test` runs the suite; `pnpm run test:coverage` prints a per-module coverage table.
- Tests live in `test/`; CI runs them on every PR (`.github/workflows/test.yml`).
- The test runner is [vitest](https://vitest.dev/). Browser-bound modules are not in jsdom — they're left to manual verification in deployed apps.

### Reviewing visible changes

Browser-bound modules have no test harness, so UI changes are reviewed by
using them. Publish a live preview of your branch to GitHub Pages and lead with
the URL rather than describing the change — this is how the team reviews the
visible surface, and it has caught bugs no unit test would (a data URI whose
quotes voided a CSS declaration, specificity ties that silently lost, a flex
rule that made a panel unscrollable on a phone).

Invoke the **`deploy-preview`** skill, or see `preview/README.md` for the
fixture and `.github/workflows/gh-pages.yml` for the staging step. In short:

```bash
git push -f origin <branch>:preview/<name>   # only preview/* may deploy
gh workflow run gh-pages.yml --ref main     # main, not your branch — see the skill
```

→ `https://schmidtdse.github.io/glen/preview/<name>/`
(`/preview/` indexes them; every `preview/*` branch is rebuilt on each deploy,
so publishing yours does not take anyone else's offline)

### Scripted chats on a live app

A script that chats on a deployed app goes through that app's LLM proxy and is logged as its traffic. Mark it, so that counts of real use can leave it out (SchmidtDSE/glen#713): send `X-Client: glen-test`, or `glen-test/<what>`. Set it on the LLM route only; on every request it would add a CORS preflight to the tiles and data. In Playwright:

```python
async def mark(route):
    await route.continue_(headers={**route.request.headers, "x-client": "glen-test"})
await context.route("**/api/llm/**", mark)
```

### Module coverage status

When a PR touches a covered module, expect tests to change too. When it touches an uncovered one, verify by hand at `/core/` or on a preview. The agent, chat and export are tested in glen-harness.

| Module | Coverage | What changes here should be tested |
|---|---:|---|
| `app/panel-sections.js`, `app/panel-actions.js`, `app/sidebar-tabs.js` | covered | `test/panel-sections.test.js` — the fixed order whichever section comes first, the heading that folds a section and its ARIA, folds remembered and unfolded, the actions row in the Map section, a filter slider naming its layer; `test/panel-actions.test.js` — the row with no Map section; `test/panel-views.test.js` — the sidebar's tabs and the panel's views (SchmidtDSE/glen#562, SchmidtDSE/glen#572): View, Explore and Chat in order, the opening tab, Report offered only with content and opened for the app's own content, a subject's tabs in Explore's place following the subject (SchmidtDSE/glen#627), a linked subject's tab opened (SchmidtDSE/glen#665, `test/report.test.js`), a dot for the agent's chart and none once opened, the visitor's tab remembered, arrow keys, a layer's controls under its row, legends moved under their rows and back; `test/reveal-control.test.js` — a slider the agent makes brought into view (group and section opened, scrolled and marked) when its tab is on show, and otherwise a dot and the same when the tab opens, with nothing about the layout in the tool's result or description (SchmidtDSE/glen#570). The look is browser-bound; verify on a preview at desktop and phone width. |
| the page's chrome, for WCAG 2.1 AA (SchmidtDSE/glen#366) | covered | `test/accessibility.test.js` — axe over the header, sidebar, chat, layer panel and a card (names and roles only: contrast and layout need a browser), the skip link, focus when the sidebar hides, its width by arrow keys, a card's figure as a tab stop only while it scrolls. New chrome belongs in its first test. For contrast, 200% zoom and 320 px, run axe in a real browser. |
| `app/report-config.js`, `app/report.js`, `app/report-cards.js`, `app/peers-table.js`, `core/report.js` | covered | `test/report.test.js` — tokens (nested, files, cycles), kinds of subject and the region, `when` by control and kind, references (subject and values), custom card types and code tokens, the subject list, finding a subject by id, name or part of one, the bounds across the antimeridian, a map click choosing in any kind (a search kind through its lookup, overlap by the tiles' area, then boxes, then the top outline) and the region's map pick (SchmidtDSE/glen#647), `when: { tab }` and `when: { not }` for sections, cards, series and controls (`test/when-tab-not.test.js`, SchmidtDSE/glen#648), the section menu one section at a time as tabs inside Explore (`test/section-tabs.test.js`, SchmidtDSE/glen#651: the first on show and the overview in every tab, only the shown section run, the link, arrow keys, the others not loaded for the agent and run for it and for the saved report, `when: { section }` for cards, controls and the scope, a section id the report lacks refused), View layers as kinds (`test/layer-kinds.test.js`: the layer's outlines and source, a subject from a link named once its tiles load (SchmidtDSE/glen#662), cells from its hex asset through `layer_cells`, `{{RES}}` and a typed `{{ID_FILTER}}`, the layer on with its kind, clicks only while the report is on show; SchmidtDSE/glen#648; and through the map's one path, SchmidtDSE/glen#657: the kind shown when its layer comes on from anywhere, the subject kept, the fallback when its layer goes off, nothing turned off on leaving, a tab given a kind while hidden; a kind from its layer alone, its id property and cells from the asset's `table:primary_key` and `glen:hex`, the kind's own winning; found by name or id from the collection's table of the same features, several returned as candidates, and a name refused for a numeric id with no table, SchmidtDSE/glen#678), sections and their cards, peers rows filtered by id, queries re-run for a subject's tokens only, a drawn or uploaded area, an upload filtered and broken down by its columns (`grouped` cards), a kind too large to list (found by its `search` query as the reader types and by `lookup` for links and the agent, a cached match deciding only an exact id or name), a warning when a control and the config define the same token; subject tabs (SchmidtDSE/glen#627: the config's checks, the picker, sections, menu and controls kept to the tab, each tab's last subject, a tab with none running nothing, the sidebar wired to follow); lazy sections (run once in view, again only in view for a new subject, peers queries regardless, none without an IntersectionObserver; for the agent's `choose_subject` every section runs and the tool waits for their numbers and for a list still loading, and `describe()` gives bar values and a failed query's error, SchmidtDSE/glen#675; `choose_subject`'s description naming each section's label, first blurb sentence and kinds, SchmidtDSE/glen#684, and each kind's tab, SchmidtDSE/glen#683; its candidates carrying the search's label, SchmidtDSE/glen#682); `test/peers-table.test.js` — the scoring (mid-rank percentiles, ties, weights, reversed variables, the scope recomputing percentiles, 6 significant digits), the link state, the map's colours, the ranking limited to a drawn or uploaded area (a subject's point or box centre, holes and multipolygons, percentiles among those inside, with the scope, the draw and uploads plugins' events taken only after the Table's buttons, SchmidtDSE/glen#687). The cards' and table's look is browser-bound; verify on `preview/<branch>/high-seas/`. |
| `app/report-export.js` | covered | `test/report-export.test.js` — the report's opening (title by `when`, the filters, byline and citation), nothing before a subject is chosen, a section per report section with its cards (colour kept; heading, blurb, method and busy state left out), each query's code (a peers query filtered to the subject, quotes doubled) and the subject's rows, a section still running left out, the ranking with its scope and weights, markdown tables, the stylesheet's rules filtered to the figures' classes, the export on for `true` or a block, the stylesheet fetched once. The export document itself is tested in glen-harness; check one from a preview. |
| `core/plugins/sdm.js`, `app/sdm.js`, `app/sdm-tab.js`, `app/sdm-export.js` | covered | `test/sdm.test.js` — the fit_sdm request (defaults left out, marine, uploads), the study area, the link (GBIF and OBIS only), presences and absences from an upload's column and one species of several, the SQL reading only the options' datasets, the IUCN match, the protected share's credit for coarse cells, the code to refit; the plugin's tab, its menus from the server, an upload fitted with the long-fit poll, the server unreachable, a model from the link. `test/sdm-export.test.js` — the fitted model's section of the export: the run, scores, https file links only (never the IUCN range), the request and code escaped, the card without its buttons and with loading figures marked, its styles over the light palette, nothing before a fit. The map and the look are browser-bound; verify on `preview/<branch>/global-30x30/` with a real fit, then export. |
| `app/settings-section.js` | covered | `test/settings-section.test.js` — the section first in the layer panel, hidden when nothing in it shows, the rail fallback, a filter slider beside the params. |
| `app/overlay-rail.js` | 100% | `test/overlay-rail.test.js` — rail creation, slot ordering, mount/remove, per-document mounting |
| `app/app-header.js` | 100% | `test/app-header.test.js` — config resolution, nav derivation from `links`, logo slots, mobile takeover |
| `app/footer-controls.js` | covered | `test/footer-controls.test.js` — the order whatever order the harness adds its buttons in, icons that keep each button's name, state and click, Export's icon. The look is browser-bound; verify on `preview/<branch>/footer/` and `footer-dark/`. |
| `app/theme.js` | 100% | `test/theme.test.js` — theme resolution, fallback, body class application, `primary` adjusted to 7:1 for each palette |
| `app/mobile-sheet.js` | partial | `test/mobile-sheet.test.js` — the pure detent maths (`detentHeights`, `nearestDetent`, `stepDetent`); the tabs are the sidebar's (`app/sidebar-tabs.js`, above). Drag and the media-query switch are browser-bound; verify on a phone. |
| `app/stac-imagery.js` | covered | `test/stac-imagery.test.js` — the API from the collection, date windows, the search request, scenes kept one a place a day and every place covered before gaps are filled, the padded search area, the scenes' sources bounded and ordered clearest on top beneath the anchor, replaced scenes dropped once the new tiles load or after a time on a map that never goes idle, `prefer: "date"`, no search below the minimum zoom, no new search inside the area searched, an API without sort or query, the row's notes, the controls' tokens, the catalog entry, the prompt and `describe_layer`, MapManager's show, hide, `set_style` and `set_time`, and a mosaic from a server (`mosaic_url`, SchmidtDSE/glen#658: the tile URL, one source for any view, the old window kept up to 30 s, the row's error when the server fails a tile). Drawing is browser-bound; for a mosaic use `preview/<branch>/imagery-mosaic/`; verify on `preview/<branch>/imagery/` against Earth Search. |
| `app/raster-frames.js` | 100% | `test/raster-frames.test.js` — frame lists, bucket listing, date windows and steps |
| `app/frame-player.js` | partial | `test/frame-player.test.js` — playback, waiting for frames to load, preloading, ranges; `test/map-manager.time-series.test.js` — the frame layers on the map. The panel is browser-bound; verify on a preview. |
| `app/catalog-tree.js`, `app/stac-details.js`, `app/catalog-tools.js` | covered | `test/catalog-tree.test.js`, `test/stac-details.test.js`, `test/catalog-tools.test.js` — both catalog layouts, depth, scope (no collection outside the config), S3 path rules, a collection's STAC items (#462), its citation section (#482). This renderer is the reference for catalog text, not a copy of geo-query's `stac.py`. |
| `app/dataset-citations.js`, `app/data-page.js` | 100% | `test/data-page.test.js` — the default link and its opt-out, the chat footer's link (`dataFooterLinks`, left out when the header nav has it), the catalog list with sub-collections, escaping, opening and closing on `#data`. The page's look is browser-bound; verify on a preview. |
| `app/layer-info.js` | covered | `test/layer-info.test.js` — catalog browser links (Portolan by default, another, none), the description's first sentence, the panel built on first open with only http(s) links, columns built on first open and filtered above 15, catalog text kept as text, the ⓘ only for catalog layers and its slot first under the row, the Data page's catalog link. The look is browser-bound; verify on a preview at phone width. |
| `app/cog-tiles.js` | covered | `test/cog-tiles.test.js` (band settings, tile URLs, catalog renders, classes on the band or the asset (SchmidtDSE/glen#728); a categorical render's named colormap sent as `colormap_name`, tested in `test/core-portolan.test.js`, SchmidtDSE/glen#630) and `test/core-portolan.test.js` (the same rules in glen core). |
| `app/tile-servers.js` | covered | `test/tile-servers.test.js` — `titiler_url` as one URL or a list, URLs rewritten for a backup with a named colormap's colours in its place, the health check (at the first tile, for a 5xx or no answer, never for a 4xx, one at a time and spaced out), the first backup that answers, back to the first server when the backup fails, rasters drawn again after a switch and nothing else, colormaps fetched again from a backup. Failing over on a real map is browser-bound; verify with the first server's requests blocked. |
| `core/portolan.js`, `core/portolan-catalog.js` | covered | `test/core-portolan.test.js` — tile, style and raster discovery, style conversion, hover fields from a style's `glen:tooltip_fields` (`styleTooltip`, SchmidtDSE/glen#573), the missing-value guard, catalog walk, prompt; `test/core-prompt-budget.test.js` — the prompt's layer index stays under a character budget on a large catalog and repeats no line (properties, styles and statistics belong to `describe_layer`, columns and data files to `get_schema`) |
| tile files that answer late (`core/portolan-catalog.js`, `MapManager#refineLayer`) | covered | `test/late-tile-files.test.js` — the other layers loaded without them, one wait for all, each file read once, the record corrected in place, a file that fails in the end; on the map, a wrong type or source layer redrawn in its place with its visibility, filter and hover handler, nothing redrawn when the guess was right, a restyle and hover fields set meanwhile kept, one version of several. Verify in a browser with a layer's `.pmtiles` requests held. |
| `core/map-tools.js` (`describeBand`), `core/portolan.js` (`dataClasses`) | covered | `test/describe-classes.test.js` — describe_layer's raster classes always the data's from STAC, an app's trimmed `legend_classes` given as the legend ("shows 131 of 856"), a long list as its count, the collection's legend table (parquet with the `metadata` role) and a lookup by `codes`, unknown codes named, an app's own classes when the data has none; get_stac_details printing a band's class count, not its list (SchmidtDSE/glen#673). |
| `core/map-tools.js` | covered | `test/core-map-tools.test.js` — published styles (paint, outline, filter and hover fields swapped together through `MapManager#applyPublishedStyle` and undone by `reset_style`; hover fields set by the app or `set_tooltip` kept, SchmidtDSE/glen#573), raster recolouring, fly_to forms, `set_time` only with a series of items. Rendering is browser-bound; verify at `/core/`. |
| `core/prompt.js` | covered | `test/core-prompt.test.js` — the app's prompt after core's, `system_prompt_url`, no prompt, an SPA's index page, core's own page. |
| `hosted/hosted-config.js`, `hosted/catalog-browse.js` | covered | `test/hosted-config.test.js` — the settings an app may give (no models, keys or plugin URLs, script URLs removed), joining the deployment's settings, the SQL worker's allowlist from the app's data hosts, `?c=` links, the four config addresses, slugs and the GitHub proposal link, the catalog walk. The builder and app page are browser-bound; verify on a preview at `/preview/<branch>/maps/`. |
| `core/main.js` | 0% | Bootstrap — verify by loading `/core/` locally, and an app with `"chat": false` (no glen-harness request but `src/tool-registry.js` and its SQL plugin's MCP client). `test/core-module-graph.test.js` checks that it loads no SQL or chart code at start, that it loads the harness only through `core/chat.js`, and that every `app/` module is reached from core or a plugin. |
| `core/chat.js` | covered | `test/core-chat-optional.test.js` — chat on unless `"chat": false`, only the tool registry loaded with no chat and the agent and chat modules with one; the layout with no chat (no chat markup, the layer panel filling the sidebar, the app's links in its footer unless the header's nav has them). The look is browser-bound; verify at desktop and phone width. |
| `core/export-parts.js` | covered | `test/core-export-parts.test.js` — plugins' parts of the export (`ctx.addExport`): the report first, then ready parts in order, a failing part left out, removal. |
| `core/tool-notes.js` | covered | `test/core-tool-notes.test.js` — notes added at request time and kept through a reconnect, a tool that needs another left out, the downloads note with its limit, naming the server's `export_results` where there is one and `COPY` where not, the controls' tools silent on charts without the charts plugin, the locate-me button (with `fly_to`) and the SDM tab (with `fit_sdm`); `test/core-export-parts.test.js` — the prompt's line on the export buttons. When adding a module, check what the agent is told with it on and off. |
| `core/run-query.js` | covered | `test/core-query.test.js` — `ctx.query` (SchmidtDSE/glen#572): rows from a JSON-format tool or one JSON cell, the tool's own SQL argument name and extra arguments, empty results, errors, no tool until one is registered, at most three at once, the row parser loaded on first use; `ctx.callTool` (SchmidtDSE/glen#585): a registered tool's text, its error thrown, a tool an optional server registers late waited for and then given up on; `test/core-module-graph.test.js` — not loaded at start. |
| `core/harness.js` | covered | `test/core-harness.test.js` — one release tag, the page's `GLEN_HARNESS_URL`, `?harness=` taken only on localhost. `test/core-module-graph.test.js` checks no other module writes a harness URL. |
| `app/link-state.js` | covered | `test/reset.test.js` — the panel's Reset and the app's name start the page from its defaults, asking first only when there is a conversation. `test/link-state.test.js` — the view, layers and other keys in the link, malformed values dropped, layers kept to the app's, only changes from the defaults written; `test/params.test.js` and `test/core-controls-plugin.test.js` — controls read from the link and held to their options, written when changed, removed at their defaults or when the control is removed. The wiring in `core/main.js` is browser-bound; verify at `/core/` with a link. |
| `app/boot-progress.js` | covered | `test/boot-progress.test.js` — the overlay from the start, a bar that never moves backwards, the swap to the bottom bar once the map is up, the chat input held and given back, failures on the overlay or the bar. The look is browser-bound; verify at `/core/`. |
| `core/boot.js` | covered | `test/core-boot.test.js` — main.js's testable pieces: the opening view (zoom 6 for a center without a zoom), loading highlight.js with its theme from the harness's script list, and the page's libraries and glen's stylesheets (SchmidtDSE/glen#511): each pinned with a hash, skipped when the page has it, in order, before the page's own stylesheets. The model list (SchmidtDSE/glen#542): from the model service's `/models` only, no stale list when it fails, the visitor's own key when the app offers it, and `config.json` read for `llm_endpoint` but not model names. |
| `core/plugins/mcp.js` | covered | `test/core-mcp-plugin.test.js` — server list resolution, rank and filters per server, per-server reconnect, unreachable servers, three tries with a backoff (none after a refused token), the stand-in `query` tool and chat notice for an unreachable first server, its tools returning on reconnect and its SQL sent under the server's own argument name, optional servers connecting in the background, prompt order, the MCP client from `core/harness.js`'s tag, the local catalog tools over Portolan collections (relative hrefs, the collection's column dictionary, no server catalog tools), servers in a Web Worker (#457), and the page's tokens filled into a server tool's SQL with a note in its description only in an app with controls or a report (SchmidtDSE/glen#668). Check a worker change against geo-query-wasm at `/core/`. |
| `app/scope.js` | covered | `test/scope.test.js` — the controls' tokens and `when` with no report, the report's tokens and subject context attached in either order, `fill` null and `whyUnbound` for a token unbound inside another, one scope per page, `offersTokens`, `boundNames` and `fillSqlArgs` (SchmidtDSE/glen#668), arguments ending in `_sql` filled too (SchmidtDSE/glen#697); charts over the report (waiting for a subject, rerunning for a new subject or control, hidden by kind and not rerun for the same SQL, the agent told which token is unbound); a `default_filter` filled with the subject's tokens and left be when unchanged. |
| `app/figures.js`, `app/plot-figures.js` | covered | `test/figures.test.js` — render_chart's names turned into the card's, either checked before a query runs, one series, several fields and a `group` column plotted, Plot awaited then drawn, an app's card type drawn as a chart (and one that loads its own data refused), render_chart's number and table, a configured chart in the card's names, a line and a histogram in a report section; `test/chart-renderer.test.js` — `buildPlotOptions`. The look is browser-bound; verify on a preview. |
| `app/run-step.js` | covered | `test/run-step.test.js` — the filled-in SQL run and kept, a run only for different text (or forced, or a text given beside the SQL), an error filling it in kept with nothing run, a failed run's error, a run a newer one overtook or a forgotten key's dropped, one run after a delay for several changes, the entry shown before put back when not ready, a text marked as shown; `test/live-charts.test.js` and `test/report.test.js` — the charts and the report through it. |
| `app/card-frame.js` | covered | `test/card-frame.test.js` — the card's parts, empty ones left out, only the buttons asked for, a message with no figure and a status line over one kept, folding, a new type keeping its states, the enlarge dialog; a report's bar card enlarged once drawn and a number never, a chart's card the same frame with its fold and remove. The look is browser-bound; verify on `preview/<branch>/forest-loss/` (charts) and `preview/<branch>/high-seas/` (report cards). |
| `core/plugins/charts.js`, `app/chart-tool.js`, `app/chart-renderer.js`, `app/svg-bar-chart.js` | covered | `test/core-charts-plugin.test.js` — `render_chart` registered by the core plugin, SQL through the registered `query` tool and its argument name, the error without one; `test/map-tools.test.js` — the tool itself; `test/live-charts.test.js` — chart cards in the side panel (after Settings, newest first), updates in place by `chart_id`, charts re-run when a control changes a token they use (debounced, a stale run dropped, errors on the card, `when` hiding and deferring), tokens in labels, configured charts, and `exportQuery` (a live chart's SQL, settings and title as shown, for the session export); `test/svg-bar-chart.test.js` — glen-charts' SVG bars and the long-to-wide rows for `series`. The look is browser-bound; verify on a preview. |
| `core/plugins/controls.js`, `app/params.js`, `app/control-panel.js`, `app/param-filters.js` | covered | `test/params-multiple.test.js` — several picks: option order, the SQL list, `any`, groups, labels, pills and the menu, `when`, the link and the agent; `test/param-filters.test.js` — layers that follow the controls; `test/when-tab-not.test.js` — a `when`'s `tab` and `not` (SchmidtDSE/glen#648), and a refused control saying which clause failed and what it found (`unmetWhen`, SchmidtDSE/glen#683); `test/params.test.js` — params ported from glen-charts: values held to options, range tokens, option tokens, `when` drill-downs, comment-aware token expansion, the bus and which tokens a change touched; `test/core-controls-plugin.test.js` — the Settings section, `create_control` (param and filter; an app's control only ever has its value set, SchmidtDSE/glen#686), `remove_widget`, `get_map_state`, the prompt, and the controls' markup and events. The look is browser-bound; verify on a preview. |
| `app/param-base.js`, a control's `min`, `max` and `step` | covered | `test/param-number.test.js` — numbers held to the span and its steps, the definition's checks, the token, link and agent, the slider and the box (typed past an end, emptied, unchanged), a base read for each subject (null until it is back, a late one dropped, a peers row, a missing query), the difference kept, no report query run again for a base, the export's wording. The look is browser-bound; verify on `preview/<branch>/heat-threshold/`. |
| `app/upload-table.js` | covered | `test/upload-table.test.js` — the route beside the MCP endpoint, the file sent once with the connection's current headers, a server without the store asked once, refused files, a server that never answers given up on after one more try (SchmidtDSE/glen#734), a path checked before it goes into SQL; `test/report.test.js` — the report's area read from the stored file (filters, breakdowns, values named as the browser names them) and filled in the browser without it; `test/upload-manager.test.js`, `test/core-draw-uploads-plugins.test.js`, `test/draw-upload-tools.test.js` — the chat's uploads stored there, with a bucket behind only when the options name one, and the agent's SQL source; `test/core-mcp-plugin.test.js` — `ctx.uploadTable` for the first server. Check a change against a real server: upload a file at a preview whose app proxies `/api/uploads`. |
| `app/draw-tools.js`, `app/upload-tools.js`, `app/upload-reader.js`, `app/shape-area.js`, `core/plugins/draw.js`, `core/plugins/uploads.js` | covered | `test/upload-reader.test.js` — the one reader every upload goes through (SchmidtDSE/glen#585): attributes kept with their types for polygons and points, a CSV of points (delimiters, coordinate columns by name, rows without coordinates left out), simplification at the fill resolution's tolerance (res 8's for a large part) with crossing rings repaired, Web Mercator, the size cap, no polygon cap by default; and a drawn or uploaded area as cells (filled once, listed when shorter); `test/report.test.js` — the report's area kind; `test/draw-upload-tools.test.js` — the two tools and their chat notices, the attribute columns, a file on the map that is still being stored or was refused (SchmidtDSE/glen#734); `test/core-draw-uploads-plugins.test.js` — the core plugins' wiring, and uploads going to the SQL worker when there is one (SchmidtDSE/glen#463), else to the query server, and to a public bucket only when the options ask for it; `test/upload-manager.test.js` — the two stores, including files given again to a worker that replaces the old one; `test/core-mcp-plugin.test.js` — `ctx.sqlWorker`. The draw control and upload button are browser-bound (`map-draw.js`, `upload-manager.js`); verify at `/core/`. |
| `core/convert-config.js`, `scripts/convert-to-core.mjs` | covered | `test/core-convert-config.test.js` — v3 `layers-input.json` and `index.html` to glen core: plugins from the opt-in keys, the default MCP server, dropped keys with notes, and the deploy-time MCP URL and token reaching `plugins/mcp.js`. Check a change against a real app: convert it, then compare its layers with the app on its v3 tag. |
| `app/query-filter-tool.js` | covered | `test/map-tools.test.js` — `filter_by_query` itself; `test/core-mcp-plugin.test.js` — the tool in glen core's MCP plugin, its SQL through the registered `query` tool. |
| `app/query-style-tool.js` | covered | `test/query-style-tool.test.js` — `style_by_query` (SchmidtDSE/glen#159): the SQL it wraps (ids as text, no infinities), ramps, ranges and log scales, categories, one row per feature, the legend and hover value from the query and their end when another style is set, a clear fill filled, ids that match nothing in view reported with examples of both. The `match` expression is checked by MapLibre only in a browser; verify with a chat question on a live app. |
| `app/hex-tools.js`, `core/plugins/hex.js` | covered | `test/hex-match-layer.test.js` — `match_layer` (SchmidtDSE/glen#540): a raster's colour map and range taken by a hex layer and a live one, the call's own winning, a linear scale, a layer that cannot be matched refused, a colour map read once. `test/core-hex-plugin.test.js` — the two hex tools in glen core, metadata over https for a server, and with a worker server the tile protocol and metadata read through the client behind `register_hex_tiles`; the `scale` argument and the `suggested_scale` default (SchmidtDSE/glen#481). `test/map-tools.test.js` — one colour range across levels for AVG, MIN and MAX tilesets and for a `range` the call gives, and the palette and range in the result (SchmidtDSE/glen#520, SchmidtDSE/glen#521); `test/map-manager.hex.test.js` — a second call for a drawn tileset recolouring it in place; `test/live-hex.test.js` checks the same for live layers, and `test/live-hex-report.test.js` live layers over the report's tokens: waiting for a subject, rebuilt only when the SQL comes out different, a section's `when` (SchmidtDSE/glen#626). `test/map-tools.test.js` — a GeoJSON layer the page cannot read reported as an error, its value range and bounds taken from its own features, and a vector layer of a GeoJSON-only tileset refused (SchmidtDSE/glen#522). `test/hex-layer-helpers.test.js` and `test/map-manager.hex.test.js` cover the log ramps and the scale MapManager reports. Drawing is browser-bound; verify at `/core/` with both kinds of server. |
| `app/map-control-tools.js` | covered | `test/map-control-tools.test.js` — default and app hint text, fly_to with and without layer extents, the reset_style hook, `get_map_state`'s view with its bounds (SchmidtDSE/glen#715); `test/map-tools.test.js` — the shared tools' execute paths. |
| `app/animation-manager.js` | partial | `test/animation-manager.test.js` — the pure helpers (`sampleTrack` on short and long tracks, `cellBoundary`, the seasonal clock's `cycleYearStart`, `cycleLabel` and `parseCycleDate`, `trailPieces`, `entityMatches`), and a layer's frames, filters and `setTime` built without its panel; `test/map-manager.time-series.test.js` — `set_time` routed to a trajectory layer. MapLibre sublayers and the controls panel are browser-bound; verify visually. |
| `app/map-manager.js` showing and hiding | covered | `test/map-manager.one-path.test.js` — the one path for turning layers on and off (SchmidtDSE/glen#657): the checkbox and cycle button following whoever calls `showLayer` or `hideLayer`, `onVisibility` listeners (the link and the report), a layer turned on raised above the others but under what the map draws over them, `raise: false` to put one back, `visibleTopDown`; `test/map-manager.move-layer.test.js` — `move_layer` (SchmidtDSE/glen#714): top, bottom, above and below, a layer's parts moving together (outlines, versions, frames, imagery scenes, trajectories), a hidden layer shown first, the refusals, and `layer_order` in `get_map_state`. Nothing outside MapManager touches a checkbox. |
| `app/map-manager.js` map key | covered | `test/map-manager.map-key.test.js` — the Table's score ramp first in the map's legend (SchmidtDSE/glen#722), the layer filling the same features stepping back (no legend, transparent, still on) and coming back, an opacity set meanwhile kept, no box on a phone. When it shows is `startTable` in `core/report.js`; verify on `preview/<branch>/high-seas/`. |
| `app/map-manager.js` published styles | partial | `test/map-manager.published-style.test.js` — `applyPublishedStyle` swaps paint, outline, filter and legend, and `resetStyle` restores them. The rest of map-manager is in the row below. |
| `app/hillshade.js` | covered | `test/hillshade.test.js` — hill shading over rasters (SchmidtDSE/glen#660): offered only when the app asks, its paint over the default, just above the topmost raster on show and hidden with none, following rasters as they come and go without looping, the switch. The look is browser-bound; verify on `preview/<branch>/` with a raster on, tilted over mountains. |
| `app/basemap-tools.js` | covered | `test/basemap-tools.test.js` — the basemap in get_map_state (before the layers, left out for one layer, a custom one's description), `set_basemap` and its choices, the imagery date (the image for the zoom on show, no date low down, other zooms, refused off the satellite basemap, a failed service). Esri's answer is recorded in the test; check a change against the live service. |
| `app/h3-grid.js` | covered | `test/h3-grid.test.js` — resolution from on-screen cell size (and v3's choices at mid-latitudes), the cell cap, edge padding, the antimeridian, h3-js loaded lazily with SRI. The button is browser-bound; verify on a preview. |
| `app/map-geocoder.js` | partial | `test/map-geocoder.test.js` — the adapter between our geocoder and maplibre-gl-geocoder. The box itself is browser-bound; verify on a preview with `geocoder.search_box`. |
| `app/download-terms.js` | covered | `test/download-terms.test.js` — rows and summaries, windows, comments and strings, paths in every form, and `offer_download`: refused for a restricted dataset's rows, allowed for a summary, its description naming the dataset; everything allowed for `"downloads": "private"`, an app behind a sign-in. |
| `core/plugins/downloads.js`, `app/query-download.js` | covered | `test/query-download.test.js` — rows by `format: "json"` or one JSON cell (geo-query), the call's endpoint passed on, errors returned as text, 64-bit integers kept exact, geometry as GeoJSON or WKT, CSV quoting, rows packed as arrays with their count and size, rows packed as arrays with their count and size, the row limit, a large result handed to the server's `export_results` and built in the page when that refuses, `"downloads": false` (with `test/core-mcp-plugin.test.js` for the tool), a large result handed to the server's `export_results` and built in the page when that refuses, `"downloads": false` (with `test/core-mcp-plugin.test.js` for the tool), `offer_download` (terms and SQL checked when offered, tokens filled in then, GeoJSON only with a geometry), its buttons under the answer and never in the steps (SchmidtDSE/glen#741), and the notes. The buttons' look is browser-bound; check one at `/core/` with each kind of server. |
| `core/plugins/geolocate.js` | covered | `test/core-geolocate-plugin.test.js` — the button, `get_user_location` only on `agent_tool`, the app's `geolocate` setting when given no options. |
| `app/filter-types.js` | covered | `test/filter-types.test.js` — filter literals matched to the tile field types (numeric strings against numbers, numbers against strings, `match` labels, `in` lists), `set_filter` reporting what it changed; `test/map-manager.filter.test.js` — `set_filter` refusing a field the tiles do not carry, and counting matches in the loaded tiles rather than what was drawn before the filter (SchmidtDSE/glen#527). |
| `app/published-styles.js` (`valueColour`), `app/legend-helpers.js` (`legendForStyle`) | covered | `test/style-colours.test.js` — colours behind a grey for "no value" read for the agent and the legend, and those features kept on the map; a publisher's class names (`glen:legend`) used only when their colours are drawn, kept through `apply_style` until the colours change; hover numbers rounded. Check a change against every style in the live catalog. |
| `app/style-numbers.js` | covered | `test/style-numbers.test.js` — numeric strings read as numbers in `interpolate` and `step` stops, arithmetic arguments and plain numeric paint values, field names and `match` labels left alone, and `set_style` reporting what it changed (SchmidtDSE/glen#499). |
| `app/map-manager.js`, `app/layout-manager.js`, `app/map-draw.js` | 0% | Browser-bound (DOM, MapLibre). Verify visually on a preview or at `/core/` — no harness yet. `test/core-chat-optional.test.js` covers `buildLayout` with no chat, and the sidebar built for an app that asked for the floating layout. |


