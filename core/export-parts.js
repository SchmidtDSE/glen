/**
 * export-parts.js — What plugins add to the export (glen-harness's), after
 * the report's sections and before the chat's questions.
 *
 * A plugin with a result to take away, such as the SDM tab's model, adds a
 * part with `ctx.addExport(part)`; it does not offer a download of its own
 * (no .zip: SchmidtDSE/glen#585). A part is
 *
 *   {
 *     ready(): boolean,               // has something to export now
 *     sections(): Promise<Object[]>,  // turns with origin: 'app'
 *     css?(): string,                 // styles for its figures, after sections()
 *   }
 *
 * The report's own part (ctx.reportExport, core/report.js) always comes first.
 */

/** Whether the app's export is on: `true`, or a block not turned off. */
export function exportOn(config) {
    const e = config?.export;
    if (e === true || e === 'true') return true;
    return Boolean(e && typeof e === 'object' && e.enabled !== false && e.enabled !== 'false');
}

/**
 * What the prompt says of the page's export buttons, or '' when the export is
 * off (SchmidtDSE/glen#716). They belong to no tool, so no tool can say it.
 */
export function exportPrompt(config, report = null) {
    if (!exportOn(config)) return '';
    const buttons = ['"Export session" saves this conversation, with its maps, charts and the SQL behind them'];
    if (report?.actions) buttons.push('"Save report" saves the report on show');
    return `The page has ${buttons.length > 1 ? 'buttons' : 'a button'} that the user can press, and you cannot: ${buttons.join('; ')}. `
        + `${buttons.length > 1 ? 'Each saves' : 'It saves'} one HTML document to share or print.`;
}

export function createExportParts() {
    const parts = [];
    return {
        /** Add a part; returns a function that removes it. */
        add(part) {
            if (!part || typeof part.sections !== 'function') throw new Error('addExport: a part needs sections()');
            parts.push(part);
            return () => {
                const i = parts.indexOf(part);
                if (i >= 0) parts.splice(i, 1);
            };
        },

        /** Whether any part has something to export. */
        ready() {
            return parts.some(p => safe(() => (typeof p.ready === 'function' ? p.ready() : true), false));
        },

        /**
         * The report's sections, then each ready part's. A part that fails is
         * left out, so one plugin cannot stop the export.
         * @param {{sections: () => Promise<Object[]>}|null} report - ctx.reportExport
         */
        async sections(report = null) {
            const out = report ? [...((await report.sections()) || [])] : [];
            for (const p of parts) {
                if (!safe(() => (typeof p.ready === 'function' ? p.ready() : true), false)) continue;
                try {
                    out.push(...((await p.sections()) || []));
                } catch (err) {
                    console.error('[export] A plugin\'s sections failed; leaving them out:', err);
                }
            }
            return out;
        },

        /** The report's styles, then each part's, as one stylesheet. */
        css(report = null) {
            return [report?.css?.() || '', ...parts.map(p => safe(() => p.css?.() || '', ''))]
                .filter(Boolean).join('\n');
        },
    };
}

function safe(fn, fallback) {
    try {
        return fn();
    } catch {
        return fallback;
    }
}
