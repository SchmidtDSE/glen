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

**The rule for rerunning:** expand the template again and rerun when the
result differs (`Report._run`, live hex layers). Checking which token names
changed misses a token nested inside a config token.

### 2. `when`

When a part applies.

**One matcher:** `matchesWhen(when, params, values, context)` in
`app/params.js`. It covers the controls' values, the subject's `kind` and
`tab` (the context), and `not`. `report.applies(item)` adds the report's own
rules on top, such as a subject tab without its own subject and uploaded
groups.

**The rule:** a part either calls `report.applies` or passes the bus's
context. Leaving the context out makes `kind` and `tab` always hold.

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
| Live hex layers (`app/live-hex.js`) | report's (#664) | `report.applies` (#664) | one path | rebuilt when its SQL changes |
| Subject outlines and their filters | report's | — | one path (layer kinds) | follows |
| Layer kinds (`wireLayerKinds`) | — | — | one path | follows |
| **Charts** (`render_chart`, configured `charts`) | **controls only** | **no context** | — | **no** |
| **Layer filters** (`param_filters`, `default_filter` tokens) | **controls only** | controls only | — | **no** |
| **Imagery date window** | **controls only** | — | one path | **no** |
| Agent: `add_hex_tile_layer` with `sql` | report's | — | one path | follows |
| **Agent: `render_chart` with `sql`** | **controls only** | — | — | **no** |
| **Agent: `query`** | **none** | — | — | **no** |
| Agent: `choose_subject`, `show_layer` | — | — | one path | `report.choose` |
| Plugins (`ctx.query`, `ctx.callTool`) | code calls `report.tokens()` itself | — | one path | `report.subscribe` |

The parts in bold are the seams that remain.

## The seams, and what fixes them

1. **One token source and one `when` for every part that runs SQL**
   (SchmidtDSE/glen#667). Charts, layer filters and imagery read the
   controls' tokens alone. Charts match `when` without the subject's kind
   and tab. The fix is `ctx.tokens()` and `ctx.applies(when)`, given to every
   part, and the rerun rule above. `live-hex.js` then drops its own copy of
   that logic.
2. **The agent's SQL tools take the same tokens** (SchmidtDSE/glen#668).
   Today `add_hex_tile_layer` expands the report's tokens, `render_chart` the
   controls' and `query` none. The agent can't say `{{CELLS}}` for the chosen
   subject, though the report holds it. The fix: every glen tool that takes
   SQL expands `ctx.tokens()`, and `get_map_state` names the tokens bound,
   without their values.
3. **One set of figure types and one runner** (SchmidtDSE/glen#669). Report
   cards and charts are two implementations of "SQL, tokens and `when` make a
   figure, rerun on change". They share only the bar chart. A report can't
   have a line chart, and a configured chart can't be a number. The direction
   is one card registry and one runner.
4. **New parts in flight.** SchmidtDSE/glen#651's `when: {section}` goes into
   the one matcher's context, and a measure's map is a live hex layer with
   that `when`, not a new hook. SchmidtDSE/glen#626's number control is an
   ordinary control, with a range and a base read from a query.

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
