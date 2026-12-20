# Subject tabs: kinds of subject grouped into sidebar tabs

**Status:** proposed (2026-12-19), built on the `subject-tabs` branch.
**Tracking issue:** SchmidtDSE/glen#627.
**Companion notes:** `v5-subjects.md` (kinds of subject and the region),
`v5-layout.md` (the sidebar of tabs).

## The problem

global-30x30 folds its IUCN species explorer into its main app. After Map of
Life, the reader comes in one of two ways: a **species**, found by search
among 98,000, or a **region**, which is the World, a country, a province, a
protected area or a drawn area. The two are alternatives. Their sections
share nothing: a species has Protection, Habitat, Climate and Records, and a
region has Protection, Threatened species, People, Ecosystems and Carbon.

In v5.7.0 the Explore tab shows every kind of subject in one row of buttons,
so Species sits beside World, Country, Province, Protected area and Your area
as six equal choices, which hides the two ways in. A plugin's tab
(`ctx.addTab`) is an empty pane and cannot hold a second report.
SchmidtDSE/glen#632 keeps a kind's sections, menu chips and controls to that
kind. The two ways in still share one row of buttons.

## The decision

**A subject may group its kinds into tabs.** Each group is a sidebar tab in
place of Explore, and one report serves them all.

```json
"subject": {
  "tabs": [
    { "id": "species", "label": "Species", "kinds": ["species"] },
    { "id": "region", "label": "Region", "kinds": ["country", "province", "pa", "area"], "region": true }
  ],
  "region": { "id": "world", "label": "World", "cells": "…" },
  "kinds": [ … ]
}
```

- Every kind is in exactly one tab. `region: true` puts the region in that
  tab, and is required on one tab when the subject has a region.
- A tab's id must not be a sidebar tab's (`layers`, `report`, `table`,
  `chat`) or a plugin's. The ids are what `sidebar.open` and the remembered
  tab use, and labels may be used in `sidebar.open` too, as for any tab.
- The tabs take Explore's place in the tab bar, in their order. Each tab
  shows the Explore view (picker, settings, report, charts). An app with no
  `subject.tabs` keeps one Explore tab, so every app today is unchanged.

### One subject

There is still one subject at a time. The link (`?subject=species:12520`),
`choose_subject`, the export and the Table tab work as before.

- **The subject's tab is the one whose kinds hold it.** A subject chosen
  anywhere (the picker, a link, a map click, the agent, a row in a section
  that names a species) moves to its tab. When a subject tab is on show, the
  page shows the subject's tab. When another tab is on show (View, Table,
  Chat), the page stays there and the subject's tab gets a dot. This keeps
  `v5-layout.md`'s rule that the agent never switches tabs: the reader is
  never taken from the chat or the map. Switching between two subject tabs
  only follows the report's own subject.
- **A link that names a subject opens on its tab** (SchmidtDSE/glen#665).
  Whoever sent the link chose the subject for the reader to see, so the page
  opens on the subject's tab, in place of the app's `sidebar.open`. As with
  `sidebar.open`, a tab the reader chose on that page before still wins. Only
  the link's subject does this: a subject chosen later, by anyone, never moves
  the reader.
- **Opening a subject tab brings back its last subject.** The Region tab
  opens on the region chosen there last, else the region (World). A Species
  tab that has had no species shows its search and nothing else, and the
  subject stays as it was until the reader picks a species. Back and forth
  between the tabs loses no choice, and the link always names a subject.

### What a tab shows

- **The picker:** the tab's own kinds, and the region in the region's tab.
  No kind buttons when the tab has one kind.
- **Sections, menu chips and kind-bound controls** (SchmidtDSE/glen#632)
  only while the subject is in the tab. A tab with no subject of its own
  shows the picker and controls bound to no kind, runs no section's query,
  and its Save report button is off.

## Not in this note

- A table row that chooses a subject in the other tab
  (`"choose": {"kind": "species", "id": "id_no"}`). global-30x30 does this in
  its own card code with `ctx.report.choose()`, which needed
  SchmidtDSE/glen#628. A card option can come later if a second app wants
  one.
- Tabs inside a report, the IUCN app's Protection, Habitat and Projection
  (`v5-subjects.md`, open question 2). The section menu covers them.

## What this changes

| Module | Change |
|---|---|
| `report-config.js` | reads and checks `subject.tabs` |
| `report.js` | `tab`, `tabOf(kind)` and `openTab(id)`; the picker, sections, menu and controls' kind keep to the tab; each tab's last subject remembered |
| `sidebar-tabs.js` | `splitView(view, tabs)` puts several buttons in one view's place; `followView(view, tab)` moves to the subject's tab when that view is on show, else marks it |
| `core/report.js` | splits Explore for a subject with tabs, opens a tab's subject when the reader opens it, and follows the subject |
