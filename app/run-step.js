/**
 * One run step for every figure over SQL (SchmidtDSE/glen#669): the report's
 * queries and references, and the charts in the panel. For each key it fills
 * the SQL in, runs it only when the text came out different from the last
 * run's, can wait for the settings to settle first, and drops a run that a
 * newer one overtook. Whether to run at all, and how a figure shows its
 * state, stay with the caller.
 *
 * An entry is { text, sql, rows, error }: rows null while the run is out,
 * error set when the SQL could not be filled in or the run failed.
 */
export class RunStep {
    constructor() {
        this._entries = new Map();   // key → the latest entry
        this._shown = new Map();     // key → the entry a waiting run would replace
        this._timers = new Map();
    }

    /** The key's latest entry: its rows, its error, or a run still out. */
    get(key) {
        return this._entries.get(key);
    }

    /** Every key's latest entry. */
    values() {
        return this._entries.values();
    }

    /** Forget a key, and any run of it waiting or out: what comes back is dropped. */
    forget(key) {
        this._clearTimer(key);
        this._shown.delete(key);
        this._entries.delete(key);
    }

    /** Record that a key already shows `text`, so the same text does not run again. */
    mark(key, text, extra = {}) {
        this.forget(key);
        this._entries.set(key, { text, sql: null, rows: null, error: null, ...extra });
    }

    /**
     * Run a key's SQL if it comes out different.
     *
     * @param {string} key
     * @param {Object} o
     * @param {() => string} o.fill - the filled-in SQL; what it throws becomes the entry's error
     * @param {(sql: string) => Promise<*>} o.exec - runs it, resolving to the rows
     * @param {(sql: string) => string} [o.text] - what is compared with the last run's: the SQL by default
     * @param {boolean} [o.force] - run even when the text is the same
     * @param {number} [o.delay] - wait this long first, so a run of changes runs once
     * @param {() => boolean} [o.ready] - asked when the wait ends: false puts back the entry
     *   shown before, so the next call with this text runs
     * @param {(entry: Object) => void} [o.onDone] - the key's latest run came back
     * @returns {{entry: Object, changed: boolean, done: Promise<Object>}} changed when the
     *   key has a new entry (a run, or an error filling the SQL in); done resolves
     *   to the entry once its rows or error are in, or with `superseded: true` when a newer
     *   run, a forget or `ready` overtook it
     */
    run(key, { fill, exec, text = (sql) => sql, force = false, delay = 0, ready = null, onDone = null }) {
        let sql;
        let entry;
        try {
            sql = fill();
            entry = { text: text(sql), sql, rows: null, error: null };
        } catch (err) {
            entry = { text: null, sql: null, rows: null, error: err.message };
        }
        const prev = this._entries.get(key);
        if (!force && prev && entry.text !== null && prev.text === entry.text) {
            return { entry: prev, changed: false, done: Promise.resolve(prev) };
        }
        // the entry shown before this one, which a run `ready` stops puts back
        if (!this._timers.has(key)) this._shown.set(key, prev);
        this._clearTimer(key);
        this._entries.set(key, entry);
        if (entry.error !== null) {
            this._shown.delete(key);
            return { entry, changed: true, done: Promise.resolve(entry) };
        }
        const superseded = () => ({ ...entry, superseded: true });
        const go = () => {
            this._shown.delete(key);
            let out;
            try {
                out = Promise.resolve(exec(sql));
            } catch (err) {
                out = Promise.reject(err);
            }
            return out.then(
                (rows) => { entry.rows = rows; },
                (err) => { entry.error = err?.message ?? String(err); },
            ).then(() => {
                if (this._entries.get(key) !== entry) return superseded();
                onDone?.(entry);
                return entry;
            });
        };
        if (!delay) return { entry, changed: true, done: go() };
        const done = new Promise((resolve) => {
            this._timers.set(key, {
                id: setTimeout(() => {
                    this._timers.delete(key);
                    if (this._entries.get(key) !== entry) return resolve(superseded());
                    if (ready && !ready()) {
                        const shown = this._shown.get(key);
                        this._shown.delete(key);
                        if (shown) this._entries.set(key, shown);
                        else this._entries.delete(key);
                        return resolve(superseded());
                    }
                    resolve(go());
                }, delay),
                resolve: () => resolve(superseded()),
            });
        });
        return { entry, changed: true, done };
    }

    /** Whether a key's run is waiting for its delay to end. */
    waiting(key) {
        return this._timers.has(key);
    }

    _clearTimer(key) {
        const t = this._timers.get(key);
        if (!t) return;
        clearTimeout(t.id);
        this._timers.delete(key);
        t.resolve();
    }
}
