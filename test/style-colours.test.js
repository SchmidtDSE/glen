// @vitest-environment jsdom
// Reading the catalog's published styles: colours wrapped in a grey for "no
// value", and the publisher's own class names (glen:legend).
import { describe, it, expect } from 'vitest';
import { describeColor, guardMissingValues, styleToLayer, valueColour } from '../app/published-styles.js';
import { legendForStyle, deriveCategoricalLegend, deriveContinuousLegend } from '../app/legend-helpers.js';
import { MapManager } from '../app/map-manager.js';
import { applyPublishedStyle, describeLayer } from '../core/map-tools.js';

// As ca-dac, calenviroscreen and social-vulnerability publish them
const DAC = ['case', ['!', ['has', 'DAC23']], '#cccccc', ['match', ['to-string', ['get', 'DAC23']], 'Y', '#d84315', 'N', '#bbdefb', '#cccccc']];
const CES = ['case', ['==', ['typeof', ['get', 'P']], 'number'], ['interpolate', ['linear'], ['get', 'P'], 0, '#1A9641', 100, '#D7191C'], '#cccccc'];
const SVI = ['case', ['all', ['==', ['typeof', ['get', 'EP']], 'number'], ['!=', ['to-number', ['get', 'EP']], -999]],
    ['step', ['to-number', ['get', 'EP']], '#ffffb2', 21, '#fed976', 54, '#bd0026'], '#cccccc'];
const DAC_CLASSES = [{ label: 'Disadvantaged', color: '#D84315' }, { label: 'Not disadvantaged', color: '#bbdefb' }];
const fill = (c) => ({ 'fill-color': c });

describe('colours behind a grey for "no value"', () => {
    it('are read for the agent and the legend', () => {
        expect(describeColor(fill(DAC))).toEqual({ property: 'DAC23', kind: 'categorical', values: ['Y', 'N'] });
        expect(describeColor(fill(CES))).toEqual({ property: 'P', kind: 'continuous', range: [0, 100] });
        expect(describeColor(fill(SVI))).toEqual({ property: 'EP', kind: 'continuous', range: [21, 54] });
        expect(deriveCategoricalLegend(fill(DAC)).classes.map(c => c.value)).toEqual(['Y', 'N']);
        expect(deriveContinuousLegend(fill(CES)).gradient).toEqual(['#1A9641', '#D7191C']);
    });

    it('are left unread when the case says more than "no value"', () => {
        const ramp = ['step', ['get', 'x'], '#fee', 5, '#f00'];
        expect(valueColour(['case', ['==', ['get', 'x'], 0], '#00f', ramp])).toBeNull();                       // a colour of its own
        expect(valueColour(['case', ['==', ['get', 'other'], 0], '#ccc', ramp])).toBeNull();                   // another property
        expect(valueColour(['case', ['has', 'x'], ramp, ['has', 'y'], ramp, '#ccc'])).toBeNull();             // two ramps
        expect(valueColour(['case', ['has', 'x'], '#ccc', '#eee'])).toBeNull();
        expect(describeColor(fill(['step', ['/', ['get', 'a'], ['get', 'b']], '#fee', 1, '#f00']))).toBeNull(); // a ratio is no one property
    });

    it('keep the features with no value on the map', () => {
        expect(guardMissingValues('fill', fill(CES))).toEqual(fill(CES));
        const converted = fill(['interpolate', ['linear'], ['to-number', ['get', 'TC']], 0, '#fff', 14, '#408']);
        expect(guardMissingValues('fill', converted)).toEqual(converted);
        // a bare ramp still hides them: they would paint black
        expect(guardMissingValues('fill', fill(CES[2]))['fill-opacity'][0]).toBe('case');
    });
});

describe('a publisher\'s legend', () => {
    it('names the classes, each with the value it stands for', () => {
        expect(legendForStyle({ paint: fill(DAC), publishedClasses: DAC_CLASSES })).toEqual({
            legendType: 'categorical', legendPublished: true,
            legendClasses: [{ name: 'Disadvantaged', 'color-hint': '#D84315', value: 'Y' }, { name: 'Not disadvantaged', 'color-hint': '#bbdefb', value: 'N' }],
        });
        // a step's classes have no single value; two classes of one colour cannot be told apart
        expect(legendForStyle({ paint: fill(SVI), publishedClasses: [{ label: 'under 21 %', color: '#ffffb2' }] }).legendClasses[0]).not.toHaveProperty('value');
        const twice = [{ label: 'A', color: '#bbdefb' }, { label: 'B', color: '#bbdefb' }];
        expect(legendForStyle({ paint: fill(DAC), publishedClasses: twice }).legendClasses[0]).not.toHaveProperty('value');
    });

    it('gives way to the paint when a colour is not drawn, or a class is malformed', () => {
        for (const bad of [[{ label: 'Gone', color: '#6a1b9a' }], [...DAC_CLASSES, { label: 'No colour' }], []]) {
            expect(legendForStyle({ paint: fill(DAC), publishedClasses: bad })).toMatchObject({ legendPublished: false, legendClasses: [{ name: 'Y' }, { name: 'N' }] });
        }
        expect(legendForStyle(null)).toEqual({ legendType: null, legendClasses: null, legendPublished: false });
    });

    it('counts the outline\'s colour when the fill is clear', () => {
        // as utah/ugs-uranium publishes its area boundaries
        const publishedClasses = [{ label: 'Uranium area', color: '#6A1B9A' }];
        const style = { paint: { 'fill-color': '#000000', 'fill-opacity': 0 }, outlinePaint: { 'line-color': '#6A1B9A' }, publishedClasses };
        expect(legendForStyle(style)).toMatchObject({ legendPublished: true, legendClasses: [{ name: 'Uranium area', 'color-hint': '#6A1B9A' }] });
        expect(legendForStyle({ ...style, paint: { 'fill-color': '#000000', 'fill-opacity': 0.4 } }).legendPublished).toBe(false);
    });

    it('is read from the style\'s metadata', () => {
        const doc = { metadata: { 'glen:legend': { type: 'categorical', classes: DAC_CLASSES } }, layers: [{ type: 'fill', paint: fill(DAC) }] };
        expect(styleToLayer(doc).publishedClasses).toEqual(DAC_CLASSES);
        expect(styleToLayer({ ...doc, metadata: { 'glen:legend': { type: 'categorical' } } }).publishedClasses).toBeNull();
    });
});

describe('switching to a style with its own class names', () => {
    function setup() {
        const boot = fill(['match', ['get', 'g'], '1', '#111111', '#888888']);
        const mm = Object.create(MapManager.prototype);
        mm.layers = new Map([['l', { layerId: 'l', mapLayerId: 'm', displayName: 'L', visible: true, type: 'vector', filter: null, defaultFilter: null,
            defaultPaint: boot, ...legendForStyle({ paint: boot }) }]]);
        mm._refreshLegend = () => {};
        mm.map = { setPaintProperty() {}, setFilter() {}, getLayer: () => ({ type: 'fill' }) };
        const style = { renderType: 'fill', title: 'DAC', paint: fill(DAC), publishedClasses: DAC_CLASSES };
        const catalog = { layers: new Map([['l', { layerId: 'l', kind: 'vector', renderType: 'fill', fields: {}, styles: new Map([['dac', style]]) }]]), datasets: new Map() };
        return { mm, catalog, labels: () => mm.describeLegend('l').legend.classes?.map(c => `${c.value}:${c.label}`) };
    }

    it('shows them until the colours change, and drops them on a reset', () => {
        const { mm, catalog, labels } = setup();
        const out = applyPublishedStyle(mm, catalog, 'l', 'dac');
        expect(out.colours_by).toEqual({ property: 'DAC23', kind: 'categorical', values: ['Y', 'N'], labels: { Y: 'Disadvantaged', N: 'Not disadvantaged' } });
        expect(labels()).toEqual(['Y:Disadvantaged', 'N:Not disadvantaged']);
        mm.setStyle('l', { 'fill-opacity': 0.3 });
        expect(labels()).toEqual(['Y:Disadvantaged', 'N:Not disadvantaged']);
        mm.setStyle('l', fill(['match', ['get', 'DAC23'], 'Y', '#ff0000', '#888888']));
        expect(labels()).toEqual(['Y:Y']);
        mm.resetStyle('l');
        expect(labels()).toEqual(['1:1']);
    });

    it('tells the agent the names in describe_layer', () => {
        const { catalog } = setup();
        expect(describeLayer(catalog, catalog.layers.get('l')).styles[0].colours_by.labels).toEqual({ Y: 'Disadvantaged', N: 'Not disadvantaged' });
    });
});

describe('numbers in the hover', () => {
    const show = (f, v) => MapManager.prototype._formatTooltipValue(f, v);
    it('are rounded, except whole numbers, text and coordinates', () => {
        expect(show('CIscore', 33.0824519025573)).toBe(33.08);
        expect(show('share', 0.004567891)).toBe(0.00457);
        expect(show('change', -12.3456)).toBe(-12.35);
        expect(show('tract', 6013392202)).toBe(6013392202);
        expect(show('year', 2024)).toBe(2024);
        expect(show('code', '1.23456789')).toBe('1.23456789');
        expect(show('Latitude', 37.87162345)).toBe(37.87162);
        expect(show('platform', 1.23456)).toBe(1.23);
    });
});
