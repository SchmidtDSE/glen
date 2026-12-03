// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { catalogBrowserUrl, firstSentence, layerDetails, buildLayerInfo, FILTER_FROM, DEFAULT_CATALOG_BROWSER } from '../app/layer-info.js';
import { dataPageHtml } from '../app/data-page.js';
import { MapManager } from '../app/map-manager.js';

const FEE = 'https://s3-west.nrp-nautilus.io/public-padus/padus-4-1/fee/stac-collection.json';

const dataset = (n = 3) => ({
    url: FEE,
    description: 'Fee-owned protected areas from PAD-US 4.1. Use SELECT DISTINCT h10 before joining.',
    columns: Array.from({ length: n }, (_, i) => ({ name: `col_${i}`, type: 'string', description: `Column number ${i}` })),
    _rawStac: {
        id: 'fee', title: 'PAD-US 4.1 Fee', license: 'public-domain',
        providers: [{ name: 'USGS', roles: ['producer'] }],
        links: [{ rel: 'about', href: 'https://www.usgs.gov/padus' }, { rel: 'license', href: 'javascript:alert(1)' }],
        'sci:citation': 'U.S. Geological Survey (2024). PAD-US 4.1.',
    },
});

/** What a layer is, under its row (SchmidtDSE/glen#563). */
describe('layer details', () => {
    it("links a collection in the Portolan browser, another browser, or none", () => {
        expect(catalogBrowserUrl(FEE)).toBe(`${DEFAULT_CATALOG_BROWSER}#/external/s3-west.nrp-nautilus.io/public-padus/padus-4-1/fee/stac-collection.json`);
        expect(catalogBrowserUrl(FEE, 'https://radiantearth.github.io/stac-browser')).toMatch(/^https:\/\/radiantearth\.github\.io\/stac-browser\/#\/external\/s3-west/);
        expect(catalogBrowserUrl(FEE, false)).toBe(null);
        expect(catalogBrowserUrl(null)).toBe(null);
        expect(catalogBrowserUrl('file:///x.json')).toBe(null);
    });

    it("keeps a description's first sentence only", () => {
        expect(firstSentence('Fee lands from PAD-US 4.1. Use SELECT DISTINCT.')).toBe('Fee lands from PAD-US 4.1.');
        expect(firstSentence('Critical habitat designated by the U.S. Fish and Wildlife Service. More here.')).toBe('Critical habitat designated by the U.S. Fish and Wildlife Service.');
        expect(firstSentence('No full stop here')).toBe('No full stop here');
        expect(firstSentence('x'.repeat(400))).toHaveLength(280);
        expect(firstSentence('')).toBe('');
    });

    it('gathers the summary, citation, columns and link from the dataset', () => {
        const info = layerDetails(dataset());
        expect(info.summary).toBe('Fee-owned protected areas from PAD-US 4.1.');
        expect(info.citation.producers).toEqual(['USGS']);
        expect(info.columns).toHaveLength(3);
        expect(info.browserUrl).toMatch(/#\/external\//);
        expect(layerDetails(null)).toBe(null);
    });

    it('builds the panel with only safe links, and the columns on first open', () => {
        const box = document.createElement('div');
        box.appendChild(buildLayerInfo(document, layerDetails(dataset())));
        expect(box.querySelector('.li-summary').textContent).toBe('Fee-owned protected areas from PAD-US 4.1.');
        expect(box.querySelector('.li-meta').textContent).toBe('USGS · License: public-domain');
        expect(box.querySelector('.li-meta a')).toBe(null);   // the javascript: license link is dropped
        expect([...box.querySelectorAll('.li-links a')].map(a => a.textContent)).toEqual(['Open in catalog', 'Publisher page']);
        const cols = box.querySelector('.li-columns');
        expect(cols.querySelector('summary').textContent).toBe('Columns (3)');
        expect(cols.querySelector('ul')).toBe(null);
        cols.open = true;
        cols.dispatchEvent(new Event('toggle'));
        expect(cols.querySelectorAll('.li-column')).toHaveLength(3);
        expect(cols.querySelector('.li-filter')).toBe(null);
        const li = cols.querySelector('.li-column');
        li.click();
        expect(li.getAttribute('aria-expanded')).toBe('true');
    });

    it('filters a long column list by name or description', () => {
        const box = document.createElement('div');
        box.appendChild(buildLayerInfo(document, layerDetails(dataset(FILTER_FROM + 5))));
        const cols = box.querySelector('.li-columns');
        cols.open = true;
        cols.dispatchEvent(new Event('toggle'));
        const filter = cols.querySelector('.li-filter');
        filter.value = 'number 1';
        filter.dispatchEvent(new Event('input'));
        const shown = [...cols.querySelectorAll('.li-column')].filter(li => !li.hidden).map(li => li.querySelector('code').textContent);
        expect(shown).toEqual(['col_1', 'col_10', 'col_11', 'col_12', 'col_13', 'col_14', 'col_15', 'col_16', 'col_17', 'col_18', 'col_19']);
    });

    it('treats catalog text as text', () => {
        const ds = dataset();
        ds.description = '<img src=x onerror=alert(1)>';
        ds.columns = [{ name: '<b>x</b>', description: '<script>' }];
        const box = document.createElement('div');
        box.appendChild(buildLayerInfo(document, layerDetails(ds)));
        expect(box.querySelector('img, b, script')).toBe(null);
    });
});

describe('the ⓘ on a layer row', () => {
    let mm;
    beforeEach(() => {
        document.body.innerHTML = '<div id="layer-controls-container"></div>';
        mm = Object.create(MapManager.prototype);
        mm.layers = new Map([
            ['fee', { displayName: 'Fee Lands', visible: false }],
            ['hex-1', { displayName: 'Hex', visible: false }],
        ]);
        mm._controlsContainerEl = document.getElementById('layer-controls-container');
        mm.setLayerInfo(id => (id === 'fee' ? layerDetails(dataset()) : null));
    });

    const row = (id) => {
        const r = mm._createLayerItem(id, mm.layers.get(id));
        mm._controlsContainerEl.appendChild(r);
        return r;
    };

    it('shows only for a layer the catalog describes, and opens the panel under the row', () => {
        expect(row('hex-1').querySelector('.layer-info-btn')).toBe(null);
        const r = row('fee');
        const btn = r.querySelector('.layer-info-btn');
        expect(btn.getAttribute('aria-label')).toBe('About Fee Lands');
        expect(btn.previousElementSibling.tagName).toBe('LABEL');
        expect(r.querySelector('.layer-info')).toBe(null);   // built on first open
        btn.click();
        const panel = r.querySelector('.layer-info');
        expect(panel.hidden).toBe(false);
        expect(btn.getAttribute('aria-expanded')).toBe('true');
        expect(btn.getAttribute('aria-controls')).toBe(panel.id);
        btn.click();
        expect(panel.hidden).toBe(true);
    });

    it('keeps the info, controls and legend slots in one order', () => {
        const r = row('fee');
        mm._rowSlot('fee', 'layer-legend');
        mm._rowSlot('fee', 'layer-controls');
        r.querySelector('.layer-info-btn').click();
        expect([...r.children].map(c => c.className).slice(-3)).toEqual(['layer-info', 'layer-controls', 'layer-legend']);
    });
});

describe('the Data page', () => {
    it('links each dataset in the catalog browser, unless the app turns it off', () => {
        const d = { id: 'fee', title: 'Fee', stacUrl: FEE, producers: [], license: null, children: [] };
        expect(dataPageHtml([d])).toContain('#/external/s3-west.nrp-nautilus.io/public-padus');
        expect(dataPageHtml([d], { browser: false })).not.toContain('Open in catalog');
    });
});
