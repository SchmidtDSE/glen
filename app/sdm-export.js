/**
 * sdm-export.js — A fitted SDM in the export (SchmidtDSE/glen#585).
 *
 * global-30x30's SDM page offered a .zip of the run. glen has one export,
 * glen-harness's, so the SDM tab adds a section to it instead
 * (core/export-parts.js): what the old README said (the run, the model, its
 * scores, where the range lies, notes), the results card as the page shows
 * it, the request with the Python and R that send it again, and links to the
 * server's files rather than copies of them. The IUCN range is never linked,
 * under the IUCN terms of use; the card's agreement figures stay.
 */

import { escapeHtml } from './chart-format.js';
import { pythonCode, rCode, scenarioLabel } from './sdm.js';

const esc = escapeHtml;

/** The server's files the export links to, in order, with their labels. */
export const SDM_FILES = [
    ['map', 'Full-resolution viewer'],
    ['summary', 'summary.json: the full server result'],
    ['predictions_parquet', 'predictions.parquet: one row per H3 cell'],
    ['projection_parquet', 'projection.parquet: the future scenario, per cell'],
    ['range_geojson', 'range.geojson: the modelled range'],
    ['range_future_geojson', 'range_future.geojson: the range under the future scenario'],
];

/** The result's file links that are https URLs, as [{ label, url }]. */
export function sdmFiles(artifacts = {}) {
    const out = SDM_FILES
        .filter(([k]) => /^https:\/\//.test(artifacts?.[k] || ''))
        .map(([k, label]) => ({ label, url: artifacts[k] }));
    const suit = artifacts?.map_layers?.suitability?.geojson_url;
    if (/^https:\/\//.test(suit || '')) out.push({ label: 'suitability.geojson: the suitability layer, coarsened for display', url: suit });
    return out;
}

/**
 * The results card as a figure: a copy without its buttons, code and links,
 * which the section gives as text, and with any figure still loading marked
 * as not available.
 * @param {Element|null} card - the tab's .sdm-card
 * @returns {string}
 */
export function cardFigure(card) {
    if (!card) return '';
    const copy = card.cloneNode(true);
    copy.querySelectorAll('h3, .sdm-map-row, .sdm-code-seg, .sdm-code, .sdm-links, button, input, select').forEach(el => el.remove());
    // the "Files and code" heading, now empty
    copy.querySelectorAll('h4').forEach(h => { if (/^files and code$/i.test(h.textContent.trim())) h.remove(); });
    copy.querySelectorAll('.sdm-skeleton').forEach(el => {
        el.classList.remove('sdm-skeleton');
        el.textContent = '—';
    });
    return copy.outerHTML;
}

/**
 * The SDM's section of the export, as a turn with `origin: 'app'`.
 *
 * @param {Object} fit
 * @param {Object} fit.spec - the fit_sdm arguments
 * @param {Object} fit.result - the server's result
 * @param {Object} fit.of - { label, source, base } as the tab shows them
 * @param {Object} [opts]
 * @param {string} [opts.serverUrl] - the SDM server's address, for the code
 * @param {string} [opts.methodsUrl] - hexsdm's methods page (predictors and their sources)
 * @param {string} [opts.pageUrl] - this page, whose link reopens the model
 * @param {string} [opts.figure] - cardFigure()
 * @param {Date} [opts.now]
 * @returns {Object}
 */
export function sdmTurn({ spec, result: r, of = {} }, { serverUrl = '', methodsUrl = null, pageUrl = '', figure = '', now = new Date() } = {}) {
    const proj = r.projection;
    const n = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v).toLocaleString('en-US') : esc(v ?? ''));
    const li = items => `<ul>${items.filter(Boolean).map(t => `<li>${t}</li>`).join('')}</ul>`;
    const server = serverUrl ? ` (<code>${esc(serverUrl)}</code>)` : '';
    // an uploaded set of points is too large for the link (sdm.js linkSpec), so only a GBIF or OBIS fit reopens
    const linkable = !spec?.occurrences?.points;
    const reopen = linkable && /^https?:\/\//.test(pageUrl) ? ` <a href="${esc(pageUrl)}">This page's link</a> reopens it; the server returns its stored result for the same request.` : '';
    // what the card does not show: the run, the background and the threshold's rule
    const intro = [
        `<p>Fitted with the hexsdm MCP server${server}, run <code>${esc(r.run_id ?? '')}</code>, exported ${esc(now.toISOString().slice(0, 10))}.${reopen}</p>`,
        li([
            r.mode ? `Mode: ${esc(r.mode)}` : '',
            r.background_cells != null ? `Background: ${n(r.background_cells)} cells (${esc(r.background_bias || 'uniform')})` : '',
            r.threshold ? `Range threshold: ${esc(r.threshold.rule ?? '')} = ${esc(r.threshold.value ?? '')}` : '',
            proj ? `${esc(scenarioLabel(proj.scenario))}: ${n(proj.cells_extrapolated)} cells outside the training range` : '',
        ]),
        '<p>AUC and TSS compare presences with background cells, not surveyed absences. Suitability is relative habitat suitability from presence-only data, and the range is a potential distribution, not a confirmed one.</p>',
    ].join('\n');
    // after the card: the files, the method and the code
    const after = [];
    const files = sdmFiles(r.artifacts);
    if (files.length) {
        after.push(`<h4>Files</h4><p>The run's files, on the SDM server:</p>${li(files.map(f => `<a href="${esc(f.url)}">${esc(f.label)}</a>`))}`);
    }
    if (methodsUrl) {
        after.push(`<p>The method, the predictors and their sources: <a href="${esc(methodsUrl)}">hexsdm</a>.</p>`);
    }
    const code = (summary, text) => `<details><summary>${summary}</summary><pre><code>${esc(text)}</code></pre></details>`;
    after.push(
        '<h4>Code</h4>',
        code('Request (<code>fit_sdm</code> arguments)', JSON.stringify(spec, null, 2)),
        code('Python: send the request again and read the predictions', pythonCode(spec, serverUrl)),
        code('R: the same', rCode(spec, serverUrl)),
    );
    return {
        origin: 'app',
        prompt: `Species distribution model: ${of.label || 'uploaded records'}`,
        startedAt: now.toISOString(),
        steps: [],
        intro,
        figure: [figure, ...after].filter(Boolean).join('\n'),
    };
}
