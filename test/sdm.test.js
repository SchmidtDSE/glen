// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    buildSpec, domainSpec, uploadOccurrences, presenceColumn, linkSpec, parseLinkSpec, scenarioLabel, viewBox,
    speciesLookupSql, previewSql, iucnFindSql, pickIucn, protectedShareSql, iucnAgreementSql, toS3, pythonCode, rCode,
} from '../app/sdm.js';
import sdmPlugin, { sdmOptions, SDM_LINK_KEY } from '../core/plugins/sdm.js';

const GBIF = { index: 's3://gbif/index.parquet', hex: 's3://gbif/hex/h0=*/data_0.parquet' };
const IUCN = { hex: 's3://iucn/hex', index: 's3://iucn/index.parquet', taxonomy: 's3://iucn/tax.parquet' };
const pt = (x, y, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [x, y] } });

describe('the SDM request (SchmidtDSE/glen#585)', () => {
    const base = { source: 'gbif', realm: 'land', species: { name: 'Lynx pardinus' }, algorithms: ['maxent'], covariates: ['bioclim'], domain: { type: 'buffer', buffer_km: 100 } };

    it('sends only what differs from the server\'s defaults, so a link is the same request', () => {
        expect(buildSpec(base)).toEqual({ occurrences: { gbif: { species: 'Lynx pardinus' } }, algorithms: ['maxent'], covariates: ['bioclim'], domain: { type: 'buffer', buffer_km: 100 } });
        const all = buildSpec({ ...base, algorithms: ['maxent', 'rf'], maxUncertainty: 500, minYear: 2000, bias: 'target_group', resolution: 7, threshold: 'p10', scenario: 'ssp585-2041-2070', allowOff: true });
        expect(all).toMatchObject({
            occurrences: { gbif: { species: 'Lynx pardinus', max_uncertainty_m: 500, min_year: 2000 } },
            ensemble: true, background: { n: 20000, bias: 'target_group' }, resolution: 7, threshold: 'p10',
            project_to: 'ssp585-2041-2070', allow_offshore: true,
        });
        const marine = buildSpec({ ...base, source: 'obis', realm: 'marine', species: { name: 'Caretta caretta', aphiaid: 137205 }, scenario: 'ssp585-2041-2070', allowOff: true });
        expect(marine).toMatchObject({ occurrences: { obis: { aphiaid: 137205, species: 'Caretta caretta' } }, realm: 'marine', allow_onshore: true });
        expect(marine.project_to).toBeUndefined();
        const up = buildSpec({ ...base, source: 'upload', upload: { points: [[1, 2]], absences: [[3, 4]] } });
        expect(up.occurrences).toEqual({ points: [[1, 2]], absences: [[3, 4]] });
    });

    it('gives the study area its part, with a depth range for the sea', () => {
        expect(domainSpec({ type: 'buffer', bufferKm: '250' })).toEqual({ type: 'buffer', buffer_km: 250 });
        expect(domainSpec({ type: 'region', region: ' us-ca ' })).toEqual({ type: 'region', region: 'US-CA' });
        expect(domainSpec({ type: 'bbox', bbox: [1, 2, 3, 4], depth: ['', '200'] })).toEqual({ type: 'bbox', bbox: [1, 2, 3, 4], depth_range: [0, 200] });
        expect(viewBox([-200, -89, 12.3456, 40])).toEqual([-180, -85, 12.35, 40]);
    });

    it('keeps a GBIF or OBIS request in the link, never an upload', () => {
        const spec = buildSpec(base);
        expect(parseLinkSpec(linkSpec(spec))).toEqual(spec);
        expect(linkSpec({ ...spec, occurrences: { points: [[1, 2]] } })).toBeNull();
        expect(parseLinkSpec('{"occurrences":{"points":[[1,2]]},"algorithms":[],"covariates":[]}')).toBeNull();
        expect(parseLinkSpec('not json')).toBeNull();
        expect(scenarioLabel('ssp585-2041-2070')).toBe('SSP5-8.5, 2041–2070');
    });
});

describe('records from an upload', () => {
    const feats = [
        ...Array.from({ length: 6 }, (_, i) => pt(-120 + i * 0.1, 37.123456789, { species: 'A', presence: 1 })),
        pt(-121, 38, { species: 'A', presence: 0 }),
        pt(-121, 38.5, { species: 'A', presence: 'absent' }),
        pt(-119, 36, { species: 'B', presence: 1 }),
    ];

    it('splits presences from absences by a column, and keeps one species of several', () => {
        const all = uploadOccurrences(feats, { presence: 'presence' });
        expect([all.points.length, all.absences.length]).toEqual([7, 2]);
        expect(all.points[0]).toEqual([-120, 37.12346]);
        const a = uploadOccurrences(feats, { presence: 'presence', only: { column: 'species', value: 'A' } });
        expect([a.points.length, a.absences.length]).toEqual([6, 2]);
        // with no presence column every point is a presence
        expect(uploadOccurrences(feats).points).toHaveLength(9);
        expect(presenceColumn([{ name: 'species' }, { name: 'Presence' }])).toBe('Presence');
        expect(presenceColumn([{ name: 'species' }])).toBeNull();
    });

    it('refuses fewer than five presences', () => {
        expect(() => uploadOccurrences(feats, { only: { column: 'species', value: 'B' } })).toThrow('at least 5 presence points (found 1)');
    });
});

describe('the SDM tab\'s SQL', () => {
    it('reads only the datasets the options give, and quotes names', () => {
        const sql = speciesLookupSql(GBIF, ["O'Brien's lynx"], 'lynx par');
        expect(sql).toContain("read_parquet('s3://gbif/index.parquet')");
        expect(sql).toContain("'O''Brien''s lynx'");
        expect(sql).toContain("starts_with(species, 'Lynx par')");
        expect(previewSql({ gbif: GBIF }, { source: 'gbif', name: 'Lynx pardinus', maxUncertainty: 500, minYear: 2000 }))
            .toMatch(/s3:\/\/gbif\/hex[\s\S]*u <= 500[\s\S]*/);
        expect(previewSql({ obis: { hex: 's3://obis' } }, { source: 'obis', aphiaid: '137205', minYear: 2000 })).toMatch(/aphiaid = 137205 AND date_year >= 2000/);
        expect(iucnFindSql(IUCN, 'Lynx pardinus')).toContain("split_part(sci_name, ' ', 2) = 'pardinus'");
    });

    it('takes an epithet match only when it is the only one', () => {
        const rows = [{ sci_name: 'Felis pardinus' }, { sci_name: 'Puma pardinus' }];
        expect(pickIucn(rows, 'Lynx pardinus')).toBeNull();
        expect(pickIucn([rows[0]], 'Lynx pardinus')).toBe(rows[0]);
        expect(pickIucn([...rows, { sci_name: 'Lynx pardinus' }], 'Lynx pardinus').sci_name).toBe('Lynx pardinus');
    });

    it('credits a coarse model cell by its share of resolution-8 children in a protected area', () => {
        const r = { resolution: 6, artifacts: { predictions_parquet: 'https://s3.example/sdm/run/pred.parquet', projection_parquet: 'https://s3.example/sdm/run/proj.parquet' } };
        const sql = protectedShareSql([{ hex: 's3://wdpa' }, { hex: 's3://oecm' }], r);
        expect(sql).toContain('/ 49');
        expect(sql).toContain("read_parquet('s3://sdm/run/pred.parquet')");
        expect(sql).toContain("'future' AS scenario");
        expect(sql).toMatch(/s3:\/\/wdpa[\s\S]*UNION[\s\S]*s3:\/\/oecm/);
        expect(iucnAgreementSql(IUCN, r, '22')).toContain('id_no = 22');
        expect(toS3('https://host/b/k.parquet')).toBe('s3://b/k.parquet');
    });

    it('writes code that sends the same request to the same server', () => {
        const spec = { occurrences: { gbif: { species: "Ursus arctos" } }, algorithms: ['rf'] };
        expect(pythonCode(spec, 'https://sdm.example/mcp')).toContain('URL = "https://sdm.example/mcp"');
        expect(pythonCode(spec, 'u')).toContain(JSON.stringify(spec));
        expect(rCode(spec, 'u')).toContain(`spec_json <- '${JSON.stringify(spec)}'`);
    });
});

describe('the SDM plugin', () => {
    const ALGOS = { default: ['maxent'], algorithms: { maxent: { summary: 'MaxEnt', reference: 'Phillips', data: 'presence', speed: 'fast' }, rf: { summary: 'RF', reference: 'B', data: 'presence', speed: 'slow' } } };
    const COVS = { default: ['bioclim'], layers: { bioclim: { description: 'Climate', columns: ['bio1'] }, elevation: { description: 'Elevation', columns: ['elev'] } }, future_scenarios: ['ssp585-2041-2070'] };
    const RESULT = {
        status: 'done', run_id: 'r1', final_model: 'maxent', resolution: 6, suitable_area_km2: 12345,
        cv_metrics: { maxent: { auc: 0.91, tss: 0.7, boyce: 0.8 } }, threshold: { value: 0.3 },
        occurrences: { records: 120, presence_cells_at_res: 80 },
        artifacts: { predictions_parquet: 'https://s3.example/p.parquet', map_layers: { suitability: { geojson_url: 'https://s3.example/s.geojson' }, range: { geojson_url: 'https://s3.example/r.geojson' } } },
    };
    let ctx, calls, win;

    beforeEach(() => {
        document.body.innerHTML = '<div id="pane"></div>';
        calls = [];
        win = new EventTarget();
        win.location = { href: 'https://app.test/', search: '', pathname: '/', hash: '' };
        win.history = { replaceState: vi.fn() };
        ctx = {
            addTab: vi.fn(() => document.getElementById('pane')),
            noteTabNews: vi.fn(),
            callTool: vi.fn(async (name, args) => {
                calls.push([name, args]);
                if (name === 'list_sdm_algorithms') return JSON.stringify(ALGOS);
                if (name === 'list_covariate_layers') return JSON.stringify(COVS);
                if (name === 'fit_sdm') return JSON.stringify({ status: 'running', run_id: 'r1' });
                if (name === 'get_sdm_result') return JSON.stringify(RESULT);
                throw new Error(name);
            }),
            query: vi.fn(async () => [{ scenario: 'current', cells: 100, protected_cells: 25 }]),
            uploads: { open: vi.fn() },
        };
    });

    it('keeps only dataset blocks with their paths', () => {
        const o = sdmOptions({ gbif: { index: 'x' }, iucn: IUCN, protected_areas: [{ label: 'WDPA' }, { hex: 's3://wdpa' }], methods_url: 'javascript:alert(1)' });
        expect(o.gbif).toBeNull();
        expect(o.iucn).toBe(IUCN);
        expect(o.protected_areas).toEqual([{ hex: 's3://wdpa' }]);
        expect(o.methods_url).toBeNull();
        expect(o.label).toBe('SDM');
    });

    it('adds its tab, fills the menus from the server, and fits an uploaded file of points', async () => {
        await sdmPlugin.setup(ctx, { gbif: GBIF, protected_areas: [{ hex: 's3://wdpa' }] }, { win });
        await ctx.sdm.ready;
        expect(ctx.addTab).toHaveBeenCalledWith('sdm', 'SDM');
        const pane = document.getElementById('pane');
        expect([...pane.querySelectorAll('input[name="sdm-algo"]')].map(i => [i.value, i.checked])).toEqual([['maxent', true], ['rf', false]]);
        expect([...pane.querySelectorAll('.sdm-scenario option')].map(o => o.textContent)).toEqual(['None (current climate only)', 'SSP5-8.5, 2041–2070']);
        const run = pane.querySelector('.sdm-run');
        expect(run.disabled).toBe(true);   // no species yet

        // an upload arrives while GBIF is chosen: a dot on the tab, and it is on offer
        const features = Array.from({ length: 6 }, (_, i) => pt(i, i, { presence: i === 5 ? 0 : 1, sp: 'A' }));
        win.dispatchEvent(new CustomEvent('geojson-read', { detail: { kind: 'point', displayName: 'frogs', geojson: { features }, attributes: [{ name: 'presence', type: 'number' }, { name: 'sp', type: 'string' }] } }));
        expect(ctx.noteTabNews).toHaveBeenCalledWith('sdm');
        pane.querySelector('.sdm-source [data-src="upload"]').click();
        expect(pane.querySelector('.sdm-presence').value).toBe('presence');
        expect(pane.querySelector('[data-panel="upload"]').textContent).toMatch(/5 presence points and 1 absences/);
        expect(run.disabled).toBe(false);

        const r = await ctx.sdm.tab.fit();
        expect(r.run_id).toBe('r1');
        const fit = calls.find(c => c[0] === 'fit_sdm')[1];
        expect(fit.occurrences.points).toHaveLength(5);
        expect(fit.occurrences.absences).toEqual([[5, 5]]);
        expect(calls.find(c => c[0] === 'get_sdm_result')[1]).toEqual({ run_id: 'r1', wait_seconds: 60 });
        // an upload is too large for the link
        expect(win.history.replaceState).not.toHaveBeenCalled();
        expect(pane.querySelector('.sdm-card h3').textContent).toBe('frogs');
        expect(pane.querySelector('.sdm-tile-value').textContent).toBe('0.91');
        await vi.waitFor(() => expect(pane.querySelector('.sdm-pa-current').textContent).toBe('25%'));
        expect(pane.querySelector('.sdm-status').textContent).toMatch(/Done/);
        expect(pane.querySelector('.sdm-status').hasAttribute('aria-busy')).toBe(false);
    });

    it('names a fit after what was fitted, though the reader chose another species meanwhile', async () => {
        let release;
        const held = new Promise(r => { release = r; });
        const base = ctx.callTool;
        ctx.callTool = vi.fn(async (name, args) => (name === 'get_sdm_result' ? (await held, base(name, args)) : base(name, args)));
        ctx.query = vi.fn(async () => []);
        await sdmPlugin.setup(ctx, { gbif: GBIF }, { win });
        await ctx.sdm.ready;
        const tab = ctx.sdm.tab;
        tab.chooseSpecies({ name: 'Lynx pardinus' });
        const fitting = tab.fit();
        tab.chooseSpecies({ name: 'Panthera onca' });
        release();
        await fitting;
        expect(document.querySelector('.sdm-card h3').textContent).toBe('Lynx pardinus');
    });

    it('offers only uploads for land species when the app gives OBIS and no GBIF, and skips a GBIF link', async () => {
        win.location.search = `?${SDM_LINK_KEY}=${encodeURIComponent(JSON.stringify({ occurrences: { gbif: { species: 'Lynx pardinus' } }, algorithms: ['rf'], covariates: ['elevation'] }))}`;
        win.location.href = `https://app.test/${win.location.search}`;
        await sdmPlugin.setup(ctx, { obis: { hex: 's3://obis' } }, { win });
        await ctx.sdm.ready;
        expect(calls.some(c => c[0] === 'fit_sdm')).toBe(false);
        const tab = ctx.sdm.tab;
        expect(tab.state.source).toBe('upload');
        tab.setRealm('marine');
        tab.setSource('obis');
        expect(tab.state.source).toBe('obis');
        tab.setRealm('land');
        expect(tab.state.source).toBe('upload');
    });

    it('says so when the server cannot be reached', async () => {
        ctx.callTool = vi.fn(async () => { throw new Error('no tool "list_sdm_algorithms" is registered'); });
        await sdmPlugin.setup(ctx, { gbif: GBIF }, { win });
        await ctx.sdm.ready;
        expect(document.querySelector('.sdm-status').textContent).toMatch(/Could not reach the SDM server: no tool/);
        expect(document.querySelector('.sdm-run').disabled).toBe(true);
    });

    it('refits a request from the link', async () => {
        const spec = { occurrences: { gbif: { species: 'Lynx pardinus' } }, algorithms: ['rf'], covariates: ['elevation'], domain: { type: 'country', country: 'PT' } };
        win.location.search = `?${SDM_LINK_KEY}=${encodeURIComponent(JSON.stringify(spec))}`;
        win.location.href = `https://app.test/${win.location.search}`;
        ctx.query = vi.fn(async () => []);
        await sdmPlugin.setup(ctx, { gbif: GBIF }, { win });
        await ctx.sdm.ready;
        const fit = calls.find(c => c[0] === 'fit_sdm')[1];
        expect(fit).toEqual(spec);
    });

    it('adds nothing on a page with no sidebar', async () => {
        ctx.addTab = () => null;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await sdmPlugin.setup(ctx, {}, { win });
        warn.mockRestore();
        expect(ctx.sdm).toBeUndefined();
    });
});
