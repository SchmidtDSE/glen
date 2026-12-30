import { describe, it, expect, vi } from 'vitest';
import { createToolNotes } from '../core/tool-notes.js';
import { downloadsNote, exportToolNote } from '../core/plugins/downloads.js';
import downloads from '../core/plugins/downloads.js';
import controls from '../core/plugins/controls.js';
import geolocate, { LOCATE_NOTE } from '../core/plugins/geolocate.js';
import sdm, { sdmOptions, sdmTabNote } from '../core/plugins/sdm.js';

/** The parts of glen-harness's ToolRegistry the notes use. */
function registry(...names) {
    const tools = new Map();
    const reg = {
        tools,
        registerLocal: (t) => tools.set(t.name, t),
        getToolsForLLM: () => [...tools.values()].map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: {} } })),
    };
    for (const name of names) reg.registerLocal({ name, description: `${name}.` });
    return reg;
}
const said = (reg, name) => reg.getToolsForLLM().find(t => t.function.name === name)?.function.description;

describe('notes on tools (SchmidtDSE/glen#716)', () => {
    it('adds a note to the description the agent gets, and leaves the tool as registered', () => {
        const reg = registry('query', 'fly_to');
        const add = createToolNotes(reg);
        add('query', 'One.');
        add('query', 'Two.');
        expect(said(reg, 'query')).toBe('query.\n\nOne.\n\nTwo.');
        expect(said(reg, 'query')).toBe('query.\n\nOne.\n\nTwo.');
        expect(said(reg, 'fly_to')).toBe('fly_to.');
        expect(reg.tools.get('query').description).toBe('query.');
    });

    it('keeps the note when a server registers the tool later, or again', () => {
        const reg = registry();
        createToolNotes(reg)('query', 'Buttons.');
        expect(reg.getToolsForLLM()).toEqual([]);
        reg.registerLocal({ name: 'query', description: 'v1' });
        expect(said(reg, 'query')).toBe('v1\n\nButtons.');
        reg.registerLocal({ name: 'query', description: 'v2' });
        expect(said(reg, 'query')).toBe('v2\n\nButtons.');
    });

    it('offers the server\'s hex tile tools only beside the tool that draws them', () => {
        const reg = registry('query', 'register_hex_tiles', 'get_hex_tile_status');
        createToolNotes(reg);
        const names = () => reg.getToolsForLLM().map(t => t.function.name);
        expect(names()).toEqual(['query']);
        expect(reg.tools.has('register_hex_tiles')).toBe(true);
        reg.registerLocal({ name: 'add_hex_tile_layer', description: 'x' });
        expect(names()).toEqual(['query', 'register_hex_tiles', 'get_hex_tile_status', 'add_hex_tile_layer']);
    });

    it('the downloads plugin points the agent to offer_download, with the app\'s limit', async () => {
        const reg = registry('query');
        const hooks = [];
        const ctx = { tools: reg, addToolNote: createToolNotes(reg), onReady: (fn) => hooks.push(fn) };
        await downloads.setup(ctx, { max_rows: 5000 });
        vi.stubGlobal('document', {});
        try {
            hooks[0]({ ui: {} });   // a harness with no buttons
            expect(said(reg, 'query')).toBe('query.');
            hooks[0]({ ui: { addResultAction: vi.fn() } });
        } finally { vi.unstubAllGlobals(); }
        expect(said(reg, 'query')).toBe(`query.\n\n${downloadsNote(5000)}`);
        expect(downloadsNote(5000)).toMatch(/call offer_download/);
        expect(said(reg, 'offer_download')).toMatch(/only when the user asks.*up to 5,000/);
        expect(downloadsNote(5000)).not.toMatch(/export_results/);
        // query writes no files for an app with private data, so COPY is never the way out
        expect(downloadsNote(5000)).toMatch(/more than 5,000 rows, offer a filtered/);
        expect(downloadsNote(5000)).not.toMatch(/use COPY/i);
        // a server with geo-query's export tool, connecting late (SchmidtDSE/geo-query#388)
        reg.registerLocal({ name: 'export_results', description: 'export.' });
        expect(said(reg, 'query')).toBe(`query.\n\n${downloadsNote(5000, true)}`);
        expect(downloadsNote(5000, true)).toMatch(/Use export_results only when they need more than 5,000/);
        expect(said(reg, 'export_results')).toBe(`export.\n\n${exportToolNote(5000)}`);
    });

    it('create_control and remove_widget speak of charts only when the app has them', async () => {
        const reg = registry();
        const ctx = { tools: reg, addToolNote: createToolNotes(reg), addPrompt: vi.fn(), config: {}, onReady: () => {} };
        await controls.setup(ctx, { controls: [{ id: 'year', label: 'Year', options: [2020, 2021] }] });
        expect(said(reg, 'create_control')).not.toMatch(/chart/i);
        expect(JSON.stringify(reg.getToolsForLLM())).not.toMatch(/render_chart|chart_id/);
        expect(reg.tools.get('remove_widget').inputSchema.properties.id.description).not.toMatch(/chart/);
        expect(ctx.addPrompt.mock.calls[0][0]).not.toMatch(/chart/);
        // the charts plugin may come after
        reg.registerLocal({ name: 'render_chart', description: 'Draw.' });
        expect(said(reg, 'create_control')).toMatch(/render_chart .*re-runs/);
        expect(said(reg, 'remove_widget')).toMatch(/chart_id/);
    });

    it('the locate-me button is told with fly_to, unless the agent can read the location itself', () => {
        const maplibregl = { GeolocateControl: class {} };
        const setup = (options) => {
            const reg = registry('fly_to');
            geolocate.setup({ map: { map: { addControl() {} } }, tools: reg, addToolNote: createToolNotes(reg) }, { ...options, maplibregl });
            return said(reg, 'fly_to');
        };
        expect(setup({ button: true })).toBe(`fly_to.\n\n${LOCATE_NOTE}`);
        expect(setup({ button: true, agent_tool: true })).toBe('fly_to.');
        expect(setup({ button: false })).toBe('fly_to.');
    });

    it('the SDM tab is told with fit_sdm, by its name on the page, once the server is there', async () => {
        const reg = registry();
        class Tab { async loadOptions() {} exportPart() { return { ready: () => true, sections: async () => [] }; } }
        const ctx = { config: { tabs: { sdm: 'Species models' } }, tools: reg, addToolNote: createToolNotes(reg), addTab: () => ({}) };
        const gbif = { index: 's3://i', hex: 's3://h' };
        await sdm.setup(ctx, { gbif }, { win: { addEventListener() {}, location: { search: '' } }, TabClass: Tab });
        expect(reg.getToolsForLLM()).toEqual([]);   // an optional server, not connected yet
        reg.registerLocal({ name: 'fit_sdm', description: 'fit.' });
        expect(said(reg, 'fit_sdm')).toContain('"Species models" tab of the sidebar, from GBIF records.');
        expect(said(reg, 'fit_sdm')).not.toMatch(/upload/);
        ctx.uploads = { open() {} };                // the uploads plugin listed after it
        expect(said(reg, 'fit_sdm')).toMatch(/from GBIF records or a file of points they upload.*model their own points/);
        expect(sdmTabNote('SDM', sdmOptions({ obis: { hex: 's3://o' } }), false)).toContain('from OBIS records of a marine species.');
    });

    it('no SDM tab, no note', async () => {
        const reg = registry('fit_sdm');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await sdm.setup({ tools: reg, addToolNote: createToolNotes(reg), addTab: () => null }, {}, { win: {} });
        warn.mockRestore();
        expect(said(reg, 'fit_sdm')).toBe('fit_sdm.');
    });
});
