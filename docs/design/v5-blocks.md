# v5 building blocks and their configuration

**Status:** settled in part (2026-12-08). Proposed 2026-12-06 in
SchmidtDSE/glen#575; built in SchmidtDSE/glen#581. What was built, and how it
differs from the proposal, is under [What was built](#what-was-built). Three
questions remain open (see [Open questions](#open-questions)).
**Tracking issue:** SchmidtDSE/glen#572 (step 5).
**Companion note:** `v5-layout.md`, the sidebar of tabs.
**Reference:** the keys as built are documented in
`docs/guide/configuration.md` ("Report and table").

## What was built

The first app on it is bosl-high-seas: its map and chat app with its EBSA
explorer in one page, the explorer's SQL read unchanged
(`preview/variants/high-seas.json`).

| Proposed | Built |
|---|---|
| Top-level `tokens`, `subject`, `sections`, `table` | Yes. glen loads the report's code (`core/report.js`) only when the config has `subject` or `sections`. |
| v4's `controls` move to the top level | No. Controls stay in the controls plugin's options, and their tokens reach the report's queries as before. |
| Tokens from text or files, expanded within each other | Yes |
| Subject picked by `list`, `search`, `map`, `draw`, `upload` | `list`, `search` and `map`. Draw and upload wait for naturetrace (open question 3). |
| `{{ID}}`, `{{NAME}}`, `{{CELLS}}` and the list row's columns as tokens | Yes |
| Sections inline or in their own files | Yes |
| Cards `number`, `table`, `strip`, `text` and v4's chart types | `number`, `bar`, `strip`, `table` and `text`. `line`, `scatter` and `histogram` cards wait for a page that needs them; v4's chart tool still draws them. |
| A `map` card drawn as a live hex layer | As a live hex layer over the report's tokens, with a section's `when` (SchmidtDSE/glen#664), not a card. |
| A `number` control with a minimum, maximum and step | Yes, with a `base` read from a query (SchmidtDSE/glen#626). |
| Peers queries, filtered by `id` in the browser | Yes. A subject's cards read the rows with its id, and choosing another subject re-runs nothing. |
| The Table tab, with weights the reader changes | Yes, with `sections`, `weights` (by section, or `section.variable` with `reverse`), an optional `scope` that ranks a subset, `map` colours and `open`. Values are rounded to 6 significant digits before ranking, so precomputed and live rows give the same scores. |
| One agent tool to choose a subject | `choose_subject`, and `get_ranking` for the Table tab. Both are defined once in `core/report.js`, and their wording comes from the config. |
| Page tabs (`pages`) | No. An app's About, Methods and Data pages stay links in the header's menu (`links`, `header.nav`). |

Also built: the session export opens with the chosen subject's sections and
the ranking (glen-harness v0.12.0), and an app with no chat can export its
report alone.

The three pages below are written as proposed, before the build. The table
keys differ from the build (`score` became `sections` and `weights`, and the
top-level `open` became `table.open`), and `pages` was dropped.

## The problem

glen-charts' machinery moves into glen (SchmidtDSE/glen#572). What an app
author writes for it is the contract v5 is built around, and it is costly to
change once apps depend on it. The cost to keep low is **code an app author
writes**. JSON, however long, is fine.

This note proposes that contract and tests it by writing the whole
configuration of three pages that differ as much as any in the fleet:

| Page | Subject | Peers | What it shows |
|---|---|---|---|
| datacenters explorer | a facility, clicked on the map | every facility from the chosen source | five pillars of variables, each ranked among all facilities; a ranked table with adjustable weights |
| ca-ccca5 explorer | a plant species, found by search | none | heat exposure across the species' range, as numbers, bar charts and a map of the range |
| naturetrace report (planned) | an ecoregion or region from a list, or a drawn or uploaded area | none | tree cover loss, its carbon and biodiversity cost, and attribution to commodities |

The test passes if all three can be written with no JavaScript, and if what
each needs today outside its config (build scripts, generated SQL, precomputed
files, a page shell) is no longer needed.

## What the three pages do outside their config today

Each page needs more than JSON and SQL, and the reasons are the same across
them:

- **A build script that assembles SQL.** datacenters' `build-explorer-sql.py`
  puts `sql/units.sql` (the facilities and their H3 cells) in front of every
  pillar, then writes each pillar twice: once for all facilities, and once as
  the same query wrapped in `SELECT * FROM (...) WHERE id = {{ID}}`, because
  a percentile needs every facility. naturetrace's `build_controls.py` copies
  SQL files into its control spec and fills in constants such as the summary
  tables' path.
- **Precomputed results** (datacenters `data/`, ca-ccca5 `data/`), which step 4
  found are not needed for speed once geo-workflows publishes coarser rollups
  (SchmidtDSE/geo-workflows#1128), and which had gone stale in four columns
  across two explorers.
- **Grid tiles made for one page** (ca-ccca5's `h6-grid.pmtiles` and
  `h7-grid.pmtiles`), joined to a query's rows so the species' range can be
  coloured.
- **A page shell:** an `index.html` with its own header, CDN tags and a call
  to `createExplorer()`.
- **A subject faked with a control.** naturetrace has no way to say "the area
  the report is about", so its area is a select control whose every option
  carries an `AREA_CELLS` token holding SQL. A drawn or uploaded area cannot
  be one of its options.

## The proposal

### Start from v4's controls and charts, not glen-charts' `app.json`

glen v4 already has half of this: controls whose values become `{{TOKEN}}`s
(`plugins/controls.js`), chart cards whose SQL re-runs when a token changes
(`plugins/charts.js`), and live hex layers that rebuild when a token changes.
naturetrace's draft spec was written in that format. v5 extends it rather than
importing glen-charts' `app.json`. glen-charts' terms map onto it as follows:

| glen-charts | v5 |
|---|---|
| `params` | `controls` (as in v4) |
| `jurisdictions`, `aoi`, `list`, `picker` | `subject` |
| `themes/*/theme.json` | `sections`, each a group of cards |
| `headlines` | cards of type `number` |
| `charts` | cards of type `bar`, `line`, `scatter`, `histogram` (as in v4) |
| `percentile-strip` | a card of type `strip` |
| `queries` with an `all` file | one query marked `"peers": true` |
| `leaderboard` | the Table tab, made from the peers queries |
| `map` query with `tracts` grid tiles | a card of type `map`, drawn as a live hex layer |
| `overlays` | collections in `layers-input.json` (as now) |
| `pages` | links in the header's menu (not built as tabs) |
| `intro`, `labels` | text on the Explore tab |

### Four blocks, and peers as a property of a query

The issue proposed five blocks: Query, Tokens, Subject, Cards and Peers.
Writing the three configs suggests that **peers is not a block of its own**.
In datacenters, every pillar's SQL already returns one row per facility and
variable, and the per-facility query is only that result filtered by `id`.
So a query that returns every subject's rows with an `id` column is marked
`"peers": true`, and three things follow:

- the subject's cards show the rows whose `id` is the chosen subject's, so
  choosing another facility re-runs nothing;
- the Table tab ranks every subject from the same rows;
- a `strip` card shows where the subject sits among the others.

That leaves four blocks: **Query** (`ctx.query`, SchmidtDSE/glen#574),
**Tokens**, **Subject** and **Cards**, grouped into sections. It also answers
the open question "is a ranked table a kind of card?": the table is a view of
the peers queries, shown in its own tab.

### Tokens: one mechanism for values, constants and shared SQL

A token is a name that SQL templates expand. Today a token's value comes from
a control. v5 adds a top-level `tokens` map, whose values are text or a file:

```json
"tokens": {
  "UNITS":   { "file": "sql/units.sql" },
  "SUMMARY": "s3://public-forest-change/tree-cover-loss/summaries/v1"
}
```

A token's value may contain other tokens, which are expanded in turn, so
`{{UNITS}}` can use `{{SOURCE}}` and `{{RADIUS}}` from the controls. This one
rule replaces both build scripts: datacenters' shared units become
`{{UNITS}}` at the top of each pillar, and naturetrace's constants become
tokens. Anywhere a config takes `sql`, it also takes `{ "file": "…" }`, a path
relative to the config.

### Subject: what the page is about

An app has at most one subject. Its config says how a reader chooses one and
what tokens a choice gives:

| Key | Meaning |
|---|---|
| `label`, `plural` | "Data center", "Data centers" |
| `pick` | any of `list`, `search`, `map`, `draw`, `upload` |
| `list` | SQL returning `id`, `name` and a bounding box (`xmin`, `ymin`, `xmax`, `ymax`); feeds `list`, `search` and the agent |
| `cells` | SQL returning the subject's `h0` and `h8` cells, using `{{ID}}` |
| `boundary` | the vector layer a `map` pick clicks on, and highlights the subject in |
| `default` | the subject chosen when the page opens |

Every subject, however it was chosen, gives the same tokens:

- `{{ID}}` and `{{NAME}}`;
- `{{CELLS}}`, SQL for its H3 cells. For a subject from the list it is the
  `cells` template; for a drawn or uploaded area glen writes it from the
  polygon (`ST_Dump`, then `h3_polygon_wkt_to_cells`, the SQL the upload
  tool gives the agent now);
- every other column of the chosen `list` row, by its upper-cased name. This
  is how naturetrace's `SCOPE_TYPE`, `SCOPE_ID` and `COUNTRY` arrive without
  a token on every option.

The agent gets one tool to choose a subject by name, in place of glen-charts'
tools and IUCN's `select_species`.

### Sections and cards

A section is a group of cards with a heading: glen-charts' themes and
datacenters' pillars. It names its queries once, and its cards read them, so
the six headline numbers in ca-ccca5's exposure section come from one query:

| Card type | Shows | New in v5 |
|---|---|---|
| `number` | one field of the first row, with a label, format and note | yes (glen-charts' headlines) |
| `bar`, `line`, `scatter`, `histogram` | as v4's charts | no |
| `table` | rows, sortable and filterable | yes |
| `strip` | the subject's value on the spread of all subjects (peers queries only) | yes (glen-charts' percentile strip) |
| `map` | a query of H3 cells and a value, drawn as a live hex layer that follows the subject and the controls | the layer exists in v4; the card form is new |
| `text` | markdown, with `{field}` filled from a row | yes |

A `map` card replaces ca-ccca5's grid tiles and its separate `map-h6.sql`:
live hex layers already build tiles at every zoom level from one query.

A section may be written inline or kept in its own file
(`"sections": ["sections/justice.json"]`), as glen-charts' themes are now.

### Where it goes

The proposal is top-level keys in `layers-input.json` (`tokens`, `subject`,
`sections`, `table`, `pages`), with glen loading the code for them only when
they are present. An app turns them on by writing content, not by listing a
plugin. v4's `controls` and `charts` plugin options would move to the top
level too. The other choice is to keep all of it in plugin options, as v4
does; see the open questions.

## The three pages, written out

The SQL files are the pages' own, unchanged except where noted. Help text,
methods and colours are cut to keep this short.

### datacenters

```json
{
  "tokens": { "UNITS": { "file": "sql/units.sql" } },
  "controls": [
    { "id": "source", "label": "Source", "token": "SOURCE", "default": "fractracker",
      "options": [
        { "value": "fractracker", "label": "FracTracker",
          "tokens": { "UNIT_URL": "https://…/data-centers.pmtiles", "UNIT_LAYER": "data-centers",
                      "UNIT_NAME": "facility_name", "UNIT_FILTER": "all" } },
        "… Epoch AI, PNNL atlas, PNNL projected …"
      ] },
    { "id": "status", "label": "Status", "token": "STATUS", "multiple": true, "when": { "source": "fractracker" }, "options": ["…"] },
    { "id": "growth", "label": "Growth scenario", "token": "GROWTH", "when": { "source": "pnnl-projected" }, "options": ["…"] },
    { "id": "radius", "label": "Radius", "token": "RADIUS", "control": "slider", "options": [1, 3, 5], "default": 3, "format": "{} miles" }
  ],
  "subject": {
    "label": "Data center", "plural": "Data centers",
    "pick": ["map", "search"],
    "list": "{{UNITS}} SELECT … FROM fac … ORDER BY name",
    "cells": "{{UNITS}} SELECT DISTINCT h0, h8 FROM ring WHERE id = {{ID}}",
    "boundary": { "url": "{{UNIT_URL}}", "source_layer": "{{UNIT_LAYER}}", "id_prop": "_cng_fid",
                  "name_prop": "{{UNIT_NAME}}", "filter": ["…as now…"] }
  },
  "sections": ["sections/justice.json", "sections/climate.json", "sections/water.json",
               "sections/biodiversity.json", "sections/regulatory.json"],
  "table": {
    "title": "Ranks by facility",
    "score": { "field": "pct", "group": "variable", "label": "Overall",
               "weights": { "justice.redlined": 0, "climate.fossil_power": 0, "regulatory": 0 } },
    "map": { "label": "Overall score", "ramp": ["#fff5eb", "#fdd0a2", "#fd8d3c", "#d94801", "#7f2704"] }
  },
  "pages": [{ "label": "Data", "file": "data.md", "sources": true }],
  "open": "table"
}
```

`sections/justice.json`, whose `justice.sql` is today's `justice-all.sql`
with `{{UNITS}}` in place of the pasted units:

```json
{
  "id": "justice", "label": "Environmental justice", "color": "#7b3294",
  "queries": { "justice": { "file": "justice.sql", "peers": true } },
  "cards": [
    { "type": "number", "query": "justice", "field": "pillar_score", "label": "Provisional environmental justice score", "format": "num1" },
    { "type": "bar", "query": "justice", "title": "Percentile by variable", "category": "label",
      "series": [{ "field": "pct", "label": "Percentile" }], "domain_max": 100 },
    { "type": "strip", "query": "justice", "title": "Distribution across facilities",
      "key": "variable", "label": "label", "value": "value", "rank": "pct" }
  ]
}
```

Removed: `build-explorer-sql.py`, the five per-facility SQL files, `data/`,
`index.html` and the separate "Map & chat" app.

Not covered yet: the **national baseline**, a "typical US location" ranked
among the facilities. Today it is a hidden source value (`us-sample`) inside
the units SQL, precomputed by `build-national.py`. See the open questions.

### ca-ccca5

```json
{
  "controls": [
    { "id": "metric", "label": "Heat tolerance", "token": "METRIC", "options": ["tcrit", "t50"], "default": "tcrit" },
    { "id": "adjust", "label": "Leaf threshold in °C", "token": "ADJUST", "control": "number",
      "min": -10, "max": 10, "step": 0.01, "default": 0 },
    "… offset, period …"
  ],
  "subject": {
    "label": "Species", "plural": "Species",
    "pick": ["search"],
    "list": { "file": "sql/species.sql" },
    "cells": "SELECT h0, h8 FROM read_parquet('s3://public-ca-ccca5/calflora-ranges/hex/h0=*/data_0.parquet', hive_partitioning = true) WHERE species_code = '{{ID}}'",
    "default": "PINPON"
  },
  "sections": ["sections/exposure.json", "sections/conserved.json", "sections/models.json"]
}
```

`sections/exposure.json`:

```json
{
  "id": "exposure", "label": "Days above threshold", "color": "#c2410c",
  "queries": { "summary": { "file": "summary.sql" }, "by_period": { "file": "by-period.sql" }, "map": { "file": "map.sql" } },
  "cards": [
    { "type": "number", "query": "summary", "field": "leaf_c", "label": "Leaf threshold", "format": "tempC" },
    { "type": "number", "query": "summary", "field": "mean_days", "label": "Mean days a year above threshold", "format": "num1" },
    { "type": "bar", "query": "by_period", "title": "Mean days above threshold by period", "category": "period_label",
      "series": [{ "field": "mean_days", "label": "Whole range" }, { "field": "mean_days_observed", "label": "Recorded cells" }] },
    { "type": "map", "query": "map", "h3": "h7", "value": "mean_days", "label": "Mean days a year above threshold",
      "breaks": [1, 5, 10, 30], "ramp": ["#e7e1d6", "#fdbe85", "#fd8d3c", "#e6550d", "#a63603"] }
  ]
}
```

One change to a control: a `number` control takes a minimum, maximum and step.
The `adjust` param is already a number box in glen-charts, but it lists all
2,001 values from −10 to 10 as its options, because a param can only be one
of its options.

Removed: the grid tiles, `map-h6.sql`, `data/` and `index.html`. ca-ccca5 has
no peers, so it has no Table tab.

The `map` card colours coarser zoom levels by the mean of the h7 cells inside
each, where `map-h6.sql` weights by area. The two differ a little at the
range's edges, so this card fails the "same answers" test until a weighted
mean is offered or the difference is accepted.

### naturetrace

```json
{
  "tokens": { "SUMMARY": "s3://public-forest-change/tree-cover-loss/summaries/v1" },
  "controls": [
    { "id": "years", "label": "Loss years", "token": "YEAR", "control": "range",
      "tokens": ["YEAR_FROM", "YEAR_TO"], "options": [2001, "…", 2025], "default": [2021, 2025] },
    { "id": "commodity", "label": "Production layer", "token": "COMMODITY", "options": ["…"] }
  ],
  "subject": {
    "label": "Area", "plural": "Areas",
    "pick": ["list", "search", "draw", "upload"],
    "list": { "file": "sql/areas.sql" },
    "cells": { "file": "sql/area-cells.sql" }
  },
  "sections": [
    { "id": "loss", "label": "Tree cover loss",
      "queries": { "by_year": { "file": "luc_loss_by_year.sql" } },
      "cards": [{ "type": "bar", "query": "by_year", "category": "year", "series": [{ "field": "loss_km2" }] }] },
    { "id": "impacts", "label": "Carbon and biodiversity", "…": "…" },
    { "id": "attribution", "label": "Attribution", "…": "…" }
  ]
}
```

`areas.sql` returns the ecoregions and regions with `scope_type`, `scope_id`
and `country` columns, which become tokens. naturetrace's `module` control
becomes the three sections, so the reader sees all three instead of choosing
one.

Removed: `build_controls.py`, the area control's per-option tokens.

Not covered yet: the loss and impact queries read the **summary tables**,
which exist only for listed areas. A drawn area has no `SCOPE_ID`, so those
cards need a second query over `{{CELLS}}`. This needs either a card that
names one query for listed subjects and another for drawn ones, or queries
that always read cells (slower, but live and never stale). See the open
questions.

## What the test found

All three pages fit with no JavaScript. Each loses a build script or
precomputed files, or both. What glen must build for it:

1. **Tokens** from the `tokens` map and from files, expanded within each other.
2. **Subject**, with five ways to pick and the `ID`, `NAME`, `CELLS` and
   list-column tokens.
3. **Sections** of cards over named queries, and the `number`, `table`,
   `strip`, `map` and `text` card types.
4. **Peers queries**, filtered by `id` in the browser for the subject's cards
   and ranked in the Table tab with adjustable weights.
5. **A `number` control** with a minimum, maximum and step, in place of a list
   of every value.
6. **The Explore and Table tabs** (the layout note).

## Open questions

Settled by the build:

- **Top-level keys or plugin options?** Top level. Content turns a feature
  on, with nothing else to list. Controls stay plugin options for now.
- **Is "subject" the right word?** Yes. The config, the tools and the docs
  use it.
- **Acceptance.** Results are compared, not SQL text. The high-seas Table
  tab's scores match the explorer's precomputed ones, since both round values
  to 6 significant digits before ranking (glen's Table tab, and the
  explorer's SQL in boettiger-lab/bosl-high-seas#141).

Still open:

1. **Reference subjects.** datacenters' national baseline and glen-charts'
   `statewide` rank a reference area among the peers. Should a subject list
   carry reference entries whose rows are added to the peers queries, or does
   the app write that into its SQL as now?
2. **Cards that depend on how the subject was picked.** naturetrace needs a
   faster query for listed areas and a cells query for drawn ones. Is that a
   `when` on the subject's kind, or should summary tables be an upstream
   product that every area, drawn or not, can read?
3. **Features not tested here:** a card that reads another card's results
   (tpl-internal grants), a second subject from a map feature (tpl/projects),
   wallacea's compare roles, glam's uploaded items as tokens. They are tier-2
   cases until a page shows they are common.
