import { describe, it, expect } from 'vitest';
import {
    sampleTrack, cellBoundary, TrajectoryAnimation,
    cycleYearStart, cycleOffset, cycleLabel, parseCycleDate, trailPieces, entityMatches, trackTime,
    speedOptionsHtml,
} from '../app/animation-manager.js';

const T = (h) => new Date(`2026-01-01T${String(h).padStart(2, '0')}:00:00Z`).getTime();
const HOUR = 3600 * 1000;

// Two waypoints, each reported for a two-hour window, with a four-hour gap
// between the end of the first and the start of the second.
const track = {
    coords: [[-121, 40], [-120, 41]],
    times: [T(0), T(6)],
    endTimes: [T(2), T(8)],
};

describe('sampleTrack — smooth mode', () => {
    it('interpolates linearly between waypoints', () => {
        expect(sampleTrack(track, T(3))).toEqual([-120.5, 40.5]);
    });

    it('clamps to the endpoints outside the track range', () => {
        expect(sampleTrack(track, T(0) - HOUR)).toEqual([-121, 40]);
        expect(sampleTrack(track, T(99))).toEqual([-120, 41]);
    });

    it('never returns null inside the range — the path is continuous', () => {
        for (let h = 0; h <= 6; h++) expect(sampleTrack(track, T(h))).not.toBeNull();
    });
});

describe('sampleTrack — stepped mode', () => {
    const stepped = { stepped: true, holdMs: 0 };

    it('holds a waypoint for as long as it was reported', () => {
        expect(sampleTrack(track, T(0), stepped)).toEqual([-121, 40]);
        expect(sampleTrack(track, T(2), stepped)).toEqual([-121, 40]);
    });

    it('shows nothing in the gap between observation windows', () => {
        expect(sampleTrack(track, T(3), stepped)).toBeNull();
        expect(sampleTrack(track, T(5), stepped)).toBeNull();
    });

    it('shows nothing before the first observation or after the last', () => {
        expect(sampleTrack(track, T(0) - HOUR, stepped)).toBeNull();
        expect(sampleTrack(track, T(9), stepped)).toBeNull();
    });

    it('picks up again at the next observation', () => {
        expect(sampleTrack(track, T(7), stepped)).toEqual([-120, 41]);
    });

    it('never interpolates — a returned position is always a waypoint', () => {
        for (let h = 0; h <= 9; h++) {
            const pos = sampleTrack(track, T(h), stepped);
            if (pos) expect(track.coords).toContainEqual(pos);
        }
    });

    it('falls back to the hold window when the data has no end times', () => {
        const noEnds = { ...track, endTimes: null };
        const opts = { stepped: true, holdMs: 1 * HOUR };
        expect(sampleTrack(noEnds, T(0), opts)).toEqual([-121, 40]);
        expect(sampleTrack(noEnds, T(1), opts)).toEqual([-121, 40]);
        expect(sampleTrack(noEnds, T(2), opts)).toBeNull();
    });

    it('extends an observation window by the configured hold', () => {
        const opts = { stepped: true, holdMs: 2 * HOUR };
        expect(sampleTrack(track, T(4), opts)).toEqual([-121, 40]);
        expect(sampleTrack(track, T(5), opts)).toBeNull();
    });
});

describe('cellBoundary', () => {
    // Minimal h3-js stand-in: the real library is browser-loaded from a CDN.
    const fakeH3 = {
        latLngToCell: (lat, lng, res) => `cell-${lat}-${lng}-${res}`,
        cellToBoundary: () => [[-121, 40], [-120.9, 40.1], [-120.8, 40]],
    };

    it('closes the ring returned by h3', () => {
        const ring = cellBoundary([-121, 40], 6, fakeH3);
        expect(ring).toHaveLength(4);
        expect(ring[0]).toEqual(ring[3]);
    });

    it('returns null without an h3 library or a resolution', () => {
        expect(cellBoundary([-121, 40], 6)).toBeNull();
        expect(cellBoundary([-121, 40], null, fakeH3)).toBeNull();
    });
});

const DAY = 24 * HOUR;
const D = (iso) => new Date(`${iso}T00:00:00Z`).getTime();

describe('sampleTrack on a long track', () => {
    it('finds the right segment among many fixes', () => {
        const n = 1000;
        const long = {
            coords: Array.from({ length: n }, (_, i) => [i, 0]),
            times: Array.from({ length: n }, (_, i) => i * HOUR),
        };
        expect(sampleTrack(long, 500.25 * HOUR)).toEqual([500.25, 0]);
        expect(sampleTrack(long, 0)).toEqual([0, 0]);
        expect(sampleTrack(long, 999 * HOUR)).toEqual([999, 0]);
    });
});

describe('the seasonal clock', () => {
    it('starts each folded year on the cycle start, before or after New Year', () => {
        expect(cycleYearStart(D('2016-10-15'), '08-01')).toBe(D('2016-08-01'));
        expect(cycleYearStart(D('2017-04-20'), '08-01')).toBe(D('2016-08-01'));
        expect(cycleYearStart(D('2017-08-01'), '08-01')).toBe(D('2017-08-01'));
        expect(cycleYearStart(D('2017-04-20'))).toBe(D('2017-01-01'));
    });

    it('leaves out 29 February, so a leap year labels the dates it played', () => {
        const start = D('2016-01-01');
        expect(cycleLabel(cycleOffset(D('2016-02-28'), start))).toBe('28 Feb');
        expect(cycleLabel(cycleOffset(D('2016-02-29') + 12 * HOUR, start))).toBe('1 Mar');
        expect(cycleOffset(D('2016-02-29') + 12 * HOUR, start)).toBe(cycleOffset(D('2016-03-01'), start));
        expect(cycleLabel(cycleOffset(D('2016-03-01'), start))).toBe('1 Mar');
        expect(cycleLabel(cycleOffset(D('2016-12-31'), start))).toBe('31 Dec');
        // A cycle that starts in August reaches the leap day the next year.
        const aug = D('2015-08-01');
        expect(cycleLabel(cycleOffset(D('2016-05-15'), aug), '08-01')).toBe('15 May');
        expect(cycleOffset(D('2016-05-15'), aug)).toBe(cycleOffset(D('2017-05-15'), D('2016-08-01')));
        // A track that runs on past a year keeps counting without leap days.
        expect(cycleOffset(D('2017-03-01'), start)).toBe(365 * DAY + 59 * DAY);
        expect(cycleOffset(D('2015-06-01'), D('2015-01-01'))).toBe(D('2015-06-01') - D('2015-01-01'));
    });

    it('labels an offset as a day and month', () => {
        expect(cycleLabel(0, '08-01')).toBe('1 Aug');
        expect(cycleLabel(31 * DAY, '08-01')).toBe('1 Sep');
        expect(cycleLabel(152 * DAY + 3 * HOUR, '08-01')).toBe('31 Dec');
        expect(cycleLabel(153 * DAY, '08-01')).toBe('1 Jan');
    });

    it('reads MM-DD, and ignores the year of YYYY-MM-DD', () => {
        expect(parseCycleDate('08-01', '08-01')).toBe(0);
        expect(parseCycleDate('05-15', '08-01')).toBe(parseCycleDate('2009-05-15', '08-01'));
        expect(cycleLabel(parseCycleDate('05-15', '08-01'), '08-01')).toBe('15 May');
        expect(parseCycleDate('spring', '08-01')).toBeNaN();
    });
});

describe('the speed menu', () => {
    it('offers 1×, 2× and 4× with the speed selected', () => {
        expect(speedOptionsHtml(2)).toBe(
            '<option value="1">1×</option><option value="2" selected>2×</option><option value="4">4×</option>');
    });

    it('adds a speed the agent sets in its place among the others', () => {
        expect(speedOptionsHtml(3)).toBe(
            '<option value="1">1×</option><option value="2">2×</option>'
            + '<option value="3" selected>3×</option><option value="4">4×</option>');
        expect(speedOptionsHtml(0.5)).toMatch(/^<option value="0.5" selected>0.5×<\/option><option value="1">/);
    });

    it('falls back to 1× for a speed that is not a positive number', () => {
        expect(speedOptionsHtml(undefined)).toContain('<option value="1" selected>');
        expect(speedOptionsHtml(-2)).toContain('<option value="1" selected>');
    });
});

describe('trailPieces', () => {
    // Ten days due east, one fix a day.
    const tr = {
        coords: Array.from({ length: 11 }, (_, i) => [i, 0]),
        times: Array.from({ length: 11 }, (_, i) => i * DAY),
    };

    it('covers the last trailMs, fading from the tail to the head', () => {
        const pieces = trailPieces(tr, 6 * DAY, 4 * DAY, 4);
        expect(pieces).toHaveLength(4);
        expect(pieces.map(p => p.fade)).toEqual([0.25, 0.5, 0.75, 1]);
        expect(pieces[0].coords[0]).toEqual([2, 0]);
        expect(pieces[3].coords.at(-1)).toEqual([6, 0]);
    });

    it('keeps the waypoints inside each piece', () => {
        const [piece] = trailPieces(tr, 6 * DAY, 4 * DAY, 1);
        expect(piece.coords).toEqual([[2, 0], [3, 0], [4, 0], [5, 0], [6, 0]]);
    });

    it('starts short at the first fix and drains after the last', () => {
        // One day after the first fix, only the head quarter of the trail exists.
        expect(trailPieces(tr, 1 * DAY, 4 * DAY, 4).map(p => p.fade)).toEqual([1]);
        expect(trailPieces(tr, 2.5 * DAY, 4 * DAY, 4).map(p => p.fade)).toEqual([0.5, 0.75, 1]);
        const draining = trailPieces(tr, 12 * DAY, 4 * DAY, 4);
        expect(draining.map(p => p.fade)).toEqual([0.25, 0.5]);
        expect(draining.at(-1).coords.at(-1)).toEqual([10, 0]);
        expect(trailPieces(tr, 15 * DAY, 4 * DAY, 4)).toEqual([]);
        expect(trailPieces(tr, -DAY, 4 * DAY, 4)).toEqual([]);
    });
});

describe('entityMatches', () => {
    const elk = { id: 'a', species: 'Elk', herd: 'Jackson' };

    it('reads the forms set_filter writes', () => {
        expect(entityMatches(['==', ['get', 'species'], 'Elk'], elk)).toBe(true);
        expect(entityMatches(['==', 'species', 'Elk'], elk)).toBe(true);
        expect(entityMatches(['!=', ['get', 'species'], 'Elk'], elk)).toBe(false);
        expect(entityMatches(['match', ['get', 'species'], ['Elk', 'MuleDeer'], true, false], elk)).toBe(true);
        expect(entityMatches(['match', ['get', 'species'], 'Pronghorn', true, false], elk)).toBe(false);
        expect(entityMatches(['all', ['==', ['get', 'species'], 'Elk'], ['==', ['get', 'herd'], 'Piney']], elk)).toBe(false);
        expect(entityMatches(['any', ['==', ['get', 'species'], 'Moose'], ['==', ['get', 'herd'], 'Jackson']], elk)).toBe(true);
        expect(entityMatches(['!', ['==', ['get', 'herd'], 'Jackson']], elk)).toBe(false);
    });

    it('returns undefined for any other form, so MapLibre decides', () => {
        expect(entityMatches(['>=', ['get', 'year'], 2010], elk)).toBeUndefined();
        expect(entityMatches(['all', ['==', ['get', 'species'], 'Elk'], ['>', ['get', 'n'], 1]], elk)).toBeUndefined();
        expect(entityMatches(['==', ['get', 'species'], ['literal', 'Elk']], elk)).toBeUndefined();
    });
});

/**
 * A trajectory layer with its tracks parsed, built without its panel or map
 * layers (the panel needs a DOM, which these tests do not have).
 */
function layerFrom(features, config) {
    const anim = Object.create(TrajectoryAnimation.prototype);
    Object.assign(anim, {
        config: {
            timestamp_field: 'timestamps', id_field: 'id', mode: 'smooth', show_idle: true,
            trail_hours: null, trail_segments: 8, cycle: null, cycle_start: '01-01', ...config,
        },
        mode: 'smooth', paint: {}, map: { getSource: () => null, getLayer: () => null },
        sourceIds: {}, layerIds: {},
        tracksByEntity: new Map(), staticPositions: new Map(), propsByEntity: new Map(),
        globalStart: Infinity, globalEnd: -Infinity, allowedIds: null, playing: true, speed: 1,
    });
    anim._parseTracks({ type: 'FeatureCollection', features });
    anim.allEntities = [...anim.tracksByEntity.keys()];
    anim.animTime = anim.globalStart;
    return anim;
}

const migration = (id, species, from, days) => ({
    type: 'Feature',
    properties: { id, species, timestamps: [D(from), D(from) + days * DAY] },
    geometry: { type: 'LineString', coordinates: [[-110, 43], [-110, 44]] },
});

describe('a seasonal trajectory layer', () => {
    // Two spring migrations in different years and one in the fall.
    const features = [
        migration('elk-2009', 'Elk', '2009-04-20', 20),
        migration('elk-2016', 'Elk', '2016-04-25', 20),
        migration('pronghorn-2012', 'Pronghorn', '2012-10-10', 10),
    ];
    const cfg = { cycle: 'year', cycle_start: '08-01', show_idle: false, trail_hours: 72, trail_segments: 3 };

    it('plays every year on one clock from the cycle start', () => {
        const anim = layerFrom(features, cfg);
        expect(anim.globalStart).toBe(0);
        expect(anim.globalEnd).toBeGreaterThanOrEqual(365 * DAY);
        expect(anim.describe()).toMatchObject({ first: '1 Aug', cycle: 'year', cycleStart: '08-01' });
    });

    it('shows only the animals moving on a date, with their trails', () => {
        const anim = layerFrom(features, cfg);
        anim.setTime({ date: '05-01', play: false });
        const { points, trails } = anim._buildFrame(anim.animTime);
        expect(points.features.map(f => f.properties.id).sort()).toEqual(['elk-2009', 'elk-2016']);
        expect(trails.features.length).toBe(6);
        expect(trails.features.every(f => f.properties.species === 'Elk' && f.properties._fade > 0)).toBe(true);
        expect(anim.describe()).toMatchObject({ time: '1 May', playing: false });
    });

    it('filters by any property of the tracks, wherever they are', () => {
        const anim = layerFrom(features, cfg);
        anim.setFilter(['==', ['get', 'species'], 'Pronghorn']);
        expect([...anim.allowedIds]).toEqual(['pronghorn-2012']);
        anim.setTime({ date: '10-12' });
        expect(anim._buildFrame(anim.animTime).points.features.map(f => f.properties.id)).toEqual(['pronghorn-2012']);
    });

    it('keeps idle animals at their ends when show_idle is left on', () => {
        const anim = layerFrom(features, { cycle: 'year', cycle_start: '08-01' });
        anim.setTime({ date: '05-01' });
        expect(anim._buildFrame(anim.animTime).points.features).toHaveLength(3);
    });

    it('loops one year, drawing a track that crosses the cycle start at the start of the next loop (SchmidtDSE/glen#629)', () => {
        // A migration from 20 July to 19 August crosses the 1 August start.
        const anim = layerFrom([...features, migration('mule-2014', 'Mule deer', '2014-07-20', 30)], cfg);
        expect(anim.globalEnd).toBe(365 * DAY);
        const moving = (date) => {
            anim.setTime({ date });
            return anim._buildFrame(anim.animTime).points.features.map(f => f.properties.id).sort();
        };
        expect(moving('07-25')).toEqual(['mule-2014']);
        // early August: the same track, carried on from the end of the last loop
        expect(moving('08-10')).toEqual(['mule-2014']);
        expect(moving('10-12')).toEqual(['pronghorn-2012']);
        // one loop is one year: duration_seconds covers it once
        anim.config.duration_seconds = 120; anim.config.loop = true;
        anim.animTime = 0; anim.lastFrame = 0; anim.visible = false;
        globalThis.requestAnimationFrame ??= () => 0;
        anim._tick(120_000 - 1);
        expect(anim.animTime).toBeLessThan(365 * DAY);
        anim._tick(120_000 + 1);
        expect(anim.animTime).toBe(0);
        // a track's own time: the clock, or one year on where it is still under way
        const t = { start: 350 * DAY, end: 380 * DAY };
        expect(trackTime(t, 10 * DAY)).toBe(375 * DAY);
        expect(trackTime(t, 20 * DAY)).toBe(20 * DAY);
        expect(trackTime(t, 20 * DAY, 5 * DAY)).toBe(385 * DAY);
        expect(trackTime(t, 355 * DAY)).toBe(355 * DAY);
    });

    it('reports a date it cannot read', () => {
        const anim = layerFrom(features, cfg);
        expect(anim.setTime({ date: 'next spring' })).toMatchObject({ success: false });
    });

    it('draws no trail in stepped mode', () => {
        const anim = layerFrom(features, cfg);
        anim.mode = 'stepped';
        anim.setTime({ date: '05-01' });
        expect(anim._buildFrame(anim.animTime).trails.features).toEqual([]);
    });
});
