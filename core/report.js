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
 * The link keeps the chosen subject (`?subject=<id>`).
 */

import { loadReport, subjectBounds } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { updateLink, linkParams } from '../app/link-state.js';

/** The link key that holds the chosen subject. */
export const SUBJECT_LINK_KEY = 'subject';

/** Whether an app's config has a report. */
export function hasReportConfig(config) {
    return Boolean(config?.subject || config?.sections?.length);
}

/**
 * Of the subjects under a click, the one with the smallest box: where
 * outlines overlap, the reader most likely means the small one inside.
 */
export function smallestSubject(subjects, ids) {
    let best = null, area = Infinity;
    for (const id of ids) {
        const row = subjects.find(r => r.id === String(id));
        const b = subjectBounds(row);
        const a = b ? (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) : Infinity;
        if (row && (best === null || a < area)) { best = row; area = a; }
    }
    return best;
}

/** The `choose_subject` tool. */
export function createChooseSubjectTool(report) {
    const s = report.spec.subject;
    const label = s.label;
    return {
        name: 'choose_subject',
        description: `Choose the ${label} the page reports on, by its name or id. ` +
            `Returns the ${label} and its numbers in each section, with percentiles among all ${s.plural} where the page ranks them. ` +
            `A name that matches several returns the candidates instead.`,
        inputSchema: {
            type: 'object',
            properties: { subject: { type: 'string', description: `The ${label}'s name, part of its name, or its id.` } },
            required: ['subject'],
        },
        async execute({ subject } = {}) {
            const found = report.choose(subject, { source: 'agent' });
            if (found.pending) return { success: false, error: `The list of ${s.plural} is still loading. Try again in a moment.` };
            if (!found.row) {
                if (!found.matches.length) return { success: false, error: `No ${label} matches "${subject}".` };
                return { success: false, error: `"${subject}" matches several: ${found.matches.map(m => `${m.name} (${m.id})`).join('; ')}. Give one of these.` };
            }
            return { success: true, ...report.describe() };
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
export async function startReport(ctx, { base = document.baseURI, fetchText = defaultFetchText } = {}) {
    const spec = await loadReport(ctx.config, { base, fetchText });
    if (!spec.subject && !spec.sections.length) return null;
    const pane = document.getElementById(ctx.layout?.menuMountId || '');
    if (!pane) throw new Error('the page has no layer panel for the report');
    const report = new Report({ spec, query: ctx.query, params: ctx.params || null, pane });
    ctx.report = report;

    if (spec.subject) {
        ctx.tools.registerLocal(createChooseSubjectTool(report));
        ctx.map?.addStateSection?.('subject', () => (report.current ? { id: report.current.id, name: report.current.name } : null));
        let outline = null;
        if (spec.subject.boundary && ctx.map?.map) {
            ctx.map.ready.then(async () => {
                const { addSubjectBoundary } = await import('../app/subject-map.js');
                outline = addSubjectBoundary(ctx.map.map, spec.subject.boundary, {
                    onPick: (ids) => {
                        const row = smallestSubject(report.subjects, ids);
                        if (row) report.choose(row.id, { source: 'map' });
                    },
                });
                outline.select(report.current?.id ?? null);
            }).catch(err => console.error('[report] Subject outlines failed:', err));
        }
        report.subscribe((row, { source }) => {
            outline?.select(row?.id ?? null);
            // A click on the map keeps the view; a link that gives one keeps it too.
            const keepView = source === 'map' || (source === 'start' && linkParams().has('map'));
            if (!keepView) fitMap(ctx.map?.map, row);
            updateLink({ [SUBJECT_LINK_KEY]: row?.id ?? null });
        });
    }
    report.start({ initial: linkParams().get(SUBJECT_LINK_KEY) });
    return report;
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
