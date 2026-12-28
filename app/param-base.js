/**
 * param-base.js — The number a control is relative to, read from a query of
 * the report for the subject (SchmidtDSE/glen#626):
 *
 *   { "id": "adjust", "label": "Leaf threshold", "token": "ADJUST", "control": "number",
 *     "min": -10, "max": 10, "step": 0.01, "format": "{} °C",
 *     "base": { "query": "exposure/team", "field": "team_c" } }
 *
 * The control's value and its token are the difference; the base only changes
 * what the reader sees and types. So no SQL waits for the base, and none runs
 * with the last subject's. A new subject keeps the difference and gets its
 * own base, which is null until its query is back.
 */

import { RunStep } from './run-step.js';
import { expand } from './params.js';

/**
 * Keep the base of every control that has one in step with the subject and
 * the settings its query uses.
 * @param {import('./report.js').Report} report
 * @param {import('./scope.js').Scope} scope
 * @returns {() => void} stop
 */
export function bindParamBases(report, scope) {
    const bus = report.params;
    if (!bus?.params.some(p => p.base)) return () => {};
    const runs = new RunStep();
    const warned = new Set();
    const warn = (p, text) => {
        if (warned.has(p.id + text)) return;
        warned.add(p.id + text);
        console.warn(`[report] Control "${p.id}": ${text}`);
    };

    const update = () => {
        for (const p of bus.params) {
            if (!p.base) continue;
            const [sid, name] = p.base.query.split('/');
            const q = report.spec.sections.find(s => s.id === sid)?.queries[name];
            if (!q) {
                warn(p, `its base names the query "${p.base.query}", which the report does not have.`);
                continue;
            }
            if (!bus.active(p)) continue;
            if (!report.current && (q.peers || report.needsSubject(q))) {
                runs.forget(p.id);
                bus.setBase(p.id, null);
                continue;
            }
            // a peers query's rows are every subject's, so the subject is part of what is compared
            const peer = q.peers ? report.peerId() : null;
            const show = (entry) => {
                if (entry.error) warn(p, `its base did not load: ${entry.error}`);
                const row = q.peers ? entry.rows?.find(r => String(r[q.id]) === peer) : entry.rows?.[0];
                bus.setBase(p.id, row?.[p.base.field] ?? null);
            };
            const { entry, changed } = runs.run(p.id, {
                fill: () => expand(q.sql, report.tokens(), `query "${p.base.query}"`),
                text: (sql) => JSON.stringify([sql, peer]),
                exec: (sql) => report.runSql(sql),
                onDone: show,
            });
            if (changed) show(entry);
        }
    };
    const off = scope.subscribe(update);
    update();
    return off;
}
