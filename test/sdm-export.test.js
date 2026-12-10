// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sdmTurn, sdmFiles, cardFigure } from '../app/sdm-export.js';
import sdmPlugin, { sdmExportPart } from '../core/plugins/sdm.js';

const GBIF = { index: 's3://gbif/index.parquet', hex: 's3://gbif/hex/h0=*/data_0.parquet' };
const pt = (x, y, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [x, y] } });

const RESULT = {
    status: 'done', run_id: 'r1', final_model: 'maxent', resolution: 6, mode: 'presence', suitable_area_km2: 12345,
    background_cells: 5000, threshold: { rule: 'p10', value: 0.3 },
    cv_metrics: { _blocks: { folds: 5 }, maxent: { auc: 0.91, tss: 0.7, boyce: 0.8 } },
    occurrences: { records: 120, presence_cells_at_res: 80 },
    artifacts: {
        predictions_parquet: 'https://s3.example/p.parquet',
        summary: 'https://s3.example/summary.json',
        range_geojson: 'http://insecure.example/r.geojson',
        iucn_geojson: 'https://s3.example/iucn.geojson',
        map_layers: { suitability: { geojson_url: 'https://s3.example/s.geojson' }, range: { geojson_url: 'https://s3.example/r.geojson' } },
    },
};
const SPEC = { occurrences: { gbif: { species: 'Lynx pardinus' } }, algorithms: ['maxent'] };
const OF = { label: 'Lynx pardinus', source: 'GBIF records', base: '1981–2010 climate' };
const NOW = new Date('2026-12-10T12:00:00Z');

describe('a fitted SDM in the export, not a .zip (SchmidtDSE/glen#585)', () => {
    it('links only the server\'s https files, and never the IUCN range', () => {
        const files = sdmFiles(RESULT.artifacts);
        expect(files.map(f => f.url)).toEqual(['https://s3.example/summary.json', 'https://s3.example/p.parquet', 'https://s3.example/s.geojson']);
        expect(JSON.stringify(files)).not.toMatch(/iucn/);
        expect(sdmFiles(undefined)).toEqual([]);
    });

    it('is one app section: the run first, then the card, the files and the code', () => {
        const turn = sdmTurn({ spec: SPEC, result: RESULT, of: OF }, {
            serverUrl: 'https://sdm.example/mcp', methodsUrl: 'https://schmidtdse.github.io/hexsdm/',
            pageUrl: 'https://app.test/?sdm=x', figure: '<div class="sdm-card">card</div>', now: NOW,
        });
        expect(turn.origin).toBe('app');
        expect(turn.prompt).toBe('Species distribution model: Lynx pardinus');
        expect(turn.startedAt).toBe(NOW.toISOString());
        expect(turn.steps).toEqual([]);
        // the intro: what the card does not show
        const t = turn.intro;
        expect(t).toContain('run <code>r1</code>, exported 2026-12-10');
        expect(t).toContain('<code>https://sdm.example/mcp</code>');
        expect(t).toContain('href="https://app.test/?sdm=x"');
        expect(t).toContain('Background: 5,000 cells (uniform)');
        expect(t).toContain('Range threshold: p10 = 0.3');
        expect(t).toContain('not surveyed absences');
        // and not what it does: the card has the model, records and scores
        expect(t).not.toMatch(/maxent|0\.91|GBIF records|<table/);
        // the card, then the files, the method and the code
        const f = turn.figure;
        expect(f.indexOf('<div class="sdm-card">card</div>')).toBe(0);
        expect(f.indexOf('href="https://s3.example/p.parquet"')).toBeGreaterThan(0);
        expect(f).toContain('href="https://schmidtdse.github.io/hexsdm/"');
        expect(f.indexOf('<h4>Code</h4>')).toBeGreaterThan(f.indexOf('<h4>Files</h4>'));
        // the request and the code that sends it again, escaped
        expect(f).toContain('&quot;species&quot;: &quot;Lynx pardinus&quot;');
        expect(f).toContain('URL = &quot;https://sdm.example/mcp&quot;');
        expect(f).toMatch(/<summary>R: the same<\/summary>/);
    });

    it('names the future scenario\'s extrapolated cells when there is one', () => {
        const turn = sdmTurn({ spec: SPEC, result: { ...RESULT, projection: { scenario: 'ssp585-2041-2070', cells_extrapolated: 1234 } }, of: OF }, { now: NOW });
        expect(turn.intro).toContain('SSP5-8.5, 2041–2070: 1,234 cells outside the training range');
    });

    it('escapes what the reader or the server wrote', () => {
        const turn = sdmTurn({ spec: { species: '<img src=x>' }, result: { ...RESULT, run_id: '<b>x</b>', background_bias: '<i>y</i>' }, of: OF }, { now: NOW });
        expect(turn.intro).not.toContain('<b>x</b>');
        expect(turn.intro).not.toContain('<i>y</i>');
        expect(turn.figure).not.toContain('<img');
        // no page link that is not http(s)
        expect(sdmTurn({ spec: SPEC, result: RESULT, of: OF }, { pageUrl: 'javascript:alert(1)', now: NOW }).intro).not.toContain('javascript:');
    });

    it('takes the results card without its buttons, code and links, and marks what is still loading', () => {
        document.body.innerHTML = `<div class="sdm-card"><h3>Lynx</h3><div class="sdm-map-row"><button>Suitability</button></div>
            <div class="sdm-tiles"><div class="sdm-tile"><div class="sdm-tile-value">0.91</div></div>
            <div class="sdm-tile"><span class="sdm-pa-current sdm-skeleton">00%</span></div></div>
            <h4>Files and code</h4><div class="sdm-links"><a href="x">x</a></div>
            <div class="sdm-code-seg"><button>Python</button></div><pre class="sdm-code"></pre></div>`;
        const card = document.querySelector('.sdm-card');
        const html = cardFigure(card);
        expect(html).toContain('0.91');
        expect(html).not.toMatch(/<button|sdm-links|sdm-code|Files and code|<h3/);
        expect(html).toContain('<span class="sdm-pa-current">—</span>');
        // the page's own card is untouched
        expect(card.querySelector('.sdm-skeleton')).not.toBeNull();
        expect(cardFigure(null)).toBe('');
    });
});

describe('the SDM tab\'s part of the export', () => {
    const ALGOS = { default: ['maxent'], algorithms: { maxent: { summary: 'MaxEnt', reference: 'P', data: 'presence', speed: 'fast' } } };
    const COVS = { default: ['bioclim'], layers: { bioclim: { description: 'Climate', columns: ['bio1'] } }, future_scenarios: [] };
    let ctx, win, parts;

    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        win = new EventTarget();
        win.location = { href: 'https://app.test/', search: '', pathname: '/', hash: '' };
        win.history = { replaceState: vi.fn() };
        parts = [];
        ctx = {
            addTab: vi.fn(() => document.getElementById('pane')),
            noteTabNews: vi.fn(),
            addExport: vi.fn((p) => { parts.push(p); return () => {}; }),
            callTool: vi.fn(async (name) => {
                if (name === 'list_sdm_algorithms') return JSON.stringify(ALGOS);
                if (name === 'list_covariate_layers') return JSON.stringify(COVS);
                if (name === 'fit_sdm') return JSON.stringify(RESULT);
                throw new Error(name);
            }),
            query: vi.fn(async () => [{ scenario: 'current', cells: 100, protected_cells: 25 }]),
            uploads: { open: vi.fn() },
        };
    });

    it('is added by the plugin, empty until a model is fitted, then the model\'s section', async () => {
        await sdmPlugin.setup(ctx, { gbif: GBIF, protected_areas: [{ hex: 's3://wdpa' }], server_url: 'https://sdm.example/mcp' }, { win });
        await ctx.sdm.ready;
        expect(ctx.addExport).toHaveBeenCalledTimes(1);
        const [part] = parts;
        expect(part.ready()).toBe(false);

        const features = Array.from({ length: 6 }, (_, i) => pt(i, i, { presence: 1 }));
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: { kind: 'point', displayName: 'frogs', geojson: { features }, attributes: [{ name: 'presence', type: 'number' }] } }));
        const pane = document.getElementById('pane');
        pane.querySelector('.sdm-source [data-src="upload"]').click();
        await ctx.sdm.tab.fit();
        await vi.waitFor(() => expect(pane.querySelector('.sdm-pa-current').textContent).toBe('25%'));
        expect(part.ready()).toBe(true);
    });

    it('brings its card\'s styles over the export\'s light palette', async () => {
        const tab = {
            exportPart: () => ({
                ready: () => true,
                sections: async () => [{ origin: 'app', prompt: 'p', steps: [], figure: '<div class="sdm-card"><div class="sdm-tile">x</div></div>' }],
            }),
        };
        const fetchCss = vi.fn(async () => '.sdm-card { border: 1px solid red; } .sdm-tile { padding: 2px; } .report-card { margin: 0; }');
        const part = sdmExportPart(tab, { win, fetchCss, cssUrl: 'https://x/style.css' });
        expect(part.css()).toBe('');
        const turns = await part.sections();
        expect(turns).toHaveLength(1);
        const css = part.css();
        expect(css).toContain('--card-bg: #fff');
        expect(css).toContain('.report-app-figure .sdm-card { border: 1px solid red; }');
        expect(css).toContain('.report-app-figure .sdm-tile');
        expect(css).not.toContain('.report-card { margin: 0; }');
        // the stylesheet is fetched once
        await part.sections();
        expect(fetchCss).toHaveBeenCalledTimes(1);
    });

    it('gives the fitted model as a section with the card as drawn', async () => {
        await sdmPlugin.setup(ctx, { gbif: GBIF, server_url: 'https://sdm.example/mcp', methods_url: 'https://schmidtdse.github.io/hexsdm/' }, { win });
        await ctx.sdm.ready;
        const features = Array.from({ length: 6 }, (_, i) => pt(i, i, { presence: 1 }));
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: { kind: 'point', displayName: 'frogs', geojson: { features }, attributes: [{ name: 'presence', type: 'number' }] } }));
        document.querySelector('.sdm-source [data-src="upload"]').click();
        await ctx.sdm.tab.fit();
        const part = ctx.sdm.tab.exportPart({ pageUrl: () => 'https://app.test/' });
        const [turn] = await part.sections();
        expect(turn.prompt).toBe('Species distribution model: frogs');
        expect(turn.figure).toContain('uploaded records (frogs)');
        // the link cannot hold uploaded points, so it is not offered
        expect(turn.intro).not.toContain('reopens');
        expect(turn.intro).toContain('<code>https://sdm.example/mcp</code>');
        expect(turn.figure).toContain('class="sdm-card"');
        expect(turn.figure).toContain('0.91');
        expect(turn.figure).not.toContain('<button');
    });
});
