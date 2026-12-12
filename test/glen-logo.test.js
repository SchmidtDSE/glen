import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * GLEN's mark is the hexed G from the GLEN website
 * (https://schmidtdse.github.io/glen-website/): one stroked path, a hexagon
 * open on its upper right that turns in to make a G. These assertions keep
 * glen's copies the website's mark, not a redrawing of it.
 */
const MARK = 'M150.5 37.2391L64.5 37.2391L21.5 111.717L64.5 186.195L150.5 186.195L193.5 111.717L107.522 111.717';
const INK = { light: '#383227', dark: '#f6f2ed' };

const paths = svg => [...svg.matchAll(/<path d="([^"]+)"/g)].map(m => m[1]);
const colours = svg => new Set([...svg.matchAll(/#[0-9a-f]{6}/gi)].map(m => m[0].toLowerCase()));

describe.each([
    ['app/assets/glen-logo.svg', INK.light],
    ['app/assets/glen-logo-white.svg', INK.dark],
])('%s', (file, ink) => {
    const svg = readFileSync(file, 'utf8');

    it('draws the website\'s mark, and nothing else', () => {
        expect(paths(svg)).toEqual([MARK]);
    });

    it('carries the GLEN wordmark as text, not as a decorative shape', () => {
        expect(svg).toContain('>GLEN<');
        expect(svg).toMatch(/aria-label="GLEN"/);
    });

    it('is the website\'s one ink colour for its background', () => {
        expect([...colours(svg)]).toEqual([ink]);
    });
});

describe('app/assets/favicon.svg', () => {
    const svg = readFileSync('app/assets/favicon.svg', 'utf8');

    it('is the mark alone, in the website\'s inks for light and dark tabs', () => {
        expect(paths(svg)).toEqual([MARK]);
        expect(colours(svg)).toEqual(new Set([INK.light, INK.dark]));
        expect(svg).toContain('prefers-color-scheme:dark');
    });
});
