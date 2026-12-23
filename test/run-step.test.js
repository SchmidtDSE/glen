import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunStep } from '../app/run-step.js';

const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};

afterEach(() => vi.useRealTimers());

describe('RunStep', () => {
    it('runs the filled-in SQL and keeps its rows', async () => {
        const step = new RunStep();
        const exec = vi.fn(async (sql) => [{ sql }]);
        const onDone = vi.fn();
        const { changed, entry, done } = step.run('a', { fill: () => 'SELECT 1', exec, onDone });
        expect(changed).toBe(true);
        expect(entry).toMatchObject({ sql: 'SELECT 1', rows: null, error: null });
        expect(exec).toHaveBeenCalledWith('SELECT 1');
        expect(await done).toMatchObject({ rows: [{ sql: 'SELECT 1' }] });
        expect(onDone).toHaveBeenCalledOnce();
        expect(step.get('a').rows).toEqual([{ sql: 'SELECT 1' }]);
        expect([...step.values()]).toHaveLength(1);
    });

    it('runs again only when the text comes out different, or when forced', async () => {
        const step = new RunStep();
        const exec = vi.fn(async () => []);
        await step.run('a', { fill: () => 'SELECT 1', exec }).done;
        expect(step.run('a', { fill: () => 'SELECT 1', exec }).changed).toBe(false);
        expect(exec).toHaveBeenCalledTimes(1);
        expect(step.run('a', { fill: () => 'SELECT 1', exec, force: true }).changed).toBe(true);
        expect(step.run('a', { fill: () => 'SELECT 2', exec }).changed).toBe(true);
        expect(exec).toHaveBeenCalledTimes(3);
    });

    it('compares the text it is given, not only the SQL', async () => {
        const step = new RunStep();
        const exec = vi.fn(async () => []);
        let label = 'ha';
        const run = () => step.run('a', { fill: () => 'SELECT 1', text: (sql) => sql + label, exec });
        await run().done;
        expect(run().changed).toBe(false);
        label = 'acres';
        expect(run().changed).toBe(true);
    });

    it('keeps an error filling the SQL in as the entry, and runs nothing', async () => {
        const step = new RunStep();
        const exec = vi.fn();
        const { changed, entry } = step.run('a', { fill: () => { throw new Error('{{ID}} is unbound'); }, exec });
        expect(changed).toBe(true);
        expect(entry).toMatchObject({ sql: null, rows: null, error: '{{ID}} is unbound' });
        expect(exec).not.toHaveBeenCalled();
    });

    it('keeps a failed run\'s error', async () => {
        const step = new RunStep();
        const onDone = vi.fn();
        const res = await step.run('a', { fill: () => 'SELECT x', exec: async () => { throw new Error('no column x'); }, onDone }).done;
        expect(res).toMatchObject({ rows: null, error: 'no column x' });
        expect(onDone).toHaveBeenCalledOnce();
    });

    it('drops a run that a newer one overtook', async () => {
        const step = new RunStep();
        const first = deferred();
        const onDone = vi.fn();
        const a = step.run('a', { fill: () => 'SELECT 1', exec: () => first.promise, onDone });
        const b = step.run('a', { fill: () => 'SELECT 2', exec: async () => [{ n: 2 }], onDone });
        expect(await b.done).toMatchObject({ rows: [{ n: 2 }] });
        first.resolve([{ n: 1 }]);
        expect(await a.done).toMatchObject({ superseded: true });
        expect(onDone).toHaveBeenCalledOnce();
        expect(step.get('a').rows).toEqual([{ n: 2 }]);
    });

    it('drops what comes back for a key it forgot', async () => {
        const step = new RunStep();
        const first = deferred();
        const { done } = step.run('a', { fill: () => 'SELECT 1', exec: () => first.promise });
        step.forget('a');
        first.resolve([]);
        expect(await done).toMatchObject({ superseded: true });
        expect(step.get('a')).toBeUndefined();
    });

    it('waits for its delay, and runs once for several changes', async () => {
        vi.useFakeTimers();
        const step = new RunStep();
        const exec = vi.fn(async () => []);
        const a = step.run('a', { fill: () => 'SELECT 1', exec, delay: 100 });
        const b = step.run('a', { fill: () => 'SELECT 2', exec, delay: 100 });
        expect(step.waiting('a')).toBe(true);
        expect(exec).not.toHaveBeenCalled();
        expect(await a.done).toMatchObject({ superseded: true });
        await vi.advanceTimersByTimeAsync(100);
        expect(exec).toHaveBeenCalledOnce();
        expect(exec).toHaveBeenCalledWith('SELECT 2');
        expect(await b.done).toMatchObject({ sql: 'SELECT 2', rows: [] });
    });

    it('puts back the entry shown before when it is not ready once its delay ends', async () => {
        vi.useFakeTimers();
        const step = new RunStep();
        const exec = vi.fn(async () => ['one']);
        await step.run('a', { fill: () => 'SELECT 1', exec }).done;
        const { done } = step.run('a', { fill: () => 'SELECT 2', exec, delay: 100, ready: () => false });
        await vi.advanceTimersByTimeAsync(100);
        expect(await done).toMatchObject({ superseded: true });
        expect(exec).toHaveBeenCalledOnce();
        expect(step.get('a')).toMatchObject({ sql: 'SELECT 1', rows: ['one'] });
        // the same change, asked for again, runs
        expect(step.run('a', { fill: () => 'SELECT 2', exec }).changed).toBe(true);
    });

    it('takes a text it already shows from mark, and runs a different one', () => {
        const step = new RunStep();
        const exec = vi.fn(async () => []);
        step.mark('a', 'SELECT 1');
        expect(step.run('a', { fill: () => 'SELECT 1', exec }).changed).toBe(false);
        expect(step.run('a', { fill: () => 'SELECT 2', exec }).changed).toBe(true);
    });
});
