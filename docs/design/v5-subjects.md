# Design proposal: kinds of subject, filters, references and custom cards in v5

**Status:** accepted (2026-12-08), to be built. Three questions remain open
(see the end).
**Tracking issue:** SchmidtDSE/glen#572 (step 5).
**Companion notes:** `v5-blocks.md` (the report as built for the high-seas
app), `v5-layout.md` (the sidebar of tabs).

## The problem

The v5 report was built for one app, bosl-high-seas, whose reader picks one
EBSA from one list and sees it ranked among the others. The priority apps
need more than that:

| App | Kinds of subject | Whole region | Filters |
|---|---|---|---|
| ca-30x30 assessment | ecoregion, county, congressional district, State Senate district, Assembly district, drawn or uploaded area | California | manager, then agency |
| tpl-cities | city, county, three kinds of district | yes | none |
| tpl-internal funding | three kinds of district, county, city | yes | funder, years |
| tpl-internal grants | the same five | yes | project type, applicant, rounds |
| tpl/projects | state, county, site, WCB | yes | set, years |

All of them run on glen-charts today. The target is the ca-30x30 assessment
explorer (`boettiger-lab/ca-30x30`, `assessment/`) moved into glen v5, as the
Explore tab of a unified app beside View and Chat. Its content stays as it
is: the area selector, the Managed by filter and its agency menus, and the
sections with their tables, including the representation table. Its chrome
may change: the Report, Export and Copy link buttons, how SQL is shown, and
the "Ask the data" link, which goes. Without chat the app loses only its Chat
tab.

glen-charts already has a working model for all of this: area types,
`statewide`, area sources, params with `when`, `reference`, and an extensions
module with chart types and overlays. This note proposes porting that model
into v5's report rather than inventing a new one, and generalising v5's one
`subject` into it. The port follows SchmidtDSE/glen#508's rule: glen ports
what it needs from glen-charts and the two may drift apart.

## What the ca-30x30 Explore tab holds

Each element of the assessment panel, where glen-charts gets it, and what v5
needs for it.

| Element | glen-charts today | v5 today | v5 needs |
|---|---|---|---|
| Area kind buttons: California, Ecoregions, Counties, three district kinds, Draw / upload | `statewide`, `jurisdictions`, `area_sources` | one subject kind | kinds of subject (below) |
| The area within a kind: list, search, map click | each jurisdiction's `list` and `boundary` | `subject.list`, `subject.boundary` | the same, per kind |
| Managed by, then an agency menu under each level, several picks | params, `when`, `multiple` | controls plugin: `when` ported (SchmidtDSE/glen#508), multiple picks not | multiple picks ported; controls on the Explore tab above the sections; their tokens already reach the report's queries |
| The conserved-areas layer filtered by manager and agency | extension overlay with `param_filters` | layers come from the catalog; no param filters | `param_filters` on a layer in `layers-input.json` |
| Section chips that jump to a section | built in | none | a row of section links at the top of the report |
| Headline tiles with "Report: 26.1%" | `headlines` and `reference` | `number` cards, no references | references (below) |
| Bars with California and "Report (2025)" rows | `statewide_row`, `reference_row` | `bar` cards, no references | references |
| Content that changes with the manager | `when` on headlines, charts, series and the reference | none | `when` on sections, cards and series, by control value and by kind |
| The representation table (report Tables 3–13), two ticks and a California column | extension chart type, 380 lines | none | custom card types (below) |
| "How to read this" note, which changes with the manager and the area | extension `reportHead` | `text` card | a `text` card with `when`; templating covers the rest, or a custom card |
| "Method & SQL" under each section | built in | a section's `method` | as v5 has it; showing SQL may change |
| The printable report: title, byline, citation, map, sections | `report` block, `reportTitle` | the session export opens with the report (glen-harness v0.12.0) | one subject report (below) |
| Copy link | built in | the link keeps the subject (`?subject=`) | the link keeps the kind and the filters too |
| Precomputed results | `data/statewide`, `data/areas` | none | none (see the audit below) |

## Kinds of subject

A subject has kinds. Each kind is what glen-charts calls an area type:

```json
"subject": {
  "region": { "id": "CA", "label": "California", "cells": "SELECT DISTINCT h0, h8 FROM …" },
  "kinds": [
    { "id": "ecoregion", "label": "Ecoregions", "singular": "Ecoregion",
      "list": "SELECT CA_Ecoregi AS id, CA_Ecoregi AS name, … FROM …",
      "cells": "SELECT DISTINCT h0, h8 FROM … WHERE CA_Ecoregi = '{{ID}}'",
      "boundary": { "url": "…/ecoregion.pmtiles", "source_layer": "ecoregion", "id_prop": "CA_Ecoregi" } },
    { "id": "county", "label": "Counties", "…": "…" },
    { "id": "drawn", "label": "Draw / upload", "pick": ["draw", "upload"] }
  ],
}
```

- **The region** is a subject of its own with no list, such as California. It
  is the subject whenever no area is chosen: the page opens on it, and
  clearing the area returns to it. An app may have none, as the high-seas app
  has none.
- **A named kind** has a list, its cells, and a boundary layer for map clicks.
  The kind's buttons sit above the picker; choosing a kind shows its outlines
  on the map and its list in the search box.
- **A drawn or uploaded kind** has no list. glen fills the polygon with H3
  cells, as glen-charts' polygon source does (simplified, filled at res-8 and
  expanded for a large area, compacted once and reused by every query).
- **Every kind gives the same tokens:** `{{ID}}`, `{{NAME}}`, `{{KIND}}`,
  `{{CELLS}}` and the list row's other columns. A section's SQL is written
  once over `{{CELLS}}` and runs for every kind, as ca-30x30's already does.
  Today's single `subject` is a subject with one kind and no region, so the
  high-seas config keeps working.
- **Peers and the Table tab** become a property of one kind: a kind whose
  sections have peers queries can be ranked. ca-30x30 has none.
- **The link** keeps the kind and the id (`?subject=county:06037`).
- **The agent's `choose_subject`** takes a kind and a name; with no kind it
  searches every kind's list.

## Filters

A filter narrows what is counted inside the subject. Filters are the controls
glen already has (`core/plugins/controls.js`), ported from glen-charts' params:

- A control's value is a token in every query that uses it, and a query
  re-runs when a token it uses changes.
- A control may depend on another (`"when": { "manager": "federal" }`), so
  picking Federal opens the federal agency menu.
- A control may take several picks (`"multiple": true`), as the agency menus
  do. This is glen-charts' and is not yet ported: glen's controls take one
  value.
- **A filter's options never depend on the subject.** Every agency stays in
  the menu whatever the area, so an agency missing from a menu is never
  mistaken for an error.

Three things are new: multiple picks (above), and these two.

- **Where the controls sit.** An app's controls show at the top of the Report
  tab, under the subject picker, as the assessment panel has them. The
  Settings section holds them now, above the subject; it moves below the
  subject picker, so the reader picks an area and then narrows it.
- **A layer that follows a filter.** A layer in `layers-input.json` takes
  `param_filters`, as glen-charts' overlays do, so the conserved-areas layer
  shows the chosen manager's land only and its legend says so.

## Content that depends on the subject and the filters

A section, a card or a card's series may carry `when`, by control value or by
kind:

```json
{ "type": "bar", "query": "protection", "title": "Land by conservation status",
  "when": { "manager": "all" } }
{ "type": "number", "query": "protection", "field": "frac_gap12", "label": "Manager's land in 30x30",
  "when": { "manager": ["federal", "state", "local", "nonprofit", "other"] } }
{ "type": "text", "html": "…", "when": { "kind": "region" } }
```

`kind` is the subject's kind id, or `region`. This is glen-charts' `when`,
extended to the kind.

## References

A reference is something the subject's numbers are shown beside. ca-30x30 has
two, and both appear on tiles, bars and the representation table:

```json
"references": [
  { "id": "state", "label": "California", "subject": "region",
    "when": { "kind": ["ecoregion", "county", "cd", "sldu", "sldl", "drawn"] } },
  { "id": "report", "label": "Report", "chart_label": "Report (2025)",
    "values": { "file": "data/report.json" }, "when": { "manager": "all" },
    "citation": "Schloss, C., … (2026)", "url": "https://…" }
]
```

- **A subject reference** runs the same section queries over another
  subject's cells, here the region. Its rows load once per filter setting and
  are shared by every card that shows them.
- **A values reference** reads published numbers from a file, keyed by the
  query and a row field (`feature`) and column, as `data/report.json` is now.
  It is data the app ships, not results it computed, so it is not
  precomputation.
- **Cards show references their own way:** a `number` card adds a line
  ("Report: 26.1%"), a `bar` card adds a row per reference, a `strip` card a
  marker, and a custom card gets every reference's rows to draw as it likes.
  A card may name the references it shows (`"references": ["report"]`).
- `when` keeps a reference off a view it does not describe: the report's
  values describe all managers, so they are hidden under a manager filter.

This is also the answer to `v5-blocks.md`'s open question on reference
subjects: datacenters' national baseline is a subject reference whose subject
is a region made of sample cells.

## Custom card types

What configuration cannot express, an app adds as a card type, from a plugin
module the app lists like any other plugin:

```js
export default {
  name: 'ca-30x30',
  setup(ctx) {
    ctx.cardType('representation', {
      // which rows the card needs; default: its query's rows
      async load({ card, run, subject, references, settings }) { … },
      render(el, card, data, { subject, references, settings, format }) { … },
      describe(card, data) { … },   // optional: what choose_subject reports
      css: '…',
    });
  },
};
```

Plugins start before the report, so the registry is on `ctx` itself
(`ctx.cardType`, `ctx.reportToken`), not on `ctx.report`.

- `run(query, { subject })` runs a section query for the subject or for a
  reference subject, with the current filters, through `ctx.query`.
- `render` draws into the card's body; glen draws the card's frame, title,
  busy state and errors, so a custom card looks like the others.
- The export takes the card's HTML as drawn, and its `css`, as it does for
  glen's own cards.
- A token that needs code, such as ca-30x30's `{{LAND}}` with its manager
  weights, comes from `ctx.reportToken('LAND', ({ subject, settings }) => sql)`.

ca-30x30's `represent.js` and `tokens.js` would move into such a plugin with
small changes; its overlay becomes a layer with `param_filters` and its
polygon source becomes the drawn kind, so neither needs code.

## The subject report

The assessment's printable report is a document about one subject at the
current filters: a title ("BLM land in Mojave Desert"), a byline and citation,
the map, then each section. v5's session export already opens with the
report's sections (glen-harness v0.12.0). The proposal is one document with
two uses:

- **"Save report"** in the Explore tab saves the subject report: the sections
  as shown, the map, the citation and the data sources, with no chat. Printed
  from the browser, it is the PDF.
- **The chat's export** is the same document with the chat's questions after
  the report.

A `report` block gives the title template, byline and citation, as in
glen-charts. One button replaces Report, Export and Copy link: the link is
already in the address bar.

## Precomputed results

ca-30x30 precomputes every section for California at each manager setting and
for every named area at "all managers" (5 MB). Run live on 2026-12-08 against
the duckdb-geo MCP server, one query at a time:

| Query | Statewide | Notes |
|---|---:|---|
| overview / protection | 10 s | Los Angeles County 13 s |
| overview / ecoregions | 12 s | |
| habitat / cwhr13 | 13 s | Federal only 9 s; Mono ecoregion 5 s |
| habitat / cwhr | 14 s | |
| richness / ace | 11 s | |
| richness / plants | 9 s | |
| freshwater / freshwater | 16 s | |
| freshwater / streams | 12 s | |
| connectivity / connectivity | 13 s | |
| climate / climate | 10 s | |

Every query finishes live in 5–16 s, statewide included. At three queries at a
time, the first section would show in about 10 s and the whole report in under
a minute, as the high-seas report does. The proposal is **no precomputed
results for ca-30x30**. The slow part is joining features to res-10 land cells
across the state; a rollup of each feature's area by conservation status at a
coarser cell, published by geo-workflows, would make the statewide view fast
without a file per setting. That is a question for data-workflows, not a
reason to precompute.

glen keeps no precompute option until an app shows it cannot do without one.

## Checked against other apps

- **tpl-internal funding and grants:** five kinds of subject, a region,
  filters (funder, years; project type, applicant, rounds). Fits, with their
  custom chart types as card types.
- **tpl/projects:** a site kind among the area kinds fits. Its leaderboard of
  drawn areas among an area type (glen-charts' "Drawn areas among an area
  type") is not covered here.
- **The IUCN species app** (global-30x30 `iucn/`): one kind, species, found
  by search over 98,000 names. It needs cards whose data comes from a web API
  (Wikipedia's summary, a photo, the Red List assessment) rather than SQL, and
  tabs inside its report (Protection, Habitat, Projection, Data, Assessment).
  A custom card can fetch what it likes in `load`, so the API cards fit.
  Tabs inside the report would be sections shown one at a time, an option on
  the report; its design is still a sketch, so this note does not settle it.
  As built on `v5-sdm` (`preview/variants/iucn.json`, SchmidtDSE/glen#585):
  the species kind gives `search` and `lookup` queries in place of a list,
  the five tabs are sections the section menu shows or hides, and every
  figure but the species card is a card over SQL. The card (photo,
  Wikipedia summary, Red List badge) and the range and records on the map
  are app code, `preview/iucn.js`, which moves to global-30x30 with the app.
- **The high-seas app:** one kind, no region, peers and a Table tab. Its
  config keeps working unchanged.

## As built

Steps 1 to 9 are on the `v5-kinds` branch, and `preview/variants/ca-30x30.json`
runs the explorer in the Explore tab. Where the build differs from the above:

- Plugins start before the report, so a plugin registers card types and code
  tokens on `ctx` (`ctx.cardType`, `ctx.reportToken`), not on `ctx.report`.
- The report's title is a template or a list of `{ when, text }`, the first
  that applies, so "30x30 in …", "Federal land in …" and "BLM land in …"
  need no code.
- ca-30x30's `{{LAND}}` is the plugin's only token; each kind's `cells` is the
  app's `land_cells` around that kind's own cells, so it is plain config.
- Live, with no precomputed files and at most three queries at once, the
  whole report takes about 70 seconds for California and 55 to 90 for an
  ecoregion on the preview, against an instant California in the live app,
  which serves precomputed files. Every card loads, but this is the cost the
  precompute question below has to weigh.

## Open questions

Settled: **the region is the subject when no area is chosen** (2026-12-08).

1. **Section chips.** The assessment's chips jump to a section. Keep them, or
   let the reader fold sections, as the View tab's sections fold?
2. **Tabs inside the report** for the IUCN app: an option on the report, or a
   custom card?
3. **The tpl/projects leaderboard of drawn areas,** deferred until that app
   moves.
