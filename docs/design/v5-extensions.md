# v5: what is config, what is app code, and what is a glen plugin

Status: proposed, SchmidtDSE/glen#572 and SchmidtDSE/glen#585.

Each glen-charts app was a page of its own code. Moving them into glen must
not turn each one into a plugin in this repository. This note says where a
piece of an app belongs, and lists the API that app code is written against.

## Three places a feature can live

1. **Config, no JavaScript.** The subject, tokens, sections of cards, the
   controls and the Table tab (`v5-blocks.md`, `v5-subjects.md`). Most of a
   glen-charts app ends up here: ca-30x30's assessment, the high seas
   ranking and datacenters need no code.
2. **App code, in the app's repository.** A module the app lists in its
   `plugins` by URL, written against the extension API below. A card the
   config cannot draw, a token built by code, a tab of the app's own, or a
   tool for its agent goes here. global-30x30's `iucn/species.js` is app
   code today.
3. **A glen plugin, in `core/plugins/`.** Only for a capability that
   - names no app's data: no bucket paths, collection ids or wording of one
     app (an app gives those as options), and
   - serves more than one app, or a service the lab runs for several apps,
     and
   - needs something the extension API does not offer, or would be written
     the same way in every app that uses it.

   Today's plugins pass this test: SQL through MCP, charts, controls, draw,
   uploads, hex layers, locate-me and downloads.

**The test:** if adding a plugin here means glen knows one app's bucket
path, it is app code. When a second app wants the same app code, it moves
here, with the paths turned into options.

**When app code needs something glen lacks,** add it to the extension API,
not a plugin that does the whole job. The API grows by small, general
pieces: a tab, a card type, a token, an event.

## The extension API

A plugin's `setup(ctx, options)` gets:

| Piece | What it is for | Since |
|---|---|---|
| `ctx.config`, `ctx.map`, `ctx.catalog` | the app's settings, the `MapManager`, the loaded collections | v4 |
| `ctx.tools.registerLocal(tool)` | a tool for the agent | v4 |
| `ctx.addPrompt(text)` | a static section of the system prompt | v4 |
| `ctx.query(sql)` | rows from the app's SQL server, outside the chat | v4.13 (SchmidtDSE/glen#574) |
| `ctx.callTool(name, args)` | the text of a tool any plugin registered, such as an MCP server's, outside the chat; waits for an optional server's tool | v5 (this note) |
| `ctx.onReady(fn)` | run once the agent and chat exist (or with none) | v4 |
| `ctx.cardType(name, def)` | a report card the config cannot describe | v5 |
| `ctx.reportToken(name, fn)` | a token whose SQL is built by code | v5 |
| `plugin.prepare({ config, runtimeConfig }, options)` | work that needs only the config, started beside the catalog and map, before `setup` (the MCP plugin's connections) | v5.1 |
| `ctx.addTab(name, label)` | a sidebar tab of the plugin's own, before Chat; returns its pane | v5 (this note) |
| `ctx.loadH3()` | h3-js, the page's one SRI-pinned copy, so app code draws H3 cells without loading its own | v5 (this note) |
| `ctx.noteTabNews(name)` | a dot on that tab while it is closed | v5 (this note) |
| `ctx.addExport({ ready, sections, css })` | sections of the plugin's own in the export, after the report's and before the chat's questions; a plugin offers no download of its own (`core/export-parts.js`) | v5.1 (SchmidtDSE/glen#585) |

And on `window`, from the plugins that make them:

| Event | Detail | From |
|---|---|---|
| `geojson-read` | an uploaded file as read: `kind` (`polygon` or `point`), `geojson`, `attributes`, `layerId` | uploads |
| `region-drawn`, `region-cleared` | the drawn area changed; `ctx.draw.getGeometries()` gives it | draw |

Uploaded files reach every consumer (the chat, the report, a tab) through
the uploads plugin and this event, so no app code reads files itself
(SchmidtDSE/glen#585).

### A service other than SQL: `ctx.callTool`

App code that calls a service other than the SQL server (the SDM server's
`fit_sdm`, say) calls the tool through the registry, as `ctx.query` does for
`query`: the app lists the server once, in the `mcp` plugin's `servers`, and
a tab and the agent share one connection, its token and its worker. What the
page can call, the agent can too, which suits glen: a reader can fit a model
from the tab and then ask the chat about it.

Considered and not taken:

- **A client of the plugin's own (`ctx.mcpClient(url)`).** The URL is then
  given twice, the connection and its token handled twice, and the agent
  does not see what the tab calls. It wins only for a server the agent must
  never see, which no app has asked for.
- **Nothing in core,** each plugin importing the harness's MCP client. Every
  plugin solves the same problem again, and glen loads harness code in more
  than one place.

What follows from it:

- A server's `include` and `exclude` filters hide a tool from the page as
  well as the agent. A tool for the page only would need a flag in the
  registry; none is needed yet.
- An optional server connects in the background, so `callTool` waits up to
  15 seconds for a tool to be registered, then fails naming it.
- It returns the tool's text and throws its error; callers parse JSON.
- The harness's client sends a call once more after a timeout, so a tool
  that starts long work should be safe to call twice. hexsdm's `fit_sdm`
  returns the stored run for the same request, and long fits poll
  `get_sdm_result`.

## Where the SDM tab falls

The SDM tab passes the plugin test: the hexsdm server is a lab service, not
one app's, and species distribution models are wanted beyond global-30x30.
So it is a glen plugin, `core/plugins/sdm.js`, with nothing of global-30x30's
in it:

- it calls hexsdm's tools (`list_sdm_algorithms`, `list_covariate_layers`,
  `fit_sdm`, `get_sdm_result`) through `ctx.callTool`, so the app lists the
  SDM server in the `mcp` plugin's `servers`;
- the datasets it reads for the record preview, the IUCN comparison and the
  protected share (GBIF and IUCN indexes, WDPA hex) are options the app
  gives, and each comparison is left out when its option is;
- its points come from the uploads plugin (`geojson-read`), with a column
  chosen for presence and absence and another to keep one species of
  several.

global-30x30's /iucn/ explorer is config: a report whose subject is a
species. Whatever of `species.js` the config cannot express stays app code in
global-30x30.
