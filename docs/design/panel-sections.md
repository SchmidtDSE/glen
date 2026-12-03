# Design decision: the layer panel's sections

**Status:** settled (2026-12-03).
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
| Settings | params, layer filter sliders, the time-series player, trajectory playback | `settings-section.js` |
| Charts | chart cards | `chart-renderer.js` |
| Map | basemap buttons, map-wide toggles (globe, hex grid), panel actions | `map-manager.js`, `panel-actions.js` |
| Layers | the layer list and its groups | `map-manager.js` |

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

## Left open

- The sheet's tabs (Layers, Legend, Chat). The Layers tab now holds four
  sections; renaming it, or giving charts their own tab, is a separate call.
- The panel-wide fold button ("−") on desktop sits on a row of its own. In the
  phone sheet it is hidden, since the sheet's detents and tabs do its job.
