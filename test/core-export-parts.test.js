import { describe, it, expect, vi } from 'vitest';
import { createExportParts } from '../core/export-parts.js';

const turn = (prompt) => ({ origin: 'app', prompt, steps: [] });
const report = { sections: async () => [turn('report')], css: () => '.r{}' };

describe('plugins\' parts of the export (core/export-parts.js)', () => {
    it('puts the report first, then each ready part in the order added', async () => {
        const parts = createExportParts();
        parts.add({ ready: () => true, sections: async () => [turn('sdm')], css: () => '.s{}' });
        parts.add({ ready: () => false, sections: async () => [turn('not yet')] });
        parts.add({ sections: async () => [turn('always')] });
        expect((await parts.sections(report)).map(t => t.prompt)).toEqual(['report', 'sdm', 'always']);
        expect((await parts.sections(null)).map(t => t.prompt)).toEqual(['sdm', 'always']);
        expect(parts.css(report)).toBe('.r{}\n.s{}');
        expect(parts.css()).toBe('.s{}');
    });

    it('is ready when any part is, and not with none', () => {
        const parts = createExportParts();
        expect(parts.ready()).toBe(false);
        const off = parts.add({ ready: () => false, sections: async () => [] });
        expect(parts.ready()).toBe(false);
        parts.add({ ready: () => true, sections: async () => [] });
        expect(parts.ready()).toBe(true);
        off();
        expect(parts.ready()).toBe(true);
    });

    it('leaves out a part that fails, so one plugin cannot stop the export', async () => {
        const parts = createExportParts();
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        parts.add({ ready: () => true, sections: async () => { throw new Error('boom'); }, css: () => { throw new Error('css'); } });
        parts.add({ ready: () => { throw new Error('ready'); }, sections: async () => [turn('never')] });
        parts.add({ sections: async () => [turn('ok')] });
        expect((await parts.sections(report)).map(t => t.prompt)).toEqual(['report', 'ok']);
        expect(parts.css(report)).toBe('.r{}');
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });

    it('removes a part, and refuses one with no sections', async () => {
        const parts = createExportParts();
        const off = parts.add({ sections: async () => [turn('x')] });
        off();
        off();
        expect(await parts.sections()).toEqual([]);
        expect(() => parts.add({})).toThrow(/sections/);
    });
});
