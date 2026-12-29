/**
 * report.js — glen core's report (SchmidtDSE/glen#572): an app with a
 * `subject` or `sections` in its config gets them on the Report tab, the
 * subjects' outlines on the map and the `choose_subject` tool. The code loads
 * only for such an app (core/main.js). See docs/design/v5-blocks.md.
 *
 *   "subject": {
 *     "label": "EBSA", "plural": "EBSAs", "pick": ["map", "search"],
 *     "list": { "file": "sql/list.sql" },      id, name and a box (xmin, ymin, xmax, ymax)
 *     "cells": "SELECT h0, h8 FROM … WHERE id = '{{ID}}'",
 *     "boundary": { "url": "https://…/ebsa.pmtiles", "source_layer": "ebsa", "id_prop": "GLOBAL_ID" },
 *     "default": "WC_13"
 *   },
 *   "sections": ["sections/protection.json", …],
 *   "tokens": { "SOURCE": "s3://…" }
 *
 * A subject may have kinds and a region (docs/design/v5-subjects.md):
 *
 *   "subject": {
 *     "label": "Area",
 *     "region": { "id": "CA", "label": "California", "cells": "SELECT DISTINCT h0, h8 FROM …" },
 *     "kinds": [
 *       { "id": "county", "label": "Counties", "singular": "County", "pick": ["map", "search"],
 *         "list": "…", "cells": "… '{{ID}}'", "boundary": { … } },
 *       …
 *     ]
 *   }
 *
 * The link keeps the chosen subject: `?subject=<id>` for a subject of one
 * kind, `?subject=<kind>:<id>` for one of several, and nothing for the region.
 * With `report.section_menu`, `?sections=a,b` keeps the sections on show
 * when the reader turned some off (`none` for none).
 *
 * The export (glen-harness's) puts the chosen subject's sections and the
 * ranking before the chat's questions (app/report-export.js). An app with no
 * chat gets an Export report button of its own.
 */

import { loadReport, subjectBounds, isShapePick, checkWhen, layerFindQueries, REGION } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { scopeOf } from '../app/scope.js';
import { bindParamBases } from '../app/param-base.js';
import { updateLink, linkParams } from '../app/link-state.js';
import { glenStylesheets } from './boot.js';
import { sidebarHooks } from '../app/layout-manager.js';
import { TAB_EVENT } from '../app/sidebar-tabs.js';
import { rewriteHref, DEFAULT_S3_SOURCES } from '../app/stac-details.js';
import { loadExportBuilder } from './chat.js';
import { exportOn } from './export-parts.js';

/** The link key that holds the chosen subject. */
export const SUBJECT_LINK_KEY = 'subject';

/** The link key that holds the sections on show, when the reader turned some off. */
export const SECTIONS_LINK_KEY = 'sections';

/** The link's value for the sections on show: none when all are, `none` for none; in one-at-a-time mode the one on show. */
export function sectionsLinkValue(report, ids) {
    // one at a time: the section on show, unless it is the first
    if (report.oneAtATime?.()) return ids[0] && ids[0] !== report.menuSections()[0]?.id ? ids[0] : null;
    if (ids.length === report.menuSections().length) return null;
    return ids.length ? ids.join(',') : 'none';
}

/** The section ids a link's value names, or null when it names none of the menu's. */
export function parseSectionsLink(report, value) {
    if (value == null) return null;
    if (value === 'none') return [];
    const known = new Set(report.menuSections().map(s => s.id));
    const ids = String(value).split(',').map(x => x.trim()).filter(x => known.has(x));
    return ids.length ? ids : null;
}

/** The link key that holds the table's scoring, when the reader changed it. */
export const RANK_LINK_KEY = 'rank';

/** Whether an app's config has a report. */
export function hasReportConfig(config) {
    return Boolean(config?.subject || config?.sections?.length);
}

/**
 * Of the outlines under a click, the one the reader most likely means: where
 * outlines overlap, the small one inside (SchmidtDSE/glen#647). The tiles'
 * own area decides when the boundary names it (`area_prop`); otherwise the
 * listed subjects' boxes; otherwise the outline drawn on top, which MapLibre
 * gives first. Tile geometry cannot decide: a large outline is clipped at the
 * tile's edge and can look small.
 * @param {{id: string, properties?: Object}[]} features - the outlines under the click, top first
 * @param {Object} [opts]
 * @param {Object[]} [opts.rows] - the kind's listed subjects, with their boxes
 * @param {string|null} [opts.areaProp] - the tiles' area property
 * @returns {string|null} the chosen outline's id
 */
export function pickOutline(features, { rows = [], areaProp = null } = {}) {
    if (!features?.length) return null;
    const smallest = (measure) => {
        let best = null, least = Infinity;
        for (const f of features) {
            const a = measure(f);
            if (Number.isFinite(a) && a < least) { best = f; least = a; }
        }
        return best;
    };
    const byArea = areaProp && smallest(f => (f.properties?.[areaProp] == null ? NaN : Number(f.properties[areaProp])));
    if (byArea) return byArea.id;
    const byBox = smallest(f => {
        const b = subjectBounds(rows.find(r => r.id === String(f.id)));
        return b ? (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) : NaN;
    });
    return (byBox || features[0]).id;
}

/**
 * The collection's table of a layer's features: a Parquet asset with the
 * `data` role, not a hex asset, whose `table:primary_key` is the layer's id
 * property, or which has that column. Its path as the query server reads it.
 * @returns {{path: string, columns: Object[]}|null}
 */
export function featureTable(dataset, layerKey, idProp, s3Sources = []) {
    const assets = Object.entries(dataset?.stac?.assets || {});
    const isTable = ([k, a]) => k !== layerKey && /parquet/i.test(a?.type || a?.href || '') && [].concat(a.roles || []).includes('data')
        && !a['h3:native_resolution'] && !(a['table:columns'] || []).some(c => c.name === 'h0')
        && (a['table:columns'] || []).some(c => c.name === idProp);
    const candidates = assets.filter(isTable);
    const keyed = candidates.find(([, a]) => [].concat(a['table:primary_key'] ?? []).map(String).includes(idProp));
    const [, asset] = keyed || candidates[0] || [];
    if (!asset?.href) return null;
    let href = asset.href;
    try { href = new URL(asset.href, dataset.url).href; } catch { /* an s3:// href stays as given */ }
    href = rewriteHref(href, [...(Array.isArray(s3Sources) ? s3Sources : []), ...DEFAULT_S3_SOURCES]);
    return { path: href, columns: asset['table:columns'] || [] };
}

/**
 * A layer kind's outlines, cells and resolution, from the View layer it
 * names and its collection's hex asset (SchmidtDSE/glen#648). The layer's
 * tiles are the outlines, drawn by the View layer itself, so the report adds
 * only the chosen feature's line and the click. With `cells: { asset,
 * column }`, the subject's cells are `subject.layer_cells` with `{{HEX}}`
 * (the asset's path) and `{{H3_COLUMN}}` (its native resolution's column)
 * filled in, and `{{ID_FILTER}}` left for the subject; the resolution is
 * also `{{RES}}`.
 * @param {Object} kind - a kind from loadReport, changed in place
 * @param {Object} catalog - glen core's PortolanCatalog
 * @param {Object} [opts]
 * @param {string|null} [opts.layerCells] - subject.layer_cells
 * @param {Object[]} [opts.s3Sources] - the app's https → s3 path rules
 * @returns {string|null} what is wrong, or null
 */
export function resolveLayerKind(kind, catalog, { layerCells = null, s3Sources = [] } = {}) {
    const layer = catalog?.layers?.get(kind.layer);
    if (!layer || layer.kind !== 'vector' || layer.geojson || !layer.url) {
        return `Subject kind "${kind.id}" names the layer "${kind.layer}", which is not one of the app's PMTiles layers.`;
    }
    // the catalog may say which property is a feature's id and which hex asset
    // holds its cells; the kind's own id_prop and cells win (SchmidtDSE/glen#648)
    const dataset = catalog.datasets?.get(layer.datasetId);
    const tiles = dataset?.stac?.assets?.[layer.assetKey] || {};
    const primary = [].concat(tiles['table:primary_key'] ?? []);
    kind.id_prop ??= primary.length === 1 ? String(primary[0]) : null;
    if (!kind.id_prop) return `Subject kind "${kind.id}" names the layer "${kind.layer}" but no id_prop, and the layer's asset gives no table:primary_key.`;
    const hex = tiles['glen:hex'];
    if (!kind.cells && !kind.cells_asset && hex?.asset) kind.cells_asset = { asset: String(hex.asset), column: '' };
    if (kind.cells_asset && !kind.cells_asset.column) {
        kind.cells_asset.column = String((hex?.asset === kind.cells_asset.asset && hex.key) || kind.id_prop);
    }
    if (kind.cells_asset && !layerCells) return `Subject kind "${kind.id}" takes its cells from the asset "${kind.cells_asset.asset}": give subject.layer_cells, the query that reads them.`;
    kind.boundary = {
        url: layer.url,
        source_layer: layer.sourceLayer,
        id_prop: kind.id_prop,
        outline: false,
        ...(kind.area_prop && { area_prop: kind.area_prop }),
        ...(kind.boundary?.style && { style: kind.boundary.style }),
    };
    kind.id_column = { column: kind.id_prop, type: layer.fields?.[kind.id_prop] || null };
    // the collection's table of the same features finds one by id or name (SchmidtDSE/glen#678)
    if (!kind.lookup && !kind.search) {
        const table = featureTable(dataset, layer.assetKey, kind.id_prop, s3Sources);
        kind.find = table ? layerFindQueries(kind, table) : null;
    }
    if (!kind.cells_asset) return null;
    const { asset: key, column } = kind.cells_asset;
    const asset = dataset?.stac?.assets?.[key];
    if (!asset?.href) return `Subject kind "${kind.id}": the collection of the layer "${kind.layer}" has no asset "${key}".`;
    const res = asset['h3:native_resolution'];
    if (!Number.isInteger(res)) return `Subject kind "${kind.id}": the asset "${key}" gives no h3:native_resolution.`;
    let href = asset.href;
    try { href = new URL(asset.href, dataset.url).href; } catch { /* an s3:// href stays as given */ }
    href = rewriteHref(href, [...(Array.isArray(s3Sources) ? s3Sources : []), ...DEFAULT_S3_SOURCES]);
    const col = (asset['table:columns'] || []).find(c => c.name === column);
    kind.cells = String(layerCells || '')
        .replaceAll('{{HEX}}', href.replace(/'/g, "''"))
        .replaceAll('{{H3_COLUMN}}', `h${res}`);
    kind.res ??= res;
    kind.id_column = { column, type: col?.type || null };
    return null;
}

/** Whether a kind's outlines show while `kind` is on show: its own, or the region's map pick. */
export function outlinesShown(report, kind, shown = report.kind) {
    return shown === kind || (shown === REGION && report.spec.subject?.region?.map_kind === kind);
}

/** The link's value for a subject: none for the region, `kind:id` among several kinds. */
export function subjectLinkValue(report, row) {
    if (!row || row.kind === REGION) return null;
    // An uploaded area lives in the page, not in a link. A drawn one is under
    // `drawn` (core/plugins/draw.js), and this says that it is the subject.
    const shape = isShapePick(report.kindOf(row.kind)?.pick);
    if (shape && !report.shape?.drawn) return null;
    const id = shape ? 'drawn' : row.id;
    const several = report.kinds.length > 1 || Boolean(report.spec.subject?.region);
    return several ? `${row.kind}:${id}` : id;
}

/**
 * What the page shows for a subject, from the config: each section's label
 * and blurb, with the kinds it shows for where not every kind
 * (SchmidtDSE/glen#684), so the agent knows what choosing one gives.
 */
function sectionWords(report, kindIds) {
    const parts = [];
    for (const section of report.spec.sections || []) {
        if (!section.label) continue;
        const kinds = report.kindsOfSection(section);
        if (!kinds.length) continue;
        // the blurb's first sentence, and the kinds named the shorter way
        const blurb = String(section.blurb || '').trim().replace(/\s+/g, ' ').split(/\.\s+(?=[A-Z])/)[0].replace(/[.\s]+$/, '');
        const others = kindIds.filter(k => !kinds.includes(k));
        const forKinds = !others.length ? '' : others.length < kinds.length ? ` (not ${others.join(', ')})` : ` (${kinds.join(', ')})`;
        parts.push(`${section.label}${forKinds}${blurb ? `: ${blurb}` : ''}`);
    }
    return parts.length ? ` The page shows these sections for it: ${parts.join('; ')}.` : '';
}

/** The `choose_subject` tool. */
export function createChooseSubjectTool(report, { settle = {} } = {}) {
    const s = report.spec.subject;
    const label = s.label;
    const kinds = report.kinds;
    const several = kinds.length > 1 || Boolean(s.region);
    const kindIds = [...(s.region ? [REGION] : []), ...kinds.map(k => k.id)];
    // with subject tabs, two kinds of one plural are told apart by their tab (SchmidtDSE/glen#683)
    const tabWords = (kind) => {
        const t = report.tabs?.find(x => x.id === report.tabOf(kind));
        return t ? `, ${t.label || t.id} tab` : '';
    };
    const kindWords = [...(s.region ? [`${REGION} (${s.region.name}${tabWords(REGION)})`] : []), ...kinds.map(k => `${k.id} (${k.plural}${tabWords(k.id)})`)].join(', ');
    return {
        name: 'choose_subject',
        description: `Choose the ${label} the page reports on, by its name or id. ` +
            (several ? `The kinds are ${kindWords}; without a kind every kind's list is searched. ` : '') +
            (s.region ? `With no area chosen the page reports on ${s.region.name}. ` : '') +
            `Returns the ${label} and its numbers in each section, with percentiles among all ${s.plural} where the page ranks them, once the sections have run, which may take a minute. ` +
            `A name that matches several returns the candidates instead.` +
            sectionWords(report, kindIds),
        inputSchema: {
            type: 'object',
            properties: {
                subject: { type: 'string', description: `The ${label}'s name, part of its name, or its id.` },
                ...(several && { kind: { type: 'string', enum: kindIds, description: `The kind of ${label} to search.` } }),
            },
            required: ['subject'],
        },
        async execute({ subject, kind } = {}) {
            if (kind && !kindIds.includes(kind)) return { success: false, error: `No kind "${kind}". Give one of ${kindIds.join(', ')}.` };
            let found = report.choose(subject, { source: 'agent', kind: kind || null });
            // a kind found by search asks its server
            if (found.promise) found = await found.promise;
            if (found.superseded) return { success: false, error: 'The reader chose another subject while this one was being found; it was not changed.' };
            const words = kind && kind !== REGION ? report.kindOf(kind).plural : s.plural;
            if (found.pending) {
                // the list is still loading: wait for it, then choose (SchmidtDSE/glen#675)
                await report.whenListed(kind && kind !== REGION ? kind : null);
                found = report.choose(subject, { source: 'agent', kind: kind || null });
                if (found.promise) found = await found.promise;
                if (found.superseded) return { success: false, error: 'The reader chose another subject while this one was being found; it was not changed.' };
            }
            if (found.pending) return { success: false, error: `The list of ${words} could not be loaded.` };
            if (found.error) return { success: false, error: found.error };
            if (!found.row) {
                if (!found.matches.length) return { success: false, error: `No ${label} matches "${subject}".` };
                const kindOf = (m) => (several ? `, ${report.kindOf(m.kind)?.singular || m.kind}` : '');
                return { success: false, error: `"${subject}" matches several: ${found.matches.map(m => `${m.name} (${m.id}${kindOf(m)}${m.label ? `: ${m.label}` : ''})`).join('; ')}. Give one of these.` };
            }
            // the sections run for the agent whether or not the reader can see them
            const done = await report.settled(settle);
            return {
                success: true,
                ...report.describe(),
                ...(!done && { note: `Some sections are still running. Call choose_subject again with the same ${label} to read them; it does not start them again.` }),
            };
        },
    };
}

/** The `get_ranking` tool, over the Table tab's scores. */
export function createRankingTool(table, spec) {
    const plural = spec.subject?.plural || 'rows';
    const sections = (table.spec.sections || spec.sections.map(s => s.id));
    return {
        name: 'get_ranking',
        description: `Rank the ${plural} by their overall score, or by one section's score, with the weights the reader has set. ` +
            `Scores are percentiles among the ${plural} ranked (0–100, higher is better). ` +
            `Returns the top or bottom rows with each section's score.` +
            (table.spec.area ? ` When the reader has limited the table to an area, only the ${plural} inside are ranked, and the result names the area.` : ''),
        inputSchema: {
            type: 'object',
            properties: {
                section: { type: 'string', enum: sections, description: 'Rank by this section\'s score instead of the overall score.' },
                order: { type: 'string', enum: ['top', 'bottom'], description: 'The highest scores first (top), or the lowest (bottom).' },
                limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many rows to return; 10 when not given.' },
                ...(table.spec.scope && { scope: { type: 'boolean', description: `true to rank only the ${table.spec.scope.label} ${plural}, false to rank all; the reader's choice when not given.` } }),
            },
        },
        async execute(args = {}) {
            const res = table.describe({ section: args.section || null, order: args.order || 'top', limit: args.limit, scope: args.scope ?? null });
            if (res.loading && !res.rows) return { success: false, error: `The ${plural}' scores are still loading. Try again in a moment.` };
            return { success: true, ...res };
        },
    };
}

/**
 * Build the report for an app that has one.
 * @param {Object} ctx - the plugin context
 * @param {Object} [opts]
 * @param {string} [opts.base] - the config's URL, for its files
 * @param {(url: string) => Promise<string>} [opts.fetchText]
 * @returns {Promise<Report|null>}
 */
/**
 * Fetch the report's config and its SQL files, ahead of startReport(), while
 * glen core still loads the catalog and map.
 */
export function prepareReport(config, { base = document.baseURI, fetchText = defaultFetchText } = {}) {
    const p = loadReport(config, { base, fetchText });
    p.catch(() => {});   // startReport() reports a failure
    return p;
}

export async function startReport(ctx, { base = document.baseURI, fetchText = defaultFetchText, spec: prepared = null } = {}) {
    const spec = await (prepared || loadReport(ctx.config, { base, fetchText }));
    // number formats for the whole app ({ "pct_decimals": 1 })
    if (ctx.config.format && typeof ctx.config.format === 'object') {
        const { setFormatOptions } = await import('../app/chart-format.js');
        setFormatOptions(ctx.config.format);
    }
    if (!spec.subject && !spec.sections.length) return null;
    const pane = document.getElementById(ctx.layout?.menuMountId || '');
    if (!pane) throw new Error('the page has no layer panel for the report');
    // An uploaded file is stored on the query server when it stores uploads
    // (SchmidtDSE/geo-query#586); asked at the upload, as the SQL plugin may
    // set ctx.uploadTable after the report starts.
    const uploadTable = (text) => (ctx.uploadTable ? ctx.uploadTable(text) : null);
    for (const k of spec.subject?.kinds || []) {
        if (!k.layer) continue;
        const problem = resolveLayerKind(k, ctx.catalog, { layerCells: spec.subject.layer_cells, s3Sources: ctx.config?.s3_sources });
        if (problem) console.warn(`[report] ${problem}`);
    }
    // a control's `when` may name a subject tab too; the controls plugin cannot check it
    for (const p of ctx.params?.params || []) {
        try { checkWhen(p.when, spec.subject, `Control "${p.id}"`); } catch (err) { console.warn(`[report] ${err.message}`); }
    }
    const report = new Report({ spec, query: ctx.query, params: ctx.params || null, pane, extensions: ctx.reportExtensions || null, uploadTable });
    ctx.report = report;
    scopeOf(ctx).setReport(report);
    // Shows the kind on show's outlines and hides the others' (set below)
    let showOutlines = () => {};

    if (spec.subject) {
        ctx.tools.registerLocal(createChooseSubjectTool(report));
        ctx.map?.addStateSection?.('subject', () => (report.current ? { id: report.current.id, name: report.current.name, ...(report.current.kind && { kind: report.current.kind }) } : null));
        // Each kind's outlines; only the kind on show is drawn and clickable.
        const outlines = new Map();
        const kinds = report.kinds.filter(k => k.boundary);
        // A layer kind's outlines are its View layer (SchmidtDSE/glen#648): they
        // choose a subject only while the report is on show, so a click in View
        // keeps the layer's own popup.
        const reportOnShow = () => {
            const active = sidebarHooks.tabs?.active;
            return !active || active === 'report' || (report.tabs || []).some(t => t.id === active);
        };
        const shownNow = (id, kind = report.kind) => outlinesShown(report, id, kind) && (!report.kindOf(id)?.layer || reportOnShow());
        if (kinds.length && ctx.map?.map) {
            ctx.map.ready.then(async () => {
                const { addSubjectBoundary, expandFilter, filterUsesTokens } = await import('../app/subject-map.js');
                // a boundary filter may use the report's tokens, and follows them (SchmidtDSE/glen#600)
                const filterOf = (k) => (k.boundary.filter ? expandFilter(k.boundary.filter, report.tokens()) : null);
                const followers = [];
                for (const k of kinds) {
                    const filter = filterOf(k);
                    // a layer kind draws over its View layer's own source
                    const boundary = k.layer ? { ...k.boundary, source: ctx.map.map.getLayer?.(`layer-${k.layer}`)?.source } : k.boundary;
                    const o = addSubjectBoundary(ctx.map.map, boundary, {
                        key: k === report.kinds[0] ? null : k.id,
                        filter,
                        // the same path a link and the agent take: a list kind finds the id
                        // in its rows, a search kind asks its lookup query (SchmidtDSE/glen#647)
                        onPick: (features) => {
                            const id = pickOutline(features, { rows: report.rowsOf(k.id), areaProp: k.boundary.area_prop || null });
                            if (id) report.choose(id, { kind: k.id, source: 'map', properties: features.find(f => f.id === id)?.properties || null });
                        },
                    });
                    o.show(shownNow(k.id));
                    o.select(report.current?.kind === k.id ? report.current.id : null);
                    outlines.set(k.id, o);
                    if (filterUsesTokens(k.boundary.filter)) followers.push({ k, o, last: JSON.stringify(filter) });
                }
                if (followers.length) {
                    const refilter = () => {
                        for (const f of followers) {
                            const next = filterOf(f.k);
                            const key = JSON.stringify(next);
                            if (key === f.last) continue;
                            f.last = key;
                            f.o.setFilter(next);
                        }
                    };
                    ctx.params?.subscribe?.(refilter);
                    report.subscribe(refilter);
                }
                ctx.repaintTable?.();
            }).catch(err => console.error('[report] Subject outlines failed:', err));
        }
        if (report.shapeKinds.length) wireShapes(ctx, report);
        showOutlines = (kind = report.kind) => {
            for (const [id, o] of outlines) o.show(shownNow(id, kind));
        };
        report.onKind(showOutlines);
        if (report.kinds.some(k => k.layer)) document.addEventListener(TAB_EVENT, () => showOutlines());
        report.subscribe((row, { source }) => {
            for (const [id, o] of outlines) o.select(row?.kind === id ? row.id : null);
            // A click on the map keeps the view; a link that gives one keeps it too.
            const keepView = source === 'map' || (source === 'start' && linkParams().has('map'));
            if (!keepView) fitMap(ctx.map?.map, row);
            updateLink({ [SUBJECT_LINK_KEY]: subjectLinkValue(report, row) });
        });
    }
    if (report.tabs) wireSubjectTabs(report);
    if (ctx.config.table && spec.sections.length) {
        try {
            await startTable(ctx, report, ctx.config.table, pane);
        } catch (err) {
            console.error('[report] Table failed; continuing without it:', err);
        }
    }
    // one at a time: which of the report's sections the reader sees (SchmidtDSE/glen#651)
    if (report.oneAtATime?.()) ctx.map?.addStateSection?.('report_section', () => {
        const id = report.shownSections()[0];
        const sec = report.spec.sections.find(x => x.id === id);
        return sec ? { id, label: sec.label } : null;
    });
    ctx.reportExport = createReportExport(ctx, report);
    // one button saves the report, chat or no chat; the chat's own export
    // is the same document with the questions after it
    if (exportOn(ctx.config)) mountReportExport(ctx, report);
    const shown = parseSectionsLink(report, linkParams().get(SECTIONS_LINK_KEY));
    if (shown) report.showSections(shown, { source: 'start' });
    report.onSections((ids) => updateLink({ [SECTIONS_LINK_KEY]: sectionsLinkValue(report, ids) }));
    const initial = linkParams().get(SUBJECT_LINK_KEY);
    report.start({ initial });
    // controls that start from a value of the subject's (SchmidtDSE/glen#626)
    bindParamBases(report, scopeOf(ctx));
    // start() sets the link's kind and tab before it waits for any list
    if (initial) openLinkedSubject(report);
    if (spec.subject && ctx.map?.onVisibility) wireLayerKinds(ctx.map, report);
    if (report.kinds.some(k => k.layer && k.name) && ctx.map?.map) ctx.map.ready.then(() => nameFromTiles(ctx.map.map, report));
    // start() sets the first kind without telling onKind. Outlines the map
    // drew while the Table was starting were shown for no kind, so hidden,
    // and could not be clicked.
    showOutlines();
    return report;
}

/**
 * A layer kind's subject chosen with no feature to read (a link, the agent)
 * is named by its kind's `name` template once the map has the feature's
 * tiles (SchmidtDSE/glen#662). The map's loaded tiles are looked through
 * whenever it goes idle, until that subject is named or another is chosen;
 * a subject chosen by a click is named already.
 */
export function nameFromTiles(map, report) {
    let done = null;
    const keyOf = (c) => `${c.kind}:${c.id}`;
    const check = () => {
        const c = report.current;
        const k = c && report.kindOf(c.kind);
        if (!k?.layer || !k.name || !k.boundary || done === keyOf(c)) return;
        const source = map.getLayer?.(`layer-${k.layer}`)?.source;
        if (!source) return;
        const [f] = map.querySourceFeatures?.(source, {
            sourceLayer: k.boundary.source_layer,
            filter: ['==', ['to-string', ['get', k.boundary.id_prop]], c.id],
        }) || [];
        if (!f) return;
        done = keyOf(c);
        report.nameFromFeature(c.kind, c.id, f.properties);
    };
    map.on('idle', check);
    report.subscribe((row, { source }) => {
        if (row && source === 'map') done = keyOf(row);
        check();
    });
    check();
}

/**
 * A layer kind and its View layer go through the map's one path for turning
 * layers on and off (SchmidtDSE/glen#657), so View, the report's picker and
 * the agent cannot disagree:
 * - choosing the kind shows its layer, which is raised to the top;
 * - showing the layer by any route (its checkbox, the agent, a link) shows the
 *   kind in its tab's picker, and leaves the subject as it is;
 * - hiding the layer of the kind a tab shows moves that tab to the topmost
 *   layer kind still on, else to the subject's own kind, else the tab's first.
 * Leaving a kind turns nothing off, and the report keeps no record of which
 * layers it turned on.
 * @param {Object} mapManager - showLayer, layers, onVisibility, visibleTopDown
 * @param {Object} report
 */
export function wireLayerKinds(mapManager, report) {
    const layerKinds = report.kinds.filter(k => k.layer && k.boundary);
    if (!layerKinds.length) return;
    const showKindLayer = (kind) => {
        const k = report.kindOf(kind);
        if (k?.layer && mapManager.layers?.get(k.layer)?.visible === false) mapManager.showLayer(k.layer);
    };
    report.onKind(showKindLayer);
    showKindLayer(report.kind);   // start() chose it without telling onKind: a link's layer kind
    mapManager.onVisibility((layerId, visible) => {
        const mine = layerKinds.filter(k => k.layer === layerId);
        if (visible) {
            for (const k of mine) report.showKind(k.id);
            return;
        }
        for (const k of mine) {
            const tab = report.tabOf(k.id);
            if (report.kindInTab(tab) !== k.id) continue;
            const inTab = layerKinds.filter(o => report.tabOf(o.id) === tab);
            const topLayer = mapManager.visibleTopDown?.([...new Set(inTab.map(o => o.layer))])?.[0];
            const subjectKind = report.current?.kind;
            const next = inTab.find(o => o.layer === topLayer)?.id
                ?? (subjectKind != null && subjectKind !== k.id && report.tabOf(subjectKind) === tab ? subjectKind : null)
                ?? report.firstKind(tab);
            if (next != null && next !== k.id) report.showKind(next);
        }
    });
}

/** Whether the report has something to export: a chosen subject in the tab on show, or no subject to choose. */
export function reportReady(report) {
    return Boolean(report && (report.current || !report.spec.subject) && report.subjectInTab?.() !== false);
}

/**
 * A subject's tabs in the sidebar (SchmidtDSE/glen#627): one button per tab
 * in Explore's place. A tab the reader opens brings back its subject, and
 * the sidebar follows the subject's tab (docs/design/v5-subject-tabs.md).
 * @param {Report} report
 * @param {Object} [tabs] - the sidebar's tabs (sidebar-tabs.js)
 * @param {Document} [doc]
 * @returns {() => void} removes the listeners
 */
export function wireSubjectTabs(report, tabs = sidebarHooks.tabs, doc = document) {
    if (!tabs?.splitView || !report.tabs) return () => {};
    tabs.splitView('report', report.tabs);
    const onTab = (e) => {
        const { tab, chosen } = e.detail || {};
        // only the reader's own choice changes the subject; the sidebar
        // restoring a remembered tab, or following the subject, does not
        if (chosen) report.openTab(tab);
    };
    doc.addEventListener(TAB_EVENT, onTab);
    const follow = () => { if (report.tab) tabs.followView('report', report.tab); };
    const offTab = report.onTab(follow);
    follow();
    return () => {
        doc.removeEventListener(TAB_EVENT, onTab);
        offTab();
    };
}

/**
 * A link that names a subject opens the sidebar on that subject's tab, or on
 * Explore when the report has no subject tabs, unless the reader has chosen a
 * tab on this page before (SchmidtDSE/glen#665). Whoever sent the link chose
 * the subject for the reader to see. Only the link's subject does this; a
 * later choice never moves the reader (docs/design/v5-subject-tabs.md).
 * Call it once `report.start()` has set the link's kind and tab.
 */
export function openLinkedSubject(report, tabs = sidebarHooks.tabs) {
    if (!report.spec.subject) return false;
    return tabs?.openAppTab?.(report.tabs ? report.tab : 'report') || false;
}

/**
 * The report's part of the export: its sections (app/report-export.js) and
 * the styles for their figures, from glen's own stylesheet.
 *
 * @param {Object} ctx
 * @param {Report} report
 * @param {Object} [opts]
 * @returns {{sections: () => Promise<Object[]>, css: () => string}}
 */
export function createReportExport(ctx, report, {
    fetchCss = defaultFetchText,
    cssUrl = glenStylesheets(import.meta.url)[0].href,
    load = () => import('../app/report-export.js'),
} = {}) {
    let css = '';
    let cssText = null;
    return {
        async sections() {
            // one at a time: every section goes in, so those not yet run run first
            const [{ reportTurns, figureCss }] = await Promise.all([load(), report.prepareExport?.()]);
            const turns = reportTurns(report, { table: ctx.table || null, opening: { appTitle: appName(ctx), url: (typeof location !== 'undefined' && location.href) || '' } });
            cssText ??= await fetchCss(cssUrl).catch(() => '');
            // custom cards' own styles go in whole, as their classes are theirs
            const own = [...(ctx.reportExtensions?.cards.values() || [])].map(d => d.css || '').filter(Boolean).join('\n');
            css = [figureCss(turns, cssText), own].filter(Boolean).join('\n');
            return turns;
        },
        css: () => css,
    };
}

/** The app's name: its header's title, else the page's. */
function appName(ctx) {
    const h = ctx.config?.header;
    return (h && typeof h === 'object' && h.title) || (typeof document !== 'undefined' && document.title) || '';
}

/** Save report, in the Report tab: the report as an HTML document, with no chat. */
function mountReportExport(ctx, report) {
    if (!report.actions) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'panel-btn report-save';
    btn.title = 'Save this report as one HTML file, with the map and the code behind each number, to share or print as a PDF.';
    btn.textContent = 'Save report';
    const refresh = () => { btn.disabled = !reportReady(report); };
    refresh();
    report.subscribe(refresh);
    report.onTab?.(refresh);
    btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
            const [builder, turns] = await Promise.all([loadExportBuilder(), ctx.reportExport.sections()]);
            const { html, filename } = builder.buildExport({ turns }, {
                config: ctx.config,
                mapManager: ctx.map,
                catalog: ctx.catalog,
                appTitle: appName(ctx) || 'GLEN',
                appUrl: window.location.href,
                version: ctx.version,
                extraCss: ctx.reportExport.css(),
            });
            builder.downloadHtml(html, filename);
        } catch (err) {
            console.error('[report] Export failed:', err);
        } finally {
            refresh();
        }
    });
    report.actions.appendChild(btn);
}

async function startTable(ctx, report, tableSpec, pane) {
    const [{ PeersTable, scoreFill, DEFAULT_RAMP }, { BOUNDARY_LAYERS }, { sidebarHooks }, { storedTab }] = await Promise.all([
        import('../app/peers-table.js'),
        import('../app/subject-map.js'),
        import('../app/layout-manager.js'),
        import('../app/sidebar-tabs.js'),
    ]);
    const map = ctx.map?.map;
    const boundary = report.spec.subject?.boundary;
    const ramp = tableSpec.map ? tableSpec.map.ramp || DEFAULT_RAMP : null;
    let scores = [];
    const views = pane._glenViews;
    // The subjects are coloured by their score while the Table tab is on show.
    const paint = () => {
        if (!map || !boundary || !map.getLayer?.(BOUNDARY_LAYERS.fill)) return;
        const on = views && views.view === 'table' && !views.covered;
        map.setPaintProperty(BOUNDARY_LAYERS.fill, 'fill-color', on ? scoreFill(boundary.id_prop, scores, ramp) : (boundary.style?.line || '#7cc4f0'));
        map.setPaintProperty(BOUNDARY_LAYERS.fill, 'fill-opacity', on ? 0.6 : 0.01);
        // the map's legend says so, in place of a layer drawing the same subjects (SchmidtDSE/glen#722)
        const drawn = on && ramp && scores.some(r => r.inView && r.overall != null) && map.getLayoutProperty(BOUNDARY_LAYERS.fill, 'visibility') !== 'none';
        ctx.map.setMapKey(drawn ? { title: tableSpec.map.label || 'Score', colors: ramp, ends: ['0', '100'], over: BOUNDARY_LAYERS.fill } : null);
        // a boundary of points is coloured the same way (SchmidtDSE/glen#692)
        if (map.getLayer(BOUNDARY_LAYERS.point)) {
            map.setPaintProperty(BOUNDARY_LAYERS.point, 'circle-color', on ? scoreFill(boundary.id_prop, scores, ramp) : (boundary.style?.line || '#7cc4f0'));
            map.setPaintProperty(BOUNDARY_LAYERS.point, 'circle-opacity', on ? 0.85 : (boundary.outline === false ? 0.01 : (boundary.style?.line_opacity ?? 0.5)));
        }
    };
    const table = new PeersTable({
        spec: tableSpec,
        report,
        pane,
        onState: (str) => updateLink({ [RANK_LINK_KEY]: str || null }),
        onScores: (rows) => { scores = rows; paint(); },
        // Limit to an area (SchmidtDSE/glen#687): the draw and uploads plugins' own drawing and file
        areaSources: {
            ...(ctx.draw?.startDrawing && { draw: () => ctx.draw.startDrawing(), clearDraw: () => ctx.draw.clear?.() }),
            // the Table's file only limits the ranking, so it is never stored: it stays in the browser
            ...(ctx.uploads?.open && { upload: () => ctx.uploads.open({ store: false }) }),
        },
    });
    ctx.table = table;
    if (tableSpec.area) wireTableArea(ctx, table);
    ctx.repaintTable = paint;
    const given = linkParams().get(RANK_LINK_KEY);
    if (given) table.setState(given);
    report.onResults(() => table.refresh());
    views?.subscribe(() => paint());
    ctx.map?.ready?.then(() => setTimeout(paint, 0));
    ctx.tools.registerLocal(createRankingTool(table, report.spec));
    // An app may open on its table, unless the visitor chose a tab before.
    if (tableSpec.open && !storedTab()) sidebarHooks.tabs?.setTab('table');
}

/**
 * The Table's area (SchmidtDSE/glen#687): a polygon drawn after its Draw an
 * area button, or redrawn while it limits the table, and a file of polygons
 * uploaded after its Upload a file button. It is the chat's drawing too
 * (`get_drawn_region`), and clearing that drawing ranks every subject again.
 * @returns {() => void} removes the listeners
 */
export function wireTableArea(ctx, table, win = window) {
    const onDrawn = () => {
        if (!table.takes('draw') && table.limit?.from !== 'draw') return;
        table.setArea(ctx.draw?.getGeometries?.() || [], { name: 'the drawn area', from: 'draw' });
    };
    const onCleared = () => { if (table.limit?.from === 'draw') table.clearArea(); };
    const onUploaded = (e) => {
        if (!table.takes('upload')) return;
        const rec = e.detail || {};
        const polygons = (rec.geojson?.features || []).map(f => f?.geometry).filter(g => g?.type === 'Polygon' || g?.type === 'MultiPolygon');
        table.setArea(polygons, { name: rec.displayName || 'the uploaded area', from: 'upload' });
    };
    win.addEventListener('region-drawn', onDrawn);
    win.addEventListener('region-cleared', onCleared);
    win.addEventListener('geojson-read', onUploaded);
    return () => {
        win.removeEventListener('region-drawn', onDrawn);
        win.removeEventListener('region-cleared', onCleared);
        win.removeEventListener('geojson-read', onUploaded);
    };
}

/**
 * A drawn or uploaded area as the subject (SchmidtDSE/glen#585): the picker's
 * Draw and Upload buttons start the draw and uploads plugins, and a polygon
 * drawn or uploaded, or a file of points uploaded, while an area kind is on
 * show becomes the subject, as soon as the file is read: storing it is for
 * the chat, and its failure does not hold the report back. The same region or file stays the chat's (`get_drawn_region`,
 * `get_uploaded_dataset`), so a question about it uses what the report shows.
 * @returns {() => void} removes the listeners
 */
export function wireShapes(ctx, report, win = window) {
    report.setShapeSources({
        ...(ctx.draw?.startDrawing ? { draw: () => ctx.draw.startDrawing() } : {}),
        ...(ctx.uploads?.open ? { upload: () => ctx.uploads.open() } : {}),
    });
    const onShow = () => report.shapeKinds.some(k => k.id === report.kind);
    // an uploaded file's layer shows only the features the report keeps
    if (ctx.map?.setFilter) report.onShapeFilter((layerId, filter) => ctx.map.setFilter(layerId, filter));
    let drawn = null;   // the row a drawing made, so clearing the drawing clears it
    const onDrawn = async (e) => {
        // a drawing the Table's button started limits the table instead (SchmidtDSE/glen#687)
        if (!onShow() || !ctx.draw?.getGeometries || ctx.table?.takes?.('draw') || ctx.table?.limit?.from === 'draw') return;
        const k = report.shapeKinds.find(x => x.id === report.kind && x.pick.includes('draw'));
        if (!k) return;
        drawn = await report.chooseShape(ctx.draw.getGeometries(), { kind: k.id, name: 'Drawn area', source: e?.detail?.source === 'link' ? 'start' : 'draw' });
    };
    const onCleared = () => {
        if (drawn && report.current === drawn) report.clear({ source: 'draw' });
        drawn = null;
    };
    const onUploaded = (e) => {
        const rec = e.detail;
        if ((rec?.kind !== 'polygon' && rec?.kind !== 'point') || !rec.geojson?.features || !onShow() || ctx.table?.takes?.('upload')) return;
        const k = report.shapeKinds.find(x => x.id === report.kind && x.pick.includes('upload'));
        if (!k) return;
        report.chooseShape(null, { features: rec.geojson.features, attributes: rec.attributes, kind: k.id, name: rec.displayName || (rec.kind === 'point' ? 'Uploaded points' : 'Uploaded area'), source: 'upload', layerId: rec.layerId || null, text: rec.text || null });
    };
    win.addEventListener('region-drawn', onDrawn);
    win.addEventListener('region-cleared', onCleared);
    win.addEventListener('geojson-read', onUploaded);
    return () => {
        win.removeEventListener('region-drawn', onDrawn);
        win.removeEventListener('region-cleared', onCleared);
        win.removeEventListener('geojson-read', onUploaded);
    };
}

function fitMap(map, row) {
    const b = subjectBounds(row);
    if (map && b) map.fitBounds(b, { padding: 40, maxZoom: 9, duration: 800 });
}

async function defaultFetchText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.text();
}
