// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { MapManager } from '../app/map-manager.js';

/**
 * Legend grouping (#328): visible legend sections cluster under a `.legend-group`
 * heading matching their layer `group`, mirroring the layer panel. Ungrouped
 * layers stay flat (backward compatible), and a group heading disappears once all
 * its members are hidden.
 */

function createLegendManager(states) {
    const mm = Object.create(MapManager.prototype);
    mm.layers = new Map(Object.entries(states));
    mm._legendEl = document.createElement('div');
    mm._legendContent = document.createElement('div');
    mm._legendItems = new Map();
    mm._legendGroups = new Map();
    mm._ensureLegend = () => {};
    return mm;
}

// Mirrors the utah-public-lands per-era boundary layers: a single-class
// categorical whose class label restates the display name.
const categorical = (displayName, group) => ({
    displayName,
    group,
    visible: true,
    legendType: 'categorical',
    legendClasses: [{ name: displayName, 'color-hint': 'ff0000' }],
});

describe('MapManager legend grouping (#328)', () => {
    it('clusters same-group layers under one heading; ungrouped stays flat', async () => {
        const mm = createLegendManager({
            A: categorical('2021 restored', 'Bears Ears'),
            B: categorical('2026 proposed', 'Bears Ears'),
            C: categorical('Statewide layer', null),
        });
        await mm._showLegend('A');
        await mm._showLegend('B');
        await mm._showLegend('C');

        // One group wrapper for "Bears Ears" holding both member sections.
        const groups = mm._legendContent.querySelectorAll('.legend-group');
        expect(groups).toHaveLength(1);
        expect(groups[0].querySelector('.legend-group-title').textContent).toBe('Bears Ears');
        expect(groups[0].querySelectorAll('.legend-section')).toHaveLength(2);

        // Ungrouped section is a direct child of #legend-content, not inside a group.
        const flatSections = [...mm._legendContent.children].filter(el => el.classList.contains('legend-section'));
        expect(flatSections).toHaveLength(1);
        expect(flatSections[0].textContent).toContain('Statewide layer');
    });

    it('collapses a single-class categorical to one row, no redundant heading (#328)', async () => {
        const mm = createLegendManager({
            A: categorical('2021 restored', 'Bears Ears'),
        });
        await mm._showLegend('A');
        const section = mm._legendContent.querySelector('.legend-section');
        // No per-layer <h4> heading (it would duplicate the sole class label)...
        expect(section.querySelector('h4')).toBeNull();
        // ...just one swatch row, labelled once.
        const rows = section.querySelectorAll('.legend-item');
        expect(rows).toHaveLength(1);
        expect(section.textContent.match(/2021 restored/g)).toHaveLength(1);
    });

    it('renders separate wrappers for distinct groups', async () => {
        const mm = createLegendManager({
            A: categorical('2021 restored', 'Bears Ears'),
            B: categorical('2021 restored', 'Grand Staircase-Escalante'),
        });
        await mm._showLegend('A');
        await mm._showLegend('B');
        expect(mm._legendContent.querySelectorAll('.legend-group')).toHaveLength(2);
        expect(mm._legendGroups.size).toBe(2);
    });

    it('hides the group heading only once every member is hidden, and restores it', async () => {
        const mm = createLegendManager({
            A: categorical('2021 restored', 'Bears Ears'),
            B: categorical('2026 proposed', 'Bears Ears'),
        });
        await mm._showLegend('A');
        await mm._showLegend('B');
        const wrapper = mm._legendGroups.get('Bears Ears');

        mm._hideLegend('A');
        expect(wrapper.style.display).not.toBe('none'); // B still visible

        mm._hideLegend('B');
        expect(wrapper.style.display).toBe('none'); // all hidden

        await mm._showLegend('A'); // reuse path re-shows the wrapper
        expect(wrapper.style.display).not.toBe('none');
    });

    it('escapes an untrusted group name (textContent, no HTML injection)', async () => {
        const mm = createLegendManager({
            A: categorical('2021 restored', '<img src=x onerror=alert(1)>'),
        });
        await mm._showLegend('A');
        const wrapper = mm._legendContent.querySelector('.legend-group');
        expect(wrapper.querySelector('img')).toBeNull();
        expect(wrapper.querySelector('.legend-group-title').textContent).toContain('<img');
    });
});

/** Ordered raster classes as one stepped bar, every class still described (SchmidtDSE/glen#602). */
describe('MapManager stepped legend (SchmidtDSE/glen#602)', () => {
    const years = n => Array.from({ length: n }, (_, i) => ({
        value: i + 1, name: `Lost in ${2001 + i}`,
        'color-hint': (255 - i * 8).toString(16).padStart(2, '0') + '2020',
    }));
    const raster = (classes, legendStepped = null) => ({
        displayName: 'Tree cover loss', type: 'raster', visible: true,
        legendType: 'categorical', legendClasses: classes, legendStepped,
    });

    it('draws many ordered classes as one bar labelled at its ends', async () => {
        const mm = createLegendManager({ L: raster(years(25)) });
        await mm._showLegend('L');
        const section = mm._legendContent.querySelector('.legend-section');
        expect(section.querySelectorAll('.legend-item')).toHaveLength(0);
        const steps = section.querySelectorAll('.legend-steps > span');
        expect(steps).toHaveLength(25);
        expect(steps[12].title).toBe('Lost in 2013');
        expect([...section.querySelectorAll('.legend-labels span')].map(s => s.textContent)).toEqual(['Lost in 2001', 'Lost in 2025']);
        const { legend } = mm.describeLegend('L');
        expect(legend.display).toBe('stepped');
        expect(legend.classes).toHaveLength(25);
        expect(legend.classes[0]).toEqual({ value: 1, label: 'Lost in 2001', color: '#ff2020' });
    });

    it('keeps a row per class when config asks, or for few classes', async () => {
        for (const state of [raster(years(25), false), raster(years(4))]) {
            const mm = createLegendManager({ L: state });
            await mm._showLegend('L');
            expect(mm._legendContent.querySelector('.legend-steps')).toBeNull();
            expect(mm._legendContent.querySelectorAll('.legend-item').length).toBe(state.legendClasses.length);
            expect(mm.describeLegend('L').legend.display).toBeUndefined();
        }
    });
});
