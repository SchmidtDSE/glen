# Design decision: the layer panel's sections

**Status:** settled (2026-12-03). In v5 its Map and Analysis views become the sidebar's Layers and Report tabs, and the Map section is called Basemap (SchmidtDSE/glen#572; `v5-layout.md`, proposed in SchmidtDSE/glen#575).
**Tracking issue:** SchmidtDSE/glen#559.

## The problem

The layer panel grew one feature at a time: the basemap buttons, the layer
list, the panel actions (globe, send to back, upload, export), then Settings
and charts (SchmidtDSE/glen#426). Each found its own place in one scroll
column, with no rule for how a section starts, ends or is set apart. On a
phone the panel is a bottom sheet whose "Layers" tab is that whole column,
and it read as one long list: a basemap row that looked like a setting, layer
group headings that looked like peers of Settings, and a tall chart between
the controls and the layers.

## The decision

The panel is made of named sections, in a fixed order, made by
`app/panel-sections.js`:

| Section | Holds | Made by |
|---|---|---|
| Settings | params; a layer's own controls only when the layer has no row | `settings-section.js` |
| Charts | chart cards | `chart-renderer.js` |
| Map | basemap buttons, map-wide toggles (globe, hex grid), panel actions | `map-manager.js`, `panel-actions.js` |
| Layers | the layer list and its groups; under each row, its controls and (on a phone) its legend | `map-manager.js` |

- **A plugin mounts into a named section.** It never appends to the panel
  itself. A new kind of thing gets a new named section here, in a deliberate
  place in the order, rather than finding a free spot.
- **The order is fixed,** whichever section is made first. Settings and Charts
  hide when they are empty.
- **Each section has a heading that folds it.** The fold is remembered per
  visitor and page (browser storage, best effort). A chart the agent draws
  unfolds Charts, so a new answer is never hidden.
- **A rule separates the sections.** It sits above a section whenever another
  section shows before it.
- **Two heading levels.** Section headings are small capitals. Layer group
  headings inside Layers are sentence case, one level down.
- **Toggles and actions look different.** A toggle (a button with
  `aria-pressed`) is filled when on and muted when off. An action (send to
  back, upload, export) is outlined, so it never looks like a toggle that is on.
- **A layer filter slider names its layer** when its label does not, and it
  shows only while that layer is on.

## Why Map is above Layers

SchmidtDSE/glen#559 first proposed Layers before Map. The panel actions were
moved above the layer list earlier because export, at the bottom of a long
list, scrolled out of sight and people could not find it (`panel-actions.js`).
That still holds, so Map stays above Layers. What made the layers hard to
reach on a phone was a tall chart, and folding Charts answers that.

## Views and tabs (2026-12-03, SchmidtDSE/glen#562)

The sections split into two views of the panel:

- **Map:** the Map and Layers sections, which act on the map.
- **Analysis:** Settings and Charts, the inputs and outputs of the app's queries.

A switch at the top of the panel, in the row with the panel's fold button, picks the view. On a phone the bottom sheet's tabs do it instead: **Map, Analysis, Chat**. These replace Layers, Legend and Chat, which dated from before charts and settings lived in the panel.

- **Analysis is offered only while it has something in it.** An app with no params and no charts has a Map view only, and two tabs on a phone.
- **The first view:** the visitor's last choice for the page, remembered. Without one, Analysis when the app itself puts params or charts there, since those are what such an app is for; otherwise Map.
- **A chart the agent draws** while Map is on show puts a dot on Analysis. It does not switch, because the visitor may be in the middle of something on the map.
- **A layer's own controls sit under its row** in the layer list, on every screen size: its filter slider, time-series player and trajectory playback. They act on that one layer. A layer with no row (`sidebar: false`) keeps its control in Settings, with a line naming the layer.
- **A layer's legend sits under its row on a phone,** as in a GIS table of contents, so there is no Legend tab. On a wider screen the legend stays on the map as well, where it is read against the map. A layer with no row keeps its legend on the map at every size.

## Left open

- The panel-wide fold button ("−") on desktop. It now shares its row with the view switch.
- Richer layer rows (what a layer is, its columns, a catalog link) are SchmidtDSE/glen#563.
