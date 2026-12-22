// @vitest-environment jsdom
// View layers as kinds of subject (SchmidtDSE/glen#648): a kind names a
// layer, its features are chosen by a click, and its cells come from the
// layer's collection's hex asset.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadReport, layerRow, idFilter, layerFindQueries } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { resolveLayerKind, startReport, nameFromTiles } from '../core/report.js';
import { boundaryIds, boundaryLayers } from '../app/subject-map.js';
import { sidebarHooks } from '../app/layout-manager.js';
import { TAB_EVENT } from '../app/sidebar-tabs.js';

const fetchText = async (url) => { throw new Error(`no file ${url}`); };
const load = (cfg) => loadReport(cfg, { base: 'https://app.test/', fetchText });

const LAYER_CELLS = "SELECT DISTINCT h0, {{H3_COLUMN}} AS c FROM read_parquet('{{HEX}}', hive_partitioning = true) WHERE {{ID_FILTER}}";
const basin = { id: 'basin', singular: 'Basin', plural: 'Basins', layer: 'hydrobasins/unified-pmtiles', id_prop: 'HYBAS_ID', name: 'Basin {HYBAS_ID}', cells: { asset: 'levels-h6-hex', column: 'HYBAS_ID' } };
const config = {
    subject: {
        region: { id: 'world', label: 'World', cells: 'WORLD', res: 6 },
        layer_cells: LAYER_CELLS,
        kinds: [
            { id: 'country', singular: 'Country', plural: 'Countries', list: 'COUNTRIES', cells: 'COUNTRY {{ID}}', res: 8 },
            basin,
        ],
    },
    sections: [{ id: 's', queries: { a: 'AREA {{RES}} {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] }],
};

function fakeCatalog() {
    const stac = { assets: {
        'levels-h6-hex': {
            href: 'https://s3-west.nrp-nautilus.io/public-hydrobasins/levels-h6/hex/h0=*/data_0.parquet',
            'h3:native_resolution': 6,
            'table:columns': [{ name: 'level', type: 'int32' }, { name: 'HYBAS_ID', type: 'int64' }, { name: 'h6', type: 'uint64' }],
        },
    } };
    return {
        layers: new Map([
            ['hydrobasins/unified-pmtiles', { kind: 'vector', datasetId: 'hydrobasins', url: 'https://x/level_06.pmtiles', sourceLayer: 'hydrobasins_level_06', fields: { HYBAS_ID: 'Number' }, title: 'HydroBASINS level 6' }],
            ['rivers', { kind: 'vector', datasetId: 'rivers', url: 'https://x/rivers.geojson', geojson: true }],
        ]),
        datasets: new Map([['hydrobasins', { id: 'hydrobasins', url: 'https://s3-west.nrp-nautilus.io/public-hydrobasins/collection.json', stac }]]),
    };
}

describe('a layer kind in config', () => {
    it('is picked on the map, and needs a layer and layer_cells for cells from an asset', async () => {
        const spec = await load(config);
        const k = spec.subject.kinds[1];
        expect(k).toMatchObject({ layer: 'hydrobasins/unified-pmtiles', id_prop: 'HYBAS_ID', pick: ['map'], cells: null, cells_asset: { asset: 'levels-h6-hex', column: 'HYBAS_ID' } });
        expect(spec.subject.kinds[0].res).toBe(8);
        expect(spec.subject.region.res).toBe(6);
        expect(spec.subject.layer_cells).toBe(LAYER_CELLS);
        const kinds = (b) => ({ ...config, subject: { ...config.subject, kinds: [config.subject.kinds[0], b] } });
        // the id property may come from the catalog instead (below)
        expect((await load(kinds({ ...basin, id_prop: undefined }))).subject.kinds[1].id_prop).toBeNull();
        await expect(load(kinds({ ...basin, layer: undefined, list: 'L' }))).rejects.toThrow('needs a layer');
        await expect(load({ ...config, subject: { ...config.subject, layer_cells: undefined } })).rejects.toThrow('subject.layer_cells');
        await expect(load(kinds({ ...basin, res: 16 }))).rejects.toThrow('0 to 15');
        // a layer kind with a search keeps it, and is picked on the map too
        const searched = await load(kinds({ ...basin, search: 'S {{QUERY}}', lookup: 'L {{ID}}' }));
        expect(searched.subject.kinds[1].pick).toEqual(['search', 'map']);
        // the region may click into a layer kind, which has no boundary until the catalog is in
        const into = await load({ ...config, subject: { ...config.subject, region: { ...config.subject.region, pick: { map: 'basin' } } } });
        expect(into.subject.region.map_kind).toBe('basin');
    });

    it('names a subject from the feature, or by its kind and id without one', () => {
        const k = { id: 'basin', singular: 'Basin', name: '{NAME} ({HYBAS_ID})' };
        expect(layerRow(k, 1060000010, { NAME: 'Congo', HYBAS_ID: 1060000010 })).toEqual({ id: '1060000010', name: 'Congo (1060000010)', kind: 'basin' });
        expect(layerRow(k, '7')).toEqual({ id: '7', name: 'Basin 7', kind: 'basin' });
        expect(layerRow({ ...k, name: 'Basin {id}' }, '7').name).toBe('Basin 7');
        expect(layerRow({ ...k, name: null }, '7', { NAME: 'x' }).name).toBe('Basin 7');
        // a property name with a space or punctuation, as on the Ramsar tiles
        expect(layerRow({ ...k, name: '{Site name} ({Country/territory})' }, '7', { 'Site name': 'Okavango Delta', 'Country/territory': 'Botswana' }).name).toBe('Okavango Delta (Botswana)');
    });

    it('filters the id column with a typed, quoted literal', () => {
        expect(idFilter('106', { column: 'HYBAS_ID', type: 'int64' })).toBe(`"HYBAS_ID" = TRY_CAST('106' AS BIGINT)`);
        expect(idFilter('1.5', { column: 'a', type: 'Number' })).toBe(`"a" = TRY_CAST('1.5' AS DOUBLE)`);
        expect(idFilter("x' OR 1=1 --", { column: 'we"ird', type: 'string' })).toBe(`"we""ird" = 'x'' OR 1=1 --'`);
        expect(idFilter('KE', { column: 'country' })).toBe(`"country" = 'KE'`);
    });
});

describe('resolving a layer kind from the catalog', () => {
    it('takes the outlines from the View layer and the cells from the hex asset', async () => {
        const spec = await load(config);
        const k = spec.subject.kinds[1];
        expect(resolveLayerKind(k, fakeCatalog(), { layerCells: LAYER_CELLS })).toBeNull();
        expect(k.boundary).toEqual({ url: 'https://x/level_06.pmtiles', source_layer: 'hydrobasins_level_06', id_prop: 'HYBAS_ID', outline: false });
        expect(k.cells).toBe("SELECT DISTINCT h0, h6 AS c FROM read_parquet('s3://public-hydrobasins/levels-h6/hex/h0=*/data_0.parquet', hive_partitioning = true) WHERE {{ID_FILTER}}");
        expect(k.res).toBe(6);
        expect(k.id_column).toEqual({ column: 'HYBAS_ID', type: 'int64' });
        // the kind's own res wins over the asset's, so one layer_cells can roll any asset up to it
        const coarse = { ...structuredClone(spec.subject.kinds[1]), res: 4 };
        expect(resolveLayerKind(coarse, fakeCatalog(), { layerCells: LAYER_CELLS })).toBeNull();
        expect(coarse.res).toBe(4);
        // its outlines are the View layer's: no line of the report's own
        expect(boundaryLayers(k.boundary).map(l => l.type)).toEqual(['fill', 'line', 'circle', 'circle']);
        expect(boundaryLayers(k.boundary)[1].id).toBe(boundaryIds().layers.selected);
    });

    it('says what is missing: a layer that is not PMTiles, an asset or its resolution', async () => {
        const spec = await load(config);
        const k = () => structuredClone(spec.subject.kinds[1]);
        expect(resolveLayerKind({ ...k(), layer: 'nope' }, fakeCatalog())).toMatch(/not one of the app's PMTiles layers/);
        expect(resolveLayerKind({ ...k(), layer: 'rivers' }, fakeCatalog())).toMatch(/PMTiles/);
        expect(resolveLayerKind({ ...k(), cells_asset: { asset: 'gone', column: 'HYBAS_ID' } }, fakeCatalog(), { layerCells: LAYER_CELLS })).toMatch(/no asset "gone"/);
        const cat = fakeCatalog();
        delete cat.datasets.get('hydrobasins').stac.assets['levels-h6-hex']['h3:native_resolution'];
        expect(resolveLayerKind(k(), cat, { layerCells: LAYER_CELLS })).toMatch(/h3:native_resolution/);
        // a kind with its own cells query keeps it, and gets the id filter from the tiles' type
        const own = { ...k(), cells_asset: null, cells: 'OWN {{ID_FILTER}}' };
        expect(resolveLayerKind(own, fakeCatalog())).toBeNull();
        expect(own.cells).toBe('OWN {{ID_FILTER}}');
        expect(own.id_column).toEqual({ column: 'HYBAS_ID', type: 'Number' });
    });
});

describe('a layer kind from the catalog alone (SchmidtDSE/geo-workflows#1193)', () => {
    // the PMTiles asset says which property is a feature's id and which hex asset holds its cells
    const stacCatalog = (tiles = { 'table:primary_key': 'HYBAS_ID', 'glen:hex': { asset: 'levels-h6-hex', key: 'HYBAS_ID' } }) => {
        const cat = fakeCatalog();
        cat.layers.get('hydrobasins/unified-pmtiles').assetKey = 'unified-pmtiles';
        cat.datasets.get('hydrobasins').stac.assets['unified-pmtiles'] = { href: 'https://x/level_06.pmtiles', ...tiles };
        return cat;
    };
    const bare = { id: 'basin', singular: 'Basin', plural: 'Basins', layer: 'hydrobasins/unified-pmtiles' };
    const only = (kind) => load({ ...config, subject: { ...config.subject, kinds: [config.subject.kinds[0], kind] } }).then(s => s.subject.kinds[1]);

    it('needs only the layer: its id property and cells come from the asset', async () => {
        const k = await only(bare);
        expect(resolveLayerKind(k, stacCatalog(), { layerCells: LAYER_CELLS })).toBeNull();
        expect(k.id_prop).toBe('HYBAS_ID');
        expect(k.boundary.id_prop).toBe('HYBAS_ID');
        expect(k.cells_asset).toEqual({ asset: 'levels-h6-hex', column: 'HYBAS_ID' });
        expect(k.cells).toContain("read_parquet('s3://public-hydrobasins/levels-h6/hex/h0=*/data_0.parquet'");
        expect(k.res).toBe(6);
        expect(k.id_column).toEqual({ column: 'HYBAS_ID', type: 'int64' });
        expect(layerRow(k, '1060000010', null).name).toBe('Basin 1060000010');
    });

    it("lets the kind's own id_prop and cells win, and a one-column primary key in a list", async () => {
        const own = await only({ ...bare, id_prop: 'MAIN_BAS', cells: 'OWN {{ID_FILTER}}' });
        expect(resolveLayerKind(own, stacCatalog(), { layerCells: LAYER_CELLS })).toBeNull();
        expect(own.id_prop).toBe('MAIN_BAS');
        expect(own.cells_asset).toBeNull();
        expect(own.cells).toBe('OWN {{ID_FILTER}}');
        const listed = await only(bare);
        expect(resolveLayerKind(listed, stacCatalog({ 'table:primary_key': ['HYBAS_ID'] }), { layerCells: LAYER_CELLS })).toBeNull();
        expect(listed.id_prop).toBe('HYBAS_ID');
        expect(listed.cells_asset).toBeNull();   // no glen:hex: no cells
    });

    it('says what is missing: an id property, or layer_cells for the asset', async () => {
        expect(resolveLayerKind(await only(bare), fakeCatalog(), { layerCells: LAYER_CELLS })).toMatch(/no id_prop.*table:primary_key/);
        expect(resolveLayerKind(await only(bare), stacCatalog({ 'table:primary_key': ['A', 'B'] }))).toMatch(/table:primary_key/);
        expect(resolveLayerKind(await only(bare), stacCatalog())).toMatch(/subject\.layer_cells/);
    });
});

describe('a layer kind in the report', () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; history.replaceState(null, '', '/'); });
    afterEach(() => { sidebarHooks.tabs = null; });

    it("chooses a basin from a link by its id, and gives the queries its cells, resolution and id filter", async () => {
        const spec = await load(config);
        resolveLayerKind(spec.subject.kinds[1], fakeCatalog(), { layerCells: LAYER_CELLS });
        const query = vi.fn(async (sql) => (sql === 'COUNTRIES' ? [{ id: 'KE', name: 'Kenya' }] : [{ n: 1 }]));
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start({ initial: 'basin:1060000010' });
        await vi.waitFor(() => expect(report.current).toEqual({ id: '1060000010', name: 'Basin 1060000010', kind: 'basin' }));
        expect(report.tokens().RES).toBe('6');
        await vi.waitFor(() => expect(query.mock.calls.map(c => c[0])).toContain(
            "AREA 6 SELECT DISTINCT h0, h6 AS c FROM read_parquet('s3://public-hydrobasins/levels-h6/hex/h0=*/data_0.parquet', hive_partitioning = true) WHERE \"HYBAS_ID\" = TRY_CAST('1060000010' AS BIGINT)"));
        // the other kinds and the region give their own resolution
        report.choose('KE', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('KE'));
        expect(report.tokens().RES).toBe('8');
        report.clear();
        expect(report.tokens().RES).toBe('6');
        // the picker of a kind chosen only on the map says so
        report.setKind('basin');
        expect(document.querySelector('.report-hint')?.textContent).toBe('Click a Basin on the map.');
    });

    // SchmidtDSE/glen#662: a link gives no feature to name the subject from
    it("names a basin from a link once the map has its tiles, and re-runs only a query that reads its name", async () => {
        const spec = await load({ ...config, sections: [{ id: 's', queries: { a: 'AREA {{CELLS}}', b: "NAME '{{NAME}}'" }, cards: [{ type: 'number', query: 'a', field: 'n' }, { type: 'number', query: 'b', field: 'n' }] }] });
        const k = spec.subject.kinds[1];
        resolveLayerKind(k, fakeCatalog(), { layerCells: LAYER_CELLS });
        k.name = '{NAME}';
        const query = vi.fn(async (sql) => (sql === 'COUNTRIES' ? [{ id: 'KE', name: 'Kenya' }] : [{ n: 1 }]));
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start({ initial: 'basin:1060000010' });
        await vi.waitFor(() => expect(report.current?.name).toBe('Basin 1060000010'));
        await vi.waitFor(() => expect(query.mock.calls.map(c => c[0])).toContain("NAME 'Basin 1060000010'"));
        let tiles = [];
        const idle = [];
        const map = {
            getLayer: (id) => (id === 'layer-hydrobasins/unified-pmtiles' ? { source: 'src-basins' } : null),
            querySourceFeatures: vi.fn((source, { sourceLayer, filter }) => {
                expect([source, sourceLayer]).toEqual(['src-basins', 'hydrobasins_level_06']);
                return tiles.filter(f => String(f.properties.HYBAS_ID) === filter[2]);
            }),
            on: (event, fn) => { if (event === 'idle') idle.push(fn); },
        };
        const heard = vi.fn();
        report.subscribe(heard);
        nameFromTiles(map, report);
        expect(report.current.name).toBe('Basin 1060000010');
        // the feature arrives with its tiles
        tiles = [{ properties: { HYBAS_ID: 1060000010, NAME: 'Congo' } }];
        const before = query.mock.calls.length;
        idle.forEach(fn => fn());
        expect(report.current).toEqual({ id: '1060000010', name: 'Congo', kind: 'basin' });
        expect(document.querySelector('.report-subject').textContent).toBe('Congo');
        await vi.waitFor(() => expect(query.mock.calls.slice(before).map(c => c[0])).toEqual(["NAME 'Congo'"]));
        // the same subject is not looked for again, and listeners heard nothing
        const looks = map.querySourceFeatures.mock.calls.length;
        idle.forEach(fn => fn());
        expect(map.querySourceFeatures.mock.calls.length).toBe(looks);
        expect(heard).not.toHaveBeenCalled();
        // a clicked basin is named already; a renamed subject that is no longer current is left alone
        report.choose('1060000011', { kind: 'basin', source: 'map', properties: { HYBAS_ID: 1060000011, NAME: 'Nile' } });
        expect(report.current.name).toBe('Nile');
        expect(report.nameFromFeature('basin', '1060000010', { NAME: 'Congo' })).toBe(false);
    });

    async function start(cfg = config) {
        const clicks = new Map();
        const visible = new Map();
        const map = {
            addSource: vi.fn(), addLayer: vi.fn(), setFilter() {}, getCanvas: () => ({ style: {} }),
            getLayer: (id) => (id === 'layer-hydrobasins/unified-pmtiles' ? { source: 'src-basins' } : true),
            getSource: (id) => (id === 'src-basins' ? {} : null),
            on(event, layer, fn) { if (event === 'click') clicks.set(layer, fn); },
            setLayoutProperty(id, prop, v) { if (prop === 'visibility') visible.set(id, v); },
            fitBounds() {}, easeTo() {}, flyTo() {},
        };
        const layers = new Map([['hydrobasins/unified-pmtiles', { visible: false }], ['ecoregions/pmtiles', { visible: false }]]);
        // MapManager's one path: show raises to the top, and every listener hears
        const listeners = new Set();
        let order = [...layers.keys()];   // bottom to top
        const set = (id, visible) => { layers.get(id).visible = visible; listeners.forEach(fn => fn(id, visible)); };
        const mapManager = {
            map, ready: Promise.resolve(), addStateSection() {}, layers,
            showLayer: vi.fn((id) => { if (!layers.get(id).visible) order = [...order.filter(x => x !== id), id]; set(id, true); }),
            hideLayer: vi.fn((id) => set(id, false)),
            onVisibility: (fn) => listeners.add(fn),
            visibleTopDown: (ids) => [...order].reverse().filter(id => ids.includes(id) && layers.get(id).visible),
        };
        const query = vi.fn(async (sql) => (sql === 'COUNTRIES' ? [{ id: 'KE', name: 'Kenya' }] : [{ n: 1 }]));
        const catalog = fakeCatalog();
        catalog.layers.set('ecoregions/pmtiles', { kind: 'vector', datasetId: 'ecoregions', url: 'https://x/eco.pmtiles', sourceLayer: 'eco', fields: { ECO_ID: 'Number' } });
        const ctx = { config: cfg, query, catalog, tools: { registerLocal() {} }, layout: { menuMountId: 'pane' }, map: mapManager };
        const report = await startReport(ctx, { base: 'https://app.test/', fetchText });
        // each kind is clicked on its fill and, for points, its circles (SchmidtDSE/glen#692)
        await vi.waitFor(() => expect(clicks.size).toBe(report.kinds.filter(k => k.boundary).length * 2));
        const fill = boundaryIds('basin').layers.fill;
        return { report, map, mapManager, layers, click: (features) => clicks.get(fill)({ features }), shown: () => visible.get(fill) };
    }

    it("draws over the View layer's own source, turns the layer on with its kind and leaves it on, and names a clicked basin", async () => {
        const { report, map, mapManager, layers, click, shown } = await start();
        // the View layer's source, not a second copy of its tiles
        expect(map.addSource).not.toHaveBeenCalled();
        expect(map.addLayer.mock.calls.every(([l]) => l.source === 'src-basins')).toBe(true);
        expect(map.addLayer.mock.calls.map(([l]) => l.type)).toEqual(['fill', 'line', 'circle', 'circle']);
        report.setKind('basin');
        expect(mapManager.showLayer).toHaveBeenCalledWith('hydrobasins/unified-pmtiles');
        expect(shown()).toBe('visible');
        click([{ properties: { HYBAS_ID: 1060000010, SUB_AREA: 5 } }]);
        expect(report.current).toEqual({ id: '1060000010', name: 'Basin 1060000010', kind: 'basin' });
        report.choose('KE', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('KE'));
        // leaving the kind turns nothing off (SchmidtDSE/glen#657); its outlines stop taking clicks
        expect(mapManager.hideLayer).not.toHaveBeenCalled();
        expect(layers.get('hydrobasins/unified-pmtiles').visible).toBe(true);
        expect(shown()).toBe('none');
    });

    // SchmidtDSE/glen#657: View, the picker and the agent go through one path
    it('shows the kind when its layer is turned on anywhere, and keeps the subject', async () => {
        const { report, mapManager, shown } = await start();
        report.choose('KE', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('KE'));
        mapManager.showLayer('hydrobasins/unified-pmtiles');   // its checkbox, or the agent
        expect(report.kind).toBe('basin');
        expect(report.current.id).toBe('KE');
        expect(shown()).toBe('visible');
        expect(document.querySelector('.report-hint')?.textContent).toBe('Click a Basin on the map.');
    });

    it("moves to the subject's kind when the kind's layer is turned off", async () => {
        const { report, mapManager, shown } = await start();
        report.choose('KE', { kind: 'country' });
        await vi.waitFor(() => expect(report.current?.id).toBe('KE'));
        report.setKind('basin');
        mapManager.hideLayer('hydrobasins/unified-pmtiles');
        expect(report.kind).toBe('country');
        expect(shown()).toBe('none');
        // the region, with no subject of another kind
        report.setKind('region');
        report.setKind('basin');
        mapManager.hideLayer('hydrobasins/unified-pmtiles');
        expect(report.kind).toBe('region');
    });

    it('a report-drawn kind leaves the View layers on; the layer shown last is the kind', async () => {
        const eco = { id: 'eco', singular: 'Ecoregion', plural: 'Ecoregions', layer: 'ecoregions/pmtiles', id_prop: 'ECO_ID' };
        const { report, mapManager, layers } = await start({ ...config, subject: { ...config.subject, kinds: [...config.subject.kinds, eco] } });
        report.setKind('basin');
        report.setKind('eco');
        expect(layers.get('hydrobasins/unified-pmtiles').visible).toBe(true);
        expect(mapManager.visibleTopDown(['hydrobasins/unified-pmtiles', 'ecoregions/pmtiles'])).toEqual(['ecoregions/pmtiles', 'hydrobasins/unified-pmtiles']);
        report.setKind('country');
        expect(layers.get('ecoregions/pmtiles').visible).toBe(true);
        expect(report.kind).toBe('country');
        // turning off the kind on show falls to the topmost layer kind still on
        report.setKind('eco');
        mapManager.hideLayer('ecoregions/pmtiles');
        expect(report.kind).toBe('basin');
    });

    it("with subject tabs, a layer turned on from another tab waits for its own tab's picker", async () => {
        const tabbed = { ...config, subject: { ...config.subject, kinds: [...config.subject.kinds, { id: 'species', singular: 'Species', plural: 'Species', list: 'SPECIES', cells: 'RANGE {{ID}}' }],
            tabs: [{ id: 'region', label: 'Region', kinds: ['country', 'basin'], region: true }, { id: 'species', label: 'Species', kinds: ['species'] }] } };
        const { report, mapManager } = await start(tabbed);
        report.openTab('species');
        mapManager.showLayer('hydrobasins/unified-pmtiles');
        expect(report.kind).toBe('species');
        expect(report.kindInTab('region')).toBe('basin');
        report.openTab('region');
        expect(report.kind).toBe('basin');
        expect(report.current.kind).toBe('region');
    });

    it('chooses a basin only while the report is on show, so a click in View keeps its popup', async () => {
        const { report, shown, mapManager } = await start();
        report.setKind('basin');
        expect(shown()).toBe('visible');
        sidebarHooks.tabs = { active: 'layers' };
        document.dispatchEvent(new CustomEvent(TAB_EVENT, { detail: { tab: 'layers' } }));
        expect(shown()).toBe('none');
        // the reader may still see the layer in View: leaving the tab keeps it on
        expect(mapManager.hideLayer).not.toHaveBeenCalled();
        sidebarHooks.tabs = { active: 'report' };
        document.dispatchEvent(new CustomEvent(TAB_EVENT, { detail: { tab: 'report' } }));
        expect(shown()).toBe('visible');
    });
});

// SchmidtDSE/glen#678: the agent gave "Seychelles" as an EEZ's id, and the report came back empty
describe("a layer kind found by name in its collection's table", () => {
    beforeEach(() => { document.body.innerHTML = '<div id="pane"></div>'; history.replaceState(null, '', '/'); });

    const eezCatalog = (withTable = true) => {
        const cols = [{ name: 'MRGID_EEZ', type: 'int64' }, { name: 'GEONAME', type: 'string' }, { name: 'TERRITORY1', type: 'string' }, { name: 'AREA_KM2', type: 'int64' }];
        const stac = { assets: {
            'eez-pmtiles': { href: 'eez.pmtiles', type: 'application/vnd.pmtiles', roles: ['visual'], 'table:primary_key': 'MRGID_EEZ', 'glen:hex': { asset: 'eez-hex', key: 'MRGID_EEZ' } },
            'eez-hex': { href: 'hex/h0=*/data_0.parquet', type: 'application/x-parquet', roles: ['data'], 'h3:native_resolution': 8, 'table:columns': [...cols, { name: 'h8', type: 'uint64' }, { name: 'h0', type: 'uint64' }] },
            ...(withTable && { 'eez-parquet': { href: 'eez.parquet', type: 'application/x-parquet', roles: ['data'], 'table:primary_key': 'MRGID_EEZ', 'table:columns': [...cols, { name: 'geom', type: 'geometry' }] } }),
        } };
        return {
            layers: new Map([['high-seas/iho/eez-pmtiles', { kind: 'vector', datasetId: 'iho', assetKey: 'eez-pmtiles', url: 'https://x/eez.pmtiles', sourceLayer: 'eez', fields: { MRGID_EEZ: 'Number', GEONAME: 'String' } }]]),
            datasets: new Map([['iho', { id: 'iho', url: 'https://s3-west.nrp-nautilus.io/public-high-seas/iho/collection.json', stac }]]),
        };
    };
    const eezConfig = {
        subject: {
            layer_cells: LAYER_CELLS,
            kinds: [
                { id: 'country', singular: 'Country', plural: 'Countries', list: 'COUNTRIES', cells: 'COUNTRY {{ID}}' },
                { id: 'eez', singular: 'Exclusive economic zone', plural: 'Exclusive economic zones', layer: 'high-seas/iho/eez-pmtiles', name: '{GEONAME}' },
            ],
        },
        sections: [{ id: 's', queries: { a: 'AREA {{CELLS}}' }, cards: [{ type: 'number', query: 'a', field: 'n' }] }],
    };
    const SEY = { id: '8337', GEONAME: 'Seychellois Exclusive Economic Zone' };

    it("builds the lookup and search from the table: the id as text, the template's columns, every text column searched", async () => {
        const spec = await load(eezConfig);
        const k = spec.subject.kinds[1];
        expect(resolveLayerKind(k, eezCatalog(), { layerCells: LAYER_CELLS })).toBeNull();
        expect(k.find.lookup).toBe(`SELECT CAST("MRGID_EEZ" AS VARCHAR) AS id, "GEONAME" FROM read_parquet('s3://public-high-seas/iho/eez.parquet') WHERE CAST("MRGID_EEZ" AS VARCHAR) = '{{ID}}' LIMIT 1`);
        expect(k.find.search).toContain(`lower("TERRITORY1") LIKE '%' || lower('{{QUERY}}') || '%'`);
        expect(k.find.search).toContain('AS _exact');
        expect(k.find.search).not.toContain('AREA_KM2');
        // a float id that is whole reads as the tiles give it (ecoregion 3, not 3.0)
        const { lookup } = layerFindQueries({ id_prop: 'ECO_ID', name: '{ECO_NAME}' }, { path: 's3://e.parquet', columns: [{ name: 'ECO_ID', type: 'double' }, { name: 'ECO_NAME', type: 'string' }] });
        expect(lookup).toContain(`CASE WHEN "ECO_ID" = round("ECO_ID") THEN CAST(CAST("ECO_ID" AS BIGINT) AS VARCHAR)`);
        // not the hex asset, and none without a table
        const bare = (await load(eezConfig)).subject.kinds[1];
        resolveLayerKind(bare, eezCatalog(false), { layerCells: LAYER_CELLS });
        expect(bare.find).toBeNull();
    });

    it('chooses a feature by a name in any text column, by its id, and lists several', async () => {
        const spec = await load(eezConfig);
        resolveLayerKind(spec.subject.kinds[1], eezCatalog(), { layerCells: LAYER_CELLS });
        const query = vi.fn(async (sql) => {
            if (sql === 'COUNTRIES') return [{ id: 'SC', name: 'Seychelles' }];
            if (/WHERE CAST.*= '8337'/.test(sql)) return [SEY];
            if (/lower\('Seychelles'\)/.test(sql)) return [{ ...SEY, _exact: true }];
            if (/lower\('Islands'\)/.test(sql)) return [{ id: '1', GEONAME: 'A Islands EEZ', _exact: false }, { id: '2', GEONAME: 'B Islands EEZ', _exact: false }];
            if (/lower\(/.test(sql) || /WHERE CAST/.test(sql)) return [];
            return [{ n: 1 }];
        });
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        let found = report.choose('Seychelles', { kind: 'eez', source: 'agent' });
        expect(found.pending).toBe(true);
        found = await found.promise;
        expect(found.row).toMatchObject({ id: '8337', name: 'Seychellois Exclusive Economic Zone', kind: 'eez' });
        expect(report.current).toMatchObject({ id: '8337', kind: 'eez' });
        found = await report.choose('8337', { kind: 'eez' }).promise;
        expect(found.row.name).toBe('Seychellois Exclusive Economic Zone');
        found = await report.choose('Islands', { kind: 'eez' }).promise;
        expect(found.row).toBeNull();
        expect(found.matches.map(m => m.name)).toEqual(['A Islands EEZ', 'B Islands EEZ']);
        found = await report.choose('Atlantis', { kind: 'eez' }).promise;
        expect(found).toMatchObject({ row: null, matches: [] });
        expect(report.current.id).toBe('8337');
        // a click gives the feature, so no query is needed
        query.mockClear();
        found = report.choose('9000', { kind: 'eez', properties: { GEONAME: 'Clicked EEZ' } });
        expect(found.row).toEqual({ id: '9000', name: 'Clicked EEZ', kind: 'eez' });
        expect(query.mock.calls.some(c => /eez\.parquet/.test(c[0]))).toBe(false);
    });

    it('refuses a name for a numeric id when there is no table, and says how to find one', async () => {
        const spec = await load(eezConfig);
        resolveLayerKind(spec.subject.kinds[1], eezCatalog(false), { layerCells: LAYER_CELLS });
        const query = vi.fn(async (sql) => (sql === 'COUNTRIES' ? [] : [{ n: 1 }]));
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        const found = report.choose('Seychelles', { kind: 'eez' });
        expect(found.row).toBeNull();
        expect(found.error).toMatch(/chosen by its MRGID_EEZ, a number, and "Seychelles" is not one/);
        expect(report.current).toBeFalsy();
        expect(report.choose('8337', { kind: 'eez' }).row).toMatchObject({ id: '8337' });
    });
});
