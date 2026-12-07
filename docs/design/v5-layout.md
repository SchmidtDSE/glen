# Design proposal: v5 layout, one sidebar of tabs

**Status:** proposal (2026-12-07). Not settled.
**Tracking issue:** SchmidtDSE/glen#572 (step 5).
**Companion note:** `v5-blocks.md`, the configuration of subjects, sections
and cards. This note replaces `panel-sections.md`'s Map and Analysis views
when v5 ships.

## The problem

glen v4 has three layouts:

- **Floating:** the chat and the layer panel float over the map.
- **Sidebar, desktop:** the layer panel above the chat in one column,
  divided by a splitter.
- **Sidebar, phone:** a bottom sheet with Map, Analysis and Chat tabs
  (SchmidtDSE/glen#562).

The desktop sidebar gives each half too little room. With a dozen layers and
the chat's settings open, about four layer rows show, and the chat's settings
form fills most of the column. Charts and controls compete for the same
column through a second switch inside the panel (Map and Analysis). The
phone already solved this with tabs. No app in the fleet uses the floating
layout.

Two names are also wrong. The panel's "Map" view holds the basemap and the
layer list, not the map: the map is the main view, beside the sidebar.
"Analysis" holds the app's settings and charts, which glen-charts' pages call
their profile or report.

## The proposal

**One sidebar of tabs, beside the map, at every width.** On a phone the
sidebar is the bottom sheet, with the same tabs.

| Tab | Holds | Shown when |
|---|---|---|
| Layers | Basemap (the basemap buttons, globe, hex grid, upload and the panel's actions), then the layer groups | always |
| Report | Settings, then cards (charts today) | the app or the agent has put something there |
| Table | the subjects ranked (`v5-blocks.md`) | the app defines peers |
| Chat | the agent | the app has chat (`"chat": false` turns it off, SchmidtDSE/glen#576) |
| one per page | about, methods, data sources | the app lists pages |

- **The floating layout is removed.** `sidebar.enabled` is no longer read.
- **The splitter between layers and chat is removed,** and so is the chat's
  fold. Each tab has the sidebar's full height.
- **The panel's Map and Analysis switch is removed.** Its two views become
  the Layers and Report tabs.
- **"Map" becomes Basemap** as a section heading inside the Layers tab, and
  the tab is called Layers. The Layers heading inside it goes, so the layer
  groups sit directly under Basemap.
- **Wide tabs keep the map.** A tab may widen the sidebar, as a Table tab
  will; only a page tab may take the whole width.
- **The opening tab** is Chat when the app has chat, else Report when the app
  has settings or cards, else Layers. A tab the visitor picks is remembered
  for that page.

### The agent knows nothing about the layout

An agent tool says what it did ("added a Year slider for the fires layer"),
never where that is on the page. The page, not the agent, shows where things
landed:

- **Never switch tabs for the agent.** A tab that gained something while
  another is open gets a dot, as the Analysis switch does today for a new
  chart.
- **When the visitor opens that tab,** what arrived is brought into view:
  its group and section unfolded, scrolled to and highlighted for a moment.
  This keeps the useful half of SchmidtDSE/glen#570.
- **The placement words go.** `create_control`'s result no longer says
  "under the layer … in the Layers list". The agent's replies stop
  describing a layout that the tool descriptions would otherwise have to
  explain.

A later step can add a "Show" link under a tool call in the chat, made from
the tool's result by the chat window, so the agent still says nothing about
where.

## What this changes

| Module | Change |
|---|---|
| `layout-manager.js` | one sidebar builder; the floating builder, splitter and chat fold removed |
| `panel-sections.js` | views become tabs (`layers`, `report`, `chat`); `placementOf` removed; `revealInPanel` reveals when the tab opens |
| `mobile-sheet.js` | its own tab buttons removed; the sheet uses the sidebar's tabs |
| `map-manager.js` | Basemap heading; no placement in `create_control`'s result |
| `sidebar.css`, `style.css` | floating rules and the splitter removed; the tab bar |

The Table and page tabs come with the blocks in `v5-blocks.md`; this step
makes the bar they join.

## Open questions

1. **Does Settings belong on Report?** A layer's own controls stay under its
   row on Layers. App-wide settings change what the cards show, so they sit
   with them, but some apps' settings also drive live hex layers.
2. **Pages as tabs or as a menu?** Two or three pages fit as tabs; more need
   a "More" menu, or the header's nav as now.
