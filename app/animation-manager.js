/**
 * animation-manager.js — Temporal animation layers
 *
 * TrajectoryAnimation: animates points along timestamped LineString
 * trajectories. Each input feature is a LineString with a parallel array
 * of ISO timestamps (one per coordinate). The animation loops the
 * combined time range.
 *
 * Two playback modes, because the two make very different claims about the
 * data:
 *
 *   - `smooth`  — interpolates each entity's position linearly between
 *     waypoints. Reads as continuous tracking, so it is an *illustration* of
 *     the sequence, not a record of the path travelled.
 *   - `stepped` — shows only the observations themselves. An entity appears at
 *     a waypoint for as long as that waypoint was reported and then vanishes
 *     until the next one, with no interpolation and no track line. Where the
 *     observations are grid cells rather than points (`hex_resolution`), the
 *     cell footprint is drawn instead of a dot, so the rendered extent matches
 *     the resolution of the data.
 *
 * In smooth mode a layer can also draw a fading trail behind each moving
 * entity (`trail_hours`), fold many years of tracks onto one seasonal clock
 * (`cycle: "year"`), and leave out entities outside their own time range
 * (`show_idle: false`). Together these animate thousands of migrations, such
 * as GPS-collared elk and deer, without clutter.
 *
 * Owns MapLibre sublayers (track-lines, trails, cells, dots, labels) and a
 * small playback-controls panel. Lifecycle methods (setVisible / setFilter /
 * destroy) let MapManager treat it like any other layer.
 */

import { SLOT } from './overlay-rail.js';
import { mountSetting, refreshSettings, SETTING } from './settings-section.js';

const DEFAULTS = {
    loop: true,
    duration_seconds: 30,
    dot_radius: 7,
    show_track_line: true,
    track_line_opacity: 0.35,
    show_labels: true,
    timestamp_field: 'timestamps',
    id_field: 'id',
    mode: 'smooth',          // 'smooth' | 'stepped'
    mode_toggle: false,      // offer a mode switch in the controls panel
    end_timestamp_field: null,  // parallel array: last time each waypoint held
    hold_hours: null,        // how long an observation stays up (see _holdMs)
    hex_resolution: null,    // H3 resolution of the observations, if gridded
    hex_opacity: 0.55,
    trail_hours: null,       // smooth mode: a fading trail this long behind each entity
    trail_width: 2,
    trail_opacity: 0.9,
    trail_segments: 8,       // pieces the trail is drawn in, each fainter toward the tail
    cycle: null,             // 'year': fold every track onto one year
    cycle_start: '01-01',    // MM-DD the folded year starts on
    show_idle: true,         // false: draw an entity only within its own time range
};

const DAY_MS = 24 * 3600 * 1000;
const YEAR_MS = 365 * DAY_MS;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Hold applied to a stepped observation when the data carries no end time. */
const DEFAULT_HOLD_HOURS = 6;

const MODE_LABELS = {
    stepped: 'observed only',
    smooth: 'interpolated',
};

export class TrajectoryAnimation {
    /**
     * @param {maplibregl.Map} map
     * @param {Object} opts
     * @param {string}  opts.layerId       — logical layer id from catalog
     * @param {string}  opts.displayName   — label for the controls panel
     * @param {string}  opts.tracksUrl     — URL of trajectory GeoJSON (LineStrings)
     * @param {string} [opts.staticUrl]    — URL of static-positions GeoJSON
     * @param {Object}  opts.config        — `animation` block from layers-input.json
     * @param {Object} [opts.paint]        — `default_style` from asset config
     */
    constructor(map, opts) {
        this.map = map;
        this.layerId = opts.layerId;
        this.displayName = opts.displayName || opts.layerId;
        this.config = { ...DEFAULTS, ...opts.config };
        this.paint = opts.paint || {};
        this.mode = this.config.mode === 'stepped' ? 'stepped' : 'smooth';

        // The layer id as is: MapLibre takes any string, and flattening it
        // let two layers share ids (SchmidtDSE/glen#492).
        const safe = this.layerId;
        this.sourceIds = {
            lines: `src-${safe}-anim-lines`,
            trails: `src-${safe}-anim-trails`,
            cells: `src-${safe}-anim-cells`,
            dots:  `src-${safe}-anim-dots`,
            labels: `src-${safe}-anim-labels`,
        };
        this.layerIds = {
            lines: `layer-${safe}-anim-lines`,
            trails: `layer-${safe}-anim-trails`,
            cellFill: `layer-${safe}-anim-cells-fill`,
            cellLine: `layer-${safe}-anim-cells-outline`,
            dots:  `layer-${safe}-anim-dots`,
            labels: `layer-${safe}-anim-labels`,
        };

        this.tracksByEntity = new Map();   // id → { coords, times, endTimes, start, end }
        this.staticPositions = new Map();  // id → [lon, lat]
        this.propsByEntity = new Map();    // id → scalar feature properties
        this.allEntities = [];
        this.globalStart = Infinity;
        this.globalEnd = -Infinity;

        this.playing = true;
        this.visible = true;
        this.speed = 1;
        this.animTime = 0;
        this.lastFrame = null;
        this.rafId = null;
        this.filterExpr = null;
        this.allowedIds = null;   // null = all allowed
        this.destroyed = false;

        this._panel = null;
        this._ready = this._init(opts.tracksUrl, opts.staticUrl);
    }

    get ready() { return this._ready; }

    /** Cells are drawn only when the data is gridded and h3-js is loaded. */
    get cellsEnabled() {
        return this.config.hex_resolution != null && typeof h3 !== 'undefined';
    }

    async _init(tracksUrl, staticUrl) {
        const fetches = [fetch(tracksUrl).then(r => r.json())];
        if (staticUrl) fetches.push(fetch(staticUrl).then(r => r.json()));
        const [tracksData, staticData] = await Promise.all(fetches);

        this._parseTracks(tracksData);
        if (staticData) this._parseStatic(staticData);

        this.allEntities = [
            ...new Set([...this.tracksByEntity.keys(), ...this.staticPositions.keys()]),
        ];

        if (this.globalStart === Infinity) {
            // No trajectories — fall back to static dots at their latest position
            this.globalStart = 0;
            this.globalEnd = 1;
        }
        this.animTime = this.globalStart;

        this._addLayers(tracksData);
        this._buildControls();
        this._applyMode();
        this._tick = this._tick.bind(this);
        this.rafId = requestAnimationFrame(this._tick);
    }

    _parseTracks(geojson) {
        const { id_field, timestamp_field, end_timestamp_field } = this.config;
        for (const feat of geojson.features || []) {
            if (!feat.geometry || feat.geometry.type !== 'LineString') continue;
            const id = feat.properties?.[id_field];
            const rawTimes = feat.properties?.[timestamp_field];
            if (id == null || !Array.isArray(rawTimes)) continue;
            const coords = feat.geometry.coordinates;
            let times = rawTimes.map(t => new Date(t).getTime());
            if (coords.length !== times.length || coords.length < 2) continue;
            // On a seasonal clock the whole track is measured from the start
            // of the folded year of its first fix, so a track that crosses the
            // cycle's start stays in one piece.
            const yearStart = this.config.cycle === 'year'
                ? cycleYearStart(times[0], this.config.cycle_start) : null;
            const fold = yearStart == null ? (t => t) : (t => cycleOffset(t, yearStart));
            times = times.map(fold);
            // Optional parallel array: the last time each waypoint was still
            // being reported. Only honoured when it lines up 1:1 with the
            // waypoints — a mismatched array is data we can't trust.
            const rawEnds = end_timestamp_field
                ? feat.properties?.[end_timestamp_field] : null;
            const endTimes = Array.isArray(rawEnds) && rawEnds.length === times.length
                ? rawEnds.map(t => fold(new Date(t).getTime()))
                : null;
            const end = endTimes ? endTimes[endTimes.length - 1] : times[times.length - 1];
            this.tracksByEntity.set(id, { coords, times, endTimes, start: times[0], end });
            this.propsByEntity.set(id, scalarProps(feat.properties));
            this.globalStart = Math.min(this.globalStart, times[0]);
            this.globalEnd = Math.max(this.globalEnd, end);
        }
        // A seasonal clock plays exactly one year, whatever the data covers.
        // A track that crosses the cycle's start runs past it, and is drawn
        // there at the start of the next loop (trackTime, SchmidtDSE/glen#629).
        if (this.config.cycle === 'year' && this.tracksByEntity.size) {
            this.globalStart = 0;
            this.globalEnd = YEAR_MS;
        }
    }

    /** Milliseconds of trail drawn behind each entity, or 0 for none. */
    _trailMs() {
        const h = Number(this.config.trail_hours);
        return this.mode === 'smooth' && h > 0 ? h * 3600 * 1000 : 0;
    }

    _parseStatic(geojson) {
        const { id_field } = this.config;
        for (const feat of geojson.features || []) {
            const id = feat.properties?.[id_field];
            if (id == null) continue;
            const centroid = this._featureCentroid(feat);
            if (!centroid) continue;
            this.staticPositions.set(id, centroid);
            if (!this.propsByEntity.has(id)) {
                this.propsByEntity.set(id, scalarProps(feat.properties));
            }
        }
    }

    _featureCentroid(feat) {
        const g = feat.geometry;
        if (!g) return null;
        if (g.type === 'Point') return g.coordinates;
        if (g.type === 'Polygon') return _ringCentroid(g.coordinates[0]);
        if (g.type === 'MultiPolygon') return _ringCentroid(g.coordinates[0][0]);
        return null;
    }

    /** Milliseconds an observation stays displayed past the time it was last seen. */
    _holdMs() {
        const hours = this.config.hold_hours != null
            ? this.config.hold_hours
            : (this.config.end_timestamp_field ? 0 : DEFAULT_HOLD_HOURS);
        return Math.max(0, hours) * 3600 * 1000;
    }

    _addLayers(tracksData) {
        const map = this.map;
        const { dot_radius, show_labels, id_field, hex_opacity } = this.config;
        const lineColor = this.paint['line-color'] || '#1976d2';
        const circleColor = this.paint['circle-color'] || '#1976d2';
        const circleStroke = this.paint['circle-stroke-color'] || '#ffffff';
        const lineWidth = this.paint['line-width'] ?? 2;

        // The track-line layer is always added, even when hidden: `setFilter`
        // resolves entity IDs by asking MapLibre to evaluate the filter against
        // this source, and a source with no layer using it is never tiled.
        // Hiding is done with opacity, not `visibility`, for the same reason.
        map.addSource(this.sourceIds.lines, { type: 'geojson', data: tracksData });
        map.addLayer({
            id: this.layerIds.lines,
            source: this.sourceIds.lines,
            type: 'line',
            paint: {
                'line-color': lineColor,
                'line-width': lineWidth,
                'line-opacity': 0,
            },
        });

        const emptyFC = { type: 'FeatureCollection', features: [] };

        // Trails are drawn as short pieces whose opacity falls toward the
        // tail. A line-gradient would fade them more smoothly, but it cannot
        // take a colour per feature, and the paint here may colour by species.
        map.addSource(this.sourceIds.trails, { type: 'geojson', data: emptyFC });
        map.addLayer({
            id: this.layerIds.trails,
            source: this.sourceIds.trails,
            type: 'line',
            layout: { 'line-cap': 'butt', 'line-join': 'round' },
            paint: {
                'line-color': lineColor,
                'line-width': this.config.trail_width,
                'line-opacity': ['*', this.config.trail_opacity, ['get', '_fade']],
            },
        });

        if (this.cellsEnabled) {
            map.addSource(this.sourceIds.cells, { type: 'geojson', data: emptyFC });
            map.addLayer({
                id: this.layerIds.cellFill,
                source: this.sourceIds.cells,
                type: 'fill',
                paint: {
                    'fill-color': this.paint['fill-color'] || circleColor,
                    'fill-opacity': hex_opacity,
                },
            });
            map.addLayer({
                id: this.layerIds.cellLine,
                source: this.sourceIds.cells,
                type: 'line',
                paint: {
                    'line-color': this.paint['fill-outline-color'] || '#333333',
                    'line-width': 1,
                },
            });
        }

        map.addSource(this.sourceIds.dots, { type: 'geojson', data: emptyFC });
        map.addLayer({
            id: this.layerIds.dots,
            source: this.sourceIds.dots,
            type: 'circle',
            paint: {
                'circle-radius': dot_radius,
                'circle-color': circleColor,
                'circle-stroke-width': 2,
                'circle-stroke-color': circleStroke,
                // Any other circle paint from the config, such as
                // circle-blur for a glow or circle-stroke-width: 0.
                ...circlePaint(this.paint),
            },
        });

        if (show_labels) {
            map.addSource(this.sourceIds.labels, { type: 'geojson', data: emptyFC });
            map.addLayer({
                id: this.layerIds.labels,
                source: this.sourceIds.labels,
                type: 'symbol',
                layout: {
                    'text-field': ['get', id_field],
                    'text-size': 11,
                    'text-offset': [0, 1.4],
                    'text-anchor': 'top',
                    'text-allow-overlap': false,
                },
                paint: {
                    'text-color': '#222',
                    'text-halo-color': '#ffffff',
                    'text-halo-width': 1,
                },
            });
        }
    }

    _buildControls() {
        const panel = document.createElement('div');
        panel.className = 'param anim-controls';
        panel.dataset.layerId = this.layerId;
        const modeSelect = this.config.mode_toggle ? `
            <select class="anim-mode" title="Playback mode" aria-label="Playback mode">
                <option value="stepped">${MODE_LABELS.stepped}</option>
                <option value="smooth">${MODE_LABELS.smooth}</option>
            </select>` : '';
        const name = escapeHtml(this.displayName);
        panel.innerHTML = `
            <div class="param-head">
                <span class="step-label anim-label" title="${name}">${name}</span>
                <span class="param-value anim-time"></span>
            </div>
            <div class="rc-row">
                <button type="button" class="rc-play anim-play" title="Play / Pause" aria-label="Play or pause">❚❚</button>
                ${modeSelect}
                <select class="anim-speed" title="Speed" aria-label="Speed">${speedOptionsHtml(this.speed)}</select>
            </div>
        `;
        mountSetting(panel, SETTING.ANIMATION, { railSlot: SLOT.ANIMATION });

        this._panel = panel;
        this._playBtn = panel.querySelector('.anim-play');
        this._timeEl = panel.querySelector('.anim-time');
        this._speedEl = panel.querySelector('.anim-speed');
        this._modeEl = panel.querySelector('.anim-mode');

        this._playBtn.addEventListener('click', () => {
            this.playing = !this.playing;
            this._playBtn.textContent = this.playing ? '❚❚' : '▶';
            if (this.playing) this.lastFrame = null;
        });
        this._speedEl.addEventListener('change', () => {
            this.speed = Number(this._speedEl.value) || 1;
        });
        if (this._modeEl) {
            this._modeEl.value = this.mode;
            this._modeEl.addEventListener('change', () => {
                this.setMode(this._modeEl.value);
            });
        }
    }

    /** Switch playback mode ('smooth' | 'stepped') at runtime. */
    setMode(mode) {
        const next = mode === 'stepped' ? 'stepped' : 'smooth';
        if (next === this.mode) return;
        this.mode = next;
        if (this._modeEl) this._modeEl.value = next;
        this._applyMode();
        this._renderFrame();
    }

    /**
     * Per-mode sublayer visibility. The track line only makes sense in smooth
     * mode (it is the interpolation made explicit); cells replace dots in
     * stepped mode when the observations are gridded.
     */
    _layerVisible(key) {
        const smooth = this.mode === 'smooth';
        if (key === 'lines') return smooth && this.config.show_track_line;
        if (key === 'trails') return this._trailMs() > 0;
        if (key === 'cellFill' || key === 'cellLine') return !smooth;
        if (key === 'dots') return smooth || !this.cellsEnabled;
        return true;   // labels
    }

    _applyMode() {
        const map = this.map;
        if (map.getLayer(this.layerIds.lines)) {
            map.setPaintProperty(
                this.layerIds.lines, 'line-opacity',
                this._layerVisible('lines') ? this.config.track_line_opacity : 0,
            );
        }
        for (const key of ['trails', 'cellFill', 'cellLine', 'dots']) {
            const id = this.layerIds[key];
            if (!map.getLayer(id)) continue;
            const on = this.visible && this._layerVisible(key);
            map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
        }
    }

    _tick(now) {
        if (this.destroyed) return;
        if (this.visible && this.playing && this.lastFrame !== null) {
            const delta = now - this.lastFrame;
            const durationMs = this.config.duration_seconds * 1000;
            const timeRange = Math.max(1, this.globalEnd - this.globalStart);
            this.animTime += (delta / durationMs) * timeRange * this.speed;
            if (this.animTime > this.globalEnd) {
                this.animTime = this.config.loop ? this.globalStart : this.globalEnd;
                if (!this.config.loop) this.playing = false;
            }
        }
        this.lastFrame = now;

        if (this.visible) this._renderFrame();
        this.rafId = requestAnimationFrame(this._tick);
    }

    _renderFrame() {
        const { points, cells, trails } = this._buildFrame(this.animTime);
        const dotsSrc = this.map.getSource(this.sourceIds.dots);
        if (dotsSrc) dotsSrc.setData(points);
        const trailsSrc = this.map.getSource(this.sourceIds.trails);
        if (trailsSrc) trailsSrc.setData(trails);
        const cellsSrc = this.map.getSource(this.sourceIds.cells);
        if (cellsSrc) cellsSrc.setData(cells);
        if (this.config.show_labels) {
            const labelsSrc = this.map.getSource(this.sourceIds.labels);
            if (labelsSrc) labelsSrc.setData(points);
        }
        if (this._timeEl) this._timeEl.textContent = this._formatTime(this.animTime);
    }

    /**
     * Build the frame at `time`: a point FeatureCollection (dots and labels)
     * and, in stepped mode with gridded data, the matching cell footprints.
     */
    _buildFrame(clock) {
        const { id_field, hex_resolution, show_idle, trail_segments } = this.config;
        const stepped = this.mode === 'stepped';
        const holdMs = this._holdMs();
        const trailMs = this._trailMs();
        const points = [];
        const cells = [];
        const trails = [];
        for (const id of this.allEntities) {
            if (this.allowedIds && !this.allowedIds.has(id)) continue;
            let pos;
            const track = this.tracksByEntity.get(id);
            if (track) {
                const time = this.config.cycle === 'year'
                    ? trackTime(track, clock, Math.max(trailMs, holdMs)) : clock;
                // An idle entity (before its first fix or after its last) is
                // left out, but its trail drains away after it arrives.
                const idle = !stepped && show_idle === false
                    && (time < track.start || time > track.end);
                if (trailMs && time >= track.start && time <= track.end + trailMs) {
                    const props = { ...this.propsByEntity.get(id), [id_field]: id };
                    for (const piece of trailPieces(track, time, trailMs, trail_segments)) {
                        trails.push({
                            type: 'Feature',
                            geometry: { type: 'LineString', coordinates: piece.coords },
                            properties: { ...props, _fade: piece.fade },
                        });
                    }
                }
                if (idle) continue;
                pos = sampleTrack(track, time, { stepped, holdMs });
            } else {
                // Entities known only from the static-positions asset don't
                // move, so there is nothing to interpolate or to blink out.
                pos = this.staticPositions.get(id);
            }
            if (!pos) continue;
            const props = { ...this.propsByEntity.get(id), [id_field]: id };
            points.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: pos },
                properties: props,
            });
            if (stepped && this.cellsEnabled) {
                const ring = cellBoundary(pos, hex_resolution);
                if (ring) {
                    cells.push({
                        type: 'Feature',
                        geometry: { type: 'Polygon', coordinates: [ring] },
                        properties: props,
                    });
                }
            }
        }
        return {
            points: { type: 'FeatureCollection', features: points },
            cells: { type: 'FeatureCollection', features: cells },
            trails: { type: 'FeatureCollection', features: trails },
        };
    }

    _formatTime(epochMs) {
        if (!isFinite(epochMs) || this.globalEnd === 1) return '';
        if (this.config.cycle === 'year') return cycleLabel(epochMs, this.config.cycle_start);
        const d = new Date(epochMs);
        return d.toLocaleString(undefined, {
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        });
    }

    // ---- Playback, for the agent's set_time tool ----

    /**
     * Jump to a date, start or stop playback, or change the speed.
     * On a seasonal clock a date's year is ignored: "05-15" and "2016-05-15"
     * both mean 15 May.
     *
     * @param {{date?: string, play?: boolean, speed?: number}} args
     * @returns {{success: boolean, error?: string}}
     */
    setTime({ date, play, speed } = {}) {
        if (date) {
            const t = this.config.cycle === 'year'
                ? parseCycleDate(date, this.config.cycle_start)
                : new Date(date).getTime();
            if (!isFinite(t)) {
                return { success: false, error: `Could not read the date "${date}".` };
            }
            this.animTime = Math.min(this.globalEnd, Math.max(this.globalStart, t));
        }
        if (speed != null && Number(speed) > 0) {
            this.speed = Number(speed);
            // The menu gains the agent's speed when it is not one of its own.
            if (this._speedEl) this._speedEl.innerHTML = speedOptionsHtml(this.speed);
        }
        if (play === true || play === false) {
            this.playing = play;
            if (play) this.lastFrame = null;
            if (this._playBtn) this._playBtn.textContent = play ? '❚❚' : '▶';
        }
        this._renderFrame();
        return { success: true };
    }

    /** The time on screen and the range played, for get_map_state and set_time. */
    describe() {
        const label = (t) => this._formatTime(t);
        return {
            time: label(this.animTime),
            first: label(this.globalStart),
            last: label(this.globalEnd),
            playing: this.playing,
            speed: this.speed,
            ...(this.config.cycle === 'year' && { cycle: 'year', cycleStart: this.config.cycle_start }),
        };
    }

    // ---- Lifecycle ----

    setVisible(visible) {
        this.visible = visible;
        for (const [key, id] of Object.entries(this.layerIds)) {
            if (!this.map.getLayer(id)) continue;
            const on = visible && this._layerVisible(key);
            // The track line is hidden by opacity (see _addLayers), so its
            // `visibility` only tracks the layer as a whole.
            const vis = (key === 'lines' ? visible : on) ? 'visible' : 'none';
            this.map.setLayoutProperty(id, 'visibility', vis);
        }
        this._applyMode();
        if (this._panel) this._panel.style.display = visible ? '' : 'none';
        refreshSettings();
        if (visible) this.lastFrame = null;
    }

    /**
     * Apply a filter expression to the animated layers. The track-lines
     * sublayer gets the filter directly (MapLibre handles it). For
     * setData-driven dots/cells/trails/labels we derive the set of entity IDs
     * that pass the filter. The common forms (see `entityMatches`) are read
     * against each entity's properties, which covers every entity. Any other
     * expression is evaluated by MapLibre against the tracks source, which
     * sees only the features in tiles it has loaded.
     */
    setFilter(expr) {
        this.filterExpr = expr;
        if (this.map.getLayer(this.layerIds.lines)) {
            this.map.setFilter(this.layerIds.lines, expr);
        }
        if (!expr) {
            this.allowedIds = null;
            return;
        }
        const { id_field } = this.config;
        const own = new Set();
        let readable = true;
        for (const id of this.allEntities) {
            const hit = entityMatches(expr, { ...this.propsByEntity.get(id), [id_field]: id });
            if (hit === undefined) { readable = false; break; }
            if (hit) own.add(id);
        }
        if (readable) {
            this.allowedIds = own;
            return;
        }
        this.allowedIds = new Set();
        const matched = this.map.getSource(this.sourceIds.lines)
            ? this.map.querySourceFeatures(this.sourceIds.lines, { filter: expr })
            : [];
        for (const f of matched) {
            const id = f.properties?.[id_field];
            if (id != null) this.allowedIds.add(id);
        }
        // No source features to evaluate against (source not yet tiled, or the
        // layer is hidden) — fall back to reading the filter ourselves.
        if (this.allowedIds.size === 0) this._fallbackFilterIds(expr);
    }

    _fallbackFilterIds(expr) {
        // Handles ["==", ["get", field], val], legacy ["==", field, val],
        // and ["match", ["get", field], [vals], true, false] — the forms the
        // agent's set_filter tool actually emits. Unknown shapes → permissive.
        const { id_field } = this.config;
        const getField = (e) => Array.isArray(e) && e[0] === 'get' ? e[1] : e;
        if (!Array.isArray(expr)) { this.allowedIds = null; return; }
        const [op, a, ...rest] = expr;
        if ((op === '==' || op === '!=') && getField(a) === id_field) {
            for (const id of this.allEntities) {
                const hit = op === '==' ? id == rest[0] : id != rest[0];
                if (hit) this.allowedIds.add(id);
            }
            return;
        }
        if (op === 'match' && getField(a) === id_field && Array.isArray(rest[0])) {
            const values = new Set(rest[0]);
            for (const id of this.allEntities) {
                if (values.has(id)) this.allowedIds.add(id);
            }
            return;
        }
        this.allowedIds = null;
    }

    destroy() {
        this.destroyed = true;
        if (this.rafId) cancelAnimationFrame(this.rafId);
        for (const id of Object.values(this.layerIds)) {
            if (this.map.getLayer(id)) this.map.removeLayer(id);
        }
        for (const id of Object.values(this.sourceIds)) {
            if (this.map.getSource(id)) this.map.removeSource(id);
        }
        if (this._panel) this._panel.remove();
        refreshSettings();
    }
}

// ---- helpers ----

/**
 * The feature's scalar properties, carried onto every frame feature so paint
 * expressions can style by any attribute (pack, agency, species…) and not just
 * `id_field`. Arrays and objects are dropped — that's where the per-waypoint
 * timestamp arrays live, and copying them onto each frame would be dead weight.
 */
function scalarProps(props) {
    const out = {};
    for (const [k, v] of Object.entries(props || {})) {
        if (v === null || typeof v !== 'object') out[k] = v;
    }
    return out;
}

function _ringCentroid(ring) {
    const n = ring.length - 1;   // skip closing vertex
    let lon = 0, lat = 0;
    for (let i = 0; i < n; i++) { lon += ring[i][0]; lat += ring[i][1]; }
    return [lon / n, lat / n];
}

function lerp(a, b, t) {
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

/**
 * Whether an entity with these properties passes a MapLibre filter, for the
 * forms the agent's set_filter tool writes: `==` and `!=` on `["get", f]` (or
 * the legacy bare field name), `match` with a list or a single value, and
 * `all`, `any` and `!` over those. Returns undefined for any other form, so
 * the caller can fall back to MapLibre. Pure, and exported for tests.
 */
export function entityMatches(expr, props) {
    if (!Array.isArray(expr)) return typeof expr === 'boolean' ? expr : undefined;
    const field = (e) => (Array.isArray(e) ? (e[0] === 'get' && typeof e[1] === 'string' ? e[1] : undefined) : e);
    const [op, ...args] = expr;
    if (op === 'all' || op === 'any') {
        let out = op === 'all';
        for (const e of args) {
            const r = entityMatches(e, props);
            if (r === undefined) return undefined;
            out = op === 'all' ? out && r : out || r;
        }
        return out;
    }
    if (op === '!') {
        const r = entityMatches(args[0], props);
        return r === undefined ? undefined : !r;
    }
    if (op === '==' || op === '!=') {
        const f = field(args[0]);
        if (typeof f !== 'string' || Array.isArray(args[1])) return undefined;
        const eq = props?.[f] === args[1];
        return op === '==' ? eq : !eq;
    }
    if (op === 'match' && args.length === 4) {
        const f = field(args[0]);
        const [labels, hit, miss] = args.slice(1);
        if (typeof f !== 'string' || typeof hit !== 'boolean' || typeof miss !== 'boolean') return undefined;
        const values = Array.isArray(labels) ? labels : [labels];
        return values.includes(props?.[f]) ? hit : miss;
    }
    return undefined;
}

/** The speeds the panel's menu offers. */
const SPEEDS = [1, 2, 4];

/**
 * The speed menu's options, with `speed` selected: the usual 1×, 2× and 4×,
 * and `speed` in its place among them when it is not one of those, so a speed
 * the agent sets always shows. Pure, and exported for tests.
 */
export function speedOptionsHtml(speed = 1) {
    const s = Number(speed) > 0 ? Number(speed) : 1;
    const speeds = SPEEDS.includes(s) ? SPEEDS : [...SPEEDS, s].sort((a, b) => a - b);
    return speeds
        .map(v => `<option value="${v}"${v === s ? ' selected' : ''}>${v}×</option>`)
        .join('');
}

/** The `circle-*` paint properties in an asset's style, except the colour. */
function circlePaint(paint) {
    const out = {};
    for (const [k, v] of Object.entries(paint || {})) {
        if (k.startsWith('circle-') && k !== 'circle-color') out[k] = v;
    }
    return out;
}

/**
 * The time to draw a track at on a seasonal clock reading `clock`. A track
 * that crosses the cycle's start keeps its offsets past one year, so at the
 * start of a loop it is drawn one year on, where it is still under way
 * (SchmidtDSE/glen#629). `afterMs` is how long it lingers after its last fix
 * (a trail or a hold).
 */
export function trackTime(track, clock, afterMs = 0) {
    const next = clock + YEAR_MS;
    const active = t => t >= track.start && t <= track.end + afterMs;
    return !active(clock) && active(next) ? next : clock;
}

/**
 * Start of the folded year that contains `epochMs`, in UTC: the most recent
 * `cycleStart` (MM-DD) on or before it. Pure, and exported for tests.
 */
export function cycleYearStart(epochMs, cycleStart = '01-01') {
    const [m, d] = String(cycleStart).split('-').map(Number);
    const y = new Date(epochMs).getUTCFullYear();
    const here = Date.UTC(y, (m || 1) - 1, d || 1);
    return epochMs >= here ? here : Date.UTC(y - 1, (m || 1) - 1, d || 1);
}

/**
 * Time from `yearStart` to `epochMs` on the seasonal clock, whose years have
 * 365 days like the labels: each 29 February in between is left out, and a
 * time on 29 February is read as the start of 1 March. The result never
 * decreases as `epochMs` grows. Pure, and exported for tests.
 */
export function cycleOffset(epochMs, yearStart) {
    let offset = epochMs - yearStart;
    const last = new Date(epochMs).getUTCFullYear();
    for (let y = new Date(yearStart).getUTCFullYear(); y <= last; y++) {
        const leapDay = Date.UTC(y, 1, 29);
        if (new Date(leapDay).getUTCMonth() !== 1 || leapDay < yearStart) continue;
        offset -= Math.max(0, Math.min(epochMs, leapDay + DAY_MS) - leapDay);
    }
    return offset;
}

/**
 * The date at `offsetMs` into a folded year, as "15 May". A year has 365
 * days here; 29 February is read as 1 March.
 */
export function cycleLabel(offsetMs, cycleStart = '01-01') {
    const [m, d] = String(cycleStart).split('-').map(Number);
    // A year that has no 29 February after the cycle's start.
    const base = Date.UTC(2001, (m || 1) - 1, d || 1);
    const day = new Date(base + Math.floor(offsetMs / DAY_MS) * DAY_MS);
    return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
}

/**
 * Offset into the folded year of a date given as MM-DD or YYYY-MM-DD (whose
 * year is ignored), or NaN.
 */
export function parseCycleDate(text, cycleStart = '01-01') {
    const m = String(text).trim().match(/^(?:\d{4}-)?(\d{1,2})-(\d{1,2})$/);
    if (!m) return NaN;
    const [sm, sd] = String(cycleStart).split('-').map(Number);
    const start = Date.UTC(2001, (sm || 1) - 1, sd || 1);
    let t = Date.UTC(2001, Number(m[1]) - 1, Number(m[2]));
    if (t < start) t = Date.UTC(2002, Number(m[1]) - 1, Number(m[2]));
    return t - start;
}

/** Index of the last time at or before `time` (times ascending), or -1. */
function lastAtOrBefore(times, time) {
    let lo = 0, hi = times.length - 1;
    if (time < times[0]) return -1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid] <= time) lo = mid; else hi = mid - 1;
    }
    return lo;
}

/**
 * The part of a track between times `a` and `b`, as coordinates: the
 * interpolated positions at both ends and every waypoint between them.
 */
function trackSlice(track, a, b) {
    const { coords, times } = track;
    const out = [interpolate(track, a)];
    for (let i = lastAtOrBefore(times, a) + 1; i < times.length && times[i] < b; i++) {
        out.push(coords[i]);
    }
    out.push(interpolate(track, b));
    return out;
}

/**
 * The trail behind a track at `time`: the stretch travelled in the last
 * `trailMs` (never before the first fix or after the last), cut into
 * `segments` pieces of equal time. `fade` runs from 1/segments at the tail to
 * 1 at the head. Pure, and exported for tests.
 *
 * @returns {Array<{coords: Array, fade: number}>}
 */
export function trailPieces(track, time, trailMs, segments = 8) {
    const start = track.times[0];
    const end = track.times[track.times.length - 1];
    const head = Math.min(time, end);
    const tail = Math.max(start, time - trailMs);
    if (!(head > tail) || !(trailMs > 0)) return [];
    const n = Math.max(1, Math.round(segments));
    const pieces = [];
    for (let k = 0; k < n; k++) {
        // Pieces are cut on the full trail's length in time, so the fade
        // stays put along the path as an arriving trail drains away.
        const a = Math.max(tail, time - trailMs + (k * trailMs) / n);
        const b = Math.min(head, time - trailMs + ((k + 1) * trailMs) / n);
        if (!(b > a)) continue;
        pieces.push({ coords: trackSlice(track, a, b), fade: (k + 1) / n });
    }
    return pieces;
}

/**
 * Position of a track at `time`. Pure, and exported for tests.
 *
 * Smooth mode interpolates between waypoints and therefore always returns a
 * position inside the track's time range. Stepped mode returns the waypoint
 * that was actually being reported at `time` — the last one whose observation
 * window (its own timestamp through `endTimes`, plus `holdMs`) covers `time` —
 * and `null` in the gaps between windows, so nothing is drawn for a period
 * with no observation.
 *
 * @param {{coords: Array, times: Array, endTimes: ?Array}} track
 * @param {number} time — epoch ms
 * @param {{stepped?: boolean, holdMs?: number}} [opts]
 * @returns {?Array} [lon, lat], or null when there is nothing to show
 */
export function sampleTrack(track, time, opts = {}) {
    const { coords, times, endTimes } = track;
    if (!coords?.length) return null;
    if (opts.stepped) {
        const holdMs = opts.holdMs || 0;
        for (let i = times.length - 1; i >= 0; i--) {
            if (time < times[i]) continue;
            const until = (endTimes ? endTimes[i] : times[i]) + holdMs;
            return time <= until ? coords[i] : null;
        }
        return null;
    }
    return interpolate(track, time);
}

function interpolate(track, time) {
    const { coords, times } = track;
    if (time <= times[0]) return coords[0];
    // A time past the end, or one that is not a number, gives the last fix.
    if (!(time < times[times.length - 1])) return coords[coords.length - 1];
    // Binary search: a layer may hold thousands of tracks of hundreds of fixes.
    const i = lastAtOrBefore(times, time);
    const span = times[i + 1] - times[i];
    return span > 0 ? lerp(coords[i], coords[i + 1], (time - times[i]) / span) : coords[i];
}

/**
 * Closed [lon, lat] ring of the H3 cell containing `pos` — the footprint the
 * observation actually represents. Returns null if h3-js isn't loaded.
 */
export function cellBoundary(pos, resolution, h3lib) {
    const lib = h3lib || (typeof h3 !== 'undefined' ? h3 : null);
    if (!lib || resolution == null) return null;
    const cell = lib.latLngToCell(pos[1], pos[0], resolution);
    const ring = lib.cellToBoundary(cell, true);   // [lng, lat]
    return [...ring, ring[0]];
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
