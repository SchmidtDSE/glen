# Configuration Reference

An app configures glen core with `layers-input.json`, served beside its `index.html`. Every field is optional, though an app with no `collections` and no `catalog` has an empty map.

An app made with the [map builder](./map-builder) uses the same settings for its data and look; the site it runs on sets the models and plugins.

glen core reads the layer settings of the v3 full app (`app/main.js`) by the same names, so a v3 app's collections carry over unchanged. What changed is the opt-in features: the MCP server, charts, drawing, uploads and hex tiles are now [plugins](#plugins). `scripts/convert-to-core.mjs` converts a v3 app's `layers-input.json` and `index.html`; see [Upgrading to v4](./upgrading-to-v4).

## Top-level fields

| Field | Description |
|---|---|
| `catalog` | STAC or Portolan catalog root. Collections named by id are found under it, at any depth. With `catalog` and no `collections`, every collection under the root is loaded, up to `max_collections`. |
| `collections` | Array of collection specs. See [Collections](#collections). |
| `max_collections` | Most collections to load from a `catalog` with no `collections` list. Default: `25`. |
| `titiler_url` | TiTiler server for COG tiles, or a list: the first server, then its backups. Default: `https://titiler.nrp-nautilus.io`, with a backup. See [Backup tile server](#backup-tile-server). |
| `plugins` | Plugin modules to load, by URL, each with its options. See [Plugins](#plugins). |
| `system_prompt_url` | The app's prompt, added after glen core's. Default: `system-prompt.md` beside the page. See [System prompt](#system-prompt). |
| `system_prompt` | The app's prompt as text, in place of a file. When set, no prompt file is read. |
| `view` | Initial map view. Without it the map opens on the extent of the loaded data. See below. |
| `llm` | LLM configuration. Omit for server-provided mode. See [LLM configuration](#llm-configuration). |
| `welcome` | Welcome message: `{ "message": "...", "examples": ["...", "..."] }` |
| `default_basemap` | Which basemap is active on load: `"natgeo"` (default), `"satellite"`, or `"plain"`. |
| `custom_basemap` | Replace the NatGeo slot with a custom tile URL. See below. |
| `hillshade` | Shade the terrain's relief over raster layers: `true`, or `{ "visible": false, "paint": { … } }`. See below. |
| `layers_note` | A line of plain text at the top of the layer list. See [A note above the layer list](#a-note-above-the-layer-list). |
| `auto_approve` | Start with remote tool calls auto-approved (no confirmation prompt). Default: `true`. |
| `max_tool_calls` | Remote queries in auto-approve mode before the agent pauses at a checkpoint. Default: `25` (`15` before v5.8). |
| `max_tool_calls_manual` | Remote queries in manual mode before a checkpoint. Default: `100`. |
| `links` | Links shown in the chat UI. See below. |
| `header` | App chrome band across the top: logos and top-level nav. Off unless configured. See below. |
| `theme` | Chrome colour scheme: a mode string, or an object that also sets brand colours. See below. |
| `sidebar` | The sidebar's width and title. See [Sidebar layout](#sidebar-layout). |
| `groups` | The order of the layer panel's groups, by name, apart from the order layers are drawn. See [Layer paint order](#layer-paint-order). |
| `tabs` | The sidebar's tab labels, by tab: `{ "report": "Profile", "table": "Ranking" }`. See [Sidebar layout](#sidebar-layout). |
| `subject`, `sections`, `tokens`, `references`, `report`, `table` | A report on one subject the reader chooses, and every subject ranked. See [Report and table](#report-and-table). |
| `geocoder` | Place-name search. See [Geocoding](#geocoding-optional). |
| `chat` | `false` for an app with no chat: the map, its layers and plugins, with no agent and no LLM code loaded. Default: `true`. See [Apps with no chat](#apps-with-no-chat). |
| `downloads` | `false` for an app whose data must not be taken away as files: neither `offer_download` nor the server's `export_results` tool is offered. Default: `true`. See [Query result downloads](#query-result-downloads). |
| `export` | The saved session report. Off by default, on for an app with a report. See [Chat export](#chat-export). |
| `max_queries_in_flight` | Most of the page's own queries (report sections, a plugin's `ctx.query`) sent to the SQL server at once; the rest wait their turn. The agent's queries are not counted. From 1 to 16. Default: `3`. Raise it for a report of many slow queries, bearing in mind that a shared server runs 16 at once for every app. |
| `s3_sources` | Extra https → `s3://` rules for the catalog tools. See [Dataset metadata tools](#dataset-metadata-tools). |

### Settings the v3 full app had

These v3 keys have no effect in glen core. `scripts/convert-to-core.mjs` turns the first group into plugins and drops the rest with a note.

| v3 key | In glen core |
|---|---|
| `mcp_url`, `mcp_servers` | `plugins/mcp.js` with `url` or `servers`. See [MCP servers](#mcp-servers). |
| `charts` | `plugins/charts.js`. See [Charts](#charts). |
| `draw_enabled` | `plugins/draw.js`. See [Draw tool](#draw-tool). |
| `upload_enabled` | `plugins/uploads.js`, with the same settings as its options. See [GeoJSON upload](#geojson-upload). |
| `geolocate` | `plugins/geolocate.js`, with the same settings as its options. See [Geolocation](#geolocation). |
| Hex tile tools (always on in v3) | `plugins/hex.js`. See [Hex tile layers](#hex-tile-layers). |
| `catalog_index_threshold` | Dropped. glen core's prompt is always the compact index: each collection's id, title and one-sentence summary, and each layer's id and name. `describe_layer` gives a layer's properties, styles, statistics, source and license; `get_schema` gives a collection's columns and data files. |
| `client_header_hosts` | Dropped. The harness sends its client header itself. |
| `tool_memo` | Dropped. |
| A collection's `preload` | Dropped. No collection's columns are in the prompt; `get_schema` and `describe_layer` give them on demand. |

## View

Controls the initial camera position. All fields are optional. Without `view`, the map opens on the extent of the loaded data.

| Field | Type | Default | Description |
|---|---|---|---|
| `center` | `[lon, lat]` | `[0, 20]` | Initial map center (longitude first). |
| `zoom` | number | `6` with a `center`, else `2` | Initial zoom level (0–22). |
| `pitch` | number | `0` | Camera tilt in degrees (0 = flat, 60 = steep). |
| `bearing` | number | `0` | Map rotation in degrees clockwise from north (0 = north-up). |
| `globe` | boolean | `false` | Start in globe (spherical Earth) projection. Users can also toggle this at runtime via the "Globe view" checkbox in the basemap panel. Globe view automatically transitions back to flat Mercator at zoom ~12, where the projections converge — this is handled by MapLibre internally. |

```json
"view": { "center": [-119.4, 36.8], "zoom": 6, "pitch": 0, "bearing": 0 }
```

For apps with 3D terrain, a modest pitch reveals elevation more effectively:

```json
"view": { "center": [-110, 43], "zoom": 6, "pitch": 45, "bearing": -15 }
```

To start in globe projection:

```json
"view": { "center": [0, 20], "zoom": 2, "globe": true }
```

### Links to the current view

The page's address keeps what the reader has set, so a copied link opens on the same map ([#506](https://github.com/SchmidtDSE/glen/issues/506)). It needs no configuration. Once the reader moves the map the address gains `map=zoom/latitude/longitude`, with bearing and pitch after them when they are not 0. Turning the app's layers on and off adds `layers=` with the ids of the layers shown, and the key is dropped when they are back to the app's defaults. The [controls](#controls) add one key each. A link's view takes the place of `view` and of the opening fit to the data:

```
https://my-app.example.org/?map=9/18.1/-77.3&layers=parishes,road-blockages&years=2010,2020
```

The address is rewritten in place, so moving the map adds nothing to the browser's history. Layers the agent drew (hex layers, uploads) and charts it made are not in the link. A value in a link is checked before it is used: a view must be on the globe, a layer must be one of the app's, and a control's value must be one of its options.

The Reset button under Basemap, and the app's name in the header and at the top of the sidebar, open the page with none of these keys, so a reader can start again from the app's defaults. The keys that pick a hosted app (`app`, `config`, `c`) stay.

## Collections

Each entry in `collections` is a collection's URL, its id (found under `catalog`), or an object:

```json
"collections": [
  "https://example.org/roads/collection.json",
  "cpad-2025b",
  {
    "url": "https://example.org/population/collection.json",
    "display_name": "Population at 100 m",
    "visible": true,
    "group": "People",
    "colormap": "magma",
    "rescale": "0,50"
  }
]
```

Collections may be in [Portolan](https://www.portolan-sdi.org/) form (`catalog.json` nodes holding `collection.json` nodes, styles as assets) or in our current STAC form (bucket-level collections with collections below them). Both are read the same way.

| Field | Applies to | Description |
|---|---|---|
| `url` | all | The collection's JSON. v3's `collection_url` also works. |
| `id` | all | With `url`, the layer id to use instead of the collection's own id. Without `url`, the collection id to find under `catalog`. v3's `collection_id` also works. |
| `display_name` | all | Name in the layer panel and legend. |
| `visible` | all | On when the app opens. |
| `group` | all | Group label in the layer panel. Use `{ "name": "...", "collapsed": true }` to start the group folded. See [Collapsed groups](#collapsed-groups). |
| `sidebar` | all | `false` keeps the layers on the map and available to the agent, but out of the panel. See [Layers outside the panel](#layers-outside-the-panel). |
| `assets` | all | The assets to draw, in this order: asset keys, or objects with an `id` and any of these settings for that asset alone. Without it every drawable asset is drawn. |
| `items` | all | Items of the collection to draw: item ids, or objects with an `id` and any of these settings for that item alone. See [Items](#items). |
| `style` | vector | Name of the published style to start with. Default: the one with the `default` role. See [Styles from the catalog](#styles-from-the-catalog). |
| `paint`, `default_filter` | vector | MapLibre paint and filter to use instead of the published style's. v3's `default_style` is read as `paint`. |
| `tooltip` | vector | Properties shown on hover; `[]` for none. Default: the ones the published style names. See [Styles from the catalog](#styles-from-the-catalog). v3's `tooltip_fields` also works. |
| `colormap`, `rescale`, `opacity` | raster | TiTiler colour map, display range `"min,max"`, and opacity (default 0.7). |
| `bidx` | raster | Band of a multi-band COG to draw. Default: 1. Three bands, `[1, 2, 3]`, draw a true-colour image. |
| `control` | raster, vector | A slider or a time series. See [Reactive-parameter controls](#reactive-parameter-controls-sliders) and [Raster time series](#raster-time-series). |

Keys on a collection entry apply to all of its layers. An entry under `assets` or `items` overrides them for its own layers. The per-asset settings in the sections below (`versions`, `toggle_group`, `layer_type`, `outline_style`, the `legend_*` keys, `animation`, a raster's `nodata`, `unscale` and `legend_classes`) work on either.

Layer ids are `<collection>/<asset>` when the collection has more than one drawable asset, whichever of them `assets` keeps, so an id does not change with the selection. An item's layer is `<collection>/<item>`, or `<collection>/<item>/<asset>` when the item has more than one drawable asset. A layer whose entry sets `bidx` adds `/band-<n>`, so one COG can be listed once per band.

### Nested collections

A collection named by id is looked up under the root catalog at any depth, through sub-catalogs and parent collections alike. The lookup reads the links that name the id first and stops once every id is found, so a collection directly under the root costs one read. A collection further down can cost a walk through much of the catalog on every page load. Name such a collection by `url` instead:

```json
{
  "id": "ace-amphibian-richness",
  "url": "https://data.source.coop/cboettig/ca30x30/ace-amphibian-richness/stac-collection.json"
}
```

**Trade-off:** a `url` breaks if the collection moves, while an id keeps working at the cost of the walk.

### Items

A collection whose data is in items, such as a daily raster series, draws nothing until its entry lists the items to draw, or plays them as a time series:

```json
{
  "url": "https://example.org/heat/daily-cog/collection.json",
  "colormap": "rdylbu_r",
  "rescale": "10,40",
  "items": [
    { "id": "tmax-tmin-2025-07-01", "display_name": "Tmax, 1 July", "visible": true },
    { "id": "tmax-tmin-2025-07-01", "bidx": 3, "display_name": "Tmax anomaly, 1 July", "colormap": "rdbu_r", "rescale": "-10,10" }
  ]
}
```

Items are read one JSON file each, found through the collection's `item` links. Their COGs and PMTiles are drawn as the collection's are, and the prompt gives each item layer its item id and date. To play every item as one time series, see [Raster time series](#raster-time-series).

## Dataset metadata tools

With `plugins/mcp.js`, the agent's `get_schema` and `get_stac_details` tools are answered in the browser from the collections the app loaded. They describe a collection's `read_parquet()` paths, hex tables and columns, with descriptions and coded values from its `table:columns`. An id outside the app's collections gets an error listing the app's datasets. The MCP servers' own catalog tools (`browse_stac_catalog`, `get_stac_details`, `get_collection`, `get_schema`) are never registered, so the agent cannot browse the rest of the catalog (see `docs/design/data-scope.md`).

An HTTPS asset href becomes an `s3://` path by the same rules as the MCP server's built-in sources (`https://s3-west.nrp-nautilus.io/` → `s3://`, `https://data.source.coop/` → `s3://us-west-2.opendata.source.coop/`). For another host the tools print the path-style `s3://` form with the `s3_endpoint` and `s3_scope` to pass to `query`. An app whose MCP server reads another host by default names it in `s3_sources`, tried before the built-ins:

```json
"s3_sources": [
  { "https_prefix": "https://minio.example.org/", "s3_prefix": "s3://" }
]
```

## Asset config — vector (PMTiles)

Each entry in `assets` may be a **bare string** (the STAC asset key, loaded with defaults) or a config object:

| Field | Type | Description |
|---|---|---|
| `id` | string | **Required.** STAC asset key (e.g., `"pmtiles"`). |
| `alias` | string | Alternative layer ID when you need two logical layers from one STAC asset (e.g., two `default_filter` views of the same file). |
| `display_name` | string | Label in the layer toggle UI. Falls back to the STAC asset title. |
| `visible` | boolean | Default visibility on load. Default: `false`. |
| `default_style` | object | MapLibre **fill** paint properties for polygon layers (e.g., `fill-color`, `fill-opacity`). |
| `style` | string | Since v3.46: the name of one of the collection's published styles to start from, when the layer sets no `default_style` (see [Styles from the catalog](#styles-from-the-catalog)). |
| `outline_style` | object | MapLibre **line** paint for an auto-added outline on top of the fill. Use this — not `layer_type` — to draw polygon borders. |
| `layer_type` | `"line"` or `"circle"` | `"line"` for LineString/MultiLineString features; `"circle"` for Point/MultiPoint features. |
| `default_filter` | array | MapLibre filter expression applied at load time. |
| `tooltip_fields` | array | Feature property names shown in the hover tooltip. Default: the ones the published style names. |
| `group` | string | Overrides the collection-level `group` for this specific layer. |
| `sidebar` | boolean | Overrides the collection-level `sidebar` for this specific layer. Default: inherited, which is `true` unless the collection sets otherwise — see [Layers outside the panel](#layers-outside-the-panel). |
| `toggle_group` | string | Layers sharing this value get **one** panel row whose checkbox drives all of them. The value is the row's label. See [Toggle groups](#toggle-groups). |
| `legend_type` | string | `"categorical"` for a discrete swatch legend (see `legend_classes`), or `"continuous"` for a graduated colorbar (see below). |
| `legend_classes` | array | `{ label, color }` entries describing the discrete legend swatches. Required when `legend_type` is `"categorical"` on a vector layer — vectors have no STAC `classification:classes` to derive from. |
| `legend_label` | string | The colorbar's unit, shown once in brackets after the layer's name in the legend (e.g. `"species"`). Applies to `"continuous"` legends. |
| `legend_range` | `[min, max]` | Override the colorbar's value-axis labels. Optional — derived from the `default_style` color stops when omitted. |
| `legend_gradient` | array | Override the colorbar colors, low→high (e.g. `["#edf8e9", "#005a32"]`). Optional — derived from the `default_style` color stops when omitted. |

### Styles from the catalog

Since v3.46, a PMTiles layer without `default_style` starts from a MapLibre style the collection publishes (STAC assets with the `style` role). It takes the default style for its PMTiles file, or the one named by `style`, either by its short name (`"fee-gap-sts"`) or by its asset key (`"style-fee-gap-sts"`). A collection with several PMTiles files (SVI's county and tract layers, say) publishes styles for each, and a layer takes only the styles whose source is its own file; a versioned layer takes those of its starting version. The style also supplies the outline, any filter, and a legend read from its colours: swatches for a `match` expression, a colorbar for a ramp. `outline_style`, `layer_type`, `default_filter` and the `legend_*` keys still win where set, and a layer with `default_style` keeps it, so existing configs draw as before.

```json
{ "id": "fee-pmtiles", "display_name": "Fee lands", "style": "fee-gap-sts" }
```

An app on an earlier release ignores the catalog's styles, so remove a layer's `default_style` only in the change that moves the app to v3.46.1 or later. (v3.46.0 gave every layer of a collection with several PMTiles files the collection's one default style.)

**Class names.** A style may name its legend's classes in its `metadata`, under `glen:legend` (`classes`, each a `label` and a `color`), so the legend reads "Disadvantaged" where the data has `Y`, and the agent is told both. The names are used only when every colour they give is one the style draws; otherwise the legend is read from the colours. A colour expression wrapped in a grey for features with no value is read as the expression inside.

**Hover fields** ([#573](https://github.com/SchmidtDSE/glen/issues/573)). A layer drawn from a published style shows the hover fields that style names in its `metadata`, under `glen:tooltip_fields`, leaving out any its tiles do not carry. Switching styles switches them. `tooltip` in the app's config wins over every style's, so leave it out unless the app needs other fields. A style that names none, or only the property it colours by, or a layer with the app's own `paint`, gets a guess: a name, the property the colours read, then other text fields, up to four. Numbers are rounded to two decimals, or three digits below 1.

**The agent can switch styles (since v3.47).** Every PMTiles layer with published styles, including one styled by config, offers them to the agent: `describe_layer` lists them, with what each colours by, and the `apply_style` tool switches a layer to one, with its outline, filter, legend and hover fields. `reset_style` returns to the layer's starting look. A layer whose only published style is already on the map lists nothing, and an app with no published styles has no `apply_style` tool.

### Continuous (graduated) vector legends

A vector layer styled with a graduated `default_style` — an `interpolate` or `step` color expression — can show the same colorbar a raster does. Set `legend_type: "continuous"`; the colorbar's gradient and value range are **derived automatically from the `default_style` color stops**, so no extra config is required:

```json
{
  "id": "ace-amphibian-richness-pmtiles",
  "display_name": "ACE Amphibian Richness",
  "legend_type": "continuous",
  "legend_label": "species",
  "default_style": {
    "fill-color": ["interpolate", ["linear"], ["get", "species"],
      0, "#edf8e9", 242, "#005a32"],
    "fill-opacity": 0.7
  }
}
```

Use `legend_range` and/or `legend_gradient` only to override the derived values (e.g. when the paint expression doesn't cleanly map to the labels you want, or the color stops aren't plain hex). If neither config nor a parseable color expression is present, the layer shows no legend.

### Legends follow runtime restyles

The config above describes the layer as it loads. The agent can recolor any layer at runtime with `set_style`, and the legend follows the paint that is actually on the map rather than the paint the layer was registered with:

- An `interpolate` or `step` recolor renders a **colorbar** over the new stops. This overrides `legend_range` / `legend_gradient`, which described the original ramp.
- A `match` recolor renders **discrete swatches**, one per match arm, using the colors from the expression. This applies even to a layer configured as `continuous` or to a dynamic hex layer, and it overrides `legend_classes`.
- A recolor with no describable structure (a flat color, a `case` expression) removes the legend rather than leaving a stale one behind.

A layer with no `legend_type` at all gains a legend when the agent recolors it into a choropleth, and `reset_style` removes it again along with the restyle.

A dynamic hex layer whose cells all hold the same value, such as a modelled species range where every cell is 1, shows a single swatch labelled with the layer's name instead of a colorbar from 1 to 1.

Swatches derived from a `match` are labelled with the matched value itself (`1`, `2`, …), because the vector tiles carry only the code — what the code *means* usually lives in the SQL that produced the layer. Author-supplied `legend_classes` labels are used whenever the layer has not been recolored past them.

The agent closes that last gap with `set_legend`, which names the classes (`{"1": "Amphibians"}`), retitles the layer, adds a colorbar unit, or hides the section. It cannot set colors or value ranges — those stay derived from the paint, so a legend can't be made to contradict the map. `reset_legend` restores the labels configured here. Nothing in this file needs to change to allow it; `set_legend` overrides `legend_label` and `legend_classes` names for the session only.

## Asset config — raster (COG)

**Rasters start from the catalog's render (since v3.48).** When a collection publishes a render for a COG (the STAC render extension's `renders`, naming the asset in its `assets`), the layer starts from it: `colormap_name`, the first `rescale` range and `nodata` fill in `colormap`, `rescale` and `nodata`, and a categorical `colormap` draws the classes in its colours with a categorical legend, named from the band's `classification:classes`. Each version of a versioned layer takes its own render. A categorical render may also name a colormap registered with the tile server (`colormap_name`, such as `landfire-2016-evt--evt`). The tiles then ask for it by name rather than carrying every class's colour, so a raster with hundreds of classes draws in full, and `legend_classes` only shortens the legend ([#630](https://github.com/SchmidtDSE/glen/issues/630)). Config keys still win where set, so an app can leave out `colormap`, `rescale`, `nodata`, `legend_type` and `legend_classes` for a raster whose render it is happy with, once it runs v3.48 or later.

| Field | Type | Description |
|---|---|---|
| `id` | string | **Required.** STAC asset key. |
| `display_name` | string | Label in the layer toggle UI. |
| `visible` | boolean | Default visibility. Default: `false`. |
| `colormap` | string | TiTiler colormap name (e.g., `"reds"`, `"blues"`, `"viridis"`). Default: the catalog render's, else `"reds"`. |
| `rescale` | string | TiTiler min,max range for color scaling (e.g., `"0,150"`). The range is in real units when `unscale` is on, and in the stored values otherwise. |
| `bidx` | integer | 1-based band index for a multi-band COG. Default: `1`. TiTiler colours one band only, so when the COG's STAC lists more than one band and `bidx` is not set, glen draws band 1 (before v3.49, every tile failed with "Source data must be 1 band"). The band's STAC `nodata` and `classification:classes` are read from this band. A list of three bands, such as `[1, 2, 3]`, draws them as red, green and blue, with no colour map and no legend ramp ([#635](https://github.com/SchmidtDSE/glen/issues/635)); glen does this without a `bidx` when the collection's render for the asset lists three bands, or when the COG's three bands are named red, green and blue, as NASA's Blue Marble mosaics are. `rescale` applies only when given, as 8-bit imagery needs none. |
| `unscale` | boolean | Apply the band's scale and offset before coloring, so `rescale` and the legend are in real units. Default: on when the STAC `raster:bands` entry gives a `scale` other than 1 or an `offset` other than 0, as for int16 temperatures stored in hundredths of a degree. |
| `nodata` | number\|string | Pixel value to render transparent (e.g., `0` to mask ocean/no-data). If unset, falls back to the catalog render's `nodata`, then the band's STAC `nodata` value; omit both to leave all pixels opaque. Given in stored values, before `unscale`. |
| `legend_label` | string | Label shown next to the color legend. |
| `legend_type` | string | `"categorical"` to use STAC `classification:classes` color codes for a discrete legend, one row per class. `"stepped"` draws the classes as one bar of colour steps in value order, labelled with the first and last class. Without either, ordered classes become a stepped bar by themselves: nine or more classes whose values are consecutive integers and whose colours run steadily lighter or darker, such as loss years. The map's colours are the same either way. |
| `legend_classes` | array | `{ value, label, color }` entries that replace the STAC `classification:classes` of a categorical raster. They also build the colormap, so a class left out renders transparent. A class whose value is the band's `nodata` is always left out. Keep the list short: each class lengthens the tile URL, and a URL of tens of kilobytes is refused by the tile server. A raster whose tile URL would pass 8,000 characters, such as LANDFIRE's vegetation types with every class, is not drawn: its row in the layer panel says so and it has no legend ([#630](https://github.com/SchmidtDSE/glen/issues/630)). A collection whose render names a registered colormap (above) needs no trimming: every class paints, and this list changes only the legend. The list changes only what the map paints: `describe_layer` still gives the agent the data's own classes, and says how many the legend shows ([#673](https://github.com/SchmidtDSE/glen/issues/673)). |
| `group` | string | Overrides the collection-level `group` for this specific layer. |
| `sidebar` | boolean | Overrides the collection-level `sidebar` for this specific layer — see [Layers outside the panel](#layers-outside-the-panel). |
| `toggle_group` | string | Layers sharing this value get **one** panel row whose checkbox drives all of them. See [Toggle groups](#toggle-groups). |

### Backup tile server

When the tile server is down, glen draws the rasters from a backup. An app on the default server, `https://titiler.nrp-nautilus.io`, has `https://titiler.carlboettiger.info` as its backup with nothing to set. An app on another server has none unless `titiler_url` is a list, the first server and then its backups:

```json
"titiler_url": ["https://titiler.example.org", "https://titiler-backup.example.org"]
```

A list is used as given, so `["https://titiler.nrp-nautilus.io"]` turns the backup off.

glen uses the first server while it answers. When the first raster tile is asked for, and when a tile fails with a server error or no answer, glen checks the server's `/healthz`. If that fails too, or takes more than 8 seconds, glen moves to the first other server that answers and draws the rasters again from there. It stays with that server until the page is reloaded, or until that server fails as well.

A backup must allow requests from any origin (CORS) and be able to read the app's COGs. It need not hold the catalog's named colormaps: glen sends it each categorical raster's colours instead. The exception is a raster with so many classes (about 200 or more) that the tile URL would be too long: from a backup it shows only the classes in `legend_classes`, or stays blank if the app lists none.

## Asset config — GeoJSON

STAC assets with MIME type `application/geo+json` (or an `.geojson` href) are loaded as MapLibre GeoJSON sources. This is the simplest path for small vector datasets — no PMTiles build step required, just host a `.geojson` file alongside the STAC collection.

GeoJSON assets accept the same config fields as PMTiles vectors (`display_name`, `visible`, `default_style`, `outline_style`, `layer_type`, `default_filter`, `tooltip_fields`, `group`, `sidebar`, `toggle_group`). They also work with [versioned assets](#versioned-assets) and [animated trajectories](#animated-trajectory-layers).

```json
{
  "collection_id": "ca-wolves",
  "assets": [
    {
      "id": "pack-territories",
      "display_name": "Pack Territories",
      "visible": true,
      "default_style": { "fill-color": "#1565C0", "fill-opacity": 0.3 },
      "outline_style": { "line-color": "#1565C0", "line-width": 2 }
    }
  ]
}
```

::: tip When to use GeoJSON vs PMTiles
GeoJSON loads the entire file into the browser at once, so it works best for small datasets (a few thousand features or a few MB). For larger datasets, PMTiles streams only the tiles visible at the current zoom level and will perform significantly better.
:::

## Animated trajectory layers

For GeoJSON assets containing `LineString` features with a parallel timestamp array, set `animation` on the asset config to turn it into an animated point-along-line layer. The framework adds a play/pause controller and emits colored dots that move along each trajectory. The layer appears in the layer menu like any other layer; the LLM agent's `show_layer` / `hide_layer` / `set_filter` tools work on it directly.

| Field | Type | Default | Description |
|---|---|---|---|
| `type` | string | — | **Required.** Currently only `"trajectory"` is supported. |
| `timestamp_field` | string | `"timestamps"` | Feature property holding an array of timestamps, one per coordinate in the LineString: ISO strings, or numbers of milliseconds since 1970. |
| `id_field` | string | `"id"` | Feature property used to group features (one animated dot per unique value). Also used by `set_filter`. |
| `loop` | boolean | `true` | Restart at `globalStart` when reaching `globalEnd`. |
| `duration_seconds` | number | `30` | Real-time seconds for one pass through the time range. |
| `dot_radius` | number | `7` | Animated dot radius (px). |
| `show_track_line` | boolean | `true` | Draw a faint static line of the full trajectory underneath. |
| `track_line_opacity` | number | `0.35` | Opacity of the static track line. |
| `show_labels` | boolean | `true` | Render each dot's `id_field` value as a text label. |
| `static_positions_asset` | string | — | STAC asset key (in the same collection) for a GeoJSON of static positions. Entities present only in this dataset render as non-moving dots. |
| `mode` | string | `"smooth"` | Playback mode — `"smooth"` interpolates between waypoints, `"stepped"` shows only the observations themselves (see below). |
| `mode_toggle` | boolean | `false` | Offer a mode switch in the playback panel so the user can compare the two. |
| `end_timestamp_field` | string | — | Feature property holding a parallel array of ISO timestamps — the last time each waypoint's position was still being reported. Used by `stepped` mode; ignored if its length doesn't match `timestamp_field`. |
| `hold_hours` | number | `0` with `end_timestamp_field`, else `6` | How long a stepped observation stays on screen past the time it was last seen. |
| `hex_resolution` | number | — | H3 resolution of the observations, when they are grid cells rather than points. In `stepped` mode the cell footprint is drawn in place of the dot. Requires `h3-js` on the page. |
| `hex_opacity` | number | `0.55` | Fill opacity of those cell footprints. |
| `trail_hours` | number | — | In `smooth` mode, draw a trail this many hours long behind each moving entity, fading from its head to its tail. Its colour is the asset's `line-color`. |
| `trail_width` | number | `2` | Width of the trail in pixels. |
| `trail_opacity` | number | `0.9` | Opacity of the trail at its head. |
| `trail_segments` | number | `8` | Pieces the trail is drawn in, each fainter toward the tail. |
| `show_idle` | boolean | `true` | `false` leaves an entity off the map before its first fix and after its last, so only those moving at the time on screen are drawn. Its trail drains away after it arrives. |
| `cycle` | string | — | `"year"` folds every track onto one year, so tracks from many years play together on a seasonal clock. The panel and `set_time` then use days of the year, such as 15 May. |
| `cycle_start` | string | `"01-01"` | The day (MM-DD) the folded year starts on. |

### Smooth vs. stepped

The two modes make different claims about the data, so pick the one that matches what was actually measured:

- **`smooth`** interpolates each entity's position linearly between waypoints and (with `show_track_line`) draws the full trajectory underneath. It reads as continuous tracking. Use it when the fixes are dense enough that the path between them is a fair approximation — or when the animation is explicitly an illustration of a sequence.
- **`stepped`** never interpolates. An entity appears at a waypoint for the window it was reported (its timestamp through `end_timestamp_field`, plus `hold_hours`) and then vanishes until its next observation, and no track line is drawn in this mode. Gaps on screen are gaps in the data. Use it for sparse or irregular fixes, where a smooth path would invent movement that was never observed.

Set `hex_resolution` when each observation is a grid cell — a wildlife tracker that publishes ~6 km hexbins rather than GPS points, say. Stepped mode then draws the cell itself, so the mark on the map is the size of the datum instead of a point-sized dot implying point-sized precision. With `mode_toggle`, users can flip between the honest reading and the legible one.

`default_style` on the asset supplies paint overrides — `line-color` and `circle-color` are the common cases (plus `fill-color` / `fill-outline-color` for cell footprints). MapLibre `match` expressions let you color-code per entity against `id_field` or any other scalar property on the trajectory features.

```json
{
  "collection_id": "ca-wolves",
  "group": { "name": "Wolf Activity" },
  "assets": [
    {
      "id": "tracks",
      "display_name": "Wolf Movement",
      "visible": true,
      "animation": {
        "type": "trajectory",
        "timestamp_field": "timestamps",
        "end_timestamp_field": "end_timestamps",
        "id_field": "pack",
        "duration_seconds": 30,
        "static_positions_asset": "bins-latest",
        "mode": "stepped",
        "mode_toggle": true,
        "hex_resolution": 6,
        "show_track_line": false
      },
      "default_style": {
        "line-color":   ["match", ["get", "pack_origin"], "Whaleback", "#E65100", "Harvey", "#1565C0", "#888"],
        "circle-color": ["match", ["get", "pack_origin"], "Whaleback", "#E65100", "Harvey", "#1565C0", "#888"],
        "fill-color":   ["match", ["get", "pack_origin"], "Whaleback", "#E65100", "Harvey", "#1565C0", "#888"]
      }
    }
  ]
}
```

### Migrations on a seasonal clock

Wildlife migrations are a common case for `trail_hours`, `show_idle` and `cycle`. Each feature is one animal's migration in one year, with an id of its own. Folding the years onto one seasonal clock shows a herd's whole record as a single season, and hiding idle animals keeps thousands of tracks legible. Paint can colour the trails and heads by any property, and `circle-blur` gives the heads a glow.

```json
{
  "id": "migrations",
  "display_name": "Ungulate migrations",
  "visible": true,
  "animation": {
    "type": "trajectory",
    "id_field": "migration_id",
    "cycle": "year",
    "cycle_start": "08-01",
    "duration_seconds": 120,
    "show_idle": false,
    "show_track_line": false,
    "show_labels": false,
    "trail_hours": 168,
    "dot_radius": 3
  },
  "default_style": {
    "line-color":   ["match", ["get", "species"], "Elk", "#ff8a5c", "MuleDeer", "#ffce54", "Pronghorn", "#68d8ff", "#ffffff"],
    "circle-color": ["match", ["get", "species"], "Elk", "#ff8a5c", "MuleDeer", "#ffce54", "Pronghorn", "#68d8ff", "#ffffff"],
    "circle-blur": 0.6,
    "circle-stroke-width": 0
  }
}
```

`set_filter` on a trajectory layer can test any property of the tracks, such as `["==", ["get", "species"], "Elk"]`, and the agent's `set_time` tool can jump to a day of the year, play, pause and change the speed.

For *temporal filtering of static features* — stepping a year/date field on an ordinary vector layer rather than animating moving points — use a reactive-parameter control (below) instead. Raster time-series playback remains future work.

## Reactive-parameter controls (sliders)

A `control` block turns an asset into a layer with a slider that filters it as you drag, in the browser, with no query and no call to the model. The common use is a filter on a year or other number, like a Streamlit or Shiny slider: a two-handle range ("fires from 2000 to 2021"), a one-sided threshold ("at or above N", "up to year N") or a single value ([#147](https://github.com/SchmidtDSE/glen/issues/147)). The slider sits under the layer's row in the layer list, and shows whenever the layer is visible ([#562](https://github.com/SchmidtDSE/glen/issues/562)). A layer configured with `sidebar: false` has no row, so its slider is in the **Settings** section instead, with a line naming the layer.

The agent can add one with the **`create_slider`** tool (or `create_control` with the controls plugin), e.g. for "let me filter the fires by year". The agent's sliders are a two-handle range unless it asks for another mode, and never have a play button.

The slider composes with the layer's configured `default_filter` (applied as `["all", default_filter, sliderPredicate]`), so a base predicate survives. While a slider is active it governs the layer's filter slot, so a separate `set_filter` on the same layer is superseded the next time the slider moves.

| Field | Type | Default | Description |
|---|---|---|---|
| `type` | string | `"slider"` | Control widget. Currently only `"slider"` is supported. |
| `field` | string | — | **Required.** Feature property the slider filters on (must compare numerically). |
| `min` | number | — | **Required.** Low end of the slider range. |
| `max` | number | — | **Required.** High end of the slider range. |
| `step` | number | `1` | Slider increment. |
| `bind` | string | `"filter"` | What the slider drives. Currently `"filter"` (a MapLibre filter expression); `"style"` and `"query"` binds are reserved for future work. |
| `mode` | string | `"<="` | For `filter` bind, how the field compares with the slider: `"range"` (two handles, the field between them), `"<="`, `">="` or `"=="`. The older names `"between"` (`range`), `"cumulative"` (`<=`) and `"step"` (`==`) still work. |
| `label` | string | field name | Text shown on the slider panel. |
| `default` | number, or `"low,high"` for a range | `max` for `<=`, `min` for `>=` and `==`, the whole span for a range | Initial slider value. |
| `animate` | boolean | `false` | Add a play/pause button that sweeps `min → max` automatically. Not for a range. |
| `duration_seconds` | number | `20` | Real-time seconds for one autoplay sweep (when `animate` is set). |
| `loop` | boolean | `true` | Restart at `min` after an autoplay sweep reaches `max`. |

```json
{
  "collection_id": "calfire-perimeters",
  "assets": [
    {
      "id": "firep-pmtiles",
      "display_name": "CAL FIRE Wildfire Perimeters",
      "control": {
        "type": "slider",
        "field": "YEAR_",
        "label": "Year",
        "min": 1835,
        "max": 2024,
        "step": 1,
        "mode": "range",
        "default": "2000,2024"
      }
    }
  ]
}
```

## Imagery from a STAC search

An imagery layer draws true-colour satellite scenes for any place and date, found by searching a STAC API as the reader moves the map, with nothing imported into a catalog ([#641](https://github.com/SchmidtDSE/glen/issues/641)). Point `collection_url` at the API's collection and add an `imagery` block:

```json
{
  "collection_url": "https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a",
  "display_name": "Sentinel-2 true colour",
  "group": "Imagery",
  "visible": true,
  "imagery": { "datetime": "2018-05-01/2018-06-15", "max_cloud": 10 }
}
```

When the map settles, glen searches the API for the collection's scenes over the view (padded, so a small pan needs no new search) in the date window, under the cloud limit, sorted by `eo:cloud_cover`. It keeps one scene of a place a day, draws the clearest scene of every place before the second-clearest of any, and draws each scene's asset through TiTiler in three bands as a raster bounded to the scene's footprint, the clearest on top. The scenes' black edges are transparent where the COG declares them nodata, as Sentinel-2's TCI files do. The layer's row says how many scenes it shows, or why it shows none.

| Key | Default | |
|---|---|---|
| `datetime` | none | The window, from one end to the other: `"2018-05-01/2018-06-15"`. Each end is a year, a month, a day or an RFC 3339 time, taken whole (`"2018-05/2018-06"` is 1 May to 30 June), or open (`".."`). A year or a month alone is that year or month; a day alone is the `window_days` centred on it. It may use the Settings controls' tokens, such as `"{{year}}-05-01/{{year}}-06-15"`, or in an app with a report, the report's. Without one, the layer waits for dates. |
| `max_cloud` | `20` | Scenes under this cloud cover (`eo:cloud_cover`, percent). `null` for any. |
| `min_zoom` | `8` | Scenes are searched and drawn only from this zoom; below it the row says to zoom in. |
| `max_items` | `48` | Scenes drawn at once. |
| `asset` | `"visual"` | The item asset to draw, a three-band 8-bit COG. |
| `bidx` | `[1, 2, 3]` | Its red, green and blue bands. |
| `window_days` | `30` | The window around a single date. |
| `prefer` | `"cloud"` | Which scene of a place goes on top: the clearest, or with `"date"` the nearest to the window's middle (then the clearest), so neighbouring scenes are from close dates and their seams match, as in a snowmelt sequence. A day given to `set_time` is the middle of its window. |
| `search_limit` | `100` | Items asked of the API per search. |
| `api` | the collection's `root` link | The STAC API to search. |
| `collection` | the collection's `id` | The collection's id in that API. |

The agent moves the window with `set_time`: a year keeps the season on show and moves it to start in that year (`"2022"` while May–June 2018 shows searches May–June 2022), a month or a day works as in `datetime`, and `start` and `end` give a range. When the window's year comes from one control and follows it, a year that control offers moves the control itself, so the reader sees the change. Other dates from `set_time` hold until a control the window uses moves, which takes the window back, or until `set_time` is given `"controls"`. Removing the control keeps the window on screen. `get_map_state` lists the scenes on show with their dates and cloud cover, and whether the controls or `set_time` set the window. `set_style` takes the layer's raster paint, such as `raster-opacity`.

Element84's [Earth Search](https://earth-search.aws.element84.com/v1) serves Sentinel-2 L2A from 2015 at 10 m with a `visual` asset, readable with no login, and allows a browser to search it. An API whose assets need a signed URL, or whose files are in requester-pays buckets, does not work this way.

### Mosaics from a server

With `mosaic_url`, a [titiler-stacapi](https://github.com/developmentseed/titiler-stacapi) server searches the API and mosaics the scenes for each tile, and glen draws one raster source ([#658](https://github.com/SchmidtDSE/glen/issues/658)). Cloud can then be replaced pixel by pixel from other scenes, and band expressions such as NDVI need no extra code. `https://titiler-stac.nrp-nautilus.io` does this for Earth Search.

```json
"imagery": {
  "mosaic_url": "https://titiler-stac.nrp-nautilus.io",
  "datetime": "2019-06",
  "max_cloud": 40,
  "render": {
    "assets": ["visual", "scl"],
    "expression": "b1;b2;b3;where(b4==3,1,where(b4==8,1,where(b4==9,1,where(b4==10,1,0))))",
    "pixel_selection": "lastbandlow",
    "rescale": "0,255"
  }
}
```

The expression's last band flags Sentinel-2's cloud classes, and `lastbandlow` takes each pixel from a scene where that flag is lowest.

| Key | Default | |
|---|---|---|
| `mosaic_url` | none | The titiler-stacapi server. It must search the same API as `collection_url`. |
| `render` | the `asset` alone | The server's own tile parameters, passed on as written, with a list repeated: `assets`, `expression`, `rescale`, `colormap_name`, `pixel_selection` and the rest. For NDVI, use the assets `red` and `nir` with `"expression": "(b2-b1)/(b2+b1)"`, a `rescale` and a `colormap_name`. |
| `sortby` | the API's order | Which scene is tried first. `"properties.eo:cloud_cover"` puts the clearest first. titiler-stacapi 2.3.1 answers any `sortby` with an error ([titiler-stacapi#156](https://github.com/developmentseed/titiler-stacapi/issues/156)). |
| `min_zoom` | `9` | A tile of a lower zoom reads many more scenes. |

To draw one collection several ways, such as true colour and NDVI, make `imagery` a list. Give each block after the first an `id` and a `display_name`, and `visible` if it differs from the entry's.

`datetime`, `max_cloud`, `window_days`, `asset` and `collection` work as above, and so do the controls' tokens and `set_time`. `bidx`, `max_items`, `search_limit`, `prefer` and `api` do not apply. A place and date seen for the first time can take 10 seconds or more to draw, and the earlier dates stay on the map until then, for at most 30 seconds. `get_map_state` gives the window but not the scenes, which the server picks.

## Raster time series

A raster asset whose data is published as one COG per date can step through those dates ([#421](https://github.com/SchmidtDSE/glen/issues/421)). Give it a `control` with `"bind": "frame"`. The layer then shows a player in the side panel's **Settings**, with play and pause, back and forward, a slider over the dates, and the date on screen. The colormap, `rescale`, `unscale` and legend are the layer's own and do not change between frames.

The player keeps the frame on screen and the next three on the map, the next ones at zero opacity so their tiles load before they are needed. A frame replaces the one on screen only once its tiles have loaded, so the map never goes blank between frames, whether playing, dragging the slider or jumping to a date. On a slow connection playback slows down to wait for each frame, for up to `max_wait_ms`.

The layer's STAC asset (for example a `-latest.tif`) is what the layer shows while the frame list loads, and what it falls back to if the list cannot be read.

| Field | Type | Default | Description |
|---|---|---|---|
| `bind` | string | — | **Required.** `"frame"`. |
| `frames` | string | — | **Required.** Where the dates come from. The key of a STAC asset in the same collection that lists the frames (see below), or `"list"` to list the folder holding the layer's COG. |
| `window` | string | all frames | Play only the most recent part of the series, as an ISO 8601 duration: `"P90D"`, `"P13M"`, `"P10Y"`. |
| `start`, `end` | string | — | Play only between these dates (`YYYY-MM-DD` or `YYYY-MM`). |
| `step` | integer | `1` | Play every Nth frame, counted back from the most recent, which is always included. |
| `frame_ms` | integer | `400` | Milliseconds each frame is shown. |
| `default` | string | latest | Date shown on load. |
| `loop` | boolean | `true` | Start again from the first frame after the last. |
| `preload` | integer | `3` | Frames loaded ahead of the one on screen. More makes fast playback smoother, at the cost of more tile requests. |
| `max_wait_ms` | integer | `8000` | Longest playback waits for a frame's tiles before moving on. The map keeps the last loaded frame until the next one arrives. |
| `label` | string | layer name | Text shown on the player. |

The agent controls the player with the **`set_time`** tool, which is registered only in apps that configure a time series or an animated trajectory layer. It can jump to a date, change the range or step, set the speed, and start or stop playback. `get_map_state` reports each time series' date on screen and the dates available.

```json
{
  "collection_id": "crw-5km-daily-ssta",
  "assets": [
    {
      "id": "ssta-cog",
      "display_name": "Sea surface temperature anomaly",
      "colormap": "rdbu_r",
      "rescale": "-4,4",
      "control": {
        "bind": "frame",
        "frames": "ssta-cog-frames",
        "window": "P90D",
        "step": 4,
        "frame_ms": 400
      }
    }
  ]
}
```

### Frame lists

The preferred source of dates is a STAC asset that lists them, which the data pipeline rewrites whenever a file is added or removed. It has type `application/json` and this body, sorted oldest first:

```json
{
  "interval": "P1D",
  "frames": [
    { "datetime": "2025-09-25", "href": "https://…/ssta-20250925.tif" },
    { "datetime": "2025-09-26", "href": "https://…/ssta-20250926.tif" }
  ]
}
```

A monthly series dates each frame on the first of the month and is shown as `YYYY-MM`.

glen core also plays a collection whose dates are STAC items, with `"frames": "items"`; see `core/README.md`.

With `"frames": "list"`, the app instead lists the folder that holds the layer's COG, using an S3 ListObjectsV2 request, and reads each file's date from an 8-digit (`YYYYMMDD`) or 6-digit (`YYYYMM`) run in its name. Files without one, such as `ssta-latest.tif`, are skipped. This needs a path-style S3 URL and a bucket that allows cross-origin listing. Use it for a series that has no frame-list asset yet.

## A note above the layer list

`layers_note` puts one line of plain text at the top of the layer list, under the Layers heading. Use it to say what the list leaves out, as when most layers are [outside the panel](#layers-outside-the-panel):

```json
{
  "layers_note": "Ask the chat for the complete list of layers."
}
```

The text is shown as written, not as HTML. Leave the key out for no note.

## Collapsed groups

By default, layer groups in the panel start expanded. To start a group folded (useful when a collection has many layers), use the object form for `group`:

```json
{
  "collection_id": "fishing-effort",
  "group": { "name": "Fishing Effort", "collapsed": true },
  "assets": [
    { "id": "fishing-effort-cog-2012", "display_name": "2012" },
    { "id": "fishing-effort-cog-2024", "display_name": "2024", "visible": true }
  ]
}
```

The string form (`"group": "Fishing Effort"`) still works and defaults to expanded. The per-asset `group` field (used to reassign a layer to a different group) is always a plain string.

## Layers outside the panel

`collapsed` only folds a group — every heading and row is still rendered. When an app has
dozens of reference layers that a user would rarely hunt for, but that the assistant should
still be able to draw on request, set `"sidebar": false`:

```json
{
  "collection_id": "woa23-salinity",
  "group": "Ocean reference",
  "sidebar": false,
  "assets": ["woa23-salinity-cog"]
}
```

The layer is registered exactly as usual. It stays in the map's layer registry, so the agent can
`show_layer` it, restyle it, filter it, and report it in `get_map_state`; when shown it gets its
legend entry (and its group heading) like any other layer. The **only** thing `sidebar: false`
removes is its row in the layer panel. A group whose members are all hidden this way renders no
heading at all.

Set it per asset to exempt individual layers, in either direction:

```json
{
  "collection_id": "bio-oracle",
  "sidebar": false,
  "assets": [
    "bio-oracle-nitrate-cog",
    "bio-oracle-phosphate-cog",
    { "id": "bio-oracle-temperature-cog", "sidebar": true }
  ]
}
```

The per-asset value wins where both are set; where neither is, the default is `true`.

> **`sidebar: false` with `visible: true`** is legal but leaves a layer drawn on load with no
> checkbox to turn it off — the assistant becomes the only off-switch. The framework logs a
> `console.warn` when it sees that pair; it is not an error.

**This is not access control.** A `sidebar: false` layer's URL, style and data are as reachable
as any other layer's. It is a navigation aid for a crowded panel, nothing more.

## Versioned assets

When a dataset has multiple related assets that differ along one axis (resolution level, year, scenario), declare them as **versions** of a single logical layer. The layer panel shows one checkbox plus a dropdown selector instead of separate entries for each asset.

```json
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
```

| Field | Type | Description |
|---|---|---|
| `versions` | array | List of `{ "label": "...", "asset_id": "..." }` entries. Each `asset_id` must be a key in the STAC collection's assets. |
| `default_version` | string | Label of the version to show by default. Falls back to the first entry if not found. |

Switching versions swaps the visible map layer without adding or removing panel entries. All per-asset config options (`default_style`, `default_filter`, `colormap`, etc.) apply uniformly to every version. Works for both PMTiles (vector) and COG (raster) assets; all versions must share the same layer type.

## Toggle groups

Some variables ship as two layers that are halves of one map, typically a CONUS raster and an
Alaska raster published as separate STAC collections with different `rescale` stretches. Give each
half the same `toggle_group` and the panel shows **one** row that turns both on and off:

```json
"collections": [
  { "collection_id": "whp-2023-continuous-conus",
    "assets": [{ "id": "whp-2023-continuous-conus-cog", "display_name": "Wildfire hazard index (CONUS)",
                 "rescale": "0,2000", "group": "Fuels & fire",
                 "toggle_group": "Wildfire hazard index · WHP 2023" }] },
  { "collection_id": "whp-2023-continuous-ak",
    "assets": [{ "id": "whp-2023-continuous-ak-cog", "display_name": "Wildfire hazard index (Alaska)",
                 "rescale": "0,9000", "group": "Fuels & fire",
                 "toggle_group": "Wildfire hazard index · WHP 2023" }] }
]
```

- **Only the panel row is shared.** Each member is still its own layer, with its own source,
  `colormap`/`rescale` and `layer_id`. Use separate stretches when the halves' value ranges
  differ; one shared colorbar would misstate one of them.
- **Legends merge only when identical.** Visible members whose legends would draw the same thing
  (same classes and colours, or same colormap, `rescale` and `legend_label`) share one legend
  entry titled with the `toggle_group` value. Members whose legends differ keep their own entries,
  titled with their `display_name`. Give the members the same `group` so those entries sit under
  one heading.
- The row sits where the first member's row would have been, and the `toggle_group` value is its
  label. Members can be in different collections.
- The agent can still show one half on its own (`show_layer` on one member). The row's checkbox
  then shows as **indeterminate**. Ticking it turns every member on.
- **Versioned members** (e.g. a year dropdown on each half) share one dropdown built from all the
  members' version labels. Picking a label switches every member that has it. A member with no
  version under that label is hidden, and the row names it ("1985 not available for: …"), rather
  than drawing a different year under the same label. It comes back when a label it has is picked.
- **One option per member**: a dataset published as one collection per scenario or per year can
  still get one row with a dropdown. Give each layer the same `toggle_group` and one version,
  labelled with its option. The dropdown lists the options in config order and starts on the first;
  ticking the row draws only the selected member, and the row names no other option as missing.

  ```json
  { "collection_id": "globio-msa-ssp1rcp26-2050-overall",
    "assets": [{ "id": "globio-msa-ssp1rcp26-2050-overall-cog",
                 "toggle_group": "Overall MSA",
                 "versions": [{ "label": "2050 SSP1 sustainability",
                                "asset_id": "globio-msa-ssp1rcp26-2050-overall-cog" }] }] }
  ```
- A `toggle_group` with only one panel member (e.g. the other is `sidebar: false`) renders as that
  member's normal row.

## Layer paint order

Overlays are painted in the order they are declared in `layers-input.json`: the **first** asset sits at the bottom of the overlay stack (just above the basemap) and the **last** asset paints on top. Reorder the entries to change the initial stacking.

The layer panel lists groups and rows in the same order, unless the app gives `groups`: the group names in the order the panel shows them, leaving the drawing order as it is.

```json
{
  "groups": ["Maritime boundaries", "Governance & management", "EBSAs", "Fishing & shipping"],
  "collections": [
    { "collection_id": "fishing-effort", "group": "Fishing & shipping" },
    { "collection_id": "eez", "group": "Maritime boundaries" }
  ]
}
```

Here the fishing-effort raster is drawn under the EEZ polygons, while its group is listed after them. Groups not named, and layers with no group, follow the named groups in config order. Rows within a group keep config order.

At runtime, users can demote whichever overlay is currently on top with the **send-to-back button** (↩) in the **Overlays** panel header. Each click sends the topmost visible overlay to the bottom of the stack, so repeated clicks cycle through the visible overlays — useful for peeking at a layer hidden beneath another. The button is disabled until at least two overlays are visible, and the stacking resets to the configured order on reload (the change is not persisted).

## Basemap configuration

Three basemap presets are always available via the toggle buttons: **NatGeo** (default), **Satellite**, and **Plain**.

**`default_basemap`** — controls which preset is active when the map loads:

```json
{ "default_basemap": "plain" }
```

Valid values: `"natgeo"` (default), `"satellite"`, `"plain"`.

**Credits.** The map shows no credits of its own. The [data sources page](#data-sources-page) lists each basemap's credit under Basemaps, after the datasets.

**`custom_basemap`** — replaces the NatGeo slot with a custom raster tile URL:

```json
{
  "custom_basemap": {
    "url": "https://example.com/tiles/{z}/{x}/{y}.png",
    "label": "My Basemap"
  }
}
```

| Field | Description |
|---|---|
| `url` | XYZ raster tile URL with `{z}/{x}/{y}` placeholders. |
| `label` | Button label to show in the basemap toggle group (replaces "NatGeo"). |
| `attribution` | The tiles' credit, as their provider asks for it. It shows on the Data page. |
| `description` | What the tiles show, in a few words, such as `"Topographic map with contours, trails and place names"`. The agent cannot see the basemap, so this is how it knows. |

Every field is optional: you can swap the URL without changing the label, or vice versa. Terrain is disabled when a custom URL is set. The two options compose independently:

```json
{
  "custom_basemap": { "url": "...", "label": "My Style" },
  "default_basemap": "plain"
}
```

**The agent and the basemap** ([#579](https://github.com/SchmidtDSE/glen/issues/579)). A basemap is a picture, so the agent cannot see or query the roads, rivers and towns in it. `get_map_state` tells it which basemap is on show and what that basemap shows, so it can say so and offer one of the app's datasets instead. `set_basemap` switches the basemap when a reader asks for the satellite view. `get_basemap_imagery_date` tells a reader when the Satellite basemap's image of a place was taken, with its resolution and source. It sends the point to Esri, which already serves that basemap's tiles, and only while the Satellite basemap is on show. Below about zoom 10.5 Esri gives no date.

**`hillshade`** — shades the terrain's relief over raster layers ([#660](https://github.com/SchmidtDSE/glen/issues/660)). A flat-coloured raster such as NDVI or land cover covers the relief the basemap carries, so mountains look flat even in a tilted view. With `hillshade` on, MapLibre's hillshade layer, drawn from the keyless Terrain Tiles on AWS, sits just above the topmost raster layer on show and below the vector layers above it. With no raster on show it is hidden, since the basemaps carry their own shading. The Basemap section gains a "Shading" button, and the Data page credits the elevation tiles.

```json
{ "hillshade": true }
```

`{ "visible": false }` offers the button but starts with shading off. `paint` overrides any of the default [hillshade paint](https://maplibre.org/maplibre-style-spec/layers/#hillshade) properties (exaggeration 0.6, a warm shadow, a faint highlight, light from the northwest):

```json
{ "hillshade": { "paint": { "hillshade-exaggeration": 0.4 } } }
```

## Hex grid

The **Hex grid** button beside **Globe** draws the H3 grid over the map, so a reader can see what size of H3 cell a raster pixel or a feature corresponds to. A badge names the resolution. The resolution follows the cells' size on screen, so it changes with zoom and latitude, and a wide view uses a coarser resolution rather than drawing thousands of cells. It needs no configuration: h3-js loads the first time the grid is turned on.

## Sidebar layout

Since v5 every app has one layout ([#572](https://github.com/SchmidtDSE/glen/issues/572)): a full-height sidebar beside the map, made of tabs, one on show at a time.

| Tab | Holds | Shown when |
|---|---|---|
| View | Basemap (the basemap buttons, Globe, Hex grid and the panel's actions), then the layer list, with each layer's controls and legend under its row | always |
| Explore | the subject picker, Settings, the report's sections of cards and Save report, then charts | the app or the agent has put something there |
| Table | every subject ranked | the app has a `table` (see [Report and table](#report-and-table)) |
| Chat | the agent | the app has chat (see [No chat](#no-chat)) |

The tabs are named for what the reader does there. An app may rename any tab with `tabs`, keyed by its id: `layers` (View), `report` (Explore), `table` or `chat`. Pages such as About, Methods and Data are links in the [app header](#app-header)'s nav, not tabs. When the tabs don't fit the sidebar, the tab bar scrolls.

A page opens on Chat when the app has chat, else on Explore when the app has settings or charts, else on View, unless the app names its own with `sidebar.open`. A link that names a report's subject (`?subject=…`) opens on that subject's tab instead, or on Explore when the report has no subject tabs. A tab the reader picks is remembered for that page, and wins over all of these. The agent never switches tabs: a tab that gains something while another is open, such as a chart the agent drew or a slider it made, gets a dot, and what arrived is brought into view when the reader opens it.

The sidebar's left edge is draggable (width clamps to `[280px, 60vw]`), and a header button hides it for an unobstructed map; a "show" button on the map brings it back. Below a viewport width of 700px the sidebar is a bottom sheet with peek, half and full heights and the same tabs. The legend of a layer with no row and the H3 badge stay on the map.

v4's floating layout, and the splitter between the layer list and the chat, are gone. `sidebar.enabled` is no longer read, and neither is `chat_title`.

```json
"sidebar": {
    "default_width": 480,
    "title": "Data Assistant"
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `default_width` | number | `480` | Starting width in pixels. The reader's last-dragged width (stored in `localStorage`) overrides this on reload, as long as it's within bounds. |
| `title` | string | `"Data Assistant"` | Text in the sidebar's header, above the tabs. |
| `open` | string | — | The tab the page opens on, by id (`layers`, `report`, `table`, `chat`, or a plugin's) or label (`"Explore"`). The page opens on it at once; an Explore or Table tab says it is loading until its content is in, and if none comes (the report failed) the page shows the tab it would have opened on. A reader who picked a tab on an earlier visit gets that one instead. |

::: warning Remove hardcoded chat HTML
If your `index.html` contains a `<div id="chat-container">` block with nested chat elements, **remove it**. The layout builds the chat itself, and removes the old scaffold on boot.
:::

## Report and table

An app can describe a report with no JavaScript (SchmidtDSE/glen#572): a **subject** the reader chooses (a protected area, a facility, a species), **sections** of cards about it, and a **table** that ranks every subject. Each block is a top-level key, and glen loads the code for them only when one is present. Queries run through the app's SQL plugin (`ctx.query`), at most three at once, and a card shows that it is loading.

Anywhere a block takes SQL or text, it also takes `{ "file": "…" }`, a path relative to the config. A section can be its own file (`"sections": ["sections/protection.json"]`), and then its query files are relative to it.

### Tokens

`tokens` names text that queries share, written inline or as a file. A token's value can use other tokens, and a query uses one as `{{NAME}}`. Controls' tokens work the same way, and a query re-runs when a control changes a token it uses.

```json
"tokens": { "UNITS": { "file": "sql/units.sql" } }
```

### Subject

```json
"subject": {
    "label": "EBSA", "plural": "EBSAs",
    "pick": ["map", "search"],
    "list": { "file": "sql/list.sql" },
    "cells": "SELECT DISTINCT h0, h8 FROM read_parquet('…') WHERE GLOBAL_ID = '{{ID}}'",
    "boundary": { "url": "https://…/ebsa.pmtiles", "source_layer": "ebsa", "id_prop": "GLOBAL_ID" },
    "default": "WC_13"
}
```

| Field | Description |
|---|---|
| `label`, `plural` | What one subject and many are called, in headings and hints. |
| `pick` | How the reader chooses: `list` or `search` (a box that offers the names and matches part of one), and `map` (a click on the `boundary` layer). Default: `["list"]`. |
| `list` | SQL giving one row per subject: `id`, `name`, and optionally `xmin`, `ymin`, `xmax`, `ymax`, which the map fits to when one is chosen. Its other columns become tokens. |
| `cells` | Optional SQL for the subject's H3 cells, given to queries as `{{CELLS}}`. |
| `boundary` | Optional PMTiles layer of the subjects' outlines, drawn on the map, with the chosen one highlighted. `style` sets `line`, `line_opacity`, `selected` and `selected_width`. A click chooses the subject under it, whether the kind is a list or a search. Where outlines overlap, the smallest wins: by `area_prop`, a property holding each feature's area, when the tiles have one; otherwise by the listed subjects' boxes; otherwise the outline drawn on top. |
| `default` | The subject chosen on load. Otherwise the reader chooses. |
| `hint` | Text under the picker, in place of the default. |

Choosing a subject gives every query `{{ID}}`, `{{NAME}}` and `{{CELLS}}`, and the list row's other columns upper-cased (`{{REGION}}` for a `region` column). The link keeps the chosen subject (`?subject=`), and the agent can choose one with `choose_subject`.

**Kinds of subject.** A subject can be one of several kinds, each with its own list, cells and outlines, and a `region` that is the subject when no area is chosen ([#572](https://github.com/SchmidtDSE/glen/issues/572), `docs/design/v5-subjects.md`). The Explore tab then opens with a row of buttons, the region first, and a picker for the kind on show. A kind's list loads the first time it is shown.

```json
"subject": {
    "label": "Area",
    "region": { "id": "CA", "label": "California", "cells": "SELECT DISTINCT h0, h8, h9, h10 FROM …" },
    "kinds": [
        { "id": "county", "label": "Counties", "singular": "County", "pick": ["list", "map"],
          "list": "SELECT GEOID AS id, NAMELSAD AS name, … FROM …",
          "cells": "… WHERE GEOID = '{{ID}}'",
          "boundary": { "url": "https://…/county.pmtiles", "source_layer": "county", "id_prop": "GEOID",
                        "filter": ["==", ["get", "STATEFP"], "06"] } }
    ]
}
```

A boundary's `filter` keeps some of its tile's features, as the county layer above keeps California's. It may use the report's tokens, so the outlines follow a control: `["<=", ["get", "dist_max_km"], "{{WIDTH}}"]` draws only the bands within the width the reader sets, and redraws when it changes ([#600](https://github.com/SchmidtDSE/glen/issues/600)). A string that is a whole token takes the token's value, as a number when it reads as one.

With the region on show, the map draws no outlines unless the region names a kind to click into: `"region": { "id": "world", "label": "World", "cells": "…", "pick": { "map": "country" } }` draws the countries' outlines over the World, and a click chooses the country under it ([#647](https://github.com/SchmidtDSE/glen/issues/647)). The kind needs a `boundary`, and with subject tabs it must be in the region's tab.

A kind takes the one-kind fields above. Queries also get `{{KIND}}` (the kind's id, or `region`). The link keeps `?subject=county:06037`, and the region needs no key. A drawn area is in the link too, as its corners (`drawn=`, up to 100 of them); an uploaded one is not. `choose_subject` takes a `kind`.

**A kind too large to list.** A kind of tens of thousands of subjects, such as the 98,000 species with IUCN range maps, gives a `search` query in place of `list`, and a `lookup` query ([#585](https://github.com/SchmidtDSE/glen/issues/585)). As the reader types, `search` runs with what they typed as `{{QUERY}}` and its rows (`id`, `name`, an optional `label` shown beside the name, and any columns the subject's tokens need) are offered in the search box. `lookup` finds one subject by `{{ID}}`, for a link and for the agent's `choose_subject`, which also searches by name. Both values come with quotes doubled, for use inside an SQL string, and `{{QUERY}}` keeps only letters, digits, spaces and `. ' -`:

```json
{ "id": "species", "singular": "Species", "plural": "Species",
  "search": "SELECT sis_taxon_id AS id, scientific_name AS name, common_name_en AS label FROM read_parquet('…') WHERE scientific_name ILIKE '%{{QUERY}}%' OR common_name_en ILIKE '%{{QUERY}}%' LIMIT 12",
  "lookup": "SELECT sis_taxon_id AS id, scientific_name AS name FROM read_parquet('…') WHERE sis_taxon_id = TRY_CAST('{{ID}}' AS INTEGER)",
  "cells": "…{{ID}}…" }
```

**A kind from a View layer.** A kind may name one of the app's PMTiles layers instead of a list, so its features become subjects chosen by a click, such as HydroBASINS' basins ([#648](https://github.com/SchmidtDSE/glen/issues/648)). Its outlines are the layer itself; the report adds only the chosen feature's line. A click chooses a feature only while the report's tab is on show, so in View a click keeps the layer's own popup.

The kind and its layer go through the one path every layer takes ([#657](https://github.com/SchmidtDSE/glen/issues/657)), so View, the picker and the chat always agree. Choosing the kind turns its layer on, and its checkbox in View follows. Turning the layer on by any route (its checkbox, the chat, a link) shows the kind in its tab's picker, and the subject stays until the reader clicks a feature. A layer turned on is drawn above the others, so the layer shown last is the kind on show and the one a click reaches. Turning off the layer of the kind on show moves the picker to the topmost layer kind still on, else to the subject's own kind, else to the tab's first. Leaving a kind turns nothing off, and choosing a kind the report draws itself, such as Country, leaves the View layers as they are.

```json
"subject": {
    "layer_cells": "SELECT DISTINCT h0, {{H3_COLUMN}} AS c FROM read_parquet('{{HEX}}', hive_partitioning = true) WHERE {{ID_FILTER}}",
    "kinds": [
        { "id": "basin", "singular": "Basin", "plural": "Basins",
          "layer": "hydrobasins/unified-pmtiles", "id_prop": "HYBAS_ID", "name": "Basin {HYBAS_ID}",
          "cells": { "asset": "levels-h6-hex", "column": "HYBAS_ID" } }
    ]
}
```

| Field | Description |
|---|---|
| `layer` | The layer's id, as `show_layer` names it. It starts with the STAC collection's own id, which can differ from the entry's `collection_id` (MEOW's layers are `high-seas/meow/…` for an entry that says `meow`); a kind naming a layer the app lacks says so in the console. |
| `id_prop` | The feature property that is the subject's id. Optional when the layer's PMTiles asset gives `table:primary_key`. |
| `name` | The subject's name from the clicked feature's properties, `{PROPERTY}` for each, spaces and all (`{Site name}`). A subject from a link or the agent is named by its singular and id until the map has its feature's tiles, then takes the template's name. |
| `cells` | SQL as for any kind, or `{ "asset", "column" }`: the layer's collection's hex asset and its id column. Then the cells are `subject.layer_cells`, with `{{HEX}}` the asset's path, `{{H3_COLUMN}}` its native resolution's column (`h6`) and `{{ID_FILTER}}` the id column equal to the subject's id, typed from the asset's `table:columns` and safe for an id from a link. One `layer_cells` serves every such kind, and its columns are whatever the app's sections read. Optional when the layer's PMTiles asset gives `glen:hex`. |
| `area_prop` | As for a `boundary`: of overlapping features under a click, the smallest wins. |

**From the catalog alone.** A PMTiles asset may say which property is a feature's id (`"table:primary_key": "HYBAS_ID"`) and which hex asset holds each feature's cells (`"glen:hex": { "asset": "levels-h6-hex", "key": "HYBAS_ID" }`, with `key` the id column there). A layer kind then needs only its layer, and the kind's own `id_prop` and `cells` take precedence over the catalog's:

```json
{ "id": "basin", "singular": "Basin", "plural": "Basins", "layer": "hydrobasins/unified-pmtiles" }
```

**Found by name from the catalog too** ([#678](https://github.com/SchmidtDSE/glen/issues/678)). When the layer's collection also has its features as a table (a Parquet asset with the `data` role, not a hex asset, keyed by the same `table:primary_key`), the agent and links find a feature by its id or by any of the table's text columns, case ignored. Global's EEZs, for example, are found by `GEONAME`, `TERRITORY1` or `SOVEREIGN1`, so "Seychelles" chooses the Seychellois Exclusive Economic Zone. One exact match chooses it, several return the candidates, and none is refused. The subject is named by the kind's `name` template from the table's columns. Without such a table, a name given for a numeric id is refused with a note on how to find the id, rather than taken as an id that matches nothing. A layer kind may still give its own `search` and `lookup` queries, which take precedence. Its link is `?subject=basin:1060000010`.

**The cells' resolution.** Every subject gives queries `{{RES}}`, the H3 resolution of its cells: a kind's or the region's `res`, or a layer kind's hex asset's `h3:native_resolution`. Sections that join on `h3_cell_to_parent(h8, {{RES}})` then read cells of any resolution up to their own. A kind's own `res` wins over its asset's, so one `layer_cells` can bring assets of any finer resolution to the sections' own: with `"res": 8` on the kind, `SELECT DISTINCT h0, h3_cell_to_parent({{H3_COLUMN}}, {{RES}}) AS c …` reads a res-9 or res-10 asset at res 8.

**Kinds in tabs.** A subject may group its kinds into sidebar tabs that take the Explore tab's place, as a species and a region are two ways into global-30x30 ([#627](https://github.com/SchmidtDSE/glen/issues/627), `docs/design/v5-subject-tabs.md`):

```json
"subject": {
    "tabs": [
        { "id": "species", "label": "Species", "kinds": ["species"] },
        { "id": "region", "label": "Region", "kinds": ["country", "province", "area"], "region": true }
    ],
    "region": { "id": "world", "label": "World", "cells": "…" },
    "kinds": [ … ]
}
```

Every kind is in one tab, and `"region": true` marks the tab that holds the region. A tab's id may not be `layers`, `report`, `table` or `chat`; `sidebar.open` takes it, or its label. There is still one subject: choosing one moves it to its tab, and when a subject tab is on show the sidebar shows that tab, while from View, Table or Chat it only gets a dot. A tab the reader opens brings back the subject last chosen in it, or the region in the region's tab. A tab with neither shows its picker alone, runs none of its sections, and leaves the subject as it was until the reader picks one. In each tab the picker offers only its kinds, and sections, menu chips and controls with a `when` naming a kind or a `tab` show only while the subject is the tab's. The link, `choose_subject` and the export work as with one tab.

**A drawn or uploaded area.** A kind with `"pick": ["draw", "upload"]` (or either one) is an area the reader draws on the map or uploads as a GeoJSON file of polygons or points, or a CSV file of points, and needs no list ([#585](https://github.com/SchmidtDSE/glen/issues/585)). With the kind on show, the picker offers Draw an area and Upload a file, which start the [draw](#plugins) and [uploads](#geojson-upload) plugins; a button whose plugin the app does not load is left out. The polygons are filled with H3 resolution-10 cells once, and the cells listed compacted when that is shorter SQL than the polygons, so each section reads the same cells without filling again. The area is given to queries as `{{SHAPE}}`, SQL with `h0`, `h8` and `h10`, and the kind's `cells` is `{{SHAPE}}` unless it says how to use it, for example joined to the land grid:

```json
{ "id": "area", "label": "Your area", "singular": "Area", "pick": ["draw", "upload"],
  "cells": "SELECT DISTINCT e.h0, e.h8, e.h9, e.h10 FROM read_parquet('…/ecoregion/hex/h0=*/data_0.parquet') e JOIN ({{SHAPE}}) a ON e.h0 = a.h0 AND e.h10 = a.h10" }
```

A file of points (occurrence records, say) is the subject as the resolution-10 cells its points fall in, each cell once however many points share it, so the sections report on those cells as they would on an area's. The area stays in the page: the link does not keep it. The same drawing or file is the chat's too (`get_drawn_region`, `get_uploaded_dataset`), so a question about it asks about what the report shows.

**An uploaded file's columns.** A file's attribute columns are kept, and under the Upload button the reader can keep only the features where a column has some values (a checkbox for each) or lies in a range (for a number column), and break the area down by a column with 2 to 12 values ([#585](https://github.com/SchmidtDSE/glen/issues/585)). A column whose every feature has its own value, such as an id or a name, is not offered. The filter runs in the browser before the cells are found, so every section reports on the features it keeps, and the file's layer on the map shows only those, and the subject's name says what it keeps ("fires (year ≥ 2020)"). A breakdown gives queries `{{SHAPE_GROUPS}}`, SQL with `h0`, `h8`, `h10` and `grp`, the column's value as text, with a cell under features of two groups in both. A card or section with `"when": { "grouped": true }` shows only while the area is broken down, and `{group}` in its title or subtitle is the column's name:

```json
{ "type": "bar", "query": "by_group", "title": "Conservation status by {group}", "category": "label",
  "when": { "grouped": true }, "stacked": true, "series": [ … ] }
```

with the query grouping by `grp`, for example `… JOIN ({{SHAPE_GROUPS}}) a ON e.h0 = a.h0 AND e.h10 = a.h10 … GROUP BY grp`.

**What shows when.** A section, a card or a bar series may carry `when`: control values (`{ "manager": "all" }`, as for charts), `kind`, a kind id or `region` or a list of them, and `grouped` (above). What does not apply is hidden, its queries wait until it shows, and the saved report and `choose_subject` leave it out.

With [subject tabs](#report-and-table), `tab` names a tab, or a list of them: what carries it applies while the subject is one of that tab's, one of its kinds or the region in the region's tab. `not` holds a `when` of its own, and what carries it applies unless that matches ([#648](https://github.com/SchmidtDSE/glen/issues/648)). Together they keep a section to a tab without listing its kinds, so a kind added to the tab needs no other edit:

```json
{ "id": "ecosystems", "when": { "tab": "region", "not": { "kind": "region" } }, … }
```

Every key of a `when` must match, `not` included: `{ "tab": "region", "not": { "kind": ["region", "pa"] }, "counted": "pa_oecm" }`. A `tab` that is not one of the subject's tabs, or a `tab` in an app with no subject tabs, stops the report with an error that names it.

With the [section menu one at a time](#report-and-table), `section` names the section on show, or a list of them ([#651](https://github.com/SchmidtDSE/glen/issues/651)). Elsewhere a `when` naming `section` always holds. A section id the report does not have stops the report with an error that names it.

### References

A reference is what the subject's numbers are shown beside:

```json
"references": [
    { "id": "state", "label": "California", "subject": "region" },
    { "id": "report", "label": "Report", "chart_label": "Report (2025)", "values": "data/report.json",
      "when": { "manager": "all" }, "citation": "…", "url": "https://…" }
]
```

A **subject reference** runs a card's query over the region as well, with the same controls. A **values reference** reads published numbers from a JSON file. A card shows every subject reference by default, and none with `"references": false`. A card names a values reference with a path into its file: `"references": { "state": true, "report": "land.frac_gap12" }`, where `{field}` in a path is filled from the subject's row (`"features.{feature}.pct"`). A number card adds a line per reference ("California: 26.1%"), a bar card whose `category` is `"__label"` a row per reference beside the subject's, and a strip card a diamond. `when` keeps a reference off a view it does not describe. A reference is never shown beside itself.

### The saved report

The Explore tab's **Save report** saves the chosen subject's report as one HTML file: the map, the report's sections as shown, each query's SQL with its rows, and the data sources. Printed from a browser, it is the PDF. The chat's export is the same document with the questions after it. `"export": false` turns both off. The `report` block gives its opening:

```json
"report": {
    "title": [ { "when": { "manager": "all" }, "text": "30x30 in {subject}" },
               { "text": "{manager} land in {subject}" } ],
    "byline": "Boettiger Lab",
    "citation": "Boettiger Lab. {app}: {title}. Report generated {date}. {url}"
}
```

`title` is a template or a list of `{ when, text }`, of which the first that applies is used. The placeholders are `{subject}`, `{kind}`, `{app}` (the header's title), `{date}`, `{url}`, `{title}` in the citation, and each control's value by its id. The controls away from their defaults are listed under the title. `format` (`{ "pct_decimals": 1 }`) sets how numbers are written throughout.

### Custom cards

What a config cannot say, an app adds as a card type from a plugin of its own, listed with its other plugins. glen draws the card's frame, title, busy state and errors:

```js
export default {
  name: 'my-app',
  setup(ctx) {
    ctx.cardType('representation', {
      async load({ card, run, subject, references, settings }) {       // optional
        return Promise.all([run(card.query), run('overview/protection', { subject: 'region' })]);
      },
      render(el, card, data, { subject, references, settings, format, escapeHtml }) { … },
      describe(card, data) { return [{ label, value }]; },            // optional, for choose_subject
      css: '…',                                                        // in the page and the saved report
    });
    ctx.reportToken('LAND', ({ subject, settings, params }) => '…{{CELLS}}…');
  },
};
```

Without `load`, `render` gets the card's query rows. `run(name, { subject })` runs a query of the card's section, or `"section/query"`, for the subject or the region (`'region'`) at the current settings. `reportToken` adds a token built in code from the subject and the controls; it may use other tokens. `preview/ca-30x30.js` is a worked example.

### Sections

```json
"sections": [{
    "id": "protection", "label": "Protection", "color": "#1565c0",
    "blurb": "How much of the area is under existing measures.",
    "method": "Shares are of the EBSA's area …",
    "queries": { "protection": { "file": "sql/protection-all.sql", "peers": true } },
    "cards": [
        { "type": "number", "query": "protection", "field": "pillar_score", "label": "Protection score", "format": "num1" },
        { "type": "strip", "query": "protection", "key": "variable", "label": "label", "value": "value", "rank": "pct" }
    ]
}]
```

The agent learns what a subject gives from its sections: `choose_subject`'s description lists each section's `label` with the first sentence of its `blurb`, and the kinds it shows for where not every kind, so a blurb that names what the section shows ("GBIF occurrence records of the species") lets the agent choose the subject rather than rebuild the section in SQL ([#684](https://github.com/SchmidtDSE/glen/issues/684)).

A query marked `"peers": true` returns every subject's rows, with an `id` column (or the column its `"id"` names). It runs once, and a subject's cards show the rows with that subject's id, so choosing another subject re-runs nothing. Any other query runs when a subject is chosen, with the subject's tokens.

| Card | Shows | Fields |
|---|---|---|
| `number` | one value of one row | `query`, `field`, `label`, `format`, `row` (`{ column: value }` picks the row), `area_template` (`"of {}"`, the subject's name under the label), `detail_field`, `detail_format`, `detail_template` (`"{} in GAP 1–2"`) |
| `bar` | a horizontal bar chart | `query`, `category`, `series` (`[{ field, label, color }]`), `group`, `format`, `domain_max`, `sort`, `limit`, `stacked`, `show_total` (`false` labels a stacked bar's first segment instead of its total), `label_width` |
| `line` | a line over an ordered category, such as a year | `query`, `category`, `series`, `group`, `category_label`, `value_label` |
| `scatter` | two numerics against each other | `query`, `category` (the x column), `series` (the y columns), `group`, `category_label`, `value_label` |
| `histogram` | the distribution of one numeric | `query`, `field`, `label` |
| `strip` | where the subject sits among all subjects, one row per variable | a peers `query`, `key`, `label`, `value`, `format` or `format_field`, `rank` (a 0–100 column; otherwise the mid-rank among all subjects) |
| `table` | the rows, sortable by a heading | `query`, `columns` (`[{ field, label, format }]`) |
| `text` | HTML, with `{field}` filled from the first row | `html`, `query` |

`series` lists one or more fields, each drawn as its own series. With `group`, the rows are long instead: one `series` field, and a series per value of the `group` column, as a query grouped by state and year returns them. Line, scatter and histogram cards are drawn with [Observable Plot](https://observablehq.com/plot/), loaded the first time one is drawn. They are the same figures the [charts plugin](#charts) draws, and a configured chart may be any of these card types ([#669](https://github.com/SchmidtDSE/glen/issues/669)).

Number cards in a section sit together in a row of tiles. `method` folds under the section's cards.

With `"report": { "section_menu": true }` (or `{ "label": "Themes" }` to name it), the Explore tab offers a chip per section above the report, as glen-charts' explorer offers its themes. All are on at first; a section the reader turns off is hidden, runs no queries and is left out of the saved report and of what the agent is told, and the link keeps the sections on show (`?sections=habitat,water`, or `none`). A section with `"in_menu": false` stays out of the menu and is always shown, as an overview would be. A section whose `when` names a `kind` or `tab` has a chip only while the subject is of that kind or tab (and not of a kind its `not` names). A section's `peers` query that no card reads, the Table tab's, runs whichever sections are on show.

With `"one_at_a_time": true` (`"section_menu": { "label": "Measures", "one_at_a_time": true }`), the menu is a row of tabs inside Explore, and one section is on show at a time, the first at the start ([#651](https://github.com/SchmidtDSE/glen/issues/651)). The others are only out of view, not turned off. A section out of view runs no queries until its tab is chosen, and the one on show runs at once even in a `lazy` report, but the agent is told it exists (as not loaded, like a lazy section, and `choose_subject` runs it), and the saved report holds every section, running those not yet run before it is saved. Sections with `"in_menu": false` show in every tab, above the tabbed section, as an overview would. The link keeps the tab on show (`?sections=msa`, none for the first), and arrow keys move between tabs. A `when` may then name `section`, a section id or a list of them: a control, card, configured chart or live hex layer with `"when": { "section": "msa" }` shows only while that section is on show. This is how a section brings its own map: a live hex layer with that `when`. `get_map_state` names the section on show under `report_section`.

With `"report": { "lazy": true }`, a section runs its queries only when it comes within a screen of the view, and each new subject starts over, so only the sections in view run at once ([#585](https://github.com/SchmidtDSE/glen/issues/585)). A report whose lower sections are slow, such as a species' habitat and climate over a continent-wide range, then answers the first sections in seconds. A section's own `"lazy": false` (or `true`) overrides the report's. A section not yet in view says it loads when scrolled to, and is left out of the saved report; peers queries run regardless, for the Table tab. When the agent chooses a subject (`choose_subject`), every section runs whether or not it is in view, and the tool returns once their numbers are in, so the agent reads the report's figures rather than working them out again ([#675](https://github.com/SchmidtDSE/glen/issues/675)).

### Table

```json
"table": {
    "title": "Ranks by EBSA",
    "sections": ["biodiversity", "seafloor", "protection"],
    "weights": { "protection": 2, "protection.vme_share": { "weight": 0, "reverse": true } },
    "scope": { "section": "jurisdiction", "field": "abnj_share", "min": 0.5, "label": "High seas", "all_label": "All EBSAs" },
    "map": { "label": "Overall score", "ramp": ["#f7fbff", "#6baed6", "#08306b"] },
    "open": true
}
```

The Table tab ranks every subject by an overall score, from the peers queries of the sections it names. Each of those queries returns one row per subject and variable, with the columns `id`, `variable`, `label`, `value` and `dir` (1 when higher is better, −1 when lower is). Values are rounded to 6 significant digits, and a variable's percentile is the mid-rank of `dir × value` among the subjects in view, with ties sharing the midpoint. A section's score is the weighted mean of its variables' percentiles, and the overall score is the weighted mean of the section scores.

**A drawn or uploaded area among them** ([#599](https://github.com/SchmidtDSE/glen/issues/599)). An area is not one of the ranked subjects, so a peers query has no rows for it. A peers query can name another query of its section, with the same columns but no `id`, that gives a subject's own rows (`"subject_rows": "one"`). It runs only while a subject outside the peers is chosen, typically over `{{CELLS}}`:

```json
"queries": {
  "pillar": { "file": "sql/pillar-all.sql", "peers": true, "subject_rows": "one", "not_comparable": ["area_km2"] },
  "one": { "file": "sql/pillar-one.sql" }
}
```

With an area chosen, its strip cards place each of its values among the subjects', and the Table tab pins it as the first row, with the rank it would take among them (≈7) under the reader's weights. The subjects' own percentiles and ranks do not change. Variables in `not_comparable`, such as totals that grow with an area's size, are left out of the area's percentiles and score, and out of the scores it is ranked against; its strips say they are not compared. `get_ranking` reports the area as `chosen_area`.

**Ranking inside an area** ([#687](https://github.com/SchmidtDSE/glen/issues/687)). With `"area": true` (or `{ "label": "Rank inside an area" }`) and the draw or uploads plugin, the Table tab offers Draw an area and Upload a file. The reader draws a polygon, or uploads a file of polygons, and only the subjects inside are ranked: their percentiles, section scores and ranks are among those inside, the map colours only them, and the count says how many there are. A subject is inside when its list row's `x`, `y` lies in the area, or else the centre of its box (`xmin` … `ymax`); the test runs in the browser and no query re-runs. A subject with neither is never inside. The limit combines with `scope`, stays when the reader chooses a subject, and is not kept in the link. Clear ranks every subject again. The drawing is the draw plugin's, so `get_drawn_region` gives the chat the same polygon, and clearing it on the map clears the limit. `get_ranking` reports it as `area`, with its name and how many are inside. A drawing or file started from the Table's buttons limits the table and does not become the report's subject. A file uploaded from the Table is read and drawn in the browser and stored nowhere, whatever the uploads plugin's `storage`, so it never leaves the page and the chat does not get it: a private app can offer it.

The reader can change the weights (0 to 3) and reverse a variable, and nothing re-runs. `scope` adds a choice between every subject and those whose `field` in that section's query is at least `min`. The table opens on every subject, or on the scope with `"default": true` in `scope`. While the tab is open the map colours each subject's outline by its score with `map.ramp`. The link keeps the scope and weights (`?rank=`), and the agent can read the ranking with `get_ranking`. `open: true` opens the page on this tab. "Adjust the scoring" starts open, so readers see that the weights can change; `"scoring_open": false` starts it folded.

## App header

A chrome band across the top of the page, carrying deployment identity (logos,
app title) and top-level navigation.

> **On by default.** Every app in the fleet carries the DSE mark, so with no
> `header` block you still get the band, the DSE logo and a Contact link. An
> app bumping its pin past this version **will gain a header it did not ask
> for** — opt out with `"header": { "enabled": false }`.

**Three logo slots, left to right:**

| Slot | Default | Who sets it |
|---|---|---|
| `brand` | the GLEN mark | fleet-wide; leave it alone |
| `partner` | *none* | the app, if it has a partner organisation |
| `institution` | the DSE mark | fleet-wide; leave it alone |

Both defaults resolve from the same pinned ref the app loaded the library from,
so they need no configuration and no URL to maintain. Either can be cleared
(`"brand": null`, `"institution": []`).

The **partner slot keeps its width even when empty**, so the DSE mark lands in
the same place whether or not an app has a partner — without that the header
visibly reflows from one app to the next. The reserved gap collapses below
700px, where it would only push the marks off screen.

> The shipped GLEN mark is a **placeholder** — a hexagon with the wordmark
> inside — standing in until a real one exists.

The split it introduces: *app-level* things (who made this, what else there is
to read) belong in the header; the legend belongs on the map, in the [overlay rail](#map-overlay-rail-and-stacking-order); and controls that change what the map or a chart shows
(sliders, players, settings) belong in the side panel's **Settings**.

```json
{
  "header": {
    "enabled": true,
    "mode": "scrim",
    "title": "Protected Areas Explorer",
    "brand":   { "src": "https://example.org/dse.svg", "alt": "DSE", "href": "https://dse.berkeley.edu/" },
    "partner": { "src": "https://example.org/partner.svg", "alt": "Partner org" }
  }
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | Render the band. Set `false` to opt out entirely. |
| `mode` | string | `"solid"` | `"solid"` is an opaque band with a separating edge, and the map starts below it. `"scrim"` floats a translucent band over a full-bleed map, costing no map area — but note it sits directly against the browser's own chrome, which can read as one bar. An unrecognised value falls back to `"solid"`. |
| `title` | string | `sidebar.title` | Text beside the logos. Hidden on narrow viewports, where the logos carry identity. |
| `brand` | object | GLEN mark | Leading logo. `{ src, src_dark, alt, href }`; `src` is required or the logo is skipped, and `href` is optional (without one the image is not a link). `null` clears it. |
| `partner` | object or array | *none* | The app's own partner organisation. Same shape as `brand`; an array shows several. The slot reserves its width when empty. |
| `institution` | object or array | DSE mark | Trailing mark, after the partner. `[]` clears it. |
| `nav` | array | derived | Top-level links — see below. |

No logo images ship with the library; `src` is always a URL the app supplies.

A logo is an image, so it cannot follow the [theme](#theme): a white-knockout
mark vanishes on a light bar and a black one vanishes on a dark bar.

**Most apps should not bother with two.** Pick `light` or `dark`, supply the
one logo that suits it, and stop there — `src_dark` is optional and exists for
the cases that genuinely need it. A mark that carries its own background, like
a badge or a filled tile, needs no variant at all and works in either theme.

The exception is **`theme: "auto"`**, which follows the viewer's OS setting and
changes at runtime — a single logo will be wrong half the time there, so an app
using `auto` does need both. Supply the pair and the right one shows
automatically, with no reload:

```json
"brand": {
  "src":      "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@v3.30.0/app/assets/dse-logo-black.png",
  "src_dark": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@v3.30.0/app/assets/dse-logo-white.png",
  "alt":      "Eric and Wendy Schmidt Center for Data Science & Environment",
  "href":     "https://dse.berkeley.edu/"
}
```

The DSE mark ships with the library in both variants (`app/assets/`), so apps
can reference it from the CDN at their pinned ref — `v3.30.0` or later, the
first release that carries these files. Prefer hosting a copy of a
*partner's* mark too, rather than hotlinking their site, which can change or
block the request.

### Nav

If `header.nav` is omitted, the nav is **derived from the existing top-level
`links` block**, so an app that already configures `links` gets a nav for free,
in the familiar order:

| From | Becomes |
|---|---|
| `links.docs` | **About** |
| `links.data` | **Data** — the [data sources page](#data-sources-page), present **by default**. Set `false` to drop it, or `{ "label": "…" }` to rename it. It opens in place rather than in a new tab. |
| `links.github` | **GitHub** |
| `links.carbon` | **Carbon** (the NRP LLM carbon dashboard; set a string to point elsewhere) |
| `links.contact` | **Contact us** — the one entry present **by default**, pointing at `mailto:dse@berkeley.edu`. Give a full URL, or a bare address which is normalised to a `mailto:`. Set `false` to drop it. |

Because Data and Contact default on, enabling the header always yields at
least one nav entry. The mailto opens in the same tab, so no blank one is left behind.

When a nav is rendered, the chat footer **stops** showing those same links, so
they appear once rather than twice.

To take control, give an explicit list. It wins outright, and `[]` suppresses
the derived nav entirely:

```json
"header": {
  "enabled": true,
  "nav": [
    { "label": "About",   "href": "https://example.org/about" },
    { "label": "Methods", "href": "/methods", "external": false },
    { "label": "GitHub",  "href": "https://github.com/org/app" }
  ]
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `label` | string | — | **Required.** Link text. |
| `href` | string | — | **Required.** Entries missing either field are skipped. |
| `external` | boolean | `true` | Open in a new tab with `rel="noopener noreferrer"`. Set `false` for a same-page route. |
| `icon` | string | — | `"github"` or `"leaf"`, drawn before the label. Unknown names are ignored. |
| `variant` | string | — | Styling hook: adds `.app-header-link--<variant>` for an app's own CSS. No built-in variants. |

### Layout effects

Enabling the header sets a `--app-header-h` custom property (`0px` when there
is no header, so dependent rules can be written unconditionally). It is the
64px band plus `env(safe-area-inset-top)`, so notched phones and browsers whose
UI eats into the viewport get real clearance rather than controls hugging the
top edge.

- The **sidebar** always starts below the band, in both modes.
- The **map** starts below it only in `solid` mode; under a `scrim` it stays
  full-bleed.
- The floating-mode **layer panel** is pushed down by the full offset.
- **MapLibre's controls** (zoom, geocoder, draw) are measured from the map, so
  they only need nudging in `scrim` mode — in `solid` mode the map already
  starts below the band.
- In `scrim` mode the band is click-through except for its own controls, so the
  empty middle does not steal map interaction.

### Narrow viewports

Below 700px the nav row and the title are replaced — not compressed — by a menu
button that opens a full-viewport takeover listing the same entries. It closes
on the button, the ✕, Escape, or choosing a link.

## Mobile layout

Below 700px the sidebar stops being a side panel and becomes a **bottom
sheet**. Nothing to configure; it applies automatically in sidebar mode.

Three detents:

| Detent | Height | Reads as |
|---|---|---|
| peek | ~96px | a full-screen map |
| half | 50vh | map above, panel below |
| full | viewport minus the header | a full-screen panel |

`half` is why this is a sheet rather than a set of full-screen tabs: toggling a
layer or asking a question is *about* the map, and if the panel covers it you
act blind and check afterwards.

**Gestures never touch the map.** Horizontal drag over the map is pan and pinch
is zoom — MapLibre keeps all of it. The sheet moves only from its own handle:
drag it, or tap it to cycle detents. A **Layers / Legend / Chat** tab strip
switches panes with a tap; choosing a tab from `peek` opens the sheet to `half`
rather than relabelling a closed panel.

The handle is a real button, so the keyboard gets the same moves (↑ / ↓ change
detent).

**Map overlays move into the sheet.** Stacked over a phone-sized map, the
legend, reactive sliders and hex controls cover most of it, so on mobile they
dock into the sheet as the **Legend** pane instead and the map stays a map. The
tab hides itself when there is nothing in it — an app with no legend and no
sliders sees only Layers and Chat.

## Theme

Colours the **chrome shell** — the header band, the sidebar surface, hairlines,
the chat bubbles inside the sidebar, and the backdrop behind the globe.

```json
{ "theme": "dark" }
```

| Value | Effect |
|---|---|
| `"light"` | Default. Light chrome with slate buttons. |
| `"dark"` | Dark chrome with pale blue buttons. |
| `"auto"` | Follows the viewer's `prefers-color-scheme`, live — switching the OS setting does not need a reload. |

### Brand colours

For anything past light and dark, give `theme` an object. `mode` picks the
palette to start from and the rest recolours it — no CSS needed:

```json
{
  "theme": {
    "mode": "dark",
    "primary": "#7a5cff",
    "surface": "#1b1533",
    "text": "#f2edff",
    "backdrop": "#120e26"
  }
}
```

| Key | Recolours |
|---|---|
| `mode` | Which palette to start from: `light` (default), `dark`, `auto`. |
| `primary` | Buttons, checkboxes, sliders, the send button — every control. Hover and selected states are derived from it, so this one key moves the whole set. It is darkened on the light palette, or lightened on the dark one, just enough for button text to reach 7:1 contrast. |
| `surface` | The chrome surface: header band and sidebar. |
| `text` | Primary text on that surface. |
| `panel` | Panels over the map (the legend). |
| `backdrop` | The area behind the globe, under the hex texture. |

Values may be hex, `rgb()`, `hsl()` or a named colour. Anything else is
ignored rather than written into the page.

Derived states use CSS `color-mix()` against the palette's own direction —
darker on light, lighter on dark — so `mode: "auto"` still gets it right when
the viewer switches their OS setting, with no reload.

For a token the named keys do not reach, use the escape hatch:

```json
{ "theme": { "mode": "dark", "tokens": { "--chrome-carbon": "#a5d6a7" } } }
```

Token names are listed in `style.css` under *Theme tokens*. They are internal,
so treat them as less stable than the named keys above.

The header and sidebar deliberately share one palette and meet flush: the
header's drop shadow is carried on a pseudo-element that stops at the sidebar
edge, so it reads as a raised bar over the map while the two chrome surfaces
join without a seam. The inset tracks `--sidebar-width`, so it stays correct
through a sidebar resize or collapse.

**What is not themed yet:** syntax highlighting inside code blocks (that comes
from the highlight.js stylesheet in `index.html`), the legend and other
map-overlay panels, and the floating chat panel — which keeps its own dark
glass treatment, since it sits on the map rather than on a chrome surface.

Apps needing finer control can override the `--chrome-*` and `--chat-*` custom
properties directly; they are defined on `:root` and per theme class in
`style.css`.

### Map backdrop

Wherever no tile covers the canvas — most visibly the space around the globe in
globe projection, which used to be bare white — the map shows a themed backdrop
with a faint hexagonal texture, a nod to the H3 grid the analytics are built on.
It is deliberately low-contrast so it reads as texture rather than as data.
Override `--map-void-bg` and `--map-void-pattern` to change or remove it:

```css
:root { --map-void-pattern: none; }
```

## Links

Optional links surfaced in the chat UI. All fields are optional — omit any you don't need.

```json
{
  "links": {
    "github": "https://github.com/org/my-app",
    "docs": "https://my-app-website.org",
    "carbon": true
  }
}
```

| Field | Description |
|---|---|
| `github` | URL to the app's source repository. Renders as a GitHub octocat icon in the chat footer. |
| `docs` | URL to a documentation or about page for the app. Renders as an "About" text link in the chat footer. |
| `carbon` | Set to `true` to show a carbon dashboard link (leaf icon) in the chat footer. Only meaningful for apps using NRP-hosted LLMs — links to the NRP carbon API dashboard. |
| `data` | The link to the [data sources page](#data-sources-page), a "Data" text link shown **by default** whether or not a `links` block exists. Set `false` to drop the link, or `{ "label": "Data sources" }` to rename it. |
| `catalog_browser` | The catalog browser that "Open in catalog" links go to, from each layer's details and the data sources page. Defaults to the [Portolan browser](https://browser.portolan-sdi.org/); any STAC Browser that opens `#/external/<url>` works. Set `false` to drop those links. |

## Data sources page

Every app has a page listing the datasets it loads, with the citation each
one's STAC record gives (#433). It is built when the app loads, from the same
catalog records and the same code as the
[exported report's Data sources section](#chat-export), so it cannot drift
from what the app actually loads. Better metadata in the catalog improves the
page and the export together, with no change to the app.

Each entry has the title, the producers, the citation (`sci:citation` when the
record has one, otherwise its `sci:doi` or `cite-as` link), the license and
links to the STAC record, its `about` page and the collection in a catalog
browser (`links.catalog_browser`). A collection that groups
sub-collections lists them under it, folded, each with its own citation. A
record with no citation says so rather than inventing one.

The page opens over the map at the URL fragment `#data`, so it can be linked
from anywhere. A custom About page that used to keep its own list of datasets
can link to `https://<your-app>/#data` instead. The header nav and the chat
footer link to it by default (`links.data` above). Setting `links.data: false`
removes those links, but `#data` still opens the page, so outside links keep
working.

## Layer details

An ⓘ after a layer's name in the layer panel opens what the catalog says about
it, under its row (SchmidtDSE/glen#563): the first sentence of the
collection's description, its producers and license, its citation, its
columns and a link to the collection in the catalog browser. The column list
stays folded until opened; above 15 columns it has a filter box, and a
column's description shows in full when tapped. Nothing here is configured:
better descriptions and `table:columns` in the catalog improve it with no
change to the app. Only the first sentence of the description shows, since
collection descriptions often carry advice for the model too
(SchmidtDSE/geo-workflows#1117); the catalog link has the rest.

## Plugins

A plugin adds tools, controls or prompt text to glen core: SQL through MCP servers, charts, settings that charts re-run on, drawing, uploads, hex tile layers, geolocation and downloads of query results. List the plugins an app uses in `plugins`, each as a URL or as an object with `url` and `options`. Load them from jsDelivr at the same ref as `core/main.js`:

```json
"plugins": [
  { "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/mcp.js",
    "options": { "url": "https://duckdb-mcp.nrp-nautilus.io/mcp", "prompt": "geospatial-analyst" } },
  "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/hex.js",
  "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/charts.js",
  "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/draw.js",
  { "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/uploads.js", "options": { "max_features": 200 } }
]
```

A plugin that fails to load or throws is logged and skipped, and the map and its tools keep working.

### MCP servers

`plugins/mcp.js` adds the tools of one or more MCP servers, such as duckdb-mcp's `query` and `register_hex_tiles`, and the [dataset metadata tools](#dataset-metadata-tools). Give one server as `url`, or several as `servers`:

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/mcp.js",
  "options": {
    "servers": [
      { "url": "https://duckdb-mcp.nrp-nautilus.io/mcp", "prompt": "geospatial-analyst" },
      { "url": "https://sdm-mcp.nrp-nautilus.io/mcp", "exclude": ["debug_tool"] }
    ]
  } }
```

| Field | Description |
|---|---|
| `url` | The server's Streamable HTTP endpoint. |
| `worker` | In place of `url`, the path of a Web Worker file the app serves that runs the server in the page, such as [geo-query-wasm](https://github.com/SchmidtDSE/geo-query-wasm). `worker_config` is passed to it. See `core/README.md`. |
| `auth_token` | Sent to this server only, as `Authorization: Bearer …`. |
| `headers` | Other request headers for this server. |
| `prompt` | An MCP prompt of this server's to add to the system prompt, such as duckdb-mcp's `geospatial-analyst`. |
| `include`, `exclude` | Tool names: register only these, or all but these. |
| `optional` | `true` to connect in the background, so the app starts without waiting for this server. Its tools join when it answers, and it is tried once. Its `prompt` is not added, since the system prompt is built before it answers. |
| `uploads_url` | First server only: where it stores a visitor's uploaded files ([below](#stored-on-the-query-server)). By default the `uploads` route beside the endpoint, so `…/api/mcp` gives `…/api/uploads`; `false` for none. |

**The first server is the primary.** The deploy-time `config.json` sets its URL and token with `mcp_server_url` and `mcp_auth_token`, so a deployment can inject the duckdb-mcp URL there while other servers stay listed in `layers-input.json`. When two servers list a tool of the same name, the one listed first keeps it. Each server gets three tries at start, a few seconds apart. A server that still cannot be reached is skipped, and each server reconnects on its own. If the primary cannot be reached, the chat says that SQL queries will fail, and the agent keeps a `query` tool for it: the next query reconnects, and the server's own tools come back without a reload.

The plugin also adds `filter_by_query`, which filters a layer to the feature ids an SQL query returns without passing them through the model, and `style_by_query`, which colors a vector layer's features by a value a query computes for each one, such as counties by mean carbon. The layer needs a property in its tiles that the query can return as an id. The legend shows the value's range or categories, and hovering a feature shows its value. The colors are a snapshot: they do not follow the app's controls.

#### A visitor's MCP token

The shared MCP servers (duckdb-mcp and its replicas) require a bearer token. A Kubernetes deployment adds it in its own nginx relay (`/api/mcp`), so the browser never holds it. A static deployment, such as a GitHub Pages app made from glen-template or a local copy, has no relay, so its queries are refused (HTTP 401).

There a visitor can enter the token themselves (#442). When the primary server refuses the app at startup, the chat says the data server needs a token and opens the ⚙ settings panel with a "Data server token" field. The token is kept in the browser's `localStorage` and sent only to the primary server. Saving it reloads the page so the app connects normally; changing it later reconnects without losing the conversation. Clearing the field removes it.

The field is offered only when a visitor's token would be used:

- The deployment set no token for the primary (`mcp_auth_token` in `config.json`, or `auth_token` or an `Authorization` header on the first server's entry). A deployment's own token always wins.
- The primary is on another origin than the page. A same-origin URL such as `/api/mcp` is the deployment's own relay, and a header set by the page there would also replace the browser's saved basic-auth credentials.

The token comes from the server's operator. In user-provided mode the field sits beside the LLM key in the same panel.

### Charts

`plugins/charts.js` adds a `render_chart` tool that turns a query result into a **bar**, **line**, **scatter** or **histogram** chart, a **number** or a **table** ([#277](https://github.com/SchmidtDSE/glen/issues/277)). Without the plugin, the agent answers with the map and SQL result tables.

Charts are cards in a Charts section of the sidebar's **Explore** tab, newest first, under the [settings](#controls) if the app has any ([#391](https://github.com/SchmidtDSE/glen/issues/391), [#562](https://github.com/SchmidtDSE/glen/issues/562)). They never cover the map. A chart the agent draws while another tab is open marks the Explore tab with a dot rather than switching to it ([#572](https://github.com/SchmidtDSE/glen/issues/572)). Each card has a button that shows the chart large and a ▾ that folds it to its title. A chart the agent drew also has a ✕ that removes it; a chart from the app's config has none, since nothing could bring it back.

The agent calls `render_chart` with a chart type, the columns to plot (`x`, `y`, optional `series`), and the data — either an inline `data` array it already computed, or a `sql` query the card runs through the `query` tool of an SQL server added with `plugins/mcp.js` (so large result sets never pass back through the LLM; if both are supplied, `sql` wins). An optional `title` and `x_label` / `y_label` name the chart and its axes.

Bar charts are glen-charts' horizontal bars in plain SVG: one row per category, in the order of the rows (a query's `ORDER BY`), or largest first with `"sort": "desc"`, with long names wrapped. With `series`, the bars of each row are grouped, or stacked with `"stacked": true`. `format` writes the values as `int`, `num1`, `pct` (0–1), `pct100`, `km2`, `ha`, `usd` and so on. Line, scatter and histogram charts are drawn with [Observable Plot](https://observablehq.com/plot/), which (with d3) is fetched from the CDN via SRI-pinned scripts the first time one is drawn — downstream apps don't need to add any `<script>` tag.

| Chart type | Shape | Channels |
|---|---|---|
| `bar` | ranking / category comparison | `x` = category, `y` = value (bars run across) |
| `line` | time series / trend | `x` = ordered field (e.g. year), `y` = value |
| `scatter` | relationship / trade-off (e.g. a Pareto frontier) | `x`, `y` = two numerics |
| `histogram` | distribution of one numeric | `x` = the value (bars are counts; omit `y`) |
| `number` | one value, from the first row | `y` = the value's column, `y_label` its label, `format` |
| `table` | the rows, every column, sortable by a heading | none |

These are the [report's card types](#sections), drawn by the same code: glen turns `render_chart`'s `chart_type`, `x`, `y` and `series` into a card's `type`, `category`, `series` and `group` ([#669](https://github.com/SchmidtDSE/glen/issues/669)). An app's own card type (`ctx.cardType`) can be drawn as a chart too, unless it loads its own data.

A chart can be changed in place: pass the `chart_id` that `render_chart` returned, or choose one, and the chart with that id is redrawn instead of a new panel opening. With the [controls plugin](#controls) or a [report](#report-and-table), a chart's `sql`, `title` and axis labels may use their `{{TOKEN}}`s: the controls', and in an app with a report, the report's, the subject's `{{ID}}`, `{{NAME}}` and `{{CELLS}}` among them ([#667](https://github.com/SchmidtDSE/glen/issues/667)). The chart re-runs whenever its SQL or labels come out different, after a control or a new subject, and its `when` may name the subject's `kind` or `tab`, as a section's does. A configured chart whose SQL needs a subject waits, hidden, until one is chosen.

The agent's SQL takes the same tokens ([#668](https://github.com/SchmidtDSE/glen/issues/668)). In an app with controls or a report, glen fills them into the SQL of `render_chart`, a live `add_hex_tile_layer` and the SQL server's own tools, such as `query` and `register_hex_tiles`, before it runs, and `get_map_state` names the tokens bound now under `tokens`, without their values. So "chart this for the chosen forest" can use `{{CELLS}}` rather than rewriting the report's query. A query that uses a token nothing binds yet fails, naming it.

The plugin's `charts` option lists charts to draw when the app opens. Each is a `render_chart` call, or a [report card](#sections) with `sql` in place of `query` (`"type": "line", "category": "year", "series": [{ "field": "loss" }]`), with an optional `chart_id` and an optional `when` that shows the chart only at some settings of the controls:

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/charts.js",
  "options": { "charts": [
    { "chart_id": "loss-by-year", "chart_type": "bar", "title": "Tree cover loss by year",
      "x": "year", "y": "loss", "y_label": "Loss ({{UNIT_LABEL}})",
      "sql": "SELECT 2000 + loss_year AS year, SUM(frac * h3_cell_area(h8, 'km^2')) * {{SCALE}} AS loss FROM read_parquet('s3://…/loss-year/hex/h0=*/data_0.parquet') WHERE h0 = {{H0}} AND loss_year BETWEEN {{YEAR_MIN}} - 2000 AND {{YEAR_MAX}} - 2000 GROUP BY loss_year ORDER BY year",
      "when": { "compare": "one" } }
  ] } }
```

### Controls

`plugins/controls.js` adds a Settings section to the sidebar's Explore tab, with controls whose values enter SQL as `{{TOKEN}}`s ([#426](https://github.com/SchmidtDSE/glen/issues/426)). The controls are glen-charts' settings controls: pill buttons, a menu, a slider over clickable stops, and a two-handle range. A slider or range sets its value when the handle is released. A chart whose SQL uses a token re-runs when the reader changes that control, as does a [live hex layer](#hex-tile-layers), after the controls have been still for a moment. While it re-runs the chart is dimmed and says it is updating, and a failed run is reported on the chart. A change re-runs only the charts whose SQL it changed, and a chart hidden by its `when` runs only once it is shown.

A control is written in the form of a glen-charts param: an id, a label, a token, its options and how it is drawn. glen's controls were ported from glen-charts and now change on their own, so a param from glen-charts may need changes here:

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/controls.js",
  "options": { "controls": [
    { "id": "years", "label": "Loss years", "token": "YEAR", "control": "range",
      "options": [2001, 2005, 2010, 2015, 2020, 2025], "default": [2010, 2025] },
    { "id": "land", "label": "Land use", "token": "LAND", "options": [
      { "value": "cocoa", "label": "Cocoa", "tokens": { "LAND_PATH": "s3://…/cocoa.parquet", "LAND_COL": "cocoa_frac" } },
      { "value": "soy", "label": "Soy", "tokens": { "LAND_PATH": "s3://…/soy.parquet", "LAND_COL": "soy_frac" } } ] },
    { "id": "unit", "label": "Unit of analysis", "token": "UNIT", "options": ["hex", "admin", "radius"] },
    { "id": "radius", "label": "Radius", "token": "K", "control": "slider", "options": [1, 2, 3, 5],
      "format": "{} rings", "when": { "unit": "radius" } }
  ] } }
```

| Field | Description |
|---|---|
| `id` | **Required.** Letters, digits, `_` and `-`. It is the control's key in the [page's link](#links-to-the-current-view); a control called `map`, `layers` or `harness` is left out of the link. |
| `label` | Text shown on the control. |
| `token` | The token's name, used as `{{TOKEN}}` in SQL. Defaults to the id in capitals. |
| `options` | **Required**, unless `min` and `max` are given. The choices: values, or objects with `value`, `label` and `tokens`. The value is always one of these, so it is safe in SQL. |
| `min`, `max`, `step` | A span of numbers in place of `options`; `step` defaults to 1. See [a number in a span](#a-number-in-a-span). |
| `base` | With `min` and `max`: a number for the report's subject that the control's value is a difference from. See [a number in a span](#a-number-in-a-span). |
| `control` | How it is drawn: `"segmented"` (buttons), `"select"` (a menu), `"slider"` (one of ordered options) or `"range"` (two handles over ordered stops). Without it, five options or fewer are buttons and more are a menu. With `min` and `max`, `"slider"` (the default) or `"number"` (a box to type in). |
| `default` | The starting value; two options for a range. Defaults to the first option, a range's full span, or a span's `min` (with a `base`, no difference from it). |
| `format` | A label for bare option values, with `{}` for the value: `"{} km"`. |
| `when` | `{ "<control id>": value or [values] }`: show the control only at those settings of the controls before it. Elsewhere it is hidden and held at its default. `kind`, a kind id of the [report's subject](#subject) or `region` or a list of them, shows the control only while the subject is of that kind; there it is hidden but keeps its value, and the agent cannot set it ([#627](https://github.com/SchmidtDSE/glen/issues/627)). `tab` and `not` work as for a [section](#report-and-table) ([#648](https://github.com/SchmidtDSE/glen/issues/648)), and so does `section`, the report's section on show in one-at-a-time mode ([#651](https://github.com/SchmidtDSE/glen/issues/651)). |
| `tokens` | On a range, the two token names, low then high. Defaults to `{{TOKEN_MIN}}` and `{{TOKEN_MAX}}`. |
| `all_label` | On a range, what to show when the full span is chosen, such as "All years". |

**In the link.** A control away from its default is in the page's address under its id, `?years=2010,2020&land=soy`, and a link with those keys opens with the controls set, before any chart is drawn. A value that is not one of the control's options, or not a number in its span, is ignored, so a hand-edited link cannot reach the SQL. A control the agent made is written too, but a link opened in a new session has no such control, so its key is ignored.

#### A number in a span

A control with `min` and `max` in place of `options` takes any number between them, on steps of `step` from `min` ([#626](https://github.com/SchmidtDSE/glen/issues/626)). It is a slider, or with `"control": "number"` a box to type in. A typed number is moved to the nearest step, one past an end to that end, and an emptied box goes back to the default.

```json
{ "id": "adjust", "label": "Leaf threshold", "token": "ADJUST", "control": "number",
  "min": -10, "max": 10, "step": 0.01, "format": "{} °C",
  "base": { "query": "exposure/team", "field": "team_c" } }
```

In an app with a [report](#report-and-table), `base` names one of a section's queries, as `"section/query"`, and a field of its first row (for a `peers` query, the subject's row). The control then starts at that number for each subject. The reader sees and types absolute numbers, here degrees, while `min`, `max`, `default`, the link and the token are all the **difference** from the base: with a measured value of 45.01 °C, typing 46 sets `{{ADJUST}}` to 0.99, for SQL such as `team_c + {{ADJUST}}`. A new subject keeps the difference and takes its own base. The box waits, empty, until the base is known, and stays so for a subject that has none. Give the base a small query of its own that does not use the control's token, since a query that does would run again for each change.

**An option's `tokens`** are bound while it is chosen, so one choice can set a dataset's path, its value column and a unit label together. They are config text, not reader input, so they are safe in SQL.

**Filter sliders.** A control with `"bind": "filter"` is the layer slider described under [reactive-parameter controls](#reactive-parameter-controls-sliders): it filters one vector layer by a feature property, with no query. Give `layer_id`, `field`, `min` and `max`, and optionally `step`, `mode`, `label` and `animate`.

**The agent's tools.** With this plugin the agent has `create_control`, which takes the same objects (and `bind: "filter"` for a filter slider, in place of `create_slider`), and `remove_widget`, which removes a control, a chart or a layer's filter slider. Calling `create_control` with the id of a control that exists changes it, and `value` alone sets what it shows. `get_map_state` lists the controls with their tokens and the values the reader chose, and the open charts with the tokens each re-runs on. The system prompt names the configured controls and their tokens, but not their values, so it stays the same while the reader moves them.


**Several picks.** With `"multiple": true` the reader may choose several options, as in ca-30x30's menus of managing agencies ([#572](https://github.com/SchmidtDSE/glen/issues/572)). The value is a list in option order, and the token a SQL list (`'blm', 'usfs'`, or bare numbers when every option is a number), for `x IN ({{AGENCY}})`. `any` names an option that stands for all of them: choosing it clears the others, and clearing the last other falls back to it. An option's `group` puts it under a heading that picks the whole group. Up to eight options are pills and more are a menu with a checklist, with a filter box past twelve; `"control": "pills"` or `"menu"` chooses. The link and the agent give the picks separated by commas, so no option value may contain one. A `when` naming such a control matches only when every pick is one it names.

```json
{ "id": "agency", "label": "Federal manager", "token": "AGENCY", "multiple": true, "any": "all",
  "default": "all", "when": { "manager": "federal" },
  "options": [ { "value": "all", "label": "All federal" },
               { "value": "blm", "label": "BLM", "agencies": ["Bureau of Land Management"] } ] }
```

**Layers that follow the controls.** A vector asset's `param_filters` keeps the features whose property is among the chosen options' values, so a map of conserved land can show only the manager the reader chose. Each entry names a control, a feature `property` and, optionally, `values`, a field of each option holding the property's values (a value or a list); without it, the option's own value is used. An entry does nothing while its control does not apply or is at its `any` option, or when a chosen option has no such field (an "All" option). The layer's `default_filter` still applies.

```json
{ "id": "conserved-areas-pmtiles", "param_filters": [
    { "param": "manager", "property": "MNG_AG_LEV", "values": "levels" },
    { "param": "agency", "property": "MNG_AGENCY", "values": "agencies" } ] }
```

A layer's `default_filter` may use the controls' tokens too, for a filter the entries cannot write, such as a threshold ([#604](https://github.com/SchmidtDSE/glen/issues/604)). A string that is a whole token takes the token's value, a number when it reads as one, as in a subject's [boundary filter](#report-and-table). The filled-in filter joins the entries' filter, so it changes with the controls and combines with a filter the agent or the reader sets; `reset_filter` returns to it. In an app with a report, the report's tokens fill it in as well, such as the chosen subject's `{{ID}}` ([#667](https://github.com/SchmidtDSE/glen/issues/667)). Until its tokens are all bound, or on a page with neither controls nor a report, the layer shows every feature:

```json
{ "id": "coastal-band-pmtiles", "default_filter": ["<=", ["get", "dist_max_km"], "{{WIDTH}}"] }
```

### Draw tool

`plugins/draw.js` lets users draw a region of interest on the map and query it through the chat agent. A pentagon button appears in the top-left map controls (below the zoom buttons). Click it to enter polygon draw mode, click on the map to place vertices, and double-click to finish. Only one polygon can exist at a time; drawing a new one replaces the previous.

The agent receives a `get_drawn_region` tool that returns the polygon as WKT along with a suggested H3 resolution scaled to the region size, which keeps it from hexing a large area at high resolution. The answer is meant for SQL, so this plugin goes with an SQL server from `plugins/mcp.js`.

### GeoJSON upload

`plugins/uploads.js` lets a user drop a small polygon boundary (a study area, a parcel, a district) or a set of points (their own occurrence records, survey sites) onto the map and ask questions about it.

An **Upload a file** button appears in the layer panel's action row, and a file can also be dragged onto the map. The file is validated in the browser, put where the app's SQL can read it, and drawn on the map. The file never passes through the model. The agent gets only where the file is, through the `get_uploaded_dataset` tool, and reads it with DuckDB `ST_Read(...)` in an ordinary `query`.

Where the file goes depends on where the app's SQL runs (SchmidtDSE/glen#463):

- **SQL in the browser** (a [geo-query-wasm worker](#mcp-servers) in `plugins/mcp.js`): the file goes to the worker, and SQL reads it at `/upload/<name>.geojson`. Nothing is stored anywhere and the file never leaves the visitor's browser, so no bucket is needed. The worker also reports the file's columns, which the agent receives with it. The app's worker file and this plugin's `geo_query_wasm` must name the same geo-query-wasm release, v0.8.0 or later.
- **SQL on a server that stores uploads**: the file is stored on the query server, private to the app's token, and the agent gets its path ([below](#stored-on-the-query-server)).
- **A public bucket, only if you ask for it**: with `"storage": "s3"` the file is `PUT` to a bucket and the agent gets its URL, as in the v3 full app. With `bucket_url` and no `storage`, the bucket is used only when the query server cannot store the file. See the warning at the end of this section.

Without either setting, a file that the query server cannot store is refused with the reason. It stays on the visitor's map, but the chat cannot read it. Before v5.19.0 it went to the public bucket instead.

Its options:

| Field | Default | Description |
|---|---|---|
| `storage` | `browser` with a worker server, else `server` | Where files go: `browser` (the SQL worker), `server` (the query server's store and nothing else) or `s3` (the bucket below, where files are public). |
| `geo_query_wasm` | `v0.8.0` | The geo-query-wasm release whose file helpers to load, for `browser`. Match the app's worker file. |
| `bucket_url` | `https://s3-west.nrp-nautilus.io/public-output` | Bucket the file is written to, for `s3`. Set without `storage`, it is where a file goes that the query server cannot store. |
| `prefix` | `uploads` | Key prefix inside the bucket, for `s3`. Files are named by content hash. |
| `max_bytes` | `20971520` (20 MB) | Largest file accepted. The worker refuses files over its own `maxUploadBytes` (50 MB by default). |
| `max_features` | none | Most polygon features accepted. Polygons are simplified as they are read, so no cap is needed for speed. |
| `max_point_features` | `50000` | Most points accepted, after each MultiPoint is split into its points. `max_bytes` still applies. |
| `ingest_url` | none | Where to send people whose data is too big or isn't polygons or points, e.g. a data-ingest request form. |

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/uploads.js",
  "options": { "max_features": 200, "ingest_url": "https://example.org/data-request" } }
```

A file holds either polygons (Polygon, MultiPolygon) or points (Point, MultiPoint), not both, and keeps every property as an attribute column; the agent gets the columns with their types. Polygons are simplified as they are read, at a quarter of an H3 resolution-10 cell's edge (about 19 m; 133 m for a part of 1,000 km² or more), with rings that would cross themselves repaired, and the simplified file is what SQL reads. The report's drawn or uploaded area reads files the same way ([#585](https://github.com/SchmidtDSE/glen/issues/585)). Coordinates must be longitude and latitude (WGS84, EPSG:4326), as GeoJSON requires. A file in Web Mercator (EPSG:3857, which ArcGIS often exports) is converted in the browser; a file naming any other projection, or whose coordinates are out of longitude/latitude range, is refused with a message asking for a WGS84 export. Lines and larger data are out of scope by design; the error message points to `ingest_url`.

A **CSV file of points** works too, such as an occurrence download from GBIF or OBIS ([#585](https://github.com/SchmidtDSE/glen/issues/585)). Its columns may be separated by commas, tabs (GBIF's "simple CSV" download is tab-separated) or semicolons, and its longitude and latitude columns are found by name: `decimalLongitude` and `decimalLatitude`, `longitude` and `latitude`, `lon` (or `lng`, `long`) and `lat`, or `x` and `y`, in any case. Every other column is kept as an attribute: as numbers when every value in it is a number, else as text, so a code such as `06037` keeps its leading zero. A row with no coordinates is left out, and the upload's note says how many; coordinates that are not decimal degrees are refused with the line they are on. The points then go the way a GeoJSON file of points goes, with the same cap, and SQL reads them as GeoJSON.

#### Boundaries

For an uploaded boundary, `get_uploaded_dataset` tells the agent to convert it once to H3 cells with `h3_polygon_wkt_to_cells` and join those cells to a hex dataset, on `h0` as well so DuckDB reads only the partitions the boundary covers. An exact geometry test (`ST_Within`) is offered only for data without H3 columns, because the hex join is much faster:

```sql
WITH parts AS (SELECT UNNEST(ST_Dump(ST_SimplifyPreserveTopology(ST_Union_Agg(geom), 0.0002))).geom AS g FROM ST_Read('<url>')),
cells AS (SELECT DISTINCT UNNEST(h3_polygon_wkt_to_cells(ST_AsText(g), 8)) AS cell FROM parts)
SELECT d.*
FROM cells JOIN read_parquet('s3://…/hex/h0=*/data_0.parquet', hive_partitioning = true) d
  ON d.h8 = cells.cell AND d.h0 = h3_cell_to_parent(cells.cell, 0)
```

The agent picks a coarser resolution for a large area to keep the number of cells reasonable.

The boundary is split into single polygons with `ST_Dump`, because `h3_polygon_wkt_to_cells` returns no cells for a MULTIPOLYGON, which any boundary with more than one part becomes. It is also simplified by 0.0002 degrees (about 20 m) with a simplifier that keeps the polygons valid. That changes no cell at resolution 10 or coarser, and H3's fill time grows with cells × vertices: the 303,481-vertex Central California task-force boundary fills at resolution 7 in 2.7 s rather than 16.9 s.

#### Points

Points are drawn as circles and uploaded as GeoJSON, like polygons. A MultiPoint is split into one point per coordinate first, keeping its properties. A point outside the longitude and latitude range is refused, since that usually means swapped or projected coordinates.

For each point upload, `get_uploaded_dataset` gives the agent a ready SQL source that adds H3 cell columns `h10` … `h0` (#435). It computes each point's resolution-10 cell and derives every coarser cell from it with `h3_cell_to_parent`, the way cng-datasets builds the catalog's hex data, so the points join to any H3-indexed dataset on a shared column such as `h10`. Joining on `h0` as well lets DuckDB read only the partitions the points fall in:

```sql
WITH pts AS (SELECT * FROM <sql_source>)
SELECT d.*, pts.species
FROM pts JOIN read_parquet('s3://…/hex/h0=*/data_0.parquet', hive_partitioning = true) d
  ON d.h10 = pts.h10 AND d.h0 = pts.h0
```

The hint tells the agent to join at the finest resolution both sides have and to prefer this join to an exact geometry test. On 1,001 points against PAD-US fee lands (hex at resolution 10), the `h10` join found 438 points in 3.5 s, and `ST_Within` against the polygon GeoParquet found 439 in 7.8 s. An `h8` join found 517, because a point matches whenever anything in its larger cell does.

The cells are computed when the agent queries rather than stored in the file. Parsing the GeoJSON dominates the cost of a query, and storing the cells made the file up to 2.8 times larger and slower to read; #435 has the benchmark.

#### Stored on the query server

A query server with a private tile bucket and upload keys (geo-query v0.15 on prod, dev and schmidtdse) stores a visitor's file once and lets later queries read it by path ([SchmidtDSE/geo-query#586](https://github.com/SchmidtDSE/geo-query/issues/586)). glen sends the file to the `uploads` route beside the first server's MCP endpoint, with that server's headers and token. The server converts it to parquet under the token's own prefix, `s3://<tile bucket>/uploads/<token name>/<hash>.parquet`. Polygons become one row per resolution-10 cell per feature part, with `h0`, `h8`, `h10`, `feature`, `part` and the file's columns but no geometry. Points keep their geometry and gain `h0`, `h8` and `h10`. Files are kept for 30 days, up to 100 MiB each.

Two things use it:

- **The chat's uploads.** `get_uploaded_dataset` gives the agent the path and a SQL source with every resolution from `h10` to `h0`, and the file stays off the public bucket. A try that gets no answer within about a minute (more for a large file) is sent once more; until the file is stored, or if it cannot be, the agent is told that it is on the map but cannot be queried.
- **The report's uploaded area.** The sections read the area's cells from the stored file, and the filters and breakdowns by the file's columns run there too. Without the store, each query carries the area's cells: 3.8 MB of SQL for 23,188 Sierra fire and treatment polygons.

A drawn area is not stored, as its polygon is short SQL. A server without the route answers 404 or 405, and glen then fills the area in each query and refuses the chat's file, unless the app's options name a bucket. An app behind its own proxy needs a route for `/api/uploads` beside `/api/mcp`, adding the same token, with `client_max_body_size` raised to the server's cap. Apps that share a token share its prefix, though a file there can only be found by its hash, so an app whose uploads must stay private needs its own token ([Private uploads](./private-deployment#uploads)). `"storage": "server"` makes sure that no bucket is ever used, on earlier releases too.

::: warning With `s3`, the bucket must accept anonymous browser uploads
The browser writes the file directly, so the bucket needs anonymous `PUT` **and** a CORS rule allowing `PUT` from your app's origin. Read-only CORS is the common default, and uploads fail at the preflight with a 403. On Ceph RGW the first rule whose `AllowedOrigin` matches wins, so put a specific-origin `PUT` rule before any broad `*` rule. Uploaded files are public.
:::

### Hex tile layers

`plugins/hex.js` adds `add_hex_tile_layer` and `remove_hex_tile_layer`, which draw the H3 tile pyramid an SQL server builds with `register_hex_tiles`. duckdb-mcp serves those tiles over https. geo-query-wasm, run in a worker by `plugins/mcp.js`, keeps them in the browser; the plugin then registers geo-query-wasm's MapLibre protocol for them. Its `geo_query_wasm` option names the geo-query-wasm release whose protocol module to load (default `v0.8.0`); match the worker's.

**Colour range.** A `COUNT` or `SUM` tileset is coloured over each H3 level's own minimum and maximum, since its values grow about seven times from one level to the next. An `AVG`, `MIN` or `MAX` tileset keeps one scale at every level, so it is coloured over its finest level's range at every zoom, and a colour means the same value whichever level is on screen ([#521](https://github.com/SchmidtDSE/glen/issues/521)). A `range` of `[min, max]` puts that one range on every level instead, as when a hex layer should match another layer's legend ([#520](https://github.com/SchmidtDSE/glen/issues/520)). `match_layer` names a raster layer and takes both its colour map and its range ([#540](https://github.com/SchmidtDSE/glen/issues/540)); a raster coloured by class, a true-colour one and one whose colour map jumps between colours are refused. The `viridis` and `ylorrd` palettes are TiTiler's, so they look the same on hexes and rasters. Calling `add_hex_tile_layer` again for a tileset already on the map recolours it in place with the call's `range`, `scale`, `palette` or `value_column`; changing its opacity or 3D still means removing it first.

**Live hex layers.** With the [controls plugin](#controls) or a report, a hex layer can follow the settings as a chart does ([#426](https://github.com/SchmidtDSE/glen/issues/426)). Its SQL uses the controls' `{{TOKEN}}`s; glen runs `register_hex_tiles` itself at the current settings and, when the reader changes a control the SQL uses, builds the tiles again and points the same layer at them. The layer keeps its id (`hex-<layer_id>`), its row in the layer panel and whether it is shown, and its colour scale and legend follow the new values. While the tiles build, its row says it is updating, and a failed build is reported there. A layer the reader removes stops updating.

The plugin's `layers` option lists live hex layers to draw when the app opens. Each is an `add_hex_tile_layer` call with `layer_id`, `sql` (the `register_hex_tiles` SELECT, its first column an H3 index) and `agg` (`register_hex_tiles`' aggregation: `COUNT`, the default, `SUM`, `AVG`, `MIN`, `MAX` or `COUNT_DISTINCT`), and the tool's styling arguments (`value_column`, `display_name`, `palette`, `scale`, `range`, `match_layer`, `opacity`, `extrude`). An optional `when` hides the layer, its row and its legend at other settings, as it hides a chart. A hidden layer's tiles are not built until it is shown again, and a layer the reader turned off stays off.

**Live hex layers over the report.** In an app with a [report](#report-and-table), a live hex layer's SQL takes the report's tokens as a section's queries do ([#626](https://github.com/SchmidtDSE/glen/issues/626)): the subject's `{{ID}}`, `{{NAME}}`, `{{KIND}}`, `{{CELLS}}` and `{{RES}}`, the app's own `tokens` and the controls'. The layer is built again whenever its SQL comes out different, after a new subject or a control, and its `when` is a section's `when`, so it may name the subject's `kind` or `tab`. A layer whose SQL needs a subject waits, its row hidden, until one is chosen. This colours the chosen subject's cells on the map, such as a species' range or a plan's project areas:

```json
{ "url": "core/plugins/hex.js", "options": { "layers": [
  { "layer_id": "species-range", "display_name": "Chosen species' range",
    "sql": "WITH {{RANGE_CELLS}} SELECT cell AS h3, 1 AS n FROM rng",
    "agg": "COUNT", "fit_bounds": false, "when": { "kind": "species" } }
] } }
```

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/hex.js",
  "options": { "layers": [
    { "layer_id": "loss", "display_name": "Tree cover loss", "agg": "SUM",
      "value_column": "loss", "palette": "ylorrd", "when": { "compare": "one" },
      "sql": "SELECT h3_cell_to_parent(h8::UBIGINT, 6) AS h6, SUM(frac * h3_cell_area(h8::UBIGINT, 'km^2')) * {{SCALE}} AS loss FROM read_parquet('s3://…/loss-year/hex/h0=*/data_0.parquet', hive_partitioning = true) WHERE h0 = {{H0}} AND loss_year BETWEEN {{YEAR_MIN}} - 2000 AND {{YEAR_MAX}} - 2000 GROUP BY 1" }
  ] } }
```

With the controls plugin, the agent makes a live layer by passing `sql`, `agg` and `layer_id` to `add_hex_tile_layer` in place of `tile_url`. Apps without the controls plugin keep the tool as it was. `get_map_state` lists the live layers and the tokens each uses.

### Geolocation

`plugins/geolocate.js` answers "where am *I*?" from the device's location. Its two parts are opted into separately:

| Option | Default | Description |
|---|---|---|
| `button` | `false` | "Locate me" button ([MapLibre `GeolocateControl`](https://maplibre.org/maplibre-gl-js/docs/API/classes/GeolocateControl/)) in the top-left map controls; recenters the map on the user. Ships with MapLibre, so there is nothing to pin. |
| `agent_tool` | `false` | Registers the `get_user_location` tool, which reads the device's coordinate so the agent can answer "what county am I in?" or "carbon near me". |

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/geolocate.js",
  "options": { "button": true, "agent_tool": true } }
```

Listed without options, the plugin reads the app's `geolocate` setting, so a deploy-time `config.json` can set it; `"geolocate": true` there is the button alone, and with no setting at all the plugin adds the button. With the button alone, the agent is told of it and points the user to it.

The [`geocode` tool](#geocoding-optional) is on by default, but `get_user_location` reaches the user's actual location, so it is off unless an app opts in. Both need a secure context (HTTPS) and the browser's permission. The tool returns `{ latitude, longitude, accuracy_m }` only and does not move the map.

### Query result downloads

`plugins/downloads.js` lets a visitor ask the chat for data as a file. The agent then calls `offer_download` with the SQL for it, and CSV and GeoJSON buttons appear once, under its answer, with a title saying what the file holds. Nothing is offered for the queries the agent runs along the way ([#741](https://github.com/SchmidtDSE/glen/issues/741)). A button runs the SQL through the app's `query` tool and the file is written in the browser, with every row, not only the 50 the model saw; the rows never go through the model. It works with a server (geo-query) and with SQL in the browser (geo-query-wasm), and needs an MCP plugin that registers `query`.

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/downloads.js",
  "options": { "max_rows": 100000 } }
```

| Option | Default | Description |
|---|---|---|
| `max_rows` | `100000` | The most rows a file built in the browser holds. Without the server's export tool, a larger result keeps its first rows, and the note beside the buttons says so. |

**Large results.** A result of more than `max_rows` rows or about 5 MB is saved by the query server where it has an export tool (geo-query's `export_results`, [SchmidtDSE/geo-query#388](https://github.com/SchmidtDSE/geo-query/issues/388)), and the note beside the buttons gives its link. The file holds every row. Anyone with the link can open it, and it expires after the server's limit (30 days). Where there is no such tool, or it refuses, as it does for apps with private data, the file is built in the browser at any size.

**Data that may not be downloaded.** A STAC collection with `"glen:download": false` at its top level, beside `license`, says that its provider does not allow downloads of its records. The agent is then refused a download that lists its rows, and tells the user why; a summary of it, such as counts or areas by country, may be downloaded. The agent's export tool (`export_results`) is held to the same terms, in public and private apps alike. The rows may still be shown in the chat. glen reads the flag from the collections the app loads, and nowhere else. A query counts as rows when it has no `GROUP BY` and no aggregate function.

**Private apps.** Set `"downloads": "private"` at the top level of `layers-input.json` in an app behind a sign-in whose readers may save any of its data. Any result may then be downloaded, flagged datasets included, as the query server allows for a private app's own exports. Never set it in an app that anyone can open.

**Turning downloads off.** `"downloads": false` at the top level of `layers-input.json` leaves out both `offer_download` and the export tool, and tells the agent that the app offers no files. It respects a data provider's terms; it is not access control, as the agent can still show rows in the chat. The [chat export](#chat-export) has its own setting.

The CSV has every column, with geometry as WKT and lists or structs as JSON. GeoJSON takes the result's first GEOMETRY column as each feature's geometry and the other columns as its properties; a result with no GEOMETRY column has no GeoJSON button. 64-bit integers such as H3 cell ids are written in full.

### Species distribution models

`plugins/sdm.js` adds an SDM tab before Chat ([#585](https://github.com/SchmidtDSE/glen/issues/585)). A reader chooses a species from GBIF (or, with `obis`, a marine species from OBIS), or uses an uploaded GeoJSON file of points, sets the study area, methods, predictors and an optional future climate, and fits a model on the [hexsdm](https://schmidtdse.github.io/hexsdm/) server. The suitability and range are drawn on the map, with the cross-validation, where the range lies, and code in Python and R that sends the same request. A GBIF or OBIS request is kept in the page's link (`?sdm=`), so the link reopens the model; the server returns its stored run for the same request.

The tab calls the server's tools through the [MCP plugin](#mcp-servers), so list the SDM server among its `servers` (the agent can then fit models too, and tells the user of the tab), and the record preview and comparisons run as SQL on the app's SQL server:

```json
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/mcp.js",
  "options": { "servers": [
    { "url": "https://duckdb-mcp.nrp-nautilus.io/mcp", "prompt": "geospatial-analyst" },
    { "url": "https://global-30x30.nrp-nautilus.io/api/sdm", "optional": true } ] } },
{ "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/sdm.js",
  "options": {
    "gbif": { "index": "s3://public-gbif/2026-09/species-h0-index.parquet", "hex": "s3://public-gbif/2026-09/hex/h0=*/data_0.parquet" },
    "iucn": { "hex": "…", "index": "…", "taxonomy": "…" },
    "protected_areas": [{ "label": "WDPA", "hex": "s3://public-wdpa/wdpa/hex/h0=*/data_0.parquet" }] } }
```

| Option | Description |
|---|---|
| `label` | The tab's name; `SDM` by default. |
| `gbif` | `index` (species by `h0`) and `hex` (records by H3 cell): the species search and the record preview. Without it, only uploaded points. `note` replaces the line under the search box. |
| `obis` | `hex`: offers marine species, named from WoRMS. |
| `land` | A hex dataset of land cells (`h0`, `h8`), to warn before fitting a land model to a mostly offshore species. |
| `iucn` | `hex`, `index` and `taxonomy`: draws the species' IUCN range, and after a fit gives the model's agreement with it. |
| `protected_areas` | Hex datasets (`h0`, `h8`) of protected areas, each `{ "label", "hex" }`: the share of the modelled range inside any of them. `protected_label` names the figure. |
| `methods_url` | The methods page the tab links to. |
| `server_url` | The address the Python and R code sends to, if not the one the tools came from. |

A dataset left out leaves its comparison out. Uploaded points come from the [upload plugin](#geojson-upload): a column such as `presence` with `0` marks a true absence, and "Only points where" keeps one value of a column, such as one species of several. An upload is too large to keep in a link.

### Writing a plugin

A plugin is an ES module whose default export is `{ name, setup(ctx, options) }`. `setup` runs after the map and the map tools exist and before the agent is built. `ctx` holds the merged config, the `MapManager`, the catalog, the tool registry, `addPrompt(text)` and `onReady(fn)`, `query(sql)` and `callTool(name, args)` for the app's servers, and `addTab(name, label)` for a sidebar tab of the plugin's own; `core/README.md` lists them. Before writing one, see `docs/design/v5-extensions.md` for what belongs in a plugin and what in config. Prompt text should stay the same for a deployment, so that providers can cache the prompt prefix (see `docs/design/prompt-prefix-stability.md`).

## System prompt

The agent's prompt is glen core's short base prompt (`core/system-prompt.md`), then the app's own prompt, then an index of the loaded collections and layers by id and name, then any plugin's sections, such as the MCP server's `geospatial-analyst` prompt. Columns, styles and data files are not in the prompt: `describe_layer` and `get_schema` return them when the agent needs them. The app's prompt is a `system-prompt.md` served beside `index.html`, or the file `system_prompt_url` names, relative to the page, or the text in `system_prompt`. An app without one is fine.

Keep an app's prompt short: what the data is, who the app is for, and anything particular to answering about it. The tools describe themselves, so the prompt need not.

## LLM configuration

The `llm` section controls how the chat agent connects to a language model. Two modes:

**Server-provided** (default — omit `llm`): the deployment's `config.json` names the model service with `llm_endpoint`, e.g. `"/api/llm"`, the path a deployed app's nginx forwards to the [open-llm-proxy](https://github.com/boettiger-lab/open-llm-proxy) with the app's key added. See [Deployment](./deployment). The app names no models (SchmidtDSE/glen#542): the proxy's `GET /models` gives the models the key's tier may use, the default, and each model's settings (label, reasoning toggle, sampling and the like). The picker shows that list in its order and starts on the tier's default. An optional `llm_api_key` in `config.json` is sent as `Authorization: Bearer …` on `/models` and on chat requests; without one, the browser sends no `Authorization` header. The proxy's own key stays in nginx: `llm_api_key` is a placeholder or a per-app token the deployment's nginx checks.

If the model service does not answer, the chat has no model and says so, unless the app also offers user-provided keys, in which case it falls back to those. A `config.json` that still lists `llm_models` keeps working: only the first entry's `endpoint` and `api_key` are read, and the names are ignored.

**User-provided** (`"user_provided": true`): no `config.json` needed. A ⚙ button appears in the chat footer; visitors enter their own API key, stored in `localStorage` (never sent to the server). Ideal for static-site deployments.

| Field | Description |
|---|---|
| `user_provided` | `true` to enable browser-side API key entry. |
| `default_endpoint` | Pre-filled endpoint URL shown in the settings panel. [OpenRouter](https://openrouter.ai) gives access to many models via one key. |

The app names no models in this mode either (SchmidtDSE/glen#547). The settings panel has a model field (SchmidtDSE/glen#443): the visitor's own key pays, so they can name any model their endpoint serves, and it is saved in `localStorage` next to the key. The field suggests the ids the endpoint's `/models` lists that can call tools (OpenRouter's catalog is public). Left empty, the chat uses the endpoint's default from glen-harness (`~deepseek/deepseek-flash-latest` on OpenRouter, which follows the newest DeepSeek Flash); for an endpoint glen-harness has no default for, the settings panel opens and asks for a model. An `llm.models` list in an older config is ignored.

### Sampling parameters (optional)

The agent sends **`temperature: 0` by default**, so identical questions give as reproducible an answer as the model allows. This is a deliberate client-side default: geo-agent talks to many OpenAI-compatible endpoints (the NRP llm-proxy, OpenRouter, a user's own key) whose own defaults vary (0.7 and up), so reproducibility shouldn't depend on which endpoint is behind it.

To change sampling, set any of `temperature`, `top_p`, `seed`, or `max_tokens`. Each is read **per-model first**, then falls back to a **top-level global default**, then to the built-in default (`temperature: 0`; the rest unset). Per-model overrides the global. Per-model values come from the open-llm-proxy's model list, each entry's `settings`, which the proxy's own config sets per tier; an app sets only the top-level defaults, in `layers-input.json`. With user-provided keys only the top-level defaults apply. An entry in the proxy's `/models` looks like this:

```json
{
  "object": "list", "tier": "public", "default_model": "minimax-m2",
  "data": [
    { "id": "minimax-m2" },
    { "id": "deepseek-v3", "settings": { "temperature": 0.7, "seed": 42 } }
  ]
}
```

| Field | Where | Default | Description |
|---|---|---|---|
| `temperature` | per-model and/or top-level | `0` | Sampling temperature. `0` is the most deterministic; raise it for more varied/creative output. Set to `null` on a model to omit it entirely and inherit the endpoint's own default. |
| `top_p` | per-model and/or top-level | unset | Nucleus-sampling cutoff. |
| `seed` | per-model and/or top-level | unset | Fixed RNG seed, where the provider honors it. |
| `max_tokens` | per-model and/or top-level | unset | Cap on the length of each model response. Unset, a response may run to the model's own ceiling (65,536 or 131,072 tokens on some models). A positive integer; a numeric string from a generated `config.json` is accepted, and anything else is ignored with a console warning. Set to `null` on a model to opt it out of a global cap. See [Capping response length](#capping-response-length). |
| `llm_timeout_seconds` | per-model and/or top-level | `600` | Per-attempt client-side timeout for an LLM request. Resolved per-model first, then top-level. The default matches the upstream llm-proxy's own timeout; a shorter value aborts responses the proxy would still deliver, which makes slow-decode models (e.g. `glm-5.2`, or anything on the gb10) unusable. Raise it per-model for slow reasoning models when the whole request chain is configured to run longer. Every retry gets the same budget: a timed-out request is retried once, and a 5xx or network error up to twice, after waiting 15 and then 60 seconds. |

#### Capping response length

`max_tokens` does two things:

- **Bounds a runaway.** Models occasionally degenerate and generate until they hit their ceiling: proxy logs show 22 responses running 33k–131k tokens over 5–40 minutes, one emitting 18,579 identical tool calls. A cap ends that early.
- **Avoids an OpenRouter 402 on a small balance.** With no `max_tokens`, OpenRouter reserves credit for the model's whole output ceiling up front. For a Claude-class model that is 65,536 tokens, which fails the first question on a modest balance even though the request would cost cents.

Choose the value from what your answers need. Most responses are a few hundred tokens; a long analysis with tables can run to several thousand. Reasoning models count their thinking against the same budget on some providers, so a low cap on a reasoning model can leave no room for the answer.

Whenever a response stops at the limit, yours or the model's own (`finish_reason: "length"`), the agent says so instead of acting on a half-finished response:

- **A text answer** is shown as far as it got, followed by a note that it was cut off.
- **A tool call** is not run, since its arguments may be half-written, and nor is any other call in that response. A runaway can emit thousands of them. The turn ends with an error that names the limit.
- **A response with no answer**, where reasoning spent the whole budget, ends with an error.

A cut-off tool call or empty response leaves nothing in the conversation history, so the next question starts clean.

> **Reproducibility caveat:** open-weights MoE inference (e.g. minimax-m2) is not bit-reproducible even at `temperature: 0`, so this is necessary-but-not-sufficient — pair it with a pinned methodology for headline numbers.

### Reasoning toggle (optional)

Reasoning ("thinking") models spend a large, sequential **decode** budget generating hidden reasoning before the answer. On easy tasks — a simple filter, a lookup, a single tool call — that's mostly latency for little gain, while on hard analytical/SQL questions it materially improves the answer. Because that tradeoff is **per question, not per app**, geo-agent can surface a 🧠 toggle in the chat footer so the user picks *fast* vs. *thorough* per conversation.

The toggle emits a normalized `enable_thinking` flag that the [open-llm-proxy](https://github.com/boettiger-lab/open-llm-proxy) maps to the correct per-backend chat-template knob (e.g. `enable_thinking` for qwen3/glm, `thinking` for kimi). It is **off by default and opt-in per model** — when neither key below is set, geo-agent sends nothing and the model uses its own default (no behavior change).

> **Only enable it where "off" is safe.** On weaker models, disabling reasoning can degrade tool-calling/SQL reliability. Enable the toggle only for models where measurement (see [open-llm-proxy#58](https://github.com/boettiger-lab/open-llm-proxy/issues/58)) shows reasoning-off doesn't hurt tool use.

```json
{
  "data": [
    { "id": "qwen3", "settings": { "reasoning_toggle": true, "reasoning_default": true } },
    { "id": "minimax-m2" }
  ]
}
```

| Field | Where | Default | Description |
|---|---|---|---|
| `reasoning_toggle` | per-model and/or top-level | `false` | Show the 🧠 reasoning on/off toggle for this model. Only enable it for models whose backend supports the thinking knob **and** where reasoning-off is safe for tool use. Hidden when `false`/absent. |
| `reasoning_default` | per-model and/or top-level | unset | Initial reasoning state (`true` = on). When unset **and the toggle is shown**, it starts *on* and `enable_thinking: true` is sent (so the toggle's displayed state matches what's sent). When set on a model with **no** toggle, it applies a fixed reasoning state without a user control. Unset **with no toggle** → `enable_thinking` is omitted and the model's own default is used. |

Resolution mirrors the sampling params: per-model first, then top-level global. A per-conversation toggle click overrides the configured default until the model is switched (which resets to that model's default).

### Sending reasoning back (optional)

By default the chat shows a model's reasoning and does not send it back. With `"replay_reasoning": true` in a model's `settings`, each later request of the same turn carries the reasoning of the replies before it. Reasoning from earlier questions is never sent. NRP `deepseek-v4-flash` made 30% fewer tool calls with it on 37 benchmark questions; no other model has been tested. It is a per-model setting only. (SchmidtDSE/glen-harness#76, glen-harness v0.17.0)

### Prompt caching (optional)

The agentic tool-use loop is heavily prefill-dominated — every turn re-sends the system prompt, the tool definitions, and the running transcript, while outputs are tiny (roughly 43:1 prompt:completion tokens; see [#273](https://github.com/SchmidtDSE/glen/issues/273)). The biggest identical chunk re-sent on every call is the system prompt plus its injected dataset catalog (~34k tokens).

`prompt_cache` attaches an Anthropic-style `cache_control: {"type": "ephemeral"}` breakpoint to the system prompt so that prefix bills at cache-read rates (~10%) on repeat calls instead of full price.

> **Route Claude through OpenRouter for this to do anything.** The flag only saves money when the request reaches a provider that honors `cache_control`, and that depends entirely on the **model string** you configure in `value`:
>
> | `value` | [open-llm-proxy](https://github.com/boettiger-lab/open-llm-proxy) route | `prompt_cache` effect |
> |---|---|---|
> | `anthropic/claude-haiku-4.5` (OpenRouter naming) | OpenRouter → Anthropic | ✅ **caches** — first call writes the prefix, repeat calls read it (~12× cheaper on that prefix, measured) |
> | `claude-haiku-4-5` (bare) | Anthropic direct, via its OpenAI-compat endpoint | ❌ **no-op** — that endpoint ignores message-embedded `cache_control` (caching is native `/v1/messages`-only) |
>
> So: pin Claude entries to the `anthropic/…` OpenRouter model id **and** set `prompt_cache: true`. On the bare Anthropic-direct route the flag costs nothing but buys nothing.

```json
{
  "data": [
    { "id": "anthropic/claude-haiku-4.5", "settings": { "prompt_cache": true } },
    { "id": "minimax-m2" }
  ]
}
```

| Field | Where | Default | Description |
|---|---|---|---|
| `prompt_cache` | per-model and/or top-level | `false` | Attach a `cache_control` breakpoint to the system prompt. Resolved per-model first, then top-level. |

> **Why per-model, not global.** This is a Claude-specific lever: Anthropic caching is *opt-in* (a request with no `cache_control` gets nothing), while open backends (NRP vLLM, most OpenRouter open-weight providers) already do automatic prefix caching for free and gain nothing from the breakpoint. Enabling it also reshapes the system message from a plain string into the content-parts array form so the breakpoint has a block to ride on — that reshape (not the ignored `cache_control` key) is the only cross-backend compatibility surface, so keeping it per-model avoids changing payload shape for models that don't benefit. The proxy forwards the `messages` array verbatim, so the message-embedded breakpoint reaches whichever upstream the model string routes to (top-level cache params are dropped by the proxy). Off by default → payload is byte-identical to before.

## Voice input (optional)

A microphone button appears beside Send when the app has a transcription model; without one the button stays hidden and the voice modules are never loaded.

The voice pipeline runs in two phases:

1. **Transcription** — the recorded audio is sent to the transcription model with a "transcribe exactly" prompt. The returned text lands in the chat input field so you can review and edit it before sending.
2. **Agent** — pressing send dispatches the (possibly edited) text through the normal agent loop, using whichever model is selected in the model dropdown. Voice input therefore works with *any* agent model, not just audio-capable ones.

**Server-provided mode** — nothing to configure. The open-llm-proxy's `/models` names each tier's transcription model (`transcription_model`, currently `parakeet`, a Whisper model), and glen uses it with the same endpoint and key as the chat (SchmidtDSE/glen#542).

**User-provided mode** — add inside the `llm` block in `layers-input.json`. The user's API key and endpoint are injected at runtime, so you usually only need to specify `value`:

```json
{
  "llm": {
    "user_provided": true,
    "default_endpoint": "https://open-llm-proxy.nrp-nautilus.io/v1",
    "transcription_model": { "value": "gemma-small" }
  }
}
```

The `endpoint` must be an OpenAI-compatible chat-completions URL whose model accepts the `input_audio` content part. A model that serves chat is not enough: most don't take audio. `gemma-small` (`google/gemma-4-12B-it`) on the open-llm-proxy is the current reference implementation (checked 2026-10-16). NRP renames and retires model ids without notice, so check a new id with one request before configuring it:

```bash
curl -s https://open-llm-proxy.nrp-nautilus.io/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model": "gemma-small", "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Transcribe this audio."},
        {"type": "input_audio", "input_audio": {"data": "'"$(base64 -w0 speech.wav)"'", "format": "wav"}}]}]}'
```

A model without audio support answers 400 (e.g. `does not have an audio tower`) or 500. A Whisper model behind the proxy, such as `parakeet`, takes the same request.

## Geocoding (optional)

Geocoding turns a free-text place reference — a street address, city, landmark, or named region — into real coordinates. It powers two things from one shared backend:

1. A **`geocode` agent tool**, so the LLM resolves a *traceable* coordinate instead of inventing lat/lng from memory. The model is instructed to echo the matched location back and to ask for clarification on ambiguous queries (e.g. "Springfield").
2. An optional **on-map search box** (the [maplibre-gl-geocoder](https://maplibre.org/maplibre-gl-geocoder/) control), enabled per-app.

The two surfaces toggle **independently**, sharing one backend:

- The **`geocode` agent tool** is **on by default** (opt-out) — it's invisible and just lets the LLM resolve coordinates traceably. Set `geocoder.enabled: false` to turn it off.
- The **on-map search box** is **off by default** (opt-in) — it's a visible UI change, so apps enable it deliberately with `geocoder.search_box: true`.

So `search_box: true` alone gives you the box *and* the tool; `enabled: false` + `search_box: true` gives the box with no agent tool; the default (no geocoder config) gives the tool with no box. The default provider is Nominatim (OpenStreetMap) — no API key required.

| Field | Type | Default | Description |
|---|---|---|---|
| `geocoder.enabled` | boolean | `true` | Register the `geocode` agent tool. Set `false` to disable it (the search box can still run independently). |
| `geocoder.provider` | string | `"nominatim"` | Backend: `"nominatim"`, `"photon"`, or `"maptiler"`. All are global. |
| `geocoder.maptiler_key` | string | — | Required for the `maptiler` provider. Falls back to the basemap `maptiler_key` if not set here. |
| `geocoder.email` | string | — | Contact email sent to Nominatim per its [usage policy](https://operations.osmfoundation.org/policies/nominatim/). Recommended for production apps. |
| `geocoder.endpoint` | string | — | Base-URL override (e.g. a self-hosted Nominatim instance). |
| `geocoder.search_box` | boolean | `false` | Show the on-map search box. Lazy-loads the geocoder library from CDN only when enabled. |
| `geocoder.search_box_position` | string | `"top-left"` | MapLibre control position for the search box. |
| `geocoder.search_box_placeholder` | string | `"Search address or place…"` | Placeholder text in the search box. |

```json
{
  "geocoder": {
    "provider": "nominatim",
    "email": "ops@example.org",
    "search_box": true
  }
}
```

**Provider notes.** `nominatim` and `photon` are both free OpenStreetMap-based services with no key — Nominatim returns richer confidence signals, Photon is more lenient on request volume. `maptiler` is higher quality but needs an API key. All three are global (not US-only) and work directly from a static browser app.

## Tool call auto-approve

By default, the agent executes remote tool calls (SQL queries via the MCP server) immediately. Local tools — map controls like `show_layer`, `fly_to`, `set_filter` — also run without confirmation.

Set `auto_approve: false` to require a **Run** / **Cancel** confirmation before each remote call:

```json
{ "auto_approve": false }
```

| Field | Type | Default | Description |
|---|---|---|---|
| `auto_approve` | boolean | `true` | When `true`, remote tool calls execute immediately without user confirmation. Set to `false` to require manual approval. |

A ⚡ toggle button in the chat footer lets users switch auto-approve on or off at runtime. The toggle affects only the current session — every page load resets to the `auto_approve` value from config.

## Tool call checkpoints

On a complex question the agent may run many data queries. Rather than cutting it off at a hard limit, the agent pauses at a **checkpoint** after a configurable number of **remote queries** (MCP/SQL): it summarizes what it has done, the key findings, and what remains, then offers a **▶ Continue** button. Local map actions — `show_layer`, `fly_to`, `set_filter`, and the like — are instant and never count toward the limit.

Continuing preserves the agent's in-flight work, so it resumes where it left off instead of re-running earlier queries. Each Continue grants another full interval, so a session is effectively unlimited as long as you keep approving. You can also just type a follow-up to steer the resumed work (e.g. *"continue, but only for Alameda County"*).

```json
{ "max_tool_calls": 25, "max_tool_calls_manual": 100 }
```

| Field | Type | Default | Description |
|---|---|---|---|
| `max_tool_calls` | number | `25` | Remote queries in auto-approve mode before a checkpoint. The checkpoint is the user's periodic gate plus a progress report. Set to `0` to disable. |
| `max_tool_calls_manual` | number | `100` | Remote queries in manual mode (⚡ off) before a checkpoint. Set high because you already approve each remote call individually. Set to `0` to disable. |

Both keys may also be supplied at deploy time via `config.json`, which overrides the static `layers-input.json` value.

::: warning
The checkpoint is the only per-turn cap on tool use. Setting a value to `0` removes it entirely for that mode — a misbehaving model could then loop indefinitely, stopped only by the per-call timeout or a manual **Stop**. Prefer a high value (e.g. several hundred) over `0` unless you have another guard in place.
:::

## Apps with no chat

`"chat": false` makes an app with no agent: a map of its layers, with whatever its plugins add, such as Settings controls and the charts they drive. The page loads no model list, agent or chat code from glen-harness, only its tool registry, so it starts faster and needs no model service or key.

```json
{
  "chat": false,
  "collections": ["…"],
  "plugins": [{ "url": "…/core/plugins/mcp.js", "options": { "worker": "geo-query-worker.js" } }]
}
```

Plugins work as with chat, and their tools still answer SQL a plugin runs itself (`ctx.query`, see `core/README.md`), but no agent calls them, and `llm`, `welcome`, `auto_approve`, `export` and the system prompt are ignored. The sidebar has no Chat tab. The app's links (`links`) are in the header's nav; with `header: { "enabled": false }` they move to the sidebar's footer.

## Chat export

The "💾 Export session" button in the layer panel, beside Globe and Hex grid, saves the current conversation as a self-contained HTML document you can share or print. The button is disabled until the first user message and enables automatically after.

An app with a [report](#report-and-table) puts it first in the export: one section per section of the report, for the subject the reader chose, with its cards as shown and each query's code and output, then the ranking. A peers query's code is that query filtered to the subject, so it gives the rows the cards show. The export can be saved once a subject is chosen, before any question, and an app with no chat gets an "💾 Export report" button for the report alone. The export says which sections are the app's and which are the agent's, and credits no model for the app's.

The export is **off by default**, since a map-only app has little to report, and **on for an app with a report**. Turn it on with `"export": true`, or configure it with an `export` block in `layers-input.json` (or the deploy-time `config.json`, which wins). The report comes from glen-harness, which loads it on first use, and redraws the session's charts when `plugins/charts.js` is loaded.

```json
"export": {
  "enabled": true,
  "public_s3_endpoint": "s3-west.nrp-nautilus.io",
  "default_code_language": "sql",
  "project_url": "https://schmidtdse.github.io/glen/"
}
```

| Key | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `false` | `true` adds the save button. Without it the button is never created, not merely disabled. |
| `public_s3_endpoint` | string | `s3-west.nrp-nautilus.io` | S3 host for the export's DuckDB setup block. Set it when an app's data lives on other anonymously-readable storage. A scheme or trailing slash is stripped. |
| `default_code_language` | `sql` \| `r` \| `python` | `sql` | Which language the saved document opens on. The reader can switch inside the file; an unrecognised value falls back to `sql`. |
| `project_url` | string | `https://schmidtdse.github.io/glen/` | Where the report's "Outputs generated with GLEN" disclosure links. |

`"export": false` is shorthand for `{"enabled": false}`, and a stringified `"false"` from a generated `config.json` counts as off. `public_s3_endpoint` as a top-level key is the older spelling and still works; the block wins when both are set.

::: tip Private deployments should opt out
For an app serving private data the export is worse than useless. The credential scrub (below) strips exactly what the exported queries would need to reach that data, so the recipient gets a document whose code cannot run — while the transcript still narrates what the data holds. Set `"export": false`.
:::

The saved file is a **session report** (#388), laid out like a Quarto or R Markdown document rather than a copy of the chat panel:

- **A disclosure** under the title: *outputs generated with GLEN using* the model(s) *on* the date. The model is recorded per question, so a mid-session switch shows, and each section names its own when more than one was used. A second line notes that GLEN apps run the queries on high-speed servers next to the data, so a re-run on a personal computer can be much slower. Its link goes to `project_url`.
- **One section per question**, headed by the user's words verbatim. In the order they ran come the SQL-carrying calls (`query`, `register_hex_tiles`, `render_chart`, `filter_by_query`, `style_by_query`), each a **folded code chunk** with its output beneath it, and then the model's answer as prose. The *Code: Show / Hide* and *Code as* R · Python · SQL controls apply to every chunk.
- **Charts are figures.** Each `render_chart` the session drew is re-drawn at report width as a static figure under its chunk, captioned with its title, even if the user closed its panel. A chart drawn from rows the model passed inline (rather than SQL) says so, and the rows are in the session log.
- **Lookups are summarised, not shown.** Schema and catalog reads and status polls (`get_schema`, `get_hex_tile_status`, …) become one *Consulted …* line. Map actions become one line each. Failed or retried calls are left out, with a count.
- **Data sources.** Each dataset the session used, with the citation its STAC record gives. "Used" means read by a successful query (matched on its `s3://` path, citing the child collection rather than a parent that lists the same asset) or shown on the exported map. Each entry has the title (linked to the record's `about` page), the producers, the citation — `sci:citation` when the record has one, otherwise its `sci:doi` or `cite-as` link — the license and a link to the STAC record. The catalog's metadata is uneven, and a record with no citation says so rather than inventing one; better metadata in the catalog makes better citations here, with no change to the app. The downloaded scripts and notebooks end with the same list. The app's [data sources page](#data-sources-page) uses the same code for every dataset the app loads.
- **A session log appendix**, collapsed, holding every call with its arguments and result, lookups and failures included. The body is curated; the log shows nothing was hidden.
- The **map as it stood when Save was clicked** (see below), and a colophon naming the GLEN version the app is pinned to.

Two guarantees apply to the export:

- **Re-runnable SQL.** The queries are exported **verbatim**, `s3://` paths and all, under a *Run this first* setup block at the top of the file:

    ```sql
    INSTALL httpfs; LOAD httpfs;
    INSTALL h3 FROM community; LOAD h3;

    CREATE OR REPLACE SECRET public_s3 (
        TYPE s3,
        PROVIDER config,
        KEY_ID '',
        SECRET '',
        ENDPOINT 's3-west.nrp-nautilus.io',
        URL_STYLE 'path',
        USE_SSL true
    );
    ```

    Run it once per DuckDB session and every query in the transcript works as written. The secret carries no credentials: the empty `KEY_ID`/`SECRET` means unsigned requests, which is what public buckets want. It has to be spelled out: left out, DuckDB falls back to any AWS credentials in the reader's environment (`AWS_ACCESS_KEY_ID`, or an R user's `~/.Renviron`), signs with them, and the public bucket answers *403 InvalidAccessKeyId*. The `h3` extension is loaded because the agent's queries call `h3_*` functions, which the server has loaded and a fresh DuckDB does not. Apps on other storage set `export.public_s3_endpoint` (above); private buckets are out of scope, since the credentials that would reach them are scrubbed.

- **Credential scrubbing.** On top of the live-chat redaction described in the agent-loop docs, the export pass replaces credential-shaped tokens with `[REDACTED]` — DuckDB `CREATE SECRET` key/value pairs, AWS access keys (`aws_access_key_id`, `aws_secret_access_key`), `Authorization: Bearer …` tokens, and pre-signed-URL `X-Amz-Signature` / `X-Amz-Credential` / `X-Amz-Security-Token` query parameters. This scrubbing also covers the embedded map state (below).

::: info Why a setup block instead of rewriting the URLs?
Earlier versions rewrote each `s3://bucket/key` to `https://s3-west.nrp-nautilus.io/bucket/key`. That silently broke every globbed path — and the catalog globs routinely, appending `/**` to partitioned assets and carrying hive patterns such as `h0=*/data_0.parquet` straight from STAC. Expanding a glob needs object listing, which the S3 API provides and plain HTTP does not, so DuckDB answered with *"Globs (`*`) for generic HTTP file is are not supported"*. Pointing DuckDB at the public endpoint, instead of editing the query, also keeps the transcript honest: what you read is what ran.
:::

### Printing, and PDF

There is no PDF export, deliberately: a PDF generator means a new dependency and a flattened map for an artifact the browser already produces. What was missing was the print stylesheet, so the export now carries one, and **Print / PDF** in the document's controls hands off to the browser's own print dialog.

Three things the stylesheet handles, each of which quietly ruined a printed export before:

- **Collapsed `<details>` print empty.** Every query and result in the transcript lives in one, so a naive print-to-PDF dropped the entire analysis. The document opens them for the print run and closes them again afterwards — bound to `beforeprint`/`afterprint` rather than to the button, so <kbd>Ctrl</kbd>+<kbd>P</kbd> behaves identically.
- **Page breaks.** Turns, queries, results and the map are `break-inside: avoid`, so a query never splits across a page boundary.
- **Scroll boxes.** Tool output is capped to a screenful on screen; on paper it prints in full.

The **without code** checkbox beside the button prints the prose, the answers and the map without the tool machinery or the setup block — the version for a board packet rather than a colleague reproducing the work. It affects the printed output only; the document on screen is unchanged.

The map prints as it appears, because the embedded map sets `preserveDrawingBuffer` — without it a WebGL canvas can print blank.

### Code in R, Python or SQL

Most people who receive one of these files can drive R or Python and do not write SQL — and both languages hand SQL to DuckDB in three lines, which is the part nobody knows. So the saved document carries every query in all three languages, with a **Code as** toggle in its controls that switches the whole document at once. The choice is remembered for the next export the reader opens.

The SQL inside each wrapper is byte-identical to what ran — the wrapper is presentation, or the export stops being a record of the analysis. In R:

```r
df <- run_query(r"(
SELECT count(*) FROM read_parquet('s3://public-iucn/hex/mammals_sr/h0=*/data_0.parquet')
)")
```

and in Python:

```python
df = con.sql(r"""
SELECT count(*) FROM read_parquet('s3://public-iucn/hex/mammals_sr/h0=*/data_0.parquet')
""").df()
```

Both are raw strings, so a query containing a backslash or a quote survives intact; a query that collides with every raw-string delimiter falls back to an escaped literal. The *Run this first* block gets the same treatment — `library(duckdb)` / `import duckdb` with the same anonymous S3 secret.

In R it also defines `run_query()`, which every query goes through. R would round 64-bit integers, and a rounded H3 cell id is not a valid cell, so `run_query()` keeps ids exact as `integer64` and returns counts and other smaller integers as ordinary numbers. It needs the `bit64` package. (SchmidtDSE/glen-harness#79)

A call to an MCP tool that carries no SQL, such as a model fit, is written as R and Python too when its server marks the tool, with a `curl` command in the SQL view. See [Tool calls in the export](https://github.com/SchmidtDSE/glen-harness#tool-calls-in-the-export). (SchmidtDSE/glen-harness#22)

### The controls

The report's controls sit in a rail to the left of the document, above the contents, on a wide screen, and in a panel above the document on a narrow one, so they read as controls rather than as part of the report. They sit under an **Options** heading, matching **Contents** below them. Each row is a label and its buttons, laid out as a two-column grid so the buttons line up: **Code** (Show / Hide every chunk), **Code as** (SQL · R · Python), **Download** (below) and **Print** (Print / PDF, with a *without code* checkbox). None of it prints.

### Download as a script or notebook

The R · Python · SQL switch is fine for reading, but to *run* the analysis a reader has to copy every chunk out by hand. So the report's controls also offer the whole session as one file:

| Button | File | What's in it |
|---|---|---|
| `.R` | R script | Setup, then one `# ---- 1. question ----` section per question (RStudio's outline picks these up), each query assigned to its own `df1`, `df2`, … and printed (first 20 rows). |
| `.py` | Python script | The same, with `# %%` cell markers that VS Code and Spyder run cell by cell. |
| `.qmd` | Quarto, R chunks | The report, but runnable: the disclosure as a callout, a setup chunk, then each question as a heading with its query chunks and the model's answer as prose. |
| `.ipynb` | Jupyter, Python | The same layout as the `.qmd`, as nbformat 4.5 with no outputs. |

All four carry the disclosure and the speed note at the top. They hold what the report body holds: the queries that succeeded, in order and byte-identical to what ran. Failed attempts and lookups stay in the report's session log. Each result keeps its own variable rather than all of them overwriting `df`, so a reader can compare them. A query that drew hex tiles, filtered the map or fed a chart is marked as such, since locally it returns the rows rather than drawing them.

The files are built when the report is saved and ride inside it as a JSON block, so the report stays one self-contained file and the buttons work offline. They take the report's filename (`glen-session-2026-10-01-1924.R`, …). A session that ran no queries shows no download buttons.

### Embedded map

The export captures the final map state — one map per saved log — as an **interactive MapLibre map**, not a static image. It serializes `map.getStyle()` (all sources, layers, and their current paint / filter / visibility) plus the camera (center, zoom, bearing, pitch, and globe-vs-mercator projection), embeds it in the HTML, and re-renders a live, pannable map when the file is opened. Because it's the real style rather than a screenshot, the recipient sees exactly the layers and styling that were on screen and can zoom and inspect them.

#### Putting the map on your own site

The map section carries an **Embed this map on your website** button. It opens plain-language steps for someone who does not build websites: hand the file to whoever looks after the site, have them upload it, and paste an `<iframe>` snippet where the map should appear. The snippet names the export's own filename, so the instructions match the file in the reader's downloads folder:

```html
<iframe src="glen-chat-2026-09-22-0433.html#map" width="100%" height="480"
        style="border:0" loading="lazy" title="Map"></iframe>
```

The `#map` fragment is what makes one file serve both purposes: opened normally the file is the full transcript, and at `#map` it strips to the map alone, filling its frame. There is no separate map-only export to keep in sync — the same download does both, and dropping `#map` from the snippet embeds the whole transcript instead.

Trade-offs, by design:

- **Not fully offline.** The embedded map loads MapLibre GL JS and PMTiles from the same pinned CDN builds the app uses (`maplibre-gl@5.22.0`, `pmtiles@3.0.7`) and fetches tiles from the original public sources at view time. Without a network connection, the map area shows an error message; the rest of the transcript still renders.
- **Public layers only.** Terrain (whose DEM source is keyed to a private MapTiler token) is stripped, and any signed or private tile URL is redacted by the credential scrub — so such layers may not appear for a recipient. The transcript text remains complete.

## Map overlay rail and stacking order

Not a config block — background for apps that ship their own CSS overrides.

Every panel that floats over the map bottom-left — the legend and the H3 resolution badge — mounts into a single container, `#map-overlay-rail`. Since SchmidtDSE/glen#426, layer filter sliders, the raster time-series player and the trajectory playback controls are rows in the side panel's **Settings** instead, and use the rail only on a page with no layer panel. The rail is a bottom-anchored
flex column, so panels queue above one another in a fixed order instead of each
anchoring itself to the same corner. Adding or removing a panel reflows the rest
automatically.

This replaces the previous arrangement, where each panel carried its own
`position: absolute; bottom; left` and two of them hand-computed an offset at
construction time. Panels overlapped whenever they didn't know about each other
(notably the legend covering a slider in sidebar mode).

**What this means for custom CSS:**

- Panels inside the rail are `position: static`. Overriding `bottom`, `left` or
  `z-index` on `#legend`, `.reactive-controls`, `.anim-controls` or
  `#h3-res-badge` no longer does anything — the rail places them. Such rules are
  inert rather than broken, so a stale workaround does no harm, but it can be deleted.
- Sizing and appearance overrides (`max-width`, colors, fonts, padding) still apply
  normally.
- The H3 hex-grid toggle is no longer a floating map button. It is a **Hex grid**
  button in the layer panel's action row, beside **Globe**, and is off by default.
- To reposition the group as a whole, style `#map-overlay-rail` itself.

Stacking across the whole app uses a named scale defined on `:root` in `style.css`,
rather than ad-hoc numbers:

| Token | Value | Layer |
|---|---:|---|
| `--z-map` | 1 | map canvas |
| `--z-map-overlay` | 10 | `#map-overlay-rail` and the layer menu |
| `--z-sidebar` | 30 | sidebar (and the legacy floating chat) |
| `--z-sidebar-show` | 35 | sidebar re-open button |
| `--z-app-header` | 40 | reserved for app chrome |
| `--z-mobile-takeover` | 50 | reserved for full-viewport panels at phone width |
| `--z-tooltip` | 60 | hover readouts |
| `--z-modal` | 70 | blocking dialogs |

Custom overlays of your own should pick a token (or a value between two of them)
rather than escalating past everything with a large number.

## Finding STAC asset IDs

Browse the catalog in STAC Browser:

```
https://radiantearth.github.io/stac-browser/#/external/s3-west.nrp-nautilus.io/public-data/stac/catalog.json
```

Open a collection → click the **Assets** tab. The keys listed there (e.g., `"pmtiles"`, `"v2-total-2024-cog"`) are the `id` values to use. For PMTiles vector layers, the asset's `vector:layers` field gives the internal layer name used by MapLibre (the app reads this automatically).

::: tip Mismatched asset IDs are flagged at startup
If a configured `id` (or a `versions` entry's `asset_id`) doesn't match any key in the STAC collection, the app logs a `console.warn` at load naming the collection, the offending id, and the available keys. It's a warning, not an error — a mismatched id can still render via a source-layer fallback — but the warning surfaces the silent key-drift that's otherwise expensive to debug. Check the browser console if a layer behaves unexpectedly.
:::

## Worked examples

### Point features as circles

```json
{
  "id": "pmtiles",
  "display_name": "Observation Points",
  "visible": true,
  "layer_type": "circle",
  "default_style": {
    "circle-color": "#E53935",
    "circle-radius": 5,
    "circle-opacity": 0.7
  },
  "tooltip_fields": ["species", "date", "count"]
}
```

### Polygon fill with categorical coloring

```json
{
  "id": "pmtiles",
  "display_name": "Fee Lands",
  "visible": true,
  "default_style": {
    "fill-color": ["match", ["get", "GAP_Sts"],
      "1", "#26633A",
      "2", "#3E9C47",
      "3", "#7EB3D3",
      "4", "#BDBDBD",
      "#888888"
    ],
    "fill-opacity": 0.7
  },
  "default_filter": ["match", ["get", "GAP_Sts"], ["1", "2"], true, false],
  "tooltip_fields": ["Unit_Nm", "GAP_Sts", "Mang_Type"]
}
```

### Categorical legend on a vector layer

When a vector layer is colored by category via a `match` expression, add a `legend_classes` list so the color scheme is explained in the legend panel. The labels and colors are authored to match the `match` arms (they are not derived automatically):

```json
{
  "id": "seafloor-geomorphology-pmtiles",
  "display_name": "Seafloor Geomorphology",
  "visible": true,
  "default_style": {
    "fill-color": ["match", ["get", "feature_type"],
      "Seamounts", "#F57F17",
      "Ridges", "#BF360C",
      "Trenches", "#311B92",
      "#888888"
    ],
    "fill-opacity": 0.7
  },
  "legend_type": "categorical",
  "legend_classes": [
    { "label": "Seamounts", "color": "#F57F17" },
    { "label": "Ridges", "color": "#BF360C" },
    { "label": "Trenches", "color": "#311B92" }
  ]
}
```

### Boundary-only (outline) layer

To render polygon features as outlines only (census tracts, admin boundaries), keep the fill type but make the fill transparent and set `outline_style`:

```json
{
  "id": "pmtiles",
  "display_name": "Congressional Districts",
  "visible": true,
  "default_style": {
    "fill-color": "#000000",
    "fill-opacity": 0
  },
  "outline_style": {
    "line-color": "#1565C0",
    "line-width": 1.5
  },
  "tooltip_fields": ["DISTRICTID", "STATE"]
}
```

::: warning Common mistake
`layer_type` is for the geometry type of the tile features, not a styling choice. Only set it when the features really are lines or points:
- `"line"` — LineString/MultiLineString features (roads, rivers, transects)
- `"circle"` — Point/MultiPoint features (observations, stations, events)

For polygon outline styling, use `outline_style` instead — see the example below.
:::

### Filter syntax

Use `["match", ["get", "col"], ["val1", "val2"], true, false]` for list membership. Do **not** use the legacy `["in", "col", val1, val2]` form — it is silently ignored in current MapLibre.

### Full example

```json
{
  "catalog": "https://s3-west.nrp-nautilus.io/public-data/stac/catalog.json",
  "titiler_url": "https://titiler.nrp-nautilus.io",
  "view": { "center": [-119.4, 36.8], "zoom": 6, "pitch": 0, "bearing": 0 },

  "plugins": [
    { "url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/mcp.js",
      "options": { "url": "https://duckdb-mcp.nrp-nautilus.io/mcp", "prompt": "geospatial-analyst" } },
    "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen@<ref>/core/plugins/charts.js"
  ],

  "llm": {
    "user_provided": true,
    "default_endpoint": "https://openrouter.ai/api/v1"
  },

  "welcome": {
    "message": "Explore California's protected lands. Ask me about ownership, gap status, or acreage.",
    "examples": [
      "How much land is gap status 1 or 2?",
      "Show only federal lands",
      "Which agency manages the most acreage?"
    ]
  },

  "collections": [
    {
      "id": "cpad-2025b",
      "group": "Protected Areas",
      "assets": [
        {
          "id": "cpad-holdings-pmtiles",
          "display_name": "Holdings",
          "visible": true,
          "paint": { "fill-color": "#3E9C47", "fill-opacity": 0.5 },
          "tooltip": ["UNIT_NAME", "AGNCY_NAME"]
        }
      ]
    },
    {
      "id": "irrecoverable-carbon",
      "group": "Carbon",
      "assets": [
        { "id": "irrecoverable-total-2018-cog", "display_name": "Irrecoverable Carbon (2018)" }
      ]
    }
  ]
}
```

## Moving a v3 app to glen core

`scripts/convert-to-core.mjs` converts a v3 app's two files:

```bash
node scripts/convert-to-core.mjs layers-input.json --ref <glen tag> > layers-input.core.json
node scripts/convert-to-core.mjs index.html --ref <glen tag> > index.core.html
```

Collections pass through unchanged, since glen core reads the v3 layer settings by the same names. The opt-in features become plugins: the MCP server (every v3 app had one, `duckdb-mcp.nrp-nautilus.io` when it named none) with its `geospatial-analyst` prompt, the hex tile tools, `charts`, `draw_enabled`, `upload_enabled` with its settings, and `geolocate`. The keys glen core does not use are dropped, with a note for each (see [Settings the v3 full app had](#settings-the-v3-full-app-had)). The v3 session export, on by default there, is kept with `"export": true` unless the app turned it off. The page's module script loads `core/main.js`, and its glen URLs move to the release. From v4.5.0 the converter also removes the library and stylesheet tags glen core now adds itself (see [Upgrading to v4](./upgrading-to-v4#conversion)).

The deploy-time `config.json` needs no change. A `draw_enabled` set only in `config.json` has no effect in glen core; list `plugins/draw.js` instead.

Check the converted app against the v3 one: open both and compare their layers, legends and a few questions. [Upgrading to v4](./upgrading-to-v4) lists every change an app needs.
