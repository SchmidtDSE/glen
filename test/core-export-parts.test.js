import { describe, it, expect, vi } from 'vitest';
import { createExportParts, exportPrompt } from '../core/export-parts.js';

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

describe('what the agent is told of the export buttons (SchmidtDSE/glen#716)', () => {
    it('names the buttons the page has, and nothing with the export off', () => {
        expect(exportPrompt({ export: true })).toMatch(/a button .*"Export session".* It saves one HTML document/);
        expect(exportPrompt({ export: true })).not.toContain('Save report');
        expect(exportPrompt({ export: true }, { actions: {} })).toMatch(/"Export session".*"Save report".* Each saves/);
        // a report with nowhere to put the button has none
        expect(exportPrompt({ export: true }, { actions: null })).not.toContain('Save report');
        for (const off of [undefined, false, 'false', { enabled: false }]) expect(exportPrompt({ export: off }, { actions: {} })).toBe('');
    });
});
