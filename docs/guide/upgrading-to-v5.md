# Upgrading to v5

v5 gives every app one layout: a sidebar of tabs beside the map, at every width (SchmidtDSE/glen#572). It also adds blocks an app writes in its config with no JavaScript: a report on a subject the reader chooses, a table that ranks every subject, and the app's own pages. This page lists what an app on v4 has to change, and what it may add.

An app pinned to a v4 tag keeps working as it is, because jsDelivr serves each tag unchanged. v4 fixes go to the `release-v4.x` branch. Move an app to v5 when you are ready to test it.

## Moving to the v5 tag

Most v4 apps need only the new tag. The converter moves every glen URL in a page already on glen core, and removes the floating layout's empty `<div id="menu"></div>`:

```bash
node scripts/convert-to-core.mjs index.html --ref v5.0.0 > index.new.html
```

`layers-input.json` and the deploy-time `config.json` need no change. Collections, plugins and their options, controls, charts and `"chat": false` work as in v4.

Then load the app at desktop and phone width and look at each tab.

## The layout

| v4 | v5 |
|---|---|
| A floating layout (`sidebar.enabled: false`) or a sidebar, with the layer list above the chat and a splitter between them | One sidebar of tabs at every width. `sidebar.enabled` is no longer read. |
| The layer panel's Map and Analysis views | The Layers and Report tabs |
| The Map section | The Basemap section, in the Layers tab |
| The chat's fold and `chat_title` | The Chat tab. `chat_title` is no longer read; `sidebar.title` heads the sidebar. |
| On a phone, the sheet's own tab buttons | The sidebar's tabs, in the sheet |
| The layer panel's fold button | Gone. Each section still folds by its heading. |

A page opens on Chat when the app has chat, else on Report when it has settings or cards, else on Layers. A tab the reader picks is remembered for that page. The agent never switches tabs. A tab that gains something while another is open, such as a chart the agent drew, gets a dot, and a tab with something still loading shows a spinner.

`sidebar.default_width` and `sidebar.title` work as before. See [Sidebar layout](./configuration#sidebar-layout).

### What to remove

- **`sidebar.enabled` and `chat_title`.** Neither is read, so both can go.
- **`<div id="menu"></div>` in `index.html`.** glen core no longer uses it, and the converter removes it. A page that still has it keeps working, because v5 hides it.
- **Custom CSS for the old layout.** Rules for these selectors no longer match anything: `#menu`, `#menu-toggle`, `.menu-header`, `.sidebar-splitter`, `#chat-section-header`, `#chat-section-toggle`, `.chat-collapsed`, `.has-chat-title`, `.panel-views`, `.panel-view` and `.sheet-tab`. An app that styled the floating panel should check its look on a preview.
- **Layout words in the app's prompt.** Tool results no longer say where things land ("under the layer … in the Layers list"), and an app's prompt should not either. The page shows where things are.

## What an app can add

Each of these is optional and written in `layers-input.json`. glen loads the code for one only when the config has it.

| Block | What it does | See |
|---|---|---|
| `tabs` | Renames any tab, such as `{ "table": "Ranking" }` | [Sidebar layout](./configuration#sidebar-layout) |
| `subject`, `sections`, `tokens` | A report on the Report tab: a subject the reader chooses by list, search or a click on the map, and sections of cards over SQL | [Report and table](./configuration#report-and-table) |
| `table` | The Table tab: every subject ranked by a score the reader re-weights, coloured on the map | [Table](./configuration#table) |
| `pages` | The app's own pages, such as About, Methods and Data, each a tab. A page with `"sources": true` lists the data sources. | [Pages](./configuration#pages) |

An app with a report has the export on unless it sets `"export": false`. The export starts with the report, then the chat's questions, and an app with no chat can export its report alone. See [Chat export](./configuration#chat-export).

These replace what a glen-charts explorer did beside a glen app. One page now holds the map, the chat, a report on one subject and the ranking of all subjects, from config and SQL alone. The [high-seas preview](https://schmidtdse.github.io/glen/preview/v5-report/high-seas/) is the bosl-high-seas map app and its EBSA explorer in one page, with the explorer's SQL unchanged.

A query that takes long to run is better made faster at its source, for example with a coarser H3 rollup of the data, than precomputed into files beside the app.
