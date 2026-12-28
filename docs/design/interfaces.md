# The interfaces between glen's parts

glen is a set of parts that an app joins in config: a map with layers, a
report with a subject and sections, controls, charts, live hex layers,
imagery and an agent. Each part may be as complex inside as it needs to be.
What lets the parts join without app code is that they meet through a few
shared interfaces, the same for every part. A new part uses those interfaces
rather than adding its own.

Most of the work after v5's fold-in of glen-charts (SchmidtDSE/glen#572) has
been the same fix: two parts that each kept their own version of an
interface, found when an app joined them. One `when` (SchmidtDSE/glen#656),
one path for showing layers (SchmidtDSE/glen#657) and the report's tokens in
live hex layers (SchmidtDSE/glen#664) each removed such a seam. This note
lists the interfaces, what reads each one, and the seams that remain, so they
are fixed before another app finds them.

## The five interfaces

### 1. Tokens

`{{NAME}}`s that SQL, filters and labels are filled with.

**Sources:**
- the config's `tokens`, which may name other tokens;
- the controls (`ParamBus.tokens()`), including an option's own `tokens`;
- the subject (`subjectTokens`): `ID`, `NAME`, `KIND`, `CELLS`, its list
  row's columns, `RES` and a layer kind's `ID_FILTER`;
- app code (`ctx.reportToken`).

**One resolver:** `report.tokens()` joins them all and resolves nesting. With
no report, the controls' tokens are all there is.

**One source for every part:** the page's scope (`app/scope.js`, `ctx.scope`,
SchmidtDSE/glen#667). The controls plugin and the report attach to it, in
either order. `scope.tokens()` is the report's tokens, else the controls'.
`scope.fill(template)` gives the text with them put in, or null while a token
it needs is unbound, inside a token's value too. `scope.subscribe(fn)` hears
every change a token or a `when` reads: a control, the subject, its kind, its
tab.

**The rule for rerunning:** expand the template again and rerun when the
result differs. Checking which token names changed misses a token nested
inside a config token. The report's queries and the charts do this through
one run step (`app/run-step.js`, SchmidtDSE/glen#669), which also waits for
settings to settle and drops a run a newer one overtook; live hex layers
still keep their own.

### 2. `when`

When a part applies.

**One matcher:** `matchesWhen(when, params, values, context)` in
`app/params.js`. It covers the controls' values, the subject's `kind` and
`tab` (the context), and `not`. `report.applies(item)` adds the report's own
rules on top, such as a subject tab without its own subject and uploaded
groups.

**The rule:** a part calls `scope.applies(when)`, which passes the subject's
kind and tab (`report.context()`) by the rule the controls use. The report's
own sections and cards call `report.applies`, which adds its rules. Leaving
the context out makes `kind` and `tab` always hold.

### 3. Showing and hiding layers

**One path:** MapManager's `showLayer` and `hideLayer`. A layer shown is
raised to the top, and every listener hears the change (`onVisibility`). The
checkbox, the agent's tools, the report's layer kinds, toggle groups, `when`
on a live layer and the link all go through it (SchmidtDSE/glen#657).
Nothing keeps its own record of which layers it turned on.

### 4. The subject

**One subject:** `report.current`. It is chosen through `report.choose`
(picker, link, map click, the agent's `choose_subject`, a row in a section)
and heard through `report.subscribe`. The link, outlines, export, sidebar
tabs, live layers and naming from tiles all follow it. Whoever chooses, the
result is the same.

### 5. Outside components

glen fills in addresses and specs. Mature components do the work:
- TiTiler draws COGs, STAC imagery and mosaics;
- DuckDB, behind an MCP server, runs SQL;
- glen-harness runs the agent, the chat and the export;
- MapLibre draws tiles, terrain and hillshade;
- Observable Plot draws charts other than bars.

A feature that would reimplement one of these (compositing scenes, building
tiles, a chart library) should first look for a parameter the component
already has. Examples:
- mosaics are one titiler-stacapi URL (SchmidtDSE/glen#658);
- a long colormap becomes a name TiTiler holds (SchmidtDSE/glen#630);
- hex palettes come from TiTiler's own colormaps (SchmidtDSE/glen#540);
- hillshade is MapLibre's own layer (SchmidtDSE/glen#660).

## Who reads what

| Part | Tokens | `when` | Layers | Subject |
|---|---|---|---|---|
| Report sections, cards, references | report's | `report.applies` | — | follows |
| Controls | — | matcher with context | — | via context |
| Live hex layers (`app/live-hex.js`) | scope's | scope's | one path | rebuilt when its SQL changes |
| Subject outlines and their filters | report's | — | one path (layer kinds) | follows |
| Layer kinds (`wireLayerKinds`) | — | — | one path | follows |
| Charts (`render_chart`, configured `charts`) | scope's (#667) | scope's (#667) | — | rerun when their SQL changes |
| Layer filters (`param_filters`, `default_filter` tokens) | scope's (#667) | with context (#667) | — | refiltered when the filter changes |
| Imagery date window | scope's (#667) | — | one path | follows |
| Agent: `add_hex_tile_layer` with `sql` | scope's | — | one path | follows |
| Agent: `render_chart` with `sql` | scope's (#667) | — | — | follows |
| Agent: `query`, `register_hex_tiles`, `filter_by_query` | scope's (#668) | — | — | filled when sent |
| Agent: `choose_subject`, `show_layer` | — | — | one path | `report.choose` |
| Plugins (`ctx.query`, `ctx.callTool`) | code calls `report.tokens()` itself | — | one path | `report.subscribe` |

The parts in bold are the seams that remain.

## The seams, and what fixes them

1. **One token source and one `when` for every part that runs SQL**
   (SchmidtDSE/glen#667), done: charts, layer filters, imagery and live hex
   layers read the page's scope, and rerun by the rule above.
2. **The agent's SQL tools take the same tokens** (SchmidtDSE/glen#668), done:
   a server tool's `sql`, `sql_query` or any argument ending in `_sql` (such
   as glen-mcp-opt's `units_sql`, SchmidtDSE/glen#697) is filled from the
   scope before it is sent (glen-harness's `argsRewriter`), and `get_map_state` names the tokens
   bound now under `tokens`. What follows was the problem.
   Today `add_hex_tile_layer` expands the report's tokens, `render_chart` the
   controls' and `query` none. The agent can't say `{{CELLS}}` for the chosen
   subject, though the report holds it. The fix: every glen tool that takes
   SQL fills it from `ctx.scope`, and `get_map_state` names the tokens bound,
   without their values.
3. **One set of figure types and one runner** (SchmidtDSE/glen#669). Report
   cards and charts are two implementations of "SQL, tokens and `when` make a
   figure, rerun on change". They share only the bar chart. A report can't
   have a line chart, and a configured chart can't be a number. The direction
   is one card registry and one runner. Done: one set of figure types
   (`figures.js`), one card frame (`card-frame.js`) and one run step
   (`run-step.js`).
4. **New parts in flight.** SchmidtDSE/glen#651's `when: {section}` goes into
   the one matcher's context, and a measure's map is a live hex layer with
   that `when`, not a new hook. SchmidtDSE/glen#626's number control is an
   ordinary control, with a range and a base read from a query. Done: its
   token is the difference from the base (`app/param-base.js`), so no SQL
   waits for the base or runs with the last subject's.

## Rules for new work

- **SQL, filters or labels** read tokens from the one source and rerun when
  the expanded text changes.
- **Anything that can be hidden** takes `when` through the one matcher, with
  the subject's context.
- **Anything that shows or hides a layer** goes through `showLayer` and
  `hideLayer`, and listens with `onVisibility`. It keeps no state of its own.
- **Anything that acts on the subject** chooses through `report.choose` and
  listens with `report.subscribe`.
- **Everything the reader can do, the agent can do** through the same
  interface, and the reverse.
- **Before adding a config key,** check whether an existing part, given one
  of these interfaces, already does it. Examples: a live layer with `when`
  rather than a map hook; a control with a range rather than a new widget.
- **Before building a capability,** check whether TiTiler, DuckDB, MapLibre,
  glen-harness or Plot already has it.
