/**
 * MapManager - Map initialization and layer control API
 *
 * Owns the MapLibre map instance and provides a clean API for:
 * - Initializing layers from DatasetCatalog configs
 * - Show/hide layers
 * - Apply MapLibre filter expressions to vector layers
 * - Apply paint/style properties
 * - Query visible features
 * - Generate layer control UI
 *
 * No knowledge of LLMs, tools, or chat — pure map operations.
 */

import { coerceFilter, fieldKind, filterFields } from './filter-types.js';
import { filterUsesTokens } from './filter-tokens.js';
import { numericStyleValue, numericStyleNote } from './style-numbers.js';
import { extractHashFromUrl, buildFillColorExpression, buildFlatFillColorExpression, rewriteValueColumn, PALETTES, addPalette, middleColor, buildHeightExpression, buildFlatHeightExpression, defaultExtrusionMaxHeight, applicableScale, describeHexRange } from './hex-layer-helpers.js';
import { deriveCategoricalLegend, deriveContinuousLegend, primaryColorValue, steppedLegend } from './legend-helpers.js';
import { TileServers, followTileServers, titilerUrls } from './tile-servers.js';
import { mountOverlay, SLOT } from './overlay-rail.js';
import { resetButton } from './link-state.js';
import { ensurePanelActions } from './panel-actions.js';
import { orderGroups, panelSection, panelViews, revealInPanel, SECTION } from './panel-sections.js';
import { settingsList, refreshSettings, setLayerSlotResolver } from './settings-section.js';
import { buildLayerInfo } from './layer-info.js';
import { infoIcon } from './icons.js';
import { addHillshade, hillshadeOptions, DEM_SOURCE } from './hillshade.js';

const BASEMAPS = {
    natgeo: {
        source: {
            type: 'raster',
            tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/NatGeo_World_Map/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Tiles &copy; Esri &mdash; National Geographic, Esri, DeLorme, NAVTEQ, UNEP-WCMC, USGS, NASA, ESA, METI, NRCAN, GEBCO, NOAA'
        },
        terrain: true
    },
    satellite: {
        source: {
            type: 'raster',
            tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 19,
            attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
        },
        terrain: true
    },
    // Esri Light Gray Canvas. CARTO's anonymous basemap tiles now come back
    // stamped "API KEY REQUIRED" at moderate zoom, so `plain` is served from
    // the same keyless ArcGIS endpoint as natgeo/satellite. Esri splits this
    // basemap in two: the base carries geometry (and street labels once you're
    // zoomed in), while place labels live in a separate Reference overlay —
    // hence the `overlay` source, drawn above the base and toggled with it.
    plain: {
        source: {
            type: 'raster',
            tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community'
        },
        overlay: {
            type: 'raster',
            tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 16,
            attribution: ''
        },
        terrain: false
    }
};


/** The basemaps' names, as their buttons show them. */
const BASEMAP_LABELS = { natgeo: 'NatGeo', satellite: 'Satellite', plain: 'Plain' };

/** What each basemap's picture shows, for the agent, which cannot see it (SchmidtDSE/glen#579). */
const BASEMAP_SHOWS = {
    natgeo: 'National Geographic reference map: roads, rivers, place names, borders, parks and shaded terrain',
    satellite: 'satellite and aerial imagery, with no labels',
    plain: 'light grey land and water with borders, place names and, close up, roads',
};

/** Text from a credit written with HTML entities (&copy;, &mdash;), never markup. */
function creditText(html) {
    if (!html) return '';
    if (typeof document === 'undefined') return String(html);
    const t = document.createElement('textarea');
    t.innerHTML = String(html);
    return t.value.replace(/<[^>]*>/g, '').trim();
}

/** A fill's outline when config and style give none. */
const DEFAULT_OUTLINE = Object.freeze({ 'line-color': 'rgba(0,0,0,0.4)', 'line-width': 0.5 });

/**
 * The most classes a legend lists in get_map_state's overview. A longer list,
 * such as LANDFIRE's hundreds, and a hidden layer's list are given as their
 * count: get_map_state with the layer's id lists them all (SchmidtDSE/glen#695).
 */
export const STATE_LEGEND_CLASSES = 20;

/** A legend for get_map_state's overview: a long or hidden layer's classes as their count. */
export function shortLegend(legend, visible = true) {
    if (!Array.isArray(legend?.classes)) return legend;
    if (visible && legend.classes.length <= STATE_LEGEND_CLASSES) return legend;
    const { classes, ...rest } = legend;
    return {
        ...rest,
        class_count: classes.length,
        classes_note: `${visible ? 'Too many to list here' : 'Listed only while the layer is on'}: call get_map_state with this layer_id for every class and its label.`,
    };
}

export class MapManager {
    /**
     * @param {string} containerId - DOM element ID for the map
     * @param {Object} options - { center, zoom, maptilerKey, pitch, maxPitch }
     */
    constructor(containerId, options = {}) {
        /** @type {Map<string, LayerState>} */
        this.layers = new Map();

        // Raster legend state
        this._legendEl = null;
        this._legendContent = null;
        this._legendItems = new Map();   // layerId → DOM element
        this._legendGroups = new Map();  // groupName → group wrapper element (grouped legend sections)
        this._legendInline = false;      // legends under their layer rows (phone sheet, #562)
        this._colormapCache = new Map(); // colormap name → CSS gradient string
        this._hexLegendRefs = new Map(); // layerId → { minSpan, maxSpan, resNote } for zoom-reactive relabeling
        this._hexLegendReactive = false; // moveend handler registered lazily on first hex legend
        // The raster tile server and its backups (SchmidtDSE/glen#449)
        this.tileServers = options.tileServers || new TileServers(titilerUrls());
        this._maptilerKey = options.maptilerKey || '';
        this._currentBasemap = 'natgeo';
        this._globeEnabled = options.globe ?? false;
        // hill shading above raster layers, when the app offers it (SchmidtDSE/glen#660)
        this._hillshadeOpts = hillshadeOptions(options.hillshade);
        this._hillshade = null;
        // The panel's group order, apart from draw order (SchmidtDSE/glen#606)
        this._groupOrder = Array.isArray(options.groupOrder) ? options.groupOrder : [];

        // Build instance-level copy so customization never mutates module-level BASEMAPS
        this._basemaps = structuredClone(BASEMAPS);
        const customBasemap = options.customBasemap;
        this._customBasemapLabel = customBasemap?.label || null;
        // A line of plain text above the layer list (`layers_note`)
        this._layersNote = typeof options.layersNote === 'string' && options.layersNote.trim() ? options.layersNote.trim() : null;
        if (customBasemap?.url) {
            this._basemaps.natgeo.source.tiles = [customBasemap.url];
            this._basemaps.natgeo.source.attribution = customBasemap.attribution || '';
            this._basemaps.natgeo.terrain = false;
        }
        // What the agent is told a custom basemap shows; ours says nothing about its tiles
        this._basemapShows = { ...BASEMAP_SHOWS };
        if (customBasemap?.url || customBasemap?.description) this._basemapShows.natgeo = customBasemap.description || null;

        const defaultBasemap = (options.defaultBasemap && this._basemaps[options.defaultBasemap])
            ? options.defaultBasemap
            : 'natgeo';

        // Register PMTiles protocol
        const protocol = new pmtiles.Protocol();
        maplibregl.addProtocol('pmtiles', protocol.tile);

        // Create map with all basemap sources; natgeo visible by default
        this.map = new maplibregl.Map({
            container: containerId,
            style: {
                version: 8,
                glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
                sources: {
                    natgeo:        this._basemaps.natgeo.source,
                    satellite:     this._basemaps.satellite.source,
                    plain:         this._basemaps.plain.source,
                    'plain-labels': this._basemaps.plain.overlay,
                },
                layers: [
                    { id: 'natgeo-base',       type: 'raster', source: 'natgeo',         layout: { visibility: 'visible' } },
                    { id: 'satellite-base',    type: 'raster', source: 'satellite',      layout: { visibility: 'none' } },
                    { id: 'plain-base',        type: 'raster', source: 'plain',          layout: { visibility: 'none' } },
                    { id: 'plain-overlay',     type: 'raster', source: 'plain-labels',   layout: { visibility: 'none' } },
                ],
            },
            center: options.center || [-119.4, 36.8],
            zoom: options.zoom || 6,
            pitch: options.pitch ?? 0,
            bearing: options.bearing ?? 0,
            maxPitch: options.maxPitch ?? 75,
            renderWorldCopies: false,
            // No credits on the map: they credit the basemap alone and read
            // as the whole list, so the Data page lists them with the
            // datasets' instead.
            attributionControl: false,
            ...(this.tileServers.hasBackup ? { transformRequest: (url) => this.tileServers.transformRequest(url) } : {}),
        });
        if (this.tileServers.hasBackup) followTileServers(this.map, this.tileServers);

        this.map.addControl(new maplibregl.NavigationControl(), 'top-left');

        // Promise that resolves when the map style is loaded (and terrain is set up)
        this.ready = new Promise(resolve => {
            this.map.on('load', async () => {
                if (this._maptilerKey) {
                    try {
                        this.map.addSource('terrain-dem', {
                            type: 'raster-dem',
                            url: `https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=${this._maptilerKey}`,
                            tileSize: 256
                        });
                        this.map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 });
                    } catch (e) {
                        console.warn('[MapManager] terrain setup failed:', e);
                    }
                }
                if (defaultBasemap !== 'natgeo') {
                    this.setBasemap(defaultBasemap);
                }
                try {
                    this._hillshade = addHillshade(this.map, this._hillshadeOpts);
                } catch (e) {
                    console.warn('[MapManager] hill shading failed:', e);
                }
                if (this._globeEnabled) {
                    this.map.setProjection({ type: 'globe' });
                    const cb = document.getElementById('globe-checkbox');
                    if (cb) cb.checked = true;
                }
                resolve();
            });
        });

        // Shared hover tooltip element
        this._tooltip = document.createElement('div');
        this._tooltip.className = 'map-tooltip';
        document.body.appendChild(this._tooltip);
    }

    /**
     * Snapshot the current map for embedding in an exported chat transcript.
     * Returns a plain, JSON-serializable object: the full MapLibre style
     * (sources + layers, with current paint / filter / visibility baked in)
     * plus the camera. A consumer can re-hydrate a live map from this alone.
     *
     * Terrain is stripped: its DEM source is keyed to a private MapTiler
     * token that must not leak into a shared export, and a flat map is fine
     * for a transcript. Remaining credential scrubbing happens at embed time.
     *
     * @returns {{center:[number,number], zoom:number, bearing:number,
     *            pitch:number, projection:string, style:object}}
     */
    getExportState() {
        const style = this.map.getStyle();
        if (style.terrain) delete style.terrain;
        if (style.sources && style.sources['terrain-dem']) {
            delete style.sources['terrain-dem'];
        }
        const c = this.map.getCenter();
        return {
            center: [c.lng, c.lat],
            zoom: this.map.getZoom(),
            bearing: this.map.getBearing(),
            pitch: this.map.getPitch(),
            projection: this._globeEnabled ? 'globe' : 'mercator',
            style,
        };
    }

    /**
     * Register and add layers to the map from catalog configs.
     * @param {Array} layerConfigs - From DatasetCatalog.getMapLayerConfigs()
     */
    addLayersFromCatalog(layerConfigs) {
        for (const config of layerConfigs) {
            this.registerLayer(config);
        }
        console.log(`[Map] Registered ${this.layers.size} layers`);
    }

    /**
     * Add a source, or reuse one already added for the same data. Layers
     * drawn from one file share its source. An id already taken by different
     * data gets a numbered id instead, with a warning, so a layer never draws
     * another layer's data (SchmidtDSE/glen#492).
     * @returns {string} the source id the layer should use
     */
    _useSource(sourceId, source, layerId) {
        this._sourceSpecs ??= new Map();
        const spec = JSON.stringify(source);
        let id = sourceId;
        for (let n = 2; this.map.getSource(id); n++) {
            const known = this._sourceSpecs.get(id);
            if (known === spec) return id;
            if (n === 2) console.warn(`[Map] Source "${sourceId}" is already used for other data; layer "${layerId}" gets its own source.`);
            id = `${sourceId}#${n}`;
        }
        this.map.addSource(id, source);
        this._sourceSpecs.set(id, spec);
        return id;
    }

    /**
     * Register a single layer on the map.
     */
    registerLayer(config) {
        const { layerId, datasetId, group, groupCollapsed, sidebar, displayName, type, paint, outlinePaint, renderType, columns, tooltipFields, defaultVisible, colormap, rescale, legendLabel, legendType, legendClasses, legendStepped, legendRange, legendGradient } = config;
        // A default filter with the controls' tokens in it is theirs to fill in
        // (param-filters.js, SchmidtDSE/glen#604); drawn unfilled it would hide
        // every feature, so until then the layer shows them all.
        const tokenFilter = filterUsesTokens(config.defaultFilter) ? config.defaultFilter : null;
        const defaultFilter = tokenFilter ? null : config.defaultFilter;
        if (this.layers.has(layerId)) {
            console.warn(`[Map] Layer "${layerId}" is already registered; skipping the second one.`);
            return;
        }

        // ── Animated layer: delegate to TrajectoryAnimation ──
        if (config.animation && config.animation.type === 'trajectory') {
            this._registerTrajectoryLayer(config);
            return;
        }

        // ── Imagery from a STAC search: scenes managed by StacImagery (SchmidtDSE/glen#641) ──
        if (config.imagery) {
            this._registerImageryLayer(config);
            return;
        }

        // ── Versioned layer: register N underlying MapLibre layers, one logical entry ──
        if (config.versions && config.versions.length > 0) {
            const versionStates = config.versions.map((v, i) => {
                const isActive = (i === config.defaultVersionIndex);
                const vis = (defaultVisible && isActive) ? 'visible' : 'none';
                const vMapLayerId = `layer-${layerId}--v-${i}`;

                // Add source
                const vSourceId = this._useSource(v.sourceId, v.source, layerId);

                // Build MapLibre layer
                const layerDef = {
                    id: vMapLayerId,
                    source: vSourceId,
                    layout: { visibility: vis },
                };

                let vOutlineLayerId = null;
                if (v.type === 'vector' && renderType === 'line') {
                    layerDef.type = 'line';
                    if (v.sourceLayer) layerDef['source-layer'] = v.sourceLayer;
                    layerDef.paint = paint || { 'line-color': '#2E7D32', 'line-width': 1.5 };
                } else if (v.type === 'vector' && renderType === 'circle') {
                    layerDef.type = 'circle';
                    if (v.sourceLayer) layerDef['source-layer'] = v.sourceLayer;
                    layerDef.paint = paint || { 'circle-color': '#2E7D32', 'circle-radius': 6, 'circle-opacity': 0.8 };
                } else if (v.type === 'vector') {
                    layerDef.type = 'fill';
                    if (v.sourceLayer) layerDef['source-layer'] = v.sourceLayer;
                    layerDef.paint = paint || { 'fill-color': '#2E7D32', 'fill-opacity': 0.5 };
                } else if (v.type === 'raster') {
                    layerDef.type = 'raster';
                    layerDef.paint = paint || { 'raster-opacity': 0.7 };
                }

                this.map.addLayer(layerDef);

                // Outline for vector fills
                if (v.type === 'vector' && renderType !== 'line' && renderType !== 'circle') {
                    vOutlineLayerId = `${vMapLayerId}-outline`;
                    const outlineDef = {
                        id: vOutlineLayerId,
                        type: 'line',
                        source: vSourceId,
                        layout: { visibility: vis },
                        paint: outlinePaint || { ...DEFAULT_OUTLINE },
                    };
                    if (v.sourceLayer) outlineDef['source-layer'] = v.sourceLayer;
                    this.map.addLayer(outlineDef);
                }

                // Default filter
                if (defaultFilter) {
                    try {
                        this.map.setFilter(vMapLayerId, defaultFilter);
                        if (vOutlineLayerId) this.map.setFilter(vOutlineLayerId, defaultFilter);
                    } catch (err) {
                        console.error(`[Map] Failed to apply default filter to ${layerId} v${i}:`, err);
                    }
                }

                // Wire tooltip on every vector version. The handler reads
                // `tooltipFields` from the logical layer's state record each
                // event, so set_tooltip can update fields at runtime.
                if (v.type === 'vector') {
                    this._wireTooltip(vMapLayerId, layerId);
                }

                return {
                    label: v.label,
                    mapLayerId: vMapLayerId,
                    outlineLayerId: vOutlineLayerId,
                    sourceId: vSourceId,
                    sourceLayer: v.sourceLayer || null,
                    // A raster version's own colormap and range, for its legend.
                    colormap: v.colormap || null,
                    rescale: v.rescale || null,
                };
            });

            this.layers.set(layerId, {
                layerId,
                mapLayerId: versionStates[config.defaultVersionIndex].mapLayerId,
                outlineLayerId: versionStates[config.defaultVersionIndex].outlineLayerId,
                sourceId: versionStates[config.defaultVersionIndex].sourceId,
                datasetId,
                group: group || null,
                groupCollapsed: groupCollapsed || false,
                sidebar: sidebar !== false,
                toggleGroup: config.toggleGroup || null,
                displayName,
                type,
                sourceLayer: versionStates[config.defaultVersionIndex].sourceLayer,
                visible: defaultVisible || false,
                filter: defaultFilter || null,
                defaultFilter: defaultFilter || null,
                paramFilters: config.paramFilters || null,
                tokenFilter,
                // The published style's own filter, if the starting paint came from one (#440).
                styleFilter: config.styleFilter || null,
                defaultOutlinePaint: outlinePaint || DEFAULT_OUTLINE,
                columns: columns || [],
                columnsFromTiles: config.columnsFromTiles === true,
                defaultPaint: { ...(paint || {}) },
                tooltipFields: tooltipFields ? [...tooltipFields] : null,
                defaultTooltipFields: tooltipFields ? [...tooltipFields] : null,
                colormap: colormap || null,
                rescale: rescale || null,
                rgb: config.rgb === true,
                tileError: config.tileError || null,
                legendLabel: legendLabel || null,
                legendType: legendType || null,
                legendClasses: legendClasses || null,
                legendStepped: typeof legendStepped === 'boolean' ? legendStepped : null,
                legendRange: legendRange || null,
                legendGradient: legendGradient || null,
                control: null,   // filled in by _registerControl when config.control is set
                // Version tracking
                versions: versionStates,
                activeVersionIndex: config.defaultVersionIndex,
            });
            if (config.control) this._registerControl(layerId, config.control);
            this._showLegendIfVisible(layerId);
            return;
        }

        // ── Standard (non-versioned) layer ──
        const { source, sourceLayer } = config;
        // Use pre-computed sourceId (shared between alias layers) or derive from layerId
        const sourceId = this._useSource(config.sourceId || `src-${layerId}`, source, layerId);
        const mapLayerId = `layer-${layerId}`;

        // Build layer definition
        const layerDef = {
            id: mapLayerId,
            source: sourceId,
            layout: { visibility: defaultVisible ? 'visible' : 'none' },
        };

        let outlineLayerId = null;
        if (type === 'vector' && renderType === 'line') {
            layerDef.type = 'line';
            if (sourceLayer) layerDef['source-layer'] = sourceLayer;
            layerDef.paint = paint || { 'line-color': '#2E7D32', 'line-width': 1.5 };
        } else if (type === 'vector' && renderType === 'circle') {
            layerDef.type = 'circle';
            if (sourceLayer) layerDef['source-layer'] = sourceLayer;
            layerDef.paint = paint || { 'circle-color': '#2E7D32', 'circle-radius': 6, 'circle-opacity': 0.8 };
        } else if (type === 'vector') {
            layerDef.type = 'fill';
            if (sourceLayer) layerDef['source-layer'] = sourceLayer;
            layerDef.paint = paint || { 'fill-color': '#2E7D32', 'fill-opacity': 0.5 };
        } else if (type === 'raster') {
            layerDef.type = 'raster';
            layerDef.paint = paint || { 'raster-opacity': 0.7 };
        }

        this.map.addLayer(layerDef);

        // Add outline layer for vector fills (not for line or circle layers)
        if (type === 'vector' && renderType !== 'line' && renderType !== 'circle') {
            outlineLayerId = `${mapLayerId}-outline`;
            const outlineDef = {
                id: outlineLayerId,
                type: 'line',
                source: sourceId,
                layout: { visibility: defaultVisible ? 'visible' : 'none' },
                paint: outlinePaint || { ...DEFAULT_OUTLINE },
            };
            if (sourceLayer) outlineDef['source-layer'] = sourceLayer;
            this.map.addLayer(outlineDef);
        }

        // Apply default filter if declared
        if (defaultFilter) {
            try {
                this.map.setFilter(mapLayerId, defaultFilter);
                if (outlineLayerId) this.map.setFilter(outlineLayerId, defaultFilter);
            } catch (err) {
                console.error(`[Map] Failed to apply default filter to ${layerId}:`, err);
            }
        }

        // Store state
        this.layers.set(layerId, {
            layerId,
            mapLayerId,
            outlineLayerId,
            sourceId,
            datasetId,
            group: group || null,
            groupCollapsed: groupCollapsed || false,
            sidebar: sidebar !== false,
            toggleGroup: config.toggleGroup || null,
            displayName,
            type,
            sourceLayer: sourceLayer || null,
            visible: defaultVisible || false,
            filter: defaultFilter || null,
            defaultFilter: defaultFilter || null,
            paramFilters: config.paramFilters || null,
            tokenFilter,
            // The published style's own filter, if the starting paint came from one (#440).
            styleFilter: config.styleFilter || null,
            defaultOutlinePaint: outlinePaint || DEFAULT_OUTLINE,
            columns: columns || [],
            columnsFromTiles: config.columnsFromTiles === true,
            defaultPaint: { ...(paint || {}) },
            tooltipFields: tooltipFields ? [...tooltipFields] : null,
            defaultTooltipFields: tooltipFields ? [...tooltipFields] : null,
            colormap: colormap || null,
            rescale: rescale || null,
            // a colour image (SchmidtDSE/glen#635): drawn as it is, with no colour ramp in the legend
            rgb: config.rgb === true,
            // why the layer cannot be drawn, shown under its row (SchmidtDSE/glen#630)
            tileError: config.tileError || null,
            legendLabel: legendLabel || null,
            legendType: legendType || null,
            legendClasses: legendClasses || null,
            // Ordered classes as one stepped bar: true, false, or decided by the classes (#602)
            legendStepped: typeof legendStepped === 'boolean' ? legendStepped : null,
            legendRange: legendRange || null,
            legendGradient: legendGradient || null,
            control: null,   // filled in by _registerControl when config.control is set
        });

        // Declarative reactive-parameter control (e.g. a temporal slider, #147),
        // or a raster time series that steps through dated frames (#421).
        if (type === 'raster' && config.frameSource && config.frameTileUrl) {
            this._registerFramePlayer(layerId, config);
        } else if (config.control) {
            this._registerControl(layerId, config.control);
        }

        // Wire tooltip handler on every vector layer (even those without
        // declared fields) so set_tooltip can attach fields at runtime. The
        // handler bails when the state record's tooltipFields is null/empty.
        if (type === 'vector') {
            this._wireTooltip(mapLayerId, layerId);
        }

        this._showLegendIfVisible(layerId);
    }

    /**
     * Correct a vector layer drawn before its tile file had answered, from the
     * config made with what the file says: its columns and hover fields, and,
     * where the guess was wrong, the source layer, geometry and default style.
     * What was changed on the map since (visibility, order, filter, hover
     * fields, a restyle that still fits the geometry) is kept.
     * @param {Object} config - as registerLayer takes
     */
    refineLayer(config) {
        const { layerId } = config;
        const state = this.layers.get(layerId);
        if (!state || state.type !== 'vector') return;
        state.columns = config.columns || [];
        state.columnsFromTiles = config.columnsFromTiles === true;

        const type = ['line', 'circle'].includes(config.renderType) ? config.renderType : 'fill';
        const sameType = this.map.getLayer(state.mapLayerId)?.type === type;
        const newStyle = !sameType || JSON.stringify(config.paint || {}) !== JSON.stringify(state.defaultPaint);
        const restyled = sameType && !!state.currentPaint;
        const parts = state.versions || [state];
        parts.forEach((part, i) => {
            const sourceLayer = (config.versions?.[i] || config).sourceLayer || null;
            if (sourceLayer === (part.sourceLayer || null) && (!newStyle || restyled)) return;
            this._redrawPart(part, { type, sourceLayer, ...(newStyle && !restyled ? { paint: config.paint, outlinePaint: config.outlinePaint } : {}) });
        });
        const active = parts[state.versions ? state.activeVersionIndex : 0];
        state.sourceLayer = active.sourceLayer;
        state.outlineLayerId = active.outlineLayerId;

        const boot = restyled ? state.bootStyle : null;   // a published style is on: reset_style returns to the corrected one
        if (newStyle) {
            state.defaultPaint = { ...(config.paint || {}) };
            state.defaultOutlinePaint = config.outlinePaint || DEFAULT_OUTLINE;
            if (!restyled) {
                state.currentPaint = null;
                delete state.bootStyle;
            }
            const legend = {
                legendClasses: config.legendClasses || null, legendRange: config.legendRange || null, legendGradient: config.legendGradient || null,
                ...(restyled && !boot && state.legendTypeAuto ? {} : { legendType: config.legendType || null, legendTypeAuto: false }),
            };
            Object.assign(boot || state, legend);
        }
        if (!filterUsesTokens(config.defaultFilter)) state.defaultFilter = config.defaultFilter || null;
        if (boot) {
            boot.styleFilter = config.styleFilter || null;
            boot.tooltipFields = config.tooltipFields || null;
        } else {
            this._swapStyleFilter(layerId, state, config.styleFilter || null);
            this._swapDefaultTooltip(state, config.tooltipFields);
        }
        // the controls' filter again, its values now matched to the tiles' own field types
        if (state.paramFilter) this.applyParamFilter(layerId, state.paramFilter);
        this._refreshLegend(layerId);
    }

    /**
     * Draw one of a vector layer's parts again in its place, with its
     * visibility and filter, as another type or from another source layer.
     * The hover handler, wired by layer id, carries on.
     * @private
     */
    _redrawPart(part, { type, sourceLayer, paint, outlinePaint }) {
        const drawn = this.map.getStyle().layers;
        const at = (id) => drawn.findIndex(l => l.id === id);
        const main = drawn[at(part.mapLayerId)];
        if (!main) return;
        const outline = part.outlineLayerId ? drawn[at(part.outlineLayerId)] : null;
        const before = drawn[Math.max(at(main.id), outline ? at(outline.id) : -1) + 1]?.id;
        const { filter, layout, source } = main;
        const add = (def) => {
            if (sourceLayer) def['source-layer'] = sourceLayer; else delete def['source-layer'];
            this.map.addLayer(def, before);
        };
        if (outline) this.map.removeLayer(outline.id);
        this.map.removeLayer(main.id);
        add({ ...main, type, paint: paint || main.paint });
        part.outlineLayerId = null;
        if (type === 'fill') {
            part.outlineLayerId = `${main.id}-outline`;
            add({
                id: part.outlineLayerId, type: 'line', source, layout: { visibility: layout?.visibility || 'visible' },
                ...(filter ? { filter } : {}),
                paint: (!paint && outline?.paint) || outlinePaint || { ...DEFAULT_OUTLINE },
            });
        }
        part.sourceLayer = sourceLayer;
    }

    /**
     * Register an animated trajectory layer. Creates a TrajectoryAnimation
     * instance that owns its own sources, layers, and RAF loop; stores a
     * layer-state record so it shows up in the layer panel and works with
     * showLayer / hideLayer / setFilter.
     */
    async _registerTrajectoryLayer(config) {
        const { layerId, datasetId, group, groupCollapsed, sidebar, displayName, animation, defaultVisible, defaultFilter, tracksUrl, paint } = config;

        // Store the state synchronously so generateControls can find it even
        // while the module + GeoJSON are still loading.
        const state = {
            layerId,
            mapLayerId: null,
            outlineLayerId: null,
            sourceId: null,
            datasetId,
            group: group || null,
            groupCollapsed: groupCollapsed || false,
            sidebar: sidebar !== false,
            displayName,
            type: 'animation',
            sourceLayer: null,
            visible: defaultVisible || false,
            filter: defaultFilter || null,
            defaultFilter: defaultFilter || null,
            paramFilters: config.paramFilters || null,
            columns: [],
            defaultPaint: { ...(paint || {}) },
            tooltipFields: null,
            defaultTooltipFields: null,
            animation: null,   // filled in below
        };
        this.layers.set(layerId, state);

        try {
            const { TrajectoryAnimation } = await import('./animation-manager.js');
            const anim = new TrajectoryAnimation(this.map, {
                layerId,
                displayName,
                tracksUrl,
                staticUrl: animation.static_positions_url || null,
                config: animation,
                paint,
            });
            await anim.ready;
            state.animation = anim;
            // Apply deferred visibility/filter requested before init finished
            anim.setVisible(state.visible);
            if (state.filter) anim.setFilter(state.filter);
        } catch (err) {
            console.error(`[Map] Failed to init trajectory animation for ${layerId}:`, err);
        }
    }

    /**
     * Register an imagery layer (SchmidtDSE/glen#641): one row in the panel,
     * and a StacImagery that searches the view and keeps a raster source per
     * scene beneath this layer's anchor, an empty background layer holding
     * its place in the draw order.
     */
    async _registerImageryLayer(config) {
        const { layerId, datasetId, group, groupCollapsed, sidebar, displayName, defaultVisible, imagery } = config;
        const anchorId = `layer-${layerId}`;
        if (!this.map.getLayer?.(anchorId)) {
            this.map.addLayer({ id: anchorId, type: 'background', layout: { visibility: 'none' }, paint: { 'background-opacity': 0 } });
        }
        const state = {
            layerId,
            mapLayerId: anchorId,
            outlineLayerId: null,
            sourceId: null,
            datasetId,
            group: group || null,
            groupCollapsed: groupCollapsed || false,
            sidebar: sidebar !== false,
            toggleGroup: config.toggleGroup || null,
            displayName,
            type: 'imagery',
            sourceLayer: null,
            visible: defaultVisible || false,
            filter: null,
            columns: [],
            defaultPaint: { ...(config.paint || {}) },
            tooltipFields: null,
            imagery: null,   // filled in below
        };
        this.layers.set(layerId, state);
        try {
            const { StacImagery } = await import('./stac-imagery.js');
            const img = new StacImagery(this.map, {
                layerId, anchorId,
                api: imagery.api,
                collection: imagery.collection,
                tileUrl: imagery.tileUrl,
                mosaic: imagery.mosaic,
                settings: { ...imagery.settings, opacity: config.paint?.['raster-opacity'] ?? 1 },
                onStatus: (st) => this.setLayerStatus(layerId, st),
            });
            state.imagery = img;
            if (this._paramBus) img.bindControls(this._paramBus);
            if (this._pendingTokens) img.setTokens(this._pendingTokens);
            img.setVisible(state.visible);
        } catch (err) {
            console.error(`[Map] Failed to set up imagery for ${layerId}:`, err);
        }
    }

    /**
     * Attach a reactive-parameter control (e.g. a temporal slider, #147) to an
     * existing layer. The control owns its own DOM panel + (optional) autoplay
     * loop and, on each change, calls back through _applyControlAction to
     * rebind the layer — no LLM round-trip per tick. Replaces any prior control
     * on the same layer. Async because the module is lazy-loaded.
     *
     * @param {string} layerId
     * @param {Object} controlConfig — the `control` block (type/field/min/max/…)
     * @returns {Promise<{success:boolean, error?:string}>}
     */
    async _registerControl(layerId, controlConfig) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        try {
            const { ReactiveControl } = await import('./reactive-control.js');
            if (state.control) state.control.destroy();
            // The slider rebinds the layer's filter; remember the layer's
            // configured predicate so the slider composes with it rather than
            // wiping it (a layer may ship a defaultFilter like severity=high).
            state.controlBaseFilter = state.defaultFilter || null;
            const ctrl = new ReactiveControl({
                layerId,
                displayName: state.displayName,
                config: controlConfig,
                apply: (action) => this._applyControlAction(layerId, action),
            });
            state.control = ctrl;
            ctrl.setVisible(state.visible);
            return { success: true };
        } catch (err) {
            console.error(`[Map] Failed to init reactive control for ${layerId}:`, err);
            return { success: false, error: err.message };
        }
    }

    /**
     * Apply a ReactiveControl's filter directly to the layer. This runs on
     * every slider input and up to ~60×/s during autoplay, so it deliberately
     * bypasses the heavy setFilter() path (which calls queryRenderedFeatures +
     * describeFilter to report a feature count). It also composes the slider
     * predicate with the layer's base filter (`["all", base, sliderExpr]`) so a
     * configured defaultFilter survives the slider.
     */
    _applyControlAction(layerId, action) {
        if (!action || action.kind !== 'filter') return;
        const state = this.layers.get(layerId);
        if (!state || state.type !== 'vector' || !state.mapLayerId) return;
        const base = state.controlBaseFilter;
        const combined = base ? ['all', base, action.expr] : action.expr;
        this.map.setFilter(state.mapLayerId, combined);
        if (state.outlineLayerId) this.map.setFilter(state.outlineLayerId, combined);
        state.filter = combined;
    }

    /**
     * Attach a time-series player to a raster layer (#421). The layer's own
     * base layer (its latest file) stays on screen until the first frame has
     * loaded, and is then hidden while the player's frame layers draw in its
     * place in the layer stack.
     *
     * @param {string} layerId
     * @param {Object} config  the layer config, with `control`, `frameSource`
     *   and `frameTileUrl` from the catalog
     * @returns {Promise<{success:boolean, error?:string}>}
     */
    _registerFramePlayer(layerId, config) {
        const state = this.layers.get(layerId);
        if (!state) return Promise.resolve({ success: false, error: `Unknown layer: ${layerId}` });
        state.frameLayers = new Map();   // frame datetime → MapLibre layer/source id
        state.frameShown = null;         // the frame layer on screen
        state.framePending = null;       // a frame to show once its tiles load
        state.frameTilesSeen = new Set(); // frame sources that have finished a tile
        state.framePlayerReady = (async () => {
            try {
                const [{ loadFrames }, { FramePlayer }] = await Promise.all([
                    import('./raster-frames.js'),
                    import('./frame-player.js'),
                ]);
                const frames = await loadFrames(config.frameSource);
                if (!frames.length) throw new Error('the frame list is empty');
                if (!this.layers.has(layerId)) return { success: false, error: 'layer removed' };
                state.framePlayer = new FramePlayer({
                    layerId,
                    displayName: state.displayName,
                    frames,
                    config: config.control,
                    visible: state.visible,
                    ops: this._frameOps(state, config.frameTileUrl),
                });
                return { success: true };
            } catch (err) {
                console.error(`[Map] Time series for ${layerId} unavailable, showing its latest file:`, err);
                state.framePlayerError = err.message;
                return { success: false, error: err.message };
            }
        })();
        return state.framePlayerReady;
    }

    /**
     * The map operations a FramePlayer drives. Each frame is its own raster
     * source and layer, placed just below the layer's base layer so the series
     * keeps the layer's position in the stack.
     *
     * The frame on screen is never taken down before its successor has tiles:
     * a frame asked to show while still loading waits as `framePending`, and
     * the swap happens on the map event that finishes its tiles. A frame counts
     * as loaded only once one of its tiles has finished (loaded or failed) and
     * MapLibre reports nothing still loading; a just-added source with no tiles
     * requested yet would otherwise report loaded.
     */
    _frameOps(state, frameTileUrl) {
        const idFor = (frame) => `${state.mapLayerId}-t${frame.datetime}`;
        const isFrameId = (id) => typeof id === 'string' && [...state.frameLayers.values()].includes(id);
        const opacity = () => {
            const o = this._effectivePaint(state)?.['raster-opacity'];
            return typeof o === 'number' ? o : 0.7;
        };
        const loaded = (id) => {
            if (!this.map.getSource(id) || !state.frameTilesSeen.has(id)) return false;
            try { return this.map.isSourceLoaded(id); } catch { return false; }
        };
        let keepIds = new Set();
        const remove = (id) => {
            if (this.map.getLayer(id)) this.map.removeLayer(id);
            if (this.map.getSource(id)) this.map.removeSource(id);
            state.frameTilesSeen.delete(id);
            for (const [date, v] of state.frameLayers) if (v === id) state.frameLayers.delete(date);
        };
        // Frames swapped out but still drawn until the map has rendered their
        // successor; hiding them in the same step left a frame with neither.
        const outgoing = new Set();
        let baseOutgoing = false;
        // Remove frames that are neither wanted nor on screen nor about to be.
        const sweep = () => {
            for (const id of [...state.frameLayers.values()]) {
                if (!keepIds.has(id) && id !== state.frameShown && id !== state.framePending && !outgoing.has(id)) remove(id);
            }
        };
        const finishSwap = () => {
            for (const id of outgoing) {
                if (id !== state.frameShown && this.map.getLayer(id)) this.map.setPaintProperty(id, 'raster-opacity', 0);
            }
            outgoing.clear();
            // The first frame on screen takes over from the base layer.
            if (baseOutgoing) this.map.setLayoutProperty(state.mapLayerId, 'visibility', 'none');
            baseOutgoing = false;
            sweep();
        };
        const swapTo = (id) => {
            if (state.frameShown && state.frameShown !== id) outgoing.add(state.frameShown);
            if (!state.frameShown) baseOutgoing = true;
            this.map.setPaintProperty(id, 'raster-opacity', opacity());
            state.frameShown = id;
            state.framePending = null;
            // Hide the old frame after the render that draws the new one.
            if (typeof this.map.once === 'function') {
                this.map.once('render', finishSwap);
                this.map.triggerRepaint?.();
            } else {
                finishSwap();
            }
        };
        const onMapEvent = (e) => {
            if (!isFrameId(e?.sourceId)) return;
            if (e.tile || e.type === 'error') state.frameTilesSeen.add(e.sourceId);
            if (state.framePending && loaded(state.framePending)) swapTo(state.framePending);
        };
        this.map.on?.('sourcedata', onMapEvent);
        this.map.on?.('error', onMapEvent);

        return {
            ensure: (frame, role) => {
                const id = idFor(frame);
                if (!this.map.getSource(id)) {
                    this.map.addSource(id, { type: 'raster', tiles: [frameTileUrl(frame.href)], tileSize: 256 });
                }
                if (!this.map.getLayer(id)) {
                    this.map.addLayer({
                        id,
                        type: 'raster',
                        source: id,
                        layout: { visibility: 'visible' },
                        // Zero opacity keeps a loading frame invisible; no fade,
                        // so a step is a clean cut.
                        paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 },
                    }, state.mapLayerId);
                    state.frameLayers.set(frame.datetime, id);
                } else {
                    this.map.setLayoutProperty(id, 'visibility', 'visible');
                }
                if (role !== 'show' || id === state.frameShown) {
                    if (role === 'show') state.framePending = null;
                    return;
                }
                if (loaded(id)) {
                    swapTo(id);
                } else {
                    state.framePending = id;
                    sweep();   // drop an earlier pending frame the player has moved past
                }
            },
            isLoaded: (frame) => loaded(idFor(frame)),
            prune: (keep) => {
                keepIds = new Set(keep.filter(Boolean).map(idFor));
                sweep();
            },
            setVisible: (visible) => {
                // Hidden frames load no tiles but keep their place, so the
                // frame on screen comes back at once when the layer is shown.
                for (const id of state.frameLayers.values()) {
                    if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
                }
                if (visible && !state.frameShown) {
                    this.map.setLayoutProperty(state.mapLayerId, 'visibility', 'visible');
                }
            },
            clear: () => {
                outgoing.clear();
                this.map.off?.('render', finishSwap);
                for (const id of [...state.frameLayers.values()]) remove(id);
                state.frameShown = null;
                state.framePending = null;
                this.map.off?.('sourcedata', onMapEvent);
                this.map.off?.('error', onMapEvent);
            },
        };
    }

    /**
     * Set the date of a raster time series, the frames it plays, and whether it
     * plays. Used by the agent's `set_time` tool (#421).
     *
     * @param {Object} args
     * @param {string} args.layer_id
     * @param {string} [args.date]   jump to the frame nearest this date
     * @param {string} [args.start]  first date to play
     * @param {string} [args.end]    last date to play
     * @param {number} [args.step]   play every Nth frame
     * @param {number} [args.frame_ms] time each frame is shown
     * @param {boolean} [args.play]  start (true) or stop (false) playback
     * @param {number} [args.speed]  a trajectory layer's playback speed
     * @returns {Promise<Object>}
     */
    async setTime(args = {}) {
        const state = this.layers.get(args.layer_id);
        if (!state) {
            return { success: false, error: `Unknown layer: ${args.layer_id}. Available: ${this.getLayerIds().join(', ')}` };
        }
        // An animated trajectory layer: a date to jump to, play or pause, speed.
        if (state.type === 'animation') {
            const anim = state.animation;
            if (!anim) return { success: false, error: `"${args.layer_id}" is still loading.` };
            if (!state.visible) {
                this.showLayer(args.layer_id);
            }
            const r = anim.setTime({ date: args.date, play: args.play, speed: args.speed });
            if (!r.success) return { ...r, ...anim.describe() };
            return { success: true, layer: args.layer_id, displayName: state.displayName, ...anim.describe() };
        }
        // Imagery from a STAC search: the date window it searches (SchmidtDSE/glen#641).
        if (state.type === 'imagery') {
            const img = state.imagery;
            if (!img) return { success: false, error: `"${args.layer_id}" is still loading.` };
            if (!state.visible) {
                this.showLayer(args.layer_id);
            }
            const date = args.start || args.end ? `${args.start || '..'}/${args.end || '..'}` : args.date;
            const r = img.setTime({ date });
            if (!r.success) return { ...r, ...img.describe() };
            return { success: true, layer: args.layer_id, displayName: state.displayName, ...(r.control && { control_set: r.control }), ...img.describe() };
        }
        if (!state.framePlayerReady) {
            const series = [...this.layers]
                .filter(([, s]) => s.framePlayerReady || s.type === 'animation' || s.type === 'imagery').map(([id]) => id);
            return { success: false, error: `"${args.layer_id}" is not a time series. Time-series layers: ${series.join(', ') || 'none'}.` };
        }
        const ready = await state.framePlayerReady;
        const player = state.framePlayer;
        if (!ready.success || !player) {
            return { success: false, error: `The frames for "${args.layer_id}" could not be loaded: ${ready.error || state.framePlayerError}` };
        }
        if (!state.visible) {
            this.showLayer(args.layer_id);
        }
        const range = {};
        if ('start' in args) range.start = args.start || null;
        if ('end' in args) range.end = args.end || null;
        if (args.start || args.end) range.window = null;   // an explicit range replaces the configured window
        if (args.step != null) range.step = args.step;
        if (Object.keys(range).length) player.setRange(range);
        if (!player.frames.length) {
            return { success: false, error: 'No frames fall in that range.', ...player.describe() };
        }
        if (args.frame_ms != null) player.setFrameMs(args.frame_ms);
        if (args.date) player.setDate(args.date);
        if (args.play === true) player.play();
        if (args.play === false) player.pause();
        return { success: true, layer: args.layer_id, displayName: state.displayName, ...player.describe() };
    }

    /**
     * Create a slider that filters a vector layer by a numeric/temporal field,
     * client-side, with no round-trip per step (#147). Used by the agent's
     * `create_slider` tool. The slider is bound as a MapLibre filter: `<=`
     * reveals everything up to the value, `>=` everything at or above it, and
     * `==` only the matching value.
     *
     * @param {Object} args
     * @param {string} args.layer_id
     * @param {string} args.field           — feature property to filter on
     * @param {number} args.min
     * @param {number} args.max
     * @param {number} [args.step=1]
     * @param {'<='|'>='|'=='|'cumulative'|'step'} [args.mode='<=']
     * @param {string} [args.label]
     * @param {boolean} [args.animate=false] — show a play button that sweeps the range
     * @param {number} [args.default]
     * @returns {Promise<Object>} result
     */
    async createSlider(args = {}) {
        const { layer_id, field, min, max } = args;
        const state = this.layers.get(layer_id);
        if (!state) {
            return { success: false, error: `Unknown layer: ${layer_id}. Available: ${this.getLayerIds().join(', ')}` };
        }
        if (state.type === 'raster') {
            return { success: false, error: `Sliders bind to a vector layer's feature field; "${layer_id}" is a raster layer.` };
        }
        if (!field || min == null || max == null) {
            return { success: false, error: 'create_slider requires field, min, and max.' };
        }
        const { comparison } = await import('./reactive-control.js');
        const mode = comparison(args.mode);
        const controlConfig = {
            type: 'slider',
            bind: 'filter',
            field,
            label: args.label || field,
            min, max,
            step: args.step ?? 1,
            mode,
            animate: !!args.animate,
            ...(args.default != null && { default: args.default }),
        };
        // Await registration so a lazy-import or constructor failure is reported
        // to the agent instead of being silently swallowed.
        const reg = await this._registerControl(layer_id, controlConfig);
        if (!reg.success) {
            return { success: false, error: `Failed to create slider: ${reg.error}` };
        }
        // The slider may land far down a long layer list, in a folded group,
        // or in a tab that is not open: the page shows the visitor where it
        // is (SchmidtDSE/glen#570). The agent is told nothing about the
        // layout (SchmidtDSE/glen#572).
        const el = state.control?._panel;
        if (el && state.visible) revealInPanel(el);
        return {
            success: true,
            layer: layer_id,
            displayName: state.displayName,
            field, min, max, mode,
            animate: !!args.animate,
            ...(!state.visible && { note: 'The layer is hidden, so its slider is too; show_layer shows both.' }),
        };
    }

    /**
     * Remove a layer's filter slider and restore the filter it had before.
     * @param {string} layerId
     */
    removeSlider(layerId) {
        const state = this.layers.get(layerId);
        if (!state?.control) return { success: false, error: `No slider on layer: ${layerId}` };
        state.control.destroy();
        state.control = null;
        const base = state.controlBaseFilter || null;
        if (state.mapLayerId) this.map.setFilter(state.mapLayerId, base);
        if (state.outlineLayerId) this.map.setFilter(state.outlineLayerId, base);
        state.filter = base;
        return { success: true, layer: layerId };
    }

    // ---- Layer Visibility ----

    /**
     * Show a layer. This is the one way a layer is turned on, whoever asks:
     * its checkbox, the agent, the report or the link (SchmidtDSE/glen#657).
     * Its row, the legend and every `onVisibility` listener follow. A layer
     * that was off is raised above the other layers, so the layer shown last
     * is the one on top and the one a click reaches.
     * @param {string} layerId
     * @param {Object} [opts]
     * @param {boolean} [opts.raise=true] false to put back a layer that was
     *   on before (a link at start, a layer its `when` hid), where it was
     * @returns {Object} Result
     */
    showLayer(layerId, { raise = true } = {}) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}. Available: ${this.getLayerIds().join(', ')}` };

        if (raise && !state.visible) this._raise(layerId);
        state.visible = true;
        // shown directly, so no longer a member its toggle group hid for a missing version
        state.toggleGroupHiddenForVersion = false;
        if (state.type === 'animation') {
            if (state.animation) state.animation.setVisible(true);
            return this._visibilityChanged(layerId, true);
        }
        if (state.type === 'imagery') {
            state.imagery?.setVisible(true);
            return this._visibilityChanged(layerId, true);
        }
        if (state.framePlayer) {
            // Its frames draw in place of the base layer, which shows only
            // until the first frame has loaded.
            if (!state.frameShown) this.map.setLayoutProperty(state.mapLayerId, 'visibility', 'visible');
            state.framePlayer.setVisible(true);
        } else {
            this.map.setLayoutProperty(state.mapLayerId, 'visibility', 'visible');
        }
        if (state.outlineLayerId) this.map.setLayoutProperty(state.outlineLayerId, 'visibility', 'visible');
        if (state.control) state.control.setVisible(true);
        if (this._hasLegend(state)) this._showLegend(layerId);
        this._syncToggleGroupLegends(layerId);
        return this._visibilityChanged(layerId, true);
    }

    /**
     * Hide a layer.
     * @param {string} layerId 
     * @returns {Object} Result
     */
    hideLayer(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}. Available: ${this.getLayerIds().join(', ')}` };

        state.visible = false;
        state.toggleGroupHiddenForVersion = false;
        if (state.type === 'animation') {
            if (state.animation) state.animation.setVisible(false);
            return this._visibilityChanged(layerId, false);
        }
        if (state.type === 'imagery') {
            state.imagery?.setVisible(false);
            return this._visibilityChanged(layerId, false);
        }
        this.map.setLayoutProperty(state.mapLayerId, 'visibility', 'none');
        if (state.outlineLayerId) this.map.setLayoutProperty(state.outlineLayerId, 'visibility', 'none');
        if (state.control) state.control.setVisible(false);
        if (state.framePlayer) state.framePlayer.setVisible(false);
        if (this._hasLegend(state)) this._hideLegend(layerId);
        this._syncToggleGroupLegends(layerId);
        return this._visibilityChanged(layerId, false);
    }

    /**
     * onVisibility(fn) → unsubscribe; fn(layerId, visible) after showLayer or
     * hideLayer, whoever called it: the link and the report listen here.
     */
    onVisibility(fn) {
        (this._visibilityListeners ||= new Set()).add(fn);
        return () => this._visibilityListeners.delete(fn);
    }

    /** The result of showLayer or hideLayer, after the layer's row and every listener follow. */
    _visibilityChanged(layerId, visible) {
        if (this._mapKey) this._stepBack();   // a layer added or switched to another version under the key
        this._syncRow(layerId);
        for (const fn of [...(this._visibilityListeners || [])]) {
            try { fn(layerId, visible); } catch (err) { console.error('[Map] visibility listener failed:', err); }
        }
        return { success: true, layer: layerId, displayName: this.layers.get(layerId)?.displayName, visible };
    }

    /**
     * The given layers that are on, topmost first, in the map's draw order.
     * @param {string[]} layerIds
     * @returns {string[]}
     */
    visibleTopDown(layerIds) {
        const on = layerIds.filter(id => this.layers.get(id)?.visible);
        if (on.length < 2) return on;
        const style = this.map?.getStyle?.()?.layers || [];
        const index = new Map(style.map((l, i) => [l.id, i]));
        const top = id => Math.max(-1, ...this._drawnLayersFor(id).map(sub => index.get(sub) ?? -1));
        return on.sort((a, b) => top(b) - top(a));
    }

    /**
     * Move a layer in the draw order (SchmidtDSE/glen#714): to the top or the
     * bottom of the app's layers, or just above or below another one. What the
     * map draws over or under the layers keeps its place. A hidden layer is
     * shown first, because showing it later would raise it to the top.
     * @param {string} layerId
     * @param {{position?: 'top'|'bottom', above?: string, below?: string}} where - one of the three
     * @returns {{success: boolean, layer?: string, layer_order?: string[], error?: string}}
     *   layer_order: the visible layers' ids, topmost first
     */
    moveLayer(layerId, { position, above, below } = {}) {
        const fail = (error) => ({ success: false, error });
        const unknown = [layerId, above, below].find(id => id != null && !this.layers.has(id));
        if (unknown != null || layerId == null) return fail(`Unknown layer: ${unknown ?? layerId}. Available: ${this.getLayerIds().join(', ')}`);
        if ([position, above, below].filter(v => v != null).length !== 1) return fail('Give exactly one of position, above or below.');
        if (position != null && position !== 'top' && position !== 'bottom') return fail('position is "top" or "bottom".');
        const target = above ?? below;
        if (target === layerId) return fail('A layer cannot be moved above or below itself.');
        if (target != null && !this.layers.get(target).visible) {
            return fail(`${target} is hidden, so nothing can be seen above or below it. Show it first, then move ${layerId}.`);
        }
        if (!this.layers.get(layerId).visible) {
            const shown = this.showLayer(layerId);
            if (!shown.success) return shown;
        }

        const style = this.map.getStyle().layers;
        const ownSet = new Set(this._drawnLayersFor(layerId));
        const own = style.filter(l => ownSet.has(l.id)).map(l => l.id);
        if (!own.length) return fail(`${layerId} is not drawn yet. Try again once it has loaded.`);
        const marks = new Set();
        for (const id of target != null ? [target] : this.layers.keys()) {
            if (id !== layerId) for (const sub of this._drawnLayersFor(id)) marks.add(sub);
        }
        const rest = style.filter(l => !ownSet.has(l.id));
        const at = rest.flatMap((l, i) => (marks.has(l.id) ? [i] : []));
        if (at.length) {
            const up = position === 'top' || above != null;
            const before = rest[up ? at[at.length - 1] + 1 : at[0]]?.id;
            for (const sub of own) this.map.moveLayer(sub, before);
        } else if (target != null) {
            return fail(`${target} is not drawn yet. Try again once it has loaded.`);
        }
        return { success: true, layer: layerId, layer_order: this.visibleTopDown(this.getLayerIds()) };
    }

    /** Move a layer's map layers above every other registered layer's, keeping their own order. */
    _raise(layerId) {
        const state = this.layers.get(layerId);
        // imagery and trajectories place their own sublayers
        if (!state || state.type === 'animation' || state.type === 'imagery') return;
        const own = this._mapSublayersFor(layerId);
        const style = this.map?.getStyle?.()?.layers;
        if (!own.length || !style) return;
        const ownSet = new Set(own);
        const others = new Set();
        for (const id of this.layers.keys()) if (id !== layerId) for (const sub of this._mapSublayersFor(id)) others.add(sub);
        let top = -1;
        style.forEach((l, i) => { if (others.has(l.id)) top = i; });
        if (top < 0 || style.findIndex(l => ownSet.has(l.id)) > top) return;
        // just above the top one, so whatever the map draws over the layers stays over
        const before = style.slice(top + 1).find(l => !ownSet.has(l.id))?.id;
        for (const sub of own) if (this.map.getLayer(sub)) this.map.moveLayer(sub, before);
    }

    // ---- Uploaded Layers (client-side GeoJSON, opt-in — see upload-manager.js) ----

    /**
     * Add a user-uploaded GeoJSON polygon layer from an in-memory FeatureCollection.
     *
     * Unlike catalog and hex layers, the geometry lives inline in the map's
     * `geojson` source (no tiles, no remote fetch on render) — the file was
     * already parsed client-side. The parallel copy in S3 is what the agent
     * queries; this method only draws it. Idempotent by id.
     *
     * @param {Object} opts
     * @param {string} opts.id - stable id (content hash); layerId becomes `upload-<id>`
     * @param {Object} opts.geojson - parsed GeoJSON FeatureCollection/Feature (inline data)
     * @param {string} opts.displayName
     * @param {string} [opts.fillColor='#3b82f6']
     * @param {string} [opts.outlineColor='#1e3a8a']
     * @param {number} [opts.opacity=0.35]
     * @param {string[]} [opts.tooltipFields] - feature property keys to show on hover
     * @param {[number,number,number,number]} [opts.bounds] - [w,s,e,n] for fitBounds
     * @param {boolean} [opts.fitBounds=true]
     * @param {'polygon'|'point'} [opts.geometryKind='polygon'] - points draw as circles, with no outline layer
     * @param {string} [opts.pointColor='#d9480f']
     * @returns {{success: boolean, layer_id?: string, already_exists?: boolean, error?: string}}
     */
    addUploadedLayer(opts) {
        const {
            id, geojson, displayName,
            fillColor = '#3b82f6', outlineColor = '#1e3a8a', opacity = 0.35,
            tooltipFields = null, bounds, fitBounds = true,
            // 'point' draws circles (#435); anything else, the polygon fill + outline.
            geometryKind = 'polygon', pointColor = '#d9480f',
        } = opts;

        if (!id) return { success: false, error: 'addUploadedLayer requires an id' };
        if (!geojson || typeof geojson !== 'object') {
            return { success: false, error: 'addUploadedLayer requires a parsed geojson object' };
        }
        const layerId = `upload-${id}`;
        const isPoint = geometryKind === 'point';
        const outlineLayerId = isPoint ? null : `${layerId}-outline`;

        // Idempotency: same content hash → same layer → no re-add.
        if (this.layers.has(layerId)) {
            const state = this.layers.get(layerId);
            return { success: true, layer_id: layerId, display_name: state.displayName, already_exists: true };
        }

        const paint = isPoint
            ? {
                'circle-color': pointColor,
                'circle-radius': 4,
                'circle-opacity': 0.8,
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 1,
            }
            : { 'fill-color': fillColor, 'fill-opacity': opacity };

        this.map.addSource(layerId, { type: 'geojson', data: geojson });
        this.map.addLayer({
            id: layerId,
            type: isPoint ? 'circle' : 'fill',
            source: layerId,
            layout: { visibility: 'visible' },
            paint,
        });
        if (outlineLayerId) {
            this.map.addLayer({
                id: outlineLayerId,
                type: 'line',
                source: layerId,
                layout: { visibility: 'visible' },
                paint: { 'line-color': outlineColor, 'line-width': 1.5 },
            });
        }

        this.layers.set(layerId, {
            layerId,
            mapLayerId: layerId,
            outlineLayerId,
            sourceId: layerId,
            datasetId: null,
            group: null,
            groupCollapsed: false,
            sidebar: true,
            displayName,
            type: 'vector',
            sourceLayer: null,
            columns: [],
            visible: true,
            filter: null,
            defaultFilter: null,
            defaultPaint: paint,
            tooltipFields,
            defaultTooltipFields: tooltipFields,
            colormap: null,
            rescale: null,
            legendLabel: null,
            legendType: null,
            legendClasses: null,
        });

        this._wireTooltip(layerId, layerId);
        this._addLayerControl(layerId);

        if (fitBounds && Array.isArray(bounds) && bounds.length === 4) {
            const [w, s, e, n] = bounds;
            // One point (or several at the same spot) has no extent, and
            // fitBounds would zoom to the map's maximum.
            if (w === e && s === n) this.map.flyTo({ center: [w, s], zoom: 12, duration: 800 });
            else this.map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 800, maxZoom: 14 });
        }

        return { success: true, layer_id: layerId, display_name: displayName, already_exists: false };
    }

    /**
     * Remove a user-uploaded layer previously added via addUploadedLayer.
     * Refuses any layer_id not starting with `upload-` so curated/hex layers
     * can't be destroyed through this path. Mirrors removeHexTileLayer.
     *
     * @param {string} layerId - e.g. "upload-abc123"
     * @returns {{success: boolean, layer_id?: string, error?: string}}
     */
    removeUploadedLayer(layerId) {
        if (typeof layerId !== 'string' || !layerId.startsWith('upload-')) {
            return { success: false, error: `layer_id '${layerId}' is not an uploaded layer (must start with 'upload-')` };
        }
        const state = this.layers.get(layerId);
        if (!state) {
            const uploads = [...this.layers.keys()].filter(id => id.startsWith('upload-'));
            return { success: false, error: `Unknown uploaded layer '${layerId}'. Registered: [${uploads.join(', ')}]` };
        }
        if (state.outlineLayerId && this.map.getLayer(state.outlineLayerId)) this.map.removeLayer(state.outlineLayerId);
        if (this.map.getLayer(layerId)) this.map.removeLayer(layerId);
        if (this.map.getSource(layerId)) this.map.removeSource(layerId);
        this.layers.delete(layerId);

        if (this._controlsContainerEl) {
            const item = this._layerRow(layerId);
            if (item) item.remove();
            this._refreshCycleBtnState();
        }
        return { success: true, layer_id: layerId };
    }

    // ---- Hex Tile Layers (dynamic MVT from MCP register_hex_tiles) ----

    /**
     * Add a dynamic H3 hex MVT source + fill layer from an MCP tile URL template.
     *
     * See docs/superpowers/specs/2026-04-16-add-hex-tile-layer-design.md for the
     * full contract. Idempotent by hash: re-adding a URL whose hash is already
     * registered returns {already_exists: true} and adds nothing. A vector
     * layer is restyled in place when the call's colours differ (value column,
     * range, scale, palette), and says so with `restyled`.
     *
     * @param {Object} opts
     * @param {string} opts.tileUrl - from register_hex_tiles.tile_url_template, or
     *   the tile_url of another tool's ready argument object (glen-sdm map_layers)
     * @param {string} opts.valueColumn - which column to color by
     * @param {{by_res: Object<string,{min:number,max:number}>}} opts.valueStats -
     *   from register_hex_tiles.value_stats[valueColumn]
     * @param {[number, number, number, number]} opts.bounds - [w,s,e,n]
     * @param {string} opts.palette - one of PALETTES keys
     * @param {number} opts.opacity - 0..1
     * @param {string} opts.displayName
     * @param {boolean} opts.fitBounds - call map.fitBounds after adding
     * @param {string} [opts.layerName] - MVT source-layer name from register_hex_tiles.
     *   Defaults to 'layer' (current mcp-data-server default).
     * @param {Object} [opts.geojsonData] - for format "geojson", the FeatureCollection
     *   already read from geojsonUrl; drawn in its place
     * @param {number} [opts.resolution] - H3 resolution to render. Must be a key in
     *   valueStats.by_res. Defaults to the finest (highest) resolution present.
     *   Currently informational only — the server pyramid chooses one resolution
     *   per tile from zoom, so we don't apply a client-side `res` filter. Kept on
     *   the surface for forward compatibility with a future tile-URL `?res=N`
     *   override.
     * @param {'linear'|'log'} [opts.scale='linear'] - how colour and height
     *   spread over each resolution's domain (#481). `log` falls back to
     *   linear when a domain reaches -1 or below; the result says which applied.
     * @returns {{success: boolean, layer_id?: string, scale?: string, error?: string}}
     */
    addHexTileLayer(opts) {
        const { tileUrl, valueColumn, valueStats, bounds, palette, opacity, displayName, fitBounds, layerName, resolution, format, geojsonUrl, geojsonData, extrude, extrudeMaxHeight } = opts;
        const requestedScale = opts.scale === 'log' ? 'log' : 'linear';
        const isGeoJson = format === 'geojson';
        const is3D = extrude === true;
        const sourceLayer = isGeoJson ? null : (layerName || 'layer');

        // The hash always comes from the tile URL template (supplied for both
        // formats by the producing tool), never from geojson_url whose
        // shape (.../hex/<hash>/data.geojson) extractHashFromUrl doesn't parse.
        const hash = extractHashFromUrl(tileUrl);
        if (!hash) {
            return { success: false, error: `Invalid tile_url — expected the tile URL template the producing tool returned, ending in /tiles/hex/<hash>/{z}/{x}/{y}.pbf` };
        }
        if (isGeoJson && !geojsonUrl) {
            return { success: false, error: 'format "geojson" requires geojson_url from the producing tool\'s result' };
        }
        // A live hex layer (app/live-hex.js) keeps one id across rebuilds.
        if (opts.layerId != null && !/^hex-[A-Za-z0-9_-]+$/.test(String(opts.layerId))) {
            return { success: false, error: `layer id '${opts.layerId}' must start with 'hex-' and use letters, digits, '_' and '-'` };
        }
        const layerId = opts.layerId != null ? String(opts.layerId) : `hex-${hash}`;

        // Idempotency: same URL → same layer → no re-add
        if (this.layers.has(layerId)) {
            const state = this.layers.get(layerId);
            // A vector layer takes the call's colours in place, so a second
            // call with a new range or scale is not a silent no-op.
            if (state.legendType === 'hex' && !state.hexFlat) {
                const before = JSON.stringify([state.defaultPaint, state.hexPalette, state.valueColumn]);
                const res = this.updateHexTileLayer(layerId, { tileUrl, valueColumn, valueStats, scale: opts.scale, palette });
                if (!res.success) return res;
                const restyled = before !== JSON.stringify([state.defaultPaint, state.hexPalette, state.valueColumn]);
                return {
                    success: true,
                    layer_id: layerId,
                    display_name: state.displayName,
                    value_column: valueColumn,
                    bounds,
                    scale: res.scale,
                    palette: res.palette,
                    ...describeHexRange(valueStats),
                    already_exists: true,
                    restyled,
                    message: restyled
                        ? 'The layer was already drawn; it now takes this call\'s colours (value column, range, scale and palette). Opacity and 3D stay as first drawn; use remove_hex_tile_layer first to change those.'
                        : 'The layer is already drawn with these colours.',
                };
            }
            return {
                success: true,
                layer_id: layerId,
                display_name: state.displayName,
                value_column: valueColumn,
                bounds,
                scale: state.hexScale || 'linear',
                already_exists: true,
                message: 'Layer already registered. Use remove_hex_tile_layer first to re-add with different styling.',
            };
        }

        const availableRes = Object.keys(valueStats?.by_res || {}).map(Number).sort((a, b) => a - b);
        if (availableRes.length === 0) {
            return { success: false, error: 'value_stats.by_res must contain at least one resolution' };
        }
        if (resolution != null && !availableRes.includes(Number(resolution))) {
            return { success: false, error: `resolution ${resolution} not in value_stats.by_res — available: ${availableRes.join(', ')}` };
        }

        const scale = applicableScale(requestedScale, valueStats);

        const maxHeight = is3D
            ? (typeof extrudeMaxHeight === 'number' && extrudeMaxHeight > 0
                ? extrudeMaxHeight
                : defaultExtrusionMaxHeight(bounds))
            : null;

        let fillColor;
        let heightExpr;
        try {
            if (isGeoJson) {
                // Single-resolution: GeoJSON features carry no `res`, so the
                // per-res `match` would render everything transparent. Paint a
                // flat ramp over the finest (largest) resolution's stats.
                const finestRes = availableRes[availableRes.length - 1];
                fillColor = buildFlatFillColorExpression(valueColumn, valueStats.by_res[finestRes], palette, scale);
                if (is3D) heightExpr = buildFlatHeightExpression(valueColumn, valueStats.by_res[finestRes], maxHeight, scale);
            } else {
                fillColor = buildFillColorExpression(valueColumn, valueStats, palette, scale);
                if (is3D) heightExpr = buildHeightExpression(valueColumn, valueStats, maxHeight, scale);
            }
        } catch (err) {
            return { success: false, error: err.message };
        }

        // 3D opt-in (#317): encode value as extrusion height as well as colour,
        // over the same per-res domain. fill-extrusion has no outline property.
        const paint = is3D
            ? {
                'fill-extrusion-color': fillColor,
                'fill-extrusion-opacity': opacity,
                'fill-extrusion-height': heightExpr,
                'fill-extrusion-base': 0,
            }
            : {
                'fill-color': fillColor,
                'fill-opacity': opacity,
                'fill-outline-color': 'rgba(0,0,0,0.15)',
            };

        // No filter on `res`: the server pyramid serves one resolution per
        // tile keyed off zoom (target_res = clamp(z + zoom_offset, min_res,
        // finest_res)). A client-side `res == N` filter would discard every
        // tile that doesn't already happen to carry resolution N — empty
        // render at most zoom levels. Let MapLibre render whatever the tile
        // contains; buildFillColorExpression's per-res `match` picks the
        // right branch for each tile's resolution.
        if (isGeoJson) {
            // The tool hands over the features it already read (SchmidtDSE/glen#522),
            // so a file this page cannot read never becomes a blank layer.
            this.map.addSource(layerId, { type: 'geojson', data: geojsonData || geojsonUrl });
        } else {
            this.map.addSource(layerId, { type: 'vector', tiles: [tileUrl], minzoom: 0, maxzoom: 14 });
        }
        this.map.addLayer({
            id: layerId,
            type: is3D ? 'fill-extrusion' : 'fill',
            source: layerId,
            // GeoJSON sources have no source-layer; omit it for that branch.
            ...(isGeoJson ? {} : { 'source-layer': sourceLayer }),
            layout: { visibility: 'visible' },
            paint,
        });

        this.layers.set(layerId, {
            layerId,
            mapLayerId: layerId,
            outlineLayerId: null,
            sourceId: layerId,
            datasetId: null,
            group: null,
            groupCollapsed: false,
            sidebar: true,
            displayName,
            type: 'vector',
            sourceLayer,
            valueColumn,
            columns: [],
            visible: true,
            filter: null,
            defaultFilter: null,
            defaultPaint: { ...paint },
            tooltipFields: null,
            defaultTooltipFields: null,
            colormap: null,
            rescale: null,
            legendLabel: null,
            legendType: 'hex',
            legendClasses: null,
            // Legend inputs (#316): the per-res value domain + the layer's
            // palette drive a zoom-reactive colorbar. `hexCurrentRes` caches
            // the resolution last rendered so relabeling has a fallback.
            hexValueStats: valueStats,
            hexPalette: palette,
            hexFlat: isGeoJson,   // one flat ramp (buildFlatFillColorExpression)
            hexScale: scale,      // 'linear' | 'log' (#481); the legend notes a log scale
            hexRequestedScale: requestedScale,
            hexMaxHeight: maxHeight,
            hexTileUrl: tileUrl,
            hexCurrentRes: null,
            extruded: is3D,
        });

        this._wireTooltip(layerId, layerId);

        // Surface the layer in the panel with a visibility toggle + remove
        // button, so users can manage it without an LLM round-trip (#318).
        this._addLayerControl(layerId);

        // Show a color legend mirroring the map ramp for the visible
        // resolution (#316). registerLayer does this for curated layers; hex
        // layers bypass registerLayer, so trigger it here.
        this._showLegendIfVisible(layerId);

        // Tilt the camera so the extrusion reads as 3D, only when the map is
        // still flat, so we don't fight a pitch the user already set (#317).
        // The fit and the tilt must be one camera move: a second animation
        // stops the first, so a separate tilt left the map unframed (#416).
        const fit = fitBounds && Array.isArray(bounds) && bounds.length === 4;
        const tilt = is3D && this._isFlat();
        if (fit) {
            const [w, s, e, n] = bounds;
            const camera = tilt && typeof this.map.cameraForBounds === 'function'
                ? this.map.cameraForBounds([[w, s], [e, n]], { padding: 40 })
                : null;
            if (camera) {
                this.map.easeTo({ ...camera, pitch: this._extrusionPitch(), duration: 800 });
            } else {
                this.map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 800 });
                if (tilt) this.map.once?.('moveend', () => this.tiltForExtrusion());
            }
        } else if (tilt) {
            this.tiltForExtrusion();
        }

        return {
            success: true,
            layer_id: layerId,
            display_name: displayName,
            value_column: valueColumn,
            bounds,
            // The scale actually drawn, so the agent reports that and not the
            // one it asked for (#481).
            scale,
            ...(scale !== requestedScale
                ? { scale_note: 'A log scale needs every value above -1; this layer has lower values, so it is drawn on a linear scale.' }
                : {}),
            // The palette and range drawn (SchmidtDSE/glen#520).
            palette: PALETTES[palette] ? palette : 'viridis',
            ...describeHexRange(valueStats),
            already_exists: false,
        };
    }

    /**
     * Point a vector hex layer at a rebuilt tileset, keeping its id, its row in
     * the layer panel, its visibility and its palette: the colour scale, the
     * legend and the tooltip follow the new tileset's values. Used by live hex
     * layers (app/live-hex.js), whose SQL is rebuilt when a control changes.
     *
     * @param {string} layerId
     * @param {Object} opts
     * @param {string} opts.tileUrl
     * @param {string} opts.valueColumn
     * @param {{by_res: Object}} opts.valueStats
     * @param {'linear'|'log'} [opts.scale] - default: the scale the layer was added with
     * @param {string} [opts.palette] - one of PALETTES; default: the layer's
     * @returns {{success: boolean, layer_id?: string, scale?: string, palette?: string, error?: string}}
     */
    updateHexTileLayer(layerId, { tileUrl, valueColumn, valueStats, scale: wantScale, palette: wantPalette } = {}) {
        const state = this.layers.get(layerId);
        if (!state || state.legendType !== 'hex') return { success: false, error: `Unknown hex layer '${layerId}'` };
        if (state.hexFlat) return { success: false, error: `Hex layer '${layerId}' reads one GeoJSON file and cannot be rebuilt in place` };
        if (!extractHashFromUrl(tileUrl)) return { success: false, error: 'Invalid tile_url — expected /tiles/hex/<hash>/{z}/{x}/{y}.pbf' };
        if (!Object.keys(valueStats?.by_res || {}).length) return { success: false, error: 'value_stats.by_res must contain at least one resolution' };
        const requested = wantScale === 'log' || wantScale === 'linear' ? wantScale : (state.hexRequestedScale || 'linear');
        const scale = applicableScale(requested, valueStats);
        const palette = PALETTES[wantPalette] ? wantPalette : (state.hexPalette || 'viridis');
        let fillColor;
        let heightExpr;
        try {
            fillColor = buildFillColorExpression(valueColumn, valueStats, palette, scale);
            if (state.extruded) heightExpr = buildHeightExpression(valueColumn, valueStats, state.hexMaxHeight, scale);
        } catch (err) {
            return { success: false, error: err.message };
        }
        // The same tileset (a restyle) needs no reload.
        if (tileUrl !== state.hexTileUrl) {
            const source = this.map.getSource(state.sourceId);
            if (typeof source?.setTiles !== 'function') return { success: false, error: `Hex layer '${layerId}' has no tile source to update` };
            source.setTiles([tileUrl]);
        }
        const paint = state.extruded
            ? { 'fill-extrusion-color': fillColor, 'fill-extrusion-height': heightExpr }
            : { 'fill-color': fillColor };
        for (const [k, v] of Object.entries(paint)) this.map.setPaintProperty(state.mapLayerId, k, v);
        Object.assign(state, {
            valueColumn,
            hexValueStats: valueStats,
            hexScale: scale,
            hexRequestedScale: requested,
            hexPalette: palette,
            hexTileUrl: tileUrl,
            defaultPaint: { ...state.defaultPaint, ...paint },
        });
        if (state.currentPaint) state.currentPaint = null;
        this._refreshLegend(layerId);
        return { success: true, layer_id: layerId, value_column: valueColumn, scale, palette, ...describeHexRange(valueStats) };
    }

    /** Hide or show a layer's row in the layer panel, as a live hex layer's `when` does. */
    setLayerRowHidden(layerId, hidden) {
        const row = this._layerRow(layerId);
        if (row) row.hidden = !!hidden;
    }

    /**
     * A placeholder row at the top of the layer list for a layer still being
     * built (a live hex layer's first build), marked busy so the Layers tab
     * shows it is loading.
     * @param {string} layerId
     * @param {string} name
     */
    showPendingLayer(layerId, name) {
        const list = this._controlsContainerEl;
        if (!list || typeof document === 'undefined') return;
        let row = list.querySelector(`:scope > .layer-item--pending[data-pending-id="${layerId}"]`);
        if (!row) {
            row = document.createElement('div');
            row.className = 'layer-item layer-item--pending layer-item--busy';
            row.dataset.pendingId = layerId;
            const label = document.createElement('span');
            label.className = 'layer-pending-name';
            const note = document.createElement('div');
            note.className = 'layer-status';
            note.setAttribute('role', 'status');
            row.append(label, note);
            list.prepend(row);
        }
        row.setAttribute('aria-busy', 'true');
        row.querySelector('.layer-pending-name').textContent = name;
        row.querySelector('.layer-status').textContent = 'Building…';
    }

    /**
     * Remove a pending layer's placeholder once the layer is drawn, or leave
     * it saying why it could not be.
     * @param {string} layerId
     * @param {string|null} [error]
     */
    clearPendingLayer(layerId, error = null) {
        const row = this._controlsContainerEl?.querySelector(`:scope > .layer-item--pending[data-pending-id="${layerId}"]`);
        if (!row) return;
        if (!error) { row.remove(); return; }
        row.classList.remove('layer-item--busy');
        row.setAttribute('aria-busy', 'false');
        const note = row.querySelector('.layer-status');
        note.textContent = error;
        note.classList.add('layer-status--error');
    }

    /**
     * Mark a layer's row as updating, show why its last update failed, or
     * give a note (an imagery layer's scenes, SchmidtDSE/glen#641).
     * @param {string} layerId
     * @param {{busy?: boolean, error?: string|null, note?: string|null}} status
     */
    setLayerStatus(layerId, { busy = false, error = null, note: plain = null } = {}) {
        const row = this._layerRow(layerId);
        if (!row) return;
        row.classList.toggle('layer-item--busy', !!busy);
        row.setAttribute('aria-busy', busy ? 'true' : 'false');
        let note = row.querySelector(':scope > .layer-status');
        const text = busy ? 'Updating…' : (error || plain || '');
        if (!text) { note?.remove(); return; }
        if (!note) {
            note = row.ownerDocument.createElement('div');
            note.className = 'layer-status';
            note.setAttribute('role', 'status');
            row.appendChild(note);
        }
        note.textContent = text;
        note.classList.toggle('layer-status--error', !busy && !!error);
    }

    /**
     * Remove a dynamic hex tile layer previously added via addHexTileLayer.
     *
     * Refuses any layer_id not starting with `hex-` so curated layers can't
     * be accidentally destroyed.
     *
     * @param {string} layerId - e.g. "hex-abc123"
     * @returns {{success: boolean, layer_id?: string, error?: string}}
     */
    removeHexTileLayer(layerId) {
        if (typeof layerId !== 'string' || !layerId.startsWith('hex-')) {
            return { success: false, error: `layer_id '${layerId}' is not a hex layer (must start with 'hex-')` };
        }
        if (!this.layers.has(layerId)) {
            const hexLayers = [...this.layers.keys()].filter(id => id.startsWith('hex-'));
            return { success: false, error: `Unknown hex layer '${layerId}'. Registered: [${hexLayers.join(', ')}]` };
        }
        this.map.removeLayer(layerId);
        this.map.removeSource(layerId);
        this.layers.delete(layerId);

        // Drop its panel row (added by _addLayerControl). Guarded so a
        // headless/no-DOM caller doesn't throw.
        if (this._controlsContainerEl) {
            const item = this._layerRow(layerId);
            if (item) item.remove();
            this._refreshCycleBtnState();
        }

        // Drop its legend entry (#316) and hide the panel if nothing's left.
        this._dropLegendItem(layerId);

        return { success: true, layer_id: layerId };
    }

    // ---- Filtering (vector layers only) ----

    /**
     * Apply a MapLibre filter expression to a vector layer.
     * @param {string} layerId 
     * @param {Array|null} filter - MapLibre filter expression, or null to clear
     * @returns {Object} Result with feature count
     */
    setFilter(layerId, filter) {
        // An empty array is never a meaningful predicate. MapLibre applies it as a
        // silent no-op (clearing any filter), so a model that emits `[]` — e.g. when
        // grammar-constrained decoding collapses the filter argument — sees
        // success + no visible change and retries forever (#243). Reject it
        // explicitly; clear_filter / reset_filter are the ways to show all features.
        if (Array.isArray(filter) && filter.length === 0) {
            return {
                success: false,
                error: 'filter was empty ([]) — no predicate applied. Provide a MapLibre expression like ["==", ["get", "NO_TAKE"], "All"], or call clear_filter to show all features.',
            };
        }
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        if (state.type === 'animation') {
            state.filter = filter;
            if (state.animation) state.animation.setFilter(filter);
            return {
                success: true,
                layer: layerId,
                displayName: state.displayName,
                filter,
                filterDescription: filter ? this.describeFilter(filter) : 'No filter (showing all)',
            };
        }
        if (state.type !== 'vector') return { success: false, error: `Layer '${layerId}' is raster — filtering only works on vector layers` };

        // A field the tiles do not carry makes every comparison false, so the
        // layer would go blank while the call reported success (SchmidtDSE/glen#527).
        // Only checked when the field list came from the tiles themselves: the
        // STAC record's columns can name fields the tiles lack.
        if (filter && state.columnsFromTiles && state.columns?.length) {
            const known = new Set(state.columns.map(c => c.name));
            const missing = filterFields(filter).filter(f => !known.has(f));
            if (missing.length) {
                const names = [...known];
                const list = names.slice(0, 100).join(', ') + (names.length > 100 ? `, … (${names.length - 100} more)` : '');
                return {
                    success: false,
                    layer: layerId,
                    error: `The features of '${layerId}' have no ${missing.map(f => `"${f}"`).join(' or ')} property, so this filter would hide every feature. The layer is unchanged. Its features carry: ${list}.`,
                };
            }
        }

        // Match literals to the field types in the tiles: MapLibre compares
        // strictly, so "90" against a number matches nothing.
        const kinds = new Map((state.columns || []).map(c => [c.name, fieldKind(c.type)]));
        const coerced = filter ? coerceFilter(filter, (f) => kinds.get(f) || null) : { filter, notes: [] };
        filter = coerced.filter;

        // The controls' filter (param_filters) stays on top of this one: each
        // part is kept, and the layer shows what passes both.
        const own = filter;
        filter = bothFilters(own, state.paramFilter);

        // MapLibre rejects an invalid expression through its `error` event and
        // keeps the old filter, so report that instead of success (#409).
        const filterErrors = this._mapErrorsDuring(() => this.map.setFilter(state.mapLayerId, filter));
        if (filterErrors.length > 0) {
            return {
                success: false,
                layer: layerId,
                error: `MapLibre rejected the filter, so the layer is unchanged: ${filterErrors.join('; ')}`,
            };
        }
        if (state.outlineLayerId) this.map.setFilter(state.outlineLayerId, filter);
        state.ownFilter = own;
        state.filter = filter;

        // featuresInView counts the features in the tiles loaded for this view
        // that pass the new filter. queryRenderedFeatures cannot: right after
        // setFilter it still returns what was drawn before (SchmidtDSE/glen#527).
        // It is not a global match count, so 0 is not a failure: the matches
        // may be off-screen, and the tiles redraw as the view changes.
        const inView = this._countLoadedMatches(state, filter);
        return {
            success: true,
            layer: layerId,
            displayName: state.displayName,
            filter: own,
            filterDescription: own ? this.describeFilter(own) : 'No filter (showing all)',
            ...(state.paramFilter ? { settingsFilter: this.describeFilter(state.paramFilter) } : {}),
            ...(inView === null ? {} : { featuresInView: inView }),
            ...(coerced.notes.length ? { adjusted: coerced.notes } : {}),
        };
    }

    /**
     * Features in the loaded tiles of a layer's source that pass `filter`,
     * counted once each when they have an id. Null when the source cannot be read.
     */
    _countLoadedMatches(state, filter) {
        if (!state.sourceId || typeof this.map.querySourceFeatures !== 'function') return null;
        try {
            const opts = {};
            if (state.sourceLayer) opts.sourceLayer = state.sourceLayer;
            if (filter) opts.filter = filter;
            const features = this.map.querySourceFeatures(state.sourceId, opts);
            const ids = new Set();
            let anonymous = 0;
            for (const f of features) {
                if (f.id === undefined || f.id === null) anonymous++;
                else ids.add(f.id);
            }
            return ids.size + anonymous;
        } catch {
            return null;
        }
    }

    /**
     * Apply the filter the controls give a layer (its param_filters,
     * app/param-filters.js), with the layer's own default filter. Light, as a
     * control may change often: no feature count.
     */
    applyParamFilter(layerId, expr) {
        const state = this.layers.get(layerId);
        if (!state || state.type !== 'vector') return;
        // literals matched to the tiles' field types, as set_filter does
        if (expr) {
            const kinds = new Map((state.columns || []).map(c => [c.name, fieldKind(c.type)]));
            expr = coerceFilter(expr, (f) => kinds.get(f) || null).filter;
        }
        // with whatever else filters the layer: the agent's, the visitor's, a style's, or its default
        const base = state.ownFilter !== undefined ? state.ownFilter : (state.defaultFilter || null);
        const combined = bothFilters(base, expr);
        for (const id of [state.mapLayerId, state.outlineLayerId]) {
            if (id && this.map?.getLayer(id)) this.map.setFilter(id, combined);
        }
        state.paramFilter = expr || null;
        state.filter = combined;
    }

    /**
     * Clear filter from a layer (show all features).
     */
    clearFilter(layerId) {
        return this.setFilter(layerId, null);
    }

    /**
     * Reset filter to the layer's config default (or clear if no default).
     */
    resetFilter(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        // setFilter keeps the controls' filter (param_filters) on top
        return this.setFilter(layerId, state.defaultFilter || null);
    }

    // ---- Tooltip ----

    /**
     * Set which feature properties appear in the hover tooltip for a vector
     * layer. Pass an empty array to disable the tooltip.
     */
    setTooltip(layerId, fields) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        if (state.type !== 'vector') {
            return { success: false, error: `Tooltips only apply to vector layers; '${layerId}' is ${state.type}` };
        }
        if (!Array.isArray(fields) || !fields.every(f => typeof f === 'string')) {
            return { success: false, error: `fields must be an array of strings` };
        }
        state.tooltipFields = fields.length > 0 ? [...fields] : null;
        return { success: true, layer: layerId, displayName: state.displayName, tooltipFields: state.tooltipFields };
    }

    /**
     * Reset tooltip fields to the layer's config default (or disable if no default).
     */
    resetTooltip(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        if (state.type !== 'vector') {
            return { success: false, error: `Tooltips only apply to vector layers; '${layerId}' is ${state.type}` };
        }
        state.tooltipFields = state.defaultTooltipFields ? [...state.defaultTooltipFields] : null;
        return { success: true, layer: layerId, displayName: state.displayName, tooltipFields: state.tooltipFields };
    }

    // ---- Legend ----

    /**
     * Set the parts of a legend that cannot be derived from the map: what the
     * classes are called, what the layer is called, the unit on a colorbar's end
     * values, and whether the section shows at all (#334).
     *
     * Colors and value ranges are deliberately not settable — those come from
     * the paint, so a legend cannot be made to disagree with what's rendered
     * (the staleness #333 removed). What the agent supplies is the semantics it
     * alone knows: it wrote the SQL that turned "Amphibians" into the integer 1,
     * and nothing on the client can recover that mapping from the tiles.
     *
     * @param {string} layerId
     * @param {Object} opts
     * @param {Object<string,string>} [opts.labels] - value → class name, for
     *   categorical legends. Merged with any labels already set.
     * @param {string} [opts.title] - Layer heading, in the legend and the layer panel.
     * @param {string} [opts.units] - A colorbar's unit, shown in brackets after its heading.
     * @param {boolean} [opts.visible] - false suppresses the section.
     * @returns {Object} Result, including the legend as it now reads.
     */
    setLegend(layerId, opts = {}) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };

        const { labels, title, units, visible } = opts;

        if (labels !== undefined) {
            if (labels === null || typeof labels !== 'object' || Array.isArray(labels)) {
                return { success: false, error: 'labels must be an object mapping class values to names' };
            }
            const bad = Object.entries(labels).find(([, v]) => typeof v !== 'string');
            if (bad) return { success: false, error: `label for "${bad[0]}" must be a string` };
            // Merge: labelling classes one call at a time shouldn't drop earlier names.
            state.legendLabels = { ...(state.legendLabels || {}), ...labels };
        }

        if (title !== undefined) {
            if (typeof title !== 'string' || !title.trim()) {
                return { success: false, error: 'title must be a non-empty string' };
            }
            // Capture once, so reset lands on the name boot rendered rather than
            // on whatever an earlier setLegend left behind.
            if (state.defaultDisplayName === undefined) state.defaultDisplayName = state.displayName;
            state.displayName = title;
            this._renameLayerControl(layerId, title);
        }

        if (units !== undefined) {
            if (units !== null && typeof units !== 'string') {
                return { success: false, error: 'units must be a string (or null to clear)' };
            }
            if (state.defaultLegendLabel === undefined) state.defaultLegendLabel = state.legendLabel ?? null;
            const query = this._queryStyle(state);
            if (query) query.label = units || null;
            else state.legendLabel = units || null;
        }

        if (visible !== undefined) {
            if (typeof visible !== 'boolean') return { success: false, error: 'visible must be a boolean' };
            state.legendHidden = !visible;
        }

        this._refreshLegend(layerId);
        return { success: true, layer: layerId, ...this.describeLegend(layerId) };
    }

    /**
     * Drop agent-supplied legend labels, title, units, and suppression, leaving
     * the legend as config declared it. Mirrors resetStyle / resetTooltip; does
     * not touch paint, so a legend derived from a restyle stays derived.
     */
    resetLegend(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };

        state.legendLabels = null;
        state.legendHidden = false;
        if (state.defaultDisplayName !== undefined) {
            state.displayName = state.defaultDisplayName;
            this._renameLayerControl(layerId, state.displayName);
        }
        if (state.defaultLegendLabel !== undefined) state.legendLabel = state.defaultLegendLabel;

        this._refreshLegend(layerId);
        return { success: true, layer: layerId, ...this.describeLegend(layerId) };
    }

    /**
     * How a layer's legend currently reads — the resolved type, whether it's on
     * screen, and for a categorical legend the class values with their labels,
     * so the agent can see which are still bare codes.
     */
    describeLegend(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { error: `Unknown layer: ${layerId}` };

        const type = this._resolvedLegendType(state);
        const query = this._queryStyle(state);
        // A raster's classes too, so the agent can name a class's colour (#602)
        const categorical = type === 'categorical' || type === 'raster' ? this._categoricalLegend(state) : null;
        const stepped = categorical && this._steppedLegend(state, categorical);
        return {
            displayName: state.displayName,
            legend: {
                type,
                rendered: !!type && state.visible && !state.legendHidden,
                ...((query?.label || state.legendLabel) && { units: query?.label || state.legendLabel }),
                ...(query?.range && { range: query.range }),
                // Drawn as one stepped bar; every class is still listed (#602)
                ...(stepped && { display: 'stepped' }),
                ...(categorical && {
                    classes: categorical.classes.map(c => ({
                        ...(c.value !== undefined && { value: c.value }),
                        label: c.name ?? `Class ${c.value}`,
                        ...(state.type === 'raster' && (c['color-hint'] || c.color_hint) && { color: this._safeColorHint(c['color-hint'] || c.color_hint) }),
                    })),
                }),
            },
        };
    }

    /**
     * Update a layer's row in the layer panel after a rename. A toggle-group
     * member (#349) has no row of its own, so renaming it leaves the shared
     * row's label alone; its legend entry carries the new title.
     */
    _renameLayerControl(layerId, name) {
        const row = this._layerRow(layerId);
        if (!row) return;
        const span = row.querySelector('label span');
        if (span) span.textContent = name;
        const removeBtn = row.querySelector('.layer-remove-btn');
        if (removeBtn) removeBtn.setAttribute('aria-label', `Remove ${name}`);
    }

    // ---- Styling ----

    /**
     * Run a synchronous map call and return the messages of any `error` events
     * it fired, or of the error it threw. MapLibre reports an invalid paint
     * value through the map's `error` event instead of throwing, so a try/catch
     * alone reports success for a change that never reached the map (#409).
     * A filter whose types don't check is thrown instead (MapLibre 5.22).
     * @param {Function} fn
     * @returns {string[]}
     */
    _mapErrorsDuring(fn) {
        const errors = [];
        const onError = (e) => errors.push(e?.error?.message || String(e?.error ?? e));
        this.map.on?.('error', onError);
        try {
            fn();
        } catch (e) {
            // Some invalid values (a filter whose types don't check) are thrown
            // rather than reported through the error event.
            errors.push(e?.message || String(e));
        } finally {
            this.map.off?.('error', onError);
        }
        return errors;
    }

    /**
     * Apply paint properties to a layer.
     * @param {string} layerId
     * @param {Object} paintProps - e.g. { 'fill-color': 'red', 'fill-opacity': 0.5 }
     * @param {Object} [opts]
     * @param {boolean} [opts.promoteLegend=true] - Whether a restyle may give an
     *   otherwise legend-less vector layer a derived colorbar (#333). resetStyle
     *   passes false so a reset can't conjure a legend boot never showed.
     * @returns {Object} Result
     */
    setStyle(layerId, paintProps, opts = {}) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };

        // Some providers collapse the free-form `style` object under constrained
        // decoding and the model sends "" or a JSON string (#409). Parse a JSON
        // string; reject anything that is still not a non-empty object, rather
        // than iterating a string's characters as property names.
        if (typeof paintProps === 'string') {
            try { paintProps = JSON.parse(paintProps); } catch { /* reported below */ }
        }
        if (!paintProps || typeof paintProps !== 'object' || Array.isArray(paintProps)
            || Object.keys(paintProps).length === 0) {
            const got = typeof paintProps === 'string'
                ? (paintProps.trim() ? `the string ${JSON.stringify(paintProps.slice(0, 80))}` : 'an empty string')
                : (Array.isArray(paintProps) ? 'an array' : (paintProps && typeof paintProps === 'object' ? 'an empty object' : String(paintProps)));
            return {
                success: false,
                layer: layerId,
                error: `style must be an object of paint properties, like {"fill-color": "#ff0000", "fill-opacity": 0.8}; got ${got}. Nothing was changed.`,
            };
        }

        if (state.type === 'imagery') {
            const applied = state.imagery?.setPaint(paintProps) || [];
            if (!applied.length) return { success: false, layer: layerId, error: 'An imagery layer takes raster paint only, such as {"raster-opacity": 0.6}.' };
            return { success: true, layer: layerId, displayName: state.displayName, applied };
        }

        // Hex layers carry a single dynamic value column (e.g. "species_richness").
        // The agent often emits a data-driven expression against a guessed
        // property name — typically ["get","count"] — which resolves to null on
        // every feature and silently fails to recolor (issue #259). Repoint any
        // value-bearing `get` to the layer's real column before applying.
        const corrected = new Set();
        const adjusted = [];
        const results = [];
        const applied = {};
        for (const [prop, rawValue] of Object.entries(paintProps)) {
            // Numeric strings where MapLibre needs a number, such as the stops
            // of an interpolate, are read as numbers (SchmidtDSE/glen#499).
            const numbers = numericStyleValue(prop, rawValue);
            let value = numbers.value;
            if (numbers.converted.length) adjusted.push(numericStyleNote(prop, numbers.converted));
            if (state.valueColumn) {
                const { value: rewritten, replaced } = rewriteValueColumn(value, state.valueColumn);
                value = rewritten;
                replaced.forEach(p => corrected.add(p));
            }
            try {
                const errors = this._mapErrorsDuring(() => this.map.setPaintProperty(state.mapLayerId, prop, value));
                if (errors.length > 0) {
                    results.push({ property: prop, success: false, error: errors.join('; ') });
                    continue;
                }
                applied[prop] = value;
                results.push({ property: prop, success: true });
            } catch (error) {
                results.push({ property: prop, success: false, error: error.message });
            }
        }

        // Record what's actually on the map, then re-render the legend from it:
        // legends derive from paint, so without this they keep describing the
        // ramp the layer was registered with (#333).
        if (Object.keys(applied).length > 0) {
            state.currentPaint = { ...this._effectivePaint(state), ...applied };
            // A time series draws through its frame layers, not the base layer.
            if (state.frameShown && 'raster-opacity' in applied && this.map.getLayer?.(state.frameShown)) {
                this.map.setPaintProperty(state.frameShown, 'raster-opacity', applied['raster-opacity']);
            }
            if (opts.promoteLegend !== false) this._promoteLegendType(state);
            this._refreshLegend(layerId);
        }

        const failed = results.filter(r => !r.success).map(r => r.property);
        const layerType = this.map.getLayer?.(state.mapLayerId)?.type;
        return {
            success: failed.length === 0,
            layer: layerId,
            displayName: state.displayName,
            updates: results,
            ...(adjusted.length > 0 && { adjusted }),
            ...(corrected.size > 0 && {
                note: `Repointed value reference(s) ${[...corrected].map(p => `"${p}"`).join(', ')} to this layer's actual value column "${state.valueColumn}".`,
            }),
            ...(failed.length > 0 && {
                error: `${failed.length}/${results.length} property update(s) failed: ${failed.join(', ')}. Layer type is "${layerType}" — use ${layerType}-prefixed paint properties (see set_style tool description for the supported set).`,
            }),
        };
    }

    /**
     * Swap in one of the catalog's published styles for a vector layer (#440):
     * its paint, its outline, its filter, its hover fields and the legend its
     * colours imply, together. Hover fields set since with set_tooltip are kept. A filter the previous published style brought is dropped
     * unless the agent has changed it since. reset_style returns to what boot
     * drew, legend, outline and filter included.
     *
     * @param {string} layerId
     * @param {{paint: Object, outlinePaint?: Object|null, filter?: Array|null,
     *          legendType?: string|null, legendClasses?: Array|null,
     *          legendPublished?: boolean, tooltipFields?: string[]|null}} style - no tooltipFields leaves them be
     */
    applyPublishedStyle(layerId, { paint, outlinePaint = null, filter = null, legendType = null, legendClasses = null, legendPublished = false, tooltipFields = null }) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        if (state.type !== 'vector') return { success: false, error: `${layerId} is not a vector layer.` };

        if (!state.bootStyle) {
            state.bootStyle = {
                legendType: state.legendType, legendTypeAuto: state.legendTypeAuto || false,
                legendClasses: state.legendClasses, legendRange: state.legendRange, legendGradient: state.legendGradient,
                styleFilter: state.styleFilter || null,
                tooltipFields: state.defaultTooltipFields || null,
            };
        }
        // The legend follows the style, declared rather than promoted, so a
        // later set_style on top leaves it alone as it would a config legend.
        state.legendType = legendType || null;
        state.legendTypeAuto = false;
        state.legendClasses = legendClasses || null;
        state.legendRange = null;
        state.legendGradient = null;

        const result = this.setStyle(layerId, paint, { promoteLegend: false });
        // The publisher's class names describe these colours, until a set_style changes them.
        state.legendColour = legendPublished ? JSON.stringify(primaryColorValue(this._effectivePaint(state))) : null;
        this._setOutlinePaint(state, outlinePaint || state.defaultOutlinePaint);
        this._swapStyleFilter(layerId, state, filter || null);
        if (tooltipFields) this._swapDefaultTooltip(state, tooltipFields);
        this._refreshLegend(layerId);
        return result;
    }

    /**
     * Why a layer cannot be coloured by a query's values, or null when it can.
     * @param {string} layerId
     * @param {string} idProperty - the feature property the query's ids match
     */
    queryStyleProblem(layerId, idProperty) {
        const state = this.layers.get(layerId);
        if (!state) return `Unknown layer: ${layerId}`;
        if (state.type !== 'vector' || state.legendType === 'hex' || !this._queryColorKey(state)) {
            return `Layer '${layerId}' cannot be colored by a query: only vector layers of polygons, lines or points can.`;
        }
        const names = (state.columns || []).map(c => c.name);
        if (state.columnsFromTiles && names.length && !names.includes(idProperty)) {
            return `The features of '${layerId}' have no "${idProperty}" property, so no value could be matched to them. They carry: ${names.slice(0, 100).join(', ')}.`;
        }
        return null;
    }

    /** The paint property that colours a layer, or null. @private */
    _queryColorKey(state) {
        const type = this.map.getLayer?.(state.mapLayerId)?.type;
        return ['fill', 'line', 'circle'].includes(type) ? `${type}-color` : null;
    }

    /**
     * Colour a layer's features by the values a query gave them
     * (`style_by_query`, SchmidtDSE/glen#159). The legend and the hover value
     * come from `style`, for as long as its colour is the one on the map:
     * set_style, apply_style and reset_style all end it.
     *
     * @param {string} layerId
     * @param {Object} style - from buildQueryStyle (query-style-tool.js)
     */
    applyQueryStyle(layerId, style) {
        const state = this.layers.get(layerId);
        const key = this._queryColorKey(state);
        const paint = { [key]: style.color };
        // A layer drawn as outlines has a clear fill, which would hide the colours.
        const opacity = this._effectivePaint(state)?.['fill-opacity'];
        if (key === 'fill-color' && opacity !== undefined && !(typeof opacity === 'number' && opacity >= 0.3)) paint['fill-opacity'] = 0.7;
        const errors = this._mapErrorsDuring(() => {
            for (const [prop, value] of Object.entries(paint)) this.map.setPaintProperty(state.mapLayerId, prop, value);
        });
        if (errors.length) return { success: false, layer: layerId, error: `MapLibre rejected the colors: ${errors.join('; ')}` };
        state.currentPaint = { ...this._effectivePaint(state), ...paint };
        state.queryStyle = style;
        this._refreshLegend(layerId);

        // Ids that never meet the tiles' (6001 against "06001") would leave
        // the layer grey while the call reported success.
        const loaded = this._countLoadedMatches(state, state.filter);
        const matched = this._countLoadedMatches(state,
            bothFilters(state.filter, ['match', style.input, [...style.values.keys()], true, false]));
        const missed = loaded > 0 && matched === 0;
        return {
            success: true,
            layer: layerId,
            displayName: state.displayName,
            ...(loaded ? { featuresInView: loaded, featuresInViewWithValue: matched } : {}),
            ...(missed ? {
                warning: 'No feature in view has a value. If the ids below are written differently, change the SQL to match the layer; otherwise the colored features are outside the view.',
                layerIdExamples: this._loadedValues(state, style.input[1][1]),
                queryIdExamples: [...style.values.keys()].slice(0, 5),
            } : {}),
            ...(state.visible ? {} : { note: 'The layer is hidden; show_layer shows it.' }),
        };
    }

    /** A few values of a property among a layer's loaded features. @private */
    _loadedValues(state, property) {
        const opts = state.sourceLayer ? { sourceLayer: state.sourceLayer } : {};
        return [...new Set(this.map.querySourceFeatures(state.sourceId, opts).map(f => f.properties?.[property]))].slice(0, 5);
    }

    /** The query style whose colours are on the map now, or null. @private */
    _queryStyle(state) {
        const q = state?.queryStyle;
        return q && primaryColorValue(this._effectivePaint(state)) === q.color ? q : null;
    }

    /** Set an outline layer's paint, where the layer has one. @private */
    _setOutlinePaint(state, outlinePaint) {
        if (!state.outlineLayerId || !outlinePaint) return;
        for (const [prop, value] of Object.entries(outlinePaint)) {
            try { this.map.setPaintProperty(state.outlineLayerId, prop, value); } catch (err) {
                console.warn(`[Map] Outline paint ${prop} on ${state.layerId}: ${err.message}`);
            }
        }
    }

    /**
     * Replace the filter a published style brought with the next style's.
     * The previous one goes only if it is still what the layer is filtered by,
     * so a filter the agent or the visitor set since is kept. @private
     */
    _swapStyleFilter(layerId, state, next) {
        const prev = state.styleFilter || null;
        if (JSON.stringify(prev) === JSON.stringify(next)) return;
        if (next) this.setFilter(layerId, next);
        else if (prev && JSON.stringify(state.ownFilter !== undefined ? state.ownFilter : state.filter) === JSON.stringify(prev)) this.clearFilter(layerId);
        state.styleFilter = next;
    }

    /**
     * Change the hover fields reset_tooltip returns to, and the ones on show
     * unless set_tooltip has changed them (SchmidtDSE/glen#573). @private
     */
    _swapDefaultTooltip(state, next) {
        const list = (f) => (f?.length ? [...f] : null);
        const untouched = JSON.stringify(list(state.tooltipFields)) === JSON.stringify(list(state.defaultTooltipFields));
        state.defaultTooltipFields = list(next);
        if (untouched) state.tooltipFields = list(next);
    }

    /**
     * Reset a layer's paint to defaults.
     */
    resetStyle(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };

        // Undo a published style (#440): the boot legend, outline and filter.
        if (state.bootStyle) {
            const boot = state.bootStyle;
            delete state.bootStyle;
            state.legendColour = null;
            Object.assign(state, {
                legendType: boot.legendType, legendTypeAuto: boot.legendTypeAuto,
                legendClasses: boot.legendClasses, legendRange: boot.legendRange, legendGradient: boot.legendGradient,
            });
            this._setOutlinePaint(state, state.defaultOutlinePaint);
            this._swapStyleFilter(layerId, state, boot.styleFilter);
            this._swapDefaultTooltip(state, boot.tooltipFields);
        }

        // Drop any legend a restyle promoted into existence before re-applying,
        // so reset lands back on exactly what boot rendered (#333).
        if (state.legendTypeAuto) {
            state.legendType = null;
            state.legendTypeAuto = false;
        }
        const result = this.setStyle(layerId, state.defaultPaint, { promoteLegend: false });
        state.currentPaint = null;
        this._refreshLegend(layerId);
        return result;
    }

    // ---- Query ----

    /**
     * Get summary of all layers and their current state.
     */
    flyTo({ center, zoom }) {
        const options = { center };
        if (zoom !== undefined) options.zoom = zoom;
        this.map.flyTo(options);
        return { success: true, center, zoom: zoom ?? this.map.getZoom() };
    }

    /**
     * Tilt the camera to a pitch (degrees), clamped to the map's maxPitch.
     * @param {number} pitch
     * @param {{animate?: boolean}} [opts]
     * @returns {number} the applied pitch
     */
    setPitch(pitch, { animate = true } = {}) {
        const maxPitch = (typeof this.map.getMaxPitch === 'function' ? this.map.getMaxPitch() : 75);
        const p = Math.max(0, Math.min(Number(pitch) || 0, maxPitch));
        if (animate && typeof this.map.easeTo === 'function') {
            this.map.easeTo({ pitch: p, duration: 600 });
        } else if (typeof this.map.setPitch === 'function') {
            this.map.setPitch(p);
        } else if (typeof this.map.jumpTo === 'function') {
            this.map.jumpTo({ pitch: p });
        }
        return p;
    }

    /**
     * Tilt to a 3D-friendly pitch when adding an extruded layer — but only if
     * the map is still (near) flat, so a pitch the user already dialed in is
     * left alone. Default 45°.
     */
    tiltForExtrusion(pitch = 45) {
        if (!this._isFlat()) return this.map.getPitch();
        return this.setPitch(pitch);
    }

    /** Whether the camera is (near) flat, so an extrusion should tilt it. */
    _isFlat() {
        const current = (typeof this.map.getPitch === 'function') ? this.map.getPitch() : 0;
        return current <= 1;
    }

    /** The tilt for an extruded layer, clamped to the map's maximum pitch. */
    _extrusionPitch(pitch = 45) {
        const maxPitch = (typeof this.map.getMaxPitch === 'function' ? this.map.getMaxPitch() : 75);
        return Math.min(pitch, maxPitch);
    }

    /**
     * get_map_state's answer. The plugins' sections (controls, subject,
     * tokens, charts) come before the layers: glen-harness cuts a tool result
     * at 16k characters, and a long layer list once hid every section after it
     * (SchmidtDSE/glen#695). A legend's classes are listed in full for the
     * layer asked for, or for a layer on show when the list is short.
     * @param {{ layerId?: string }} [options]
     */
    getMapState({ layerId } = {}) {
        if (layerId != null && !this.layers.has(layerId)) {
            return { success: false, error: `Unknown layer: ${layerId}. Call get_map_state without layer_id for the layer ids.` };
        }
        const out = { success: true };
        const basemap = layerId == null ? this.describeBasemap() : null;
        if (basemap) out.basemap = basemap;
        // Plugins' own state, such as the controls and charts (#426).
        for (const [name, fn] of this._stateSections || []) {
            try {
                const v = fn();
                if (v != null) out[name] = v;
            } catch (err) {
                console.error(`[Map] State section ${name} failed:`, err);
            }
        }
        // Only when there is an order to speak of (SchmidtDSE/glen#714).
        const order = layerId == null ? this.visibleTopDown(this.getLayerIds()) : [];
        if (order.length > 1) out.layer_order = order;
        const layers = {};
        for (const [id, state] of this.layers) {
            if (layerId != null && id !== layerId) continue;
            layers[id] = {
                displayName: state.displayName,
                type: state.type,
                visible: state.visible,
                hasFilter: state.filter !== null,
                filterDescription: state.filter ? this.describeFilter(state.filter) : null,
                hasDefaultFilter: state.defaultFilter !== null,
                defaultFilterDescription: state.defaultFilter ? this.describeFilter(state.defaultFilter) : null,
                // Hex layers color by a single dynamic column; expose it so the
                // agent styles against the real property, not a guess (#259).
                ...(state.valueColumn && { valueColumn: state.valueColumn }),
                // What the legend currently says. Without this the agent is
                // blind to the one part of the map it can't see, and reads a
                // "the colors are wrong" complaint as a paint bug (#334).
                legend: layerId != null ? this.describeLegend(id).legend : shortLegend(this.describeLegend(id).legend, state.visible),
                // A raster time series: the date on screen and the dates it
                // can show, so the agent can answer "which day is this" (#421).
                ...(state.framePlayer && { timeSeries: state.framePlayer.describe() }),
                // An animated trajectory layer: the date on screen, the range
                // it plays and whether it is playing.
                ...(state.animation && { animation: state.animation.describe() }),
                // Imagery from a STAC search: its date window and the scenes on show.
                ...(state.imagery && { imagery: state.imagery.describe() }),
            };
        }
        out.layers = layers;
        return out;
    }

    /**
     * Add a section to get_map_state's answer: fn() returns its value, or
     * null to leave it out. Plugins report their own state this way.
     * @param {string} name
     * @param {() => any} fn
     */
    addStateSection(name, fn) {
        (this._stateSections ||= new Map()).set(name, fn);
    }

    /**
     * Get all registered layer IDs.
     */
    getLayerIds() {
        return [...this.layers.keys()];
    }

    /**
     * Get vector layer IDs only.
     */
    getVectorLayerIds() {
        return [...this.layers.entries()]
            .filter(([, s]) => s.type === 'vector')
            .map(([id]) => id);
    }

    /**
     * Return every MapLibre layer ID belonging to this logical layer,
     * in bottom-to-top paint order. Used by sendTopVisibleLayerToBack
     * so vector fill+outline and all version sublayers move as a group.
     */
    _mapSublayersFor(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return [];
        if (state.versions && state.versions.length > 0) {
            const out = [];
            for (const v of state.versions) {
                if (v.mapLayerId) out.push(v.mapLayerId);
                if (v.outlineLayerId) out.push(v.outlineLayerId);
            }
            return out;
        }
        const out = [];
        // Time-series frames sit just below the base layer and move with it.
        if (state.frameLayers) out.push(...state.frameLayers.values());
        if (state.mapLayerId) out.push(state.mapLayerId);
        if (state.outlineLayerId) out.push(state.outlineLayerId);
        return out;
    }

    /**
     * Every MapLibre layer drawn for this logical layer, in no set order:
     * _mapSublayersFor's, and those that an imagery search or a trajectory
     * player adds and places itself.
     */
    _drawnLayersFor(layerId) {
        const state = this.layers.get(layerId);
        const own = this._mapSublayersFor(layerId);
        if (state?.imagery?.layers) own.push(...[...state.imagery.layers.values()].map(l => l.mapLayerId));
        if (state?.animation?.layerIds) own.push(...Object.values(state.animation.layerIds));
        return own;
    }

    /**
     * Send the topmost visible (non-animation) registered layer to the
     * bottom of the registered-layer stack (just above basemap). Repeated
     * calls cycle through visible layers with period N.
     *
     * Returns:
     *   { success: true, layer: <id> }   when a layer was moved
     *   { success: true, layer: null, reason: 'insufficient_visible_layers' }
     *     when 0 or 1 visible layers, or only one registered layer total
     */
    sendTopVisibleLayerToBack() {
        // Build sub-id → logical-id reverse index.
        const subToLogical = new Map();
        for (const id of this.layers.keys()) {
            for (const sub of this._mapSublayersFor(id)) {
                subToLogical.set(sub, id);
            }
        }

        // Find topmost visible non-animation layer by walking style top-down.
        const styleLayers = this.map.getStyle().layers;
        let topVisibleId = null;
        for (let i = styleLayers.length - 1; i >= 0; i--) {
            const logical = subToLogical.get(styleLayers[i].id);
            if (!logical) continue;
            const state = this.layers.get(logical);
            if (state && state.visible && state.type !== 'animation' && state.type !== 'imagery') {
                topVisibleId = logical;
                break;
            }
        }
        if (!topVisibleId) {
            return { success: true, layer: null, reason: 'insufficient_visible_layers' };
        }

        // Need at least 2 visible non-animation layers to have a cycle effect.
        if (this._cycleBtnShouldBeDisabled()) {
            return { success: true, layer: null, reason: 'insufficient_visible_layers' };
        }

        // Find floor: bottommost registered sublayer not belonging to topVisibleId.
        const ownSubs = this._mapSublayersFor(topVisibleId);
        const ownSubSet = new Set(ownSubs);
        const floorLayer = styleLayers.find(l => subToLogical.has(l.id) && !ownSubSet.has(l.id));
        if (!floorLayer) {
            return { success: true, layer: null, reason: 'insufficient_visible_layers' };
        }

        // Move all own sublayers bottom-to-top (order from _mapSublayersFor), all before floorLayer.
        for (const sub of ownSubs) {
            this.map.moveLayer(sub, floorLayer.id);
        }

        this._refreshCycleBtnState();
        return { success: true, layer: topVisibleId };
    }

    /**
     * Toggle the cycle button's disabled attribute based on whether
     * there are 2+ visible non-animation layers (the minimum needed
     * for a visible cycle effect). Called from generateMenu, the
     * checkbox change handler in generateControls, _syncRow, and
     * sendTopVisibleLayerToBack.
     */
    _refreshCycleBtnState() {
        if (typeof document === 'undefined') return;
        const btn = document.getElementById('cycle-top-layer');
        if (!btn) return;
        btn.disabled = this._cycleBtnShouldBeDisabled();
    }

    /**
     * Pure helper: returns true when fewer than 2 visible non-animation
     * layers exist (i.e. the cycle button has no useful effect).
     */
    _cycleBtnShouldBeDisabled() {
        let count = 0;
        for (const state of this.layers.values()) {
            if (state.visible && state.type !== 'animation' && state.type !== 'imagery') count++;
            if (count >= 2) return false;
        }
        return true;
    }

    /**
     * Get [{id, displayName, type}, ...] for all registered layers — used to
     * build informative layer lists in LLM tool descriptions so the agent can
     * disambiguate siblings by displayName instead of guessing by ID suffix.
     */
    getLayerSummaries() {
        return [...this.layers.entries()].map(([id, state]) => ({
            id,
            displayName: state.displayName,
            type: state.type,
        }));
    }

    /**
     * Get a layer's filterable columns.
     */
    getLayerColumns(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return null;
        return state.columns.filter(c => !['h0', 'h8', 'h9', 'h10', 'geometry'].includes(c.name));
    }

    // ---- UI Generation ----

    /**
     * Switch the active basemap by name ('natgeo' | 'satellite' | 'plain').
     * Also toggles 3D terrain on/off based on the basemap's terrain flag.
     * @param {string} name
     */
    setBasemap(name) {
        if (!this._basemaps[name]) return;
        this._currentBasemap = name;
        Object.keys(this._basemaps).forEach(key => {
            const vis = key === name ? 'visible' : 'none';
            if (this.map.getLayer(key + '-base')) {
                this.map.setLayoutProperty(key + '-base', 'visibility', vis);
            }
            // Label overlays (Esri Reference tiles) follow their base layer.
            if (this.map.getLayer(key + '-overlay')) {
                this.map.setLayoutProperty(key + '-overlay', 'visibility', vis);
            }
        });
        if (this._maptilerKey && this.map.getSource('terrain-dem')) {
            if (this._basemaps[name].terrain) {
                this.map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 });
            } else {
                this.map.setTerrain(null);
            }
        }
        document.querySelectorAll('.basemap-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.basemap === name);
            btn.setAttribute('aria-pressed', String(btn.dataset.basemap === name));
        });
    }

    /**
     * Switch between 'globe' and 'mercator' projection.
     * @param {'globe'|'mercator'} type
     */
    setProjection(type) {
        this._globeEnabled = type === 'globe';
        this.map.setProjection({ type });
        const btn = document.getElementById('globe-btn');
        if (btn) {
            btn.classList.toggle('active', this._globeEnabled);
            btn.setAttribute('aria-pressed', String(this._globeEnabled));
        }
    }

    /**
     * The basemaps the reader can choose, with what each shows and its tiles.
     * @returns {{name: string, label: string, shows: string|null, on: boolean, tiles: string, maxzoom: number}[]}
     */
    basemapChoices() {
        return Object.entries(this._basemaps || {}).map(([name, b]) => ({
            name,
            label: this._basemapLabel(name),
            shows: this._basemapShows?.[name] ?? null,
            on: name === this._currentBasemap,
            tiles: b.source.tiles[0],
            maxzoom: b.source.maxzoom,
        }));
    }

    /** The basemap on show, for the agent (SchmidtDSE/glen#579). */
    describeBasemap() {
        const b = this.basemapChoices().find(c => c.on);
        if (!b) return null;
        const credit = creditText(this._basemaps[b.name].source.attribution);
        return {
            name: b.name,
            label: b.label,
            ...(b.shows && { shows: b.shows }),
            ...(credit && { credit }),
            note: 'A picture with no data behind it: nothing in it can be queried.',
        };
    }

    _basemapLabel(name) {
        return (name === 'natgeo' && this._customBasemapLabel) || BASEMAP_LABELS[name] || name;
    }

    /**
     * Each basemap with its credit as plain text, for the Data page.
     * @returns {{key: string, label: string, credit: string}[]}
     */
    basemapCredits() {
        return Object.entries(this._basemaps).map(([key, b]) => ({
            key,
            label: this._basemapLabel(key),
            credit: creditText(b.source?.attribution),
        })).concat(this._hillshadeOpts ? [{ key: 'hillshade', label: 'Shading', credit: DEM_SOURCE.attribution }] : []);
    }

    /** Turn the hill shading on or off; it shows only above a raster layer on show. */
    setHillshade(on) {
        if (!this._hillshade) return;
        this._hillshade.set(on);
        const btn = document.getElementById('hillshade-btn');
        if (btn) {
            btn.classList.toggle('active', !!on);
            btn.setAttribute('aria-pressed', String(!!on));
        }
    }

    /**
     * Generate the panel's Map and Layers sections: the basemap buttons, the
     * map-wide toggles and actions, and #layer-controls-container. Call once
     * after map is ready.
     * @param {HTMLElement|string} container - the layer panel, or its element ID
     */
    generateMenu(container) {
        if (typeof container === 'string') container = document.getElementById(container);
        if (!container) return;

        // ── Sections (panel-sections.js) ─────────────────────────────────
        // Map: the basemap, the map-wide toggles and the panel's actions.
        // Layers: the layer list. Settings and Charts, when an app has them,
        // go above both.
        const { body: mapBody } = panelSection(container, SECTION.MAP, { title: 'Basemap' });
        const { body: layersBody } = panelSection(container, SECTION.LAYERS, { title: 'Layers' });

        // Map-wide controls: globe projection and send-to-back. Built here
        // but mounted in the panel actions row (see ensurePanelActions at
        // the end of this method), under the basemap row in the Basemap section.
        const globeBtn = document.createElement('button');
        globeBtn.id = 'globe-btn';
        globeBtn.className = 'panel-btn globe-btn' + (this._globeEnabled ? ' active' : '');
        globeBtn.title = 'Toggle globe view';
        globeBtn.setAttribute('aria-pressed', String(this._globeEnabled));
        globeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
        globeBtn.append(' Globe');
        globeBtn.addEventListener('click', () => this.setProjection(this._globeEnabled ? 'mercator' : 'globe'));

        const cycleBtn = document.createElement('button');
        cycleBtn.id = 'cycle-top-layer';
        cycleBtn.className = 'panel-btn';
        cycleBtn.title = 'Send the topmost visible layer to the back';
        cycleBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/></svg>';
        cycleBtn.append(' Layer to back');
        cycleBtn.addEventListener('click', () => this.sendTopVisibleLayerToBack());

        const btnGroup = document.createElement('div');
        btnGroup.className = 'basemap-toggle-group';
        const basemapDefs = [
            { key: 'natgeo',    label: this._customBasemapLabel || 'NatGeo' },
            { key: 'satellite', label: 'Satellite' },
            { key: 'plain',     label: 'Plain' },
        ];
        for (const { key, label } of basemapDefs) {
            const btn = document.createElement('button');
            btn.className = 'basemap-btn' + (key === this._currentBasemap ? ' active' : '');
            btn.dataset.basemap = key;
            btn.setAttribute('aria-pressed', String(key === this._currentBasemap));
            btn.textContent = label;
            btn.addEventListener('click', () => this.setBasemap(key));
            btnGroup.appendChild(btn);
        }
        mapBody.appendChild(btnGroup);

        if (this._layersNote) {
            const note = document.createElement('p');
            note.className = 'layers-note';
            note.textContent = this._layersNote;
            layersBody.appendChild(note);
        }
        const layerControls = document.createElement('div');
        layerControls.id = 'layer-controls-container';
        layerControls.className = 'checkbox-group';
        layersBody.appendChild(layerControls);

        // The actions row is in the Basemap section, above the layer list. Globe
        // and send-back go in first so they precede the data actions
        // (upload, export) that mount into the same row later.
        const actions = ensurePanelActions(layerControls);
        actions.append(globeBtn);
        if (this._hillshadeOpts) {
            const on = this._hillshade ? this._hillshade.on() : this._hillshadeOpts.visible;
            const shadeBtn = document.createElement('button');
            shadeBtn.id = 'hillshade-btn';
            shadeBtn.className = 'panel-btn' + (on ? ' active' : '');
            shadeBtn.title = 'Shade the terrain\'s relief over raster layers';
            shadeBtn.setAttribute('aria-pressed', String(on));
            shadeBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 3 4 8 5-5 5 15H2L8 3z"/></svg>';
            shadeBtn.append(' Shading');
            shadeBtn.addEventListener('click', () => this.setHillshade(!this._hillshade?.on()));
            actions.append(shadeBtn);
        }
        actions.append(cycleBtn, resetButton());

        // The Layers and Report views, which the sidebar's tabs show (#572)
        panelViews(container);

        this._refreshCycleBtnState();
    }

    /**
     * Generate checkbox controls in a container element.
     * @param {HTMLElement|string} container - DOM element or element ID
     */
    generateControls(container) {
        if (typeof container === 'string') {
            container = document.getElementById(container);
        }
        if (!container) return;
        // Remember the resolved element so runtime-added layers (hex tiles)
        // can append their own control without a full re-render.
        this._controlsContainerEl = container;
        // Layers' own controls live under the rows about to be rebuilt; put
        // them back in Settings first, and move them under the new rows below
        const list = settingsList(document);
        if (list) for (const el of container.querySelectorAll('.layer-controls > .setting')) list.appendChild(el);
        container.innerHTML = '';
        setLayerSlotResolver(id => this._rowSlot(id, 'layer-controls'));

        // Group layers by their group name (null → ungrouped).
        // `sidebar: false` layers are skipped here and nowhere else (#352):
        // they stay in this.layers, so the agent can still show, style and
        // filter them — they just get no panel row. Filtering before the
        // grouping means a group whose members are all panel-hidden never
        // gets a key, so no empty <details> heading is rendered, and
        // `entries[0]` below is always a surviving entry.
        //
        // Toggle groups (#349): panel members sharing a `toggleGroup` collapse
        // into one row, placed where the first member's row would have been.
        // Later members get no entry of their own. A group left with a single
        // panel member is dropped and that member renders as a normal row.
        const groups = new Map();
        this._toggleGroups = new Map();
        for (const [layerId, state] of this.layers) {
            if (state.sidebar === false) continue;
            const tgName = state.toggleGroup;
            if (tgName) {
                const tg = this._toggleGroups.get(tgName);
                if (tg) { tg.members.push(layerId); continue; }
                this._toggleGroups.set(tgName, { name: tgName, members: [layerId] });
            }
            const key = state.group || '';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push([layerId, state]);
        }
        for (const [name, tg] of this._toggleGroups) {
            if (tg.members.length < 2) this._toggleGroups.delete(name);
        }

        // The app's `groups` orders the headings; rows keep config order
        // within a group, and the map keeps config order for drawing (#606)
        for (const [groupName, entries] of orderGroups([...groups], this._groupOrder)) {
            let itemContainer;

            if (groupName) {
                const details = document.createElement('details');
                details.open = !entries[0][1].groupCollapsed;
                details.className = 'layer-group';

                const summary = document.createElement('summary');
                summary.className = 'layer-group-title';
                summary.textContent = groupName;
                details.appendChild(summary);

                container.appendChild(details);
                itemContainer = details;
            } else {
                itemContainer = container;
            }

            for (const [layerId, state] of entries) {
                const tg = state.toggleGroup && this._toggleGroups.get(state.toggleGroup);
                itemContainer.appendChild(tg
                    ? this._createToggleGroupItem(tg)
                    : this._createLayerItem(layerId, state));
            }
        }

        // Bring versioned members onto the row's starting label, so a member
        // configured with a different default_version can't leave the row
        // showing two years at once.
        for (const tg of this._toggleGroups.values()) {
            if (tg.label != null) this.switchToggleGroupVersion(tg.name, tg.label);
        }

        // The rows were rebuilt: the layers' controls move under them, and
        // legends that sat under them go back in
        this._rehomeLayerControls();
        if (this._legendInline) this._rehomeLegends();
    }

    /**
     * Build the single panel row for a toggle group (#349): one checkbox that
     * shows/hides every member, plus — when members are versioned — one
     * dropdown that keeps their versions in step. Members remain independent
     * layers with their own sources, stretches and legend entries; only the
     * panel row is shared.
     *
     * The checkbox is tri-state: checked when every member that has the
     * selected version is on, unchecked when none is, and indeterminate when
     * the agent has turned on only some of them (e.g. "show only Alaska").
     * @param {Object} tg - entry from this._toggleGroups
     * @returns {HTMLElement} the `.layer-item` wrapper
     */
    _createToggleGroupItem(tg) {
        const safeId = `tg-${tg.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        const wrapper = document.createElement('div');
        wrapper.className = 'layer-item layer-toggle-group';
        wrapper.id = `layer-item-${safeId}`;
        wrapper.dataset.toggleGroup = tg.name;

        const label = document.createElement('label');
        label.className = 'layer-toggle';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `toggle-${safeId}`;
        checkbox.addEventListener('change', () => {
            this._setToggleGroupVisible(tg, checkbox.checked);
            this._refreshCycleBtnState();
        });

        const span = document.createElement('span');
        span.textContent = tg.name;

        label.appendChild(checkbox);
        label.appendChild(span);
        wrapper.appendChild(label);
        this._addInfoButton(wrapper, tg.members[0], tg.name);
        tg.checkbox = checkbox;

        // One dropdown over the union of the members' version labels.
        const labels = this._toggleGroupLabels(tg);
        const firstVersioned = tg.members
            .map(id => this.layers.get(id))
            .find(st => st?.versions?.length > 1);
        // With no member of several versions, each member is one option
        // (one collection per scenario or year, SchmidtDSE/glen#643): the row
        // starts on the dropdown's first, so it draws one member, not all.
        tg.label = firstVersioned
            ? firstVersioned.versions[firstVersioned.activeVersionIndex].label
            : (labels.length > 1 ? labels[0] : null);
        tg.oneMemberPerLabel = labels.length > 1 && labels.every(l => tg.members
            .filter(id => this.layers.get(id)?.versions?.some(v => v.label === l)).length === 1);
        if (labels.length > 1) {
            const select = document.createElement('select');
            select.className = 'version-select';
            select.id = `version-${safeId}`;
            select.setAttribute('aria-label', `${tg.name}: version`);
            for (const l of labels) {
                const opt = document.createElement('option');
                opt.value = l;
                opt.textContent = l;
                if (l === tg.label) opt.selected = true;
                select.appendChild(opt);
            }
            select.addEventListener('change', () => {
                this.switchToggleGroupVersion(tg.name, select.value);
                this._refreshCycleBtnState();
            });
            wrapper.appendChild(select);
            tg.select = select;
        }

        // Says which members have no data for the selected version, so a
        // half-drawn map isn't mistaken for the whole one.
        const note = document.createElement('div');
        note.className = 'toggle-group-note';
        note.hidden = true;
        wrapper.appendChild(note);
        tg.note = note;

        this._syncToggleGroupRow(tg);
        return wrapper;
    }

    /**
     * Union of a toggle group's version labels, in member order: each label a
     * later member adds is placed right after its predecessor in that member's
     * own list, so a member with a year the first one lacks slots in where it
     * belongs rather than at the end. Labels before a member's first known one
     * go just before it; a member with no known label adds its labels at the
     * end, so members of one version each keep config order (SchmidtDSE/glen#643).
     */
    _toggleGroupLabels(tg) {
        const merged = [];
        for (const id of tg.members) {
            const versions = this.layers.get(id)?.versions;
            if (!versions) continue;
            let insertAt = null;
            const leading = [];
            for (const v of versions) {
                if (merged.includes(v.label)) {
                    if (insertAt === null && leading.length) merged.splice(merged.indexOf(v.label), 0, ...leading);
                    insertAt = merged.indexOf(v.label) + 1;
                    continue;
                }
                if (insertAt === null) { leading.push(v.label); continue; }
                merged.splice(insertAt, 0, v.label);
                insertAt++;
            }
            if (insertAt === null) merged.push(...leading);
        }
        return merged;
    }

    /** Whether a toggle-group member has data for the row's selected version. */
    _toggleGroupMemberHasLabel(state, label) {
        if (label == null || !state.versions?.length) return true;
        return state.versions.some(v => v.label === label);
    }

    /** Show or hide every member of a toggle group from its shared checkbox. */
    _setToggleGroupVisible(tg, visible) {
        for (const id of tg.members) {
            const state = this.layers.get(id);
            if (!state) continue;
            if (visible && this._toggleGroupMemberHasLabel(state, tg.label)) {
                state.toggleGroupHiddenForVersion = false;
                this.showLayer(id);
            } else {
                // A member lacking the selected version stays off, but is
                // remembered so picking a version it has brings it back.
                this.hideLayer(id);
                state.toggleGroupHiddenForVersion = visible;
            }
        }
        this._syncToggleGroupRow(tg);
    }

    /**
     * Move every versioned member of a toggle group to the version `label`.
     * A member without that version is hidden, and the row's note says so —
     * the alternative, keeping its nearest version, would draw a map whose
     * halves are from different years under one label.
     * @param {string} name - toggle group name
     * @param {string} label - version label
     * @returns {Object} Result
     */
    switchToggleGroupVersion(name, label) {
        const tg = this._toggleGroups?.get(name);
        if (!tg) return { success: false, error: `Unknown toggle group: ${name}` };
        tg.label = label;
        if (tg.select) tg.select.value = label;

        const unavailable = [];
        for (const id of tg.members) {
            const state = this.layers.get(id);
            if (!state?.versions?.length) continue;
            const idx = state.versions.findIndex(v => v.label === label);
            if (idx < 0) {
                unavailable.push(id);
                if (state.visible) {
                    this.hideLayer(id);
                    state.toggleGroupHiddenForVersion = true;
                }
                continue;
            }
            this.switchVersion(id, idx);
            if (state.toggleGroupHiddenForVersion && !state.visible) {
                this.showLayer(id, { raise: false });
            }
        }
        this._syncToggleGroupRow(tg);
        return { success: true, toggle_group: name, version: label, unavailable: tg.oneMemberPerLabel ? [] : unavailable };
    }

    /** Refresh a toggle-group row's checkbox and note from member state. */
    _syncToggleGroupRow(tg) {
        const states = tg.members.map(id => this.layers.get(id)).filter(Boolean);
        const available = states.filter(st => this._toggleGroupMemberHasLabel(st, tg.label));
        const missing = states.filter(st => !this._toggleGroupMemberHasLabel(st, tg.label));

        const anyOn = states.some(st => st.visible);
        const allOn = available.length > 0
            && available.every(st => st.visible)
            && !missing.some(st => st.visible);
        if (tg.checkbox) {
            tg.checkbox.checked = allOn;
            tg.checkbox.indeterminate = anyOn && !allOn;
        }
        if (tg.note) {
            // Where each member is one option, the others are the other
            // options, not gaps in the map (SchmidtDSE/glen#643)
            const gaps = tg.oneMemberPerLabel ? [] : missing;
            tg.note.textContent = gaps.length
                ? `${tg.label} not available for: ${gaps.map(st => st.displayName).join(', ')}`
                : '';
            tg.note.hidden = gaps.length === 0;
        }
    }

    /**
     * A layer's row in the layer panel, found by its exact id. Rows' DOM ids
     * flatten "/" and so are not unique (SchmidtDSE/glen#492).
     */
    _layerRow(layerId) {
        const root = this._controlsContainerEl || (typeof document !== 'undefined' ? document : null);
        if (!root) return null;
        return [...root.querySelectorAll('.layer-item, [id^="layer-item-"]')].find(el => el.dataset.layerId === layerId) || null;
    }

    /**
     * Build one layer-panel row (checkbox + optional version dropdown +
     * optional remove button). Shared by generateControls (boot) and
     * _addLayerControl (runtime hex layers).
     * @param {string} layerId
     * @param {Object} state - entry from this.layers
     * @returns {HTMLElement} the `.layer-item` wrapper
     */
    _createLayerItem(layerId, state) {
        const safeId = layerId.replace(/\//g, '-');
        const wrapper = document.createElement('div');
        wrapper.className = 'layer-item';
        wrapper.id = `layer-item-${safeId}`;
        wrapper.dataset.layerId = layerId;

        const label = document.createElement('label');
        label.className = 'layer-toggle';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `toggle-${safeId}`;
        checkbox.checked = state.visible;
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) this.showLayer(layerId);
            else this.hideLayer(layerId);
            this._refreshCycleBtnState();
        });

        const span = document.createElement('span');
        span.textContent = state.displayName;

        label.appendChild(checkbox);
        label.appendChild(span);
        wrapper.appendChild(label);
        this._addInfoButton(wrapper, layerId, state.displayName);

        // Version selector dropdown for versioned layers
        if (state.versions && state.versions.length > 1) {
            const select = document.createElement('select');
            select.className = 'version-select';
            select.id = `version-${safeId}`;
            select.setAttribute('aria-label', `${state.displayName}: version`);
            for (let i = 0; i < state.versions.length; i++) {
                const opt = document.createElement('option');
                opt.value = i;
                opt.textContent = state.versions[i].label;
                if (i === state.activeVersionIndex) opt.selected = true;
                select.appendChild(opt);
            }
            select.addEventListener('change', () => {
                this.switchVersion(layerId, parseInt(select.value, 10));
            });
            wrapper.appendChild(select);
        }

        // Remove button — only for dynamically-added layers that have a backing
        // remove method: hex layers (removeHexTileLayer) and uploaded layers
        // (removeUploadedLayer). Curated layers can't be removed (only hidden),
        // so they get no button.
        const isHex = layerId.startsWith('hex-');
        const isUpload = layerId.startsWith('upload-');
        if (isHex || isUpload) {
            wrapper.classList.add('has-remove');
            const removeBtn = document.createElement('button');
            removeBtn.className = 'layer-remove-btn';
            removeBtn.type = 'button';
            removeBtn.title = 'Remove this layer';
            removeBtn.setAttribute('aria-label', `Remove ${state.displayName}`);
            removeBtn.textContent = '×';
            removeBtn.addEventListener('click', (e) => {
                e.preventDefault();
                if (isHex) this.removeHexTileLayer(layerId);
                else this.removeUploadedLayer(layerId);
            });
            wrapper.appendChild(removeBtn);
        }

        if (state.tileError) {
            const note = document.createElement('div');
            note.className = 'layer-status layer-status--error';
            note.setAttribute('role', 'status');
            note.textContent = state.tileError;
            wrapper.appendChild(note);
        }

        return wrapper;
    }

    /**
     * Append a control row for a single runtime-added layer to the panel,
     * without rebuilding the whole panel (which would reset user-toggled
     * group collapse state). No-op if the panel hasn't been built yet, the
     * row already exists, or the layer is configured `sidebar: false`.
     * @param {string} layerId
     */
    _addLayerControl(layerId) {
        const container = this._controlsContainerEl;
        if (!container) return;
        if (this._layerRow(layerId)) return;
        const state = this.layers.get(layerId);
        if (!state) return;
        if (state.sidebar === false) return;   // configured out of the panel (#352)
        container.appendChild(this._createLayerItem(layerId, state));
        this._rehomeLayerControls();
        if (this._legendInline && this._legendItems.has(layerId)) this._rehomeLegends();
        this._refreshCycleBtnState();
    }

    /** A layer's checkbox (or its toggle group's) and the cycle button, after its visibility changed. */
    _syncRow(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return;
        const tg = state.toggleGroup && this._toggleGroups?.get(state.toggleGroup);
        if (tg) {
            this._syncToggleGroupRow(tg);
            this._refreshCycleBtnState();
            return;
        }
        const checkbox = this._layerRow(layerId)?.querySelector('input[type=checkbox]');
        if (checkbox) checkbox.checked = state.visible;
        this._refreshCycleBtnState();
    }

    /**
     * Switch the active version of a versioned layer.
     * Hides the old version, shows the new one (if the layer is visible),
     * and carries over the current filter to the new version.
     *
     * @param {string} layerId - Logical layer ID
     * @param {number} newIndex - Version index to activate
     * @returns {Object} Result
     */
    switchVersion(layerId, newIndex) {
        const state = this.layers.get(layerId);
        if (!state) return { success: false, error: `Unknown layer: ${layerId}` };
        if (!state.versions) return { success: false, error: `Layer '${layerId}' is not versioned` };
        if (newIndex < 0 || newIndex >= state.versions.length) {
            return { success: false, error: `Version index ${newIndex} out of range (0–${state.versions.length - 1})` };
        }
        if (newIndex === state.activeVersionIndex) return { success: true, layer: layerId, version: state.versions[newIndex].label, noChange: true };

        const oldV = state.versions[state.activeVersionIndex];
        const newV = state.versions[newIndex];

        // Hide old version's MapLibre layers
        this.map.setLayoutProperty(oldV.mapLayerId, 'visibility', 'none');
        if (oldV.outlineLayerId) this.map.setLayoutProperty(oldV.outlineLayerId, 'visibility', 'none');

        // Carry over filter to new version
        if (state.filter) {
            try {
                this.map.setFilter(newV.mapLayerId, state.filter);
                if (newV.outlineLayerId) this.map.setFilter(newV.outlineLayerId, state.filter);
            } catch (e) {
                console.warn(`[Map] Could not apply filter to new version:`, e);
            }
        }

        // Show new version if the logical layer is visible
        if (state.visible) {
            this.map.setLayoutProperty(newV.mapLayerId, 'visibility', 'visible');
            if (newV.outlineLayerId) this.map.setLayoutProperty(newV.outlineLayerId, 'visibility', 'visible');
        }

        // Update state pointers
        state.activeVersionIndex = newIndex;
        state.mapLayerId = newV.mapLayerId;
        state.outlineLayerId = newV.outlineLayerId;
        state.sourceId = newV.sourceId;
        state.sourceLayer = newV.sourceLayer;
        if (newV.colormap) state.colormap = newV.colormap;
        if (newV.rescale) state.rescale = newV.rescale;

        // The version now on screen is a separate MapLibre layer carrying the
        // registered paint, so any set_style override no longer applies (#333).
        state.currentPaint = null;
        this._promoteLegendType(state);

        // Rebuild the legend: raster colorbars are tied to the tile URL, and a
        // vector layer may have just shed a restyle-derived colorbar. Hidden
        // layers get theirs dropped too, so re-showing can't resurrect a stale
        // section built against the old version.
        this._refreshLegend(layerId);

        return { success: true, layer: layerId, version: newV.label };
    }

    // ---- Legend ----

    /**
     * The paint currently on the map for a layer: the registered `defaultPaint`
     * until a `set_style` overrides it, then the merged result. Legends read
     * this so they describe what's rendered, not what was registered (#333).
     */
    _effectivePaint(state) {
        return state.currentPaint || state.defaultPaint;
    }

    /**
     * Whether a restyle replaced the layer's primary color — the only paint
     * change a legend can be wrong about. An opacity-only `set_style` leaves the
     * color expression (and so the legend) intact, and must not be mistaken for
     * a recolor: doing so would drop hex legends on a `fill-opacity` tweak.
     */
    _colorPaintChanged(state) {
        if (!state.currentPaint) return false;
        const now = primaryColorValue(state.currentPaint);
        const before = primaryColorValue(state.defaultPaint);
        if (this._queryStyle(state)) return true;   // no need to compare up to 100,000 ids
        return JSON.stringify(now ?? null) !== JSON.stringify(before ?? null);
    }

    /**
     * Give a vector layer restyled into a choropleth a legend even when its
     * config never declared `legend_type` — the agent can build one with
     * `set_style` on any layer, and without this it renders with nothing
     * explaining it (#333). A `match` recolor yields discrete swatches, a
     * graduated ramp a colorbar (#334). Flagged `legendTypeAuto` so resetStyle
     * and switchVersion can undo it; layers whose config *does* declare a
     * legend type are left alone, as are hex layers (`legendType: 'hex'`) —
     * for those the legend still follows the paint, via `_categoricalLegend`
     * and `_hexLegend`, without the declared type being rewritten.
     */
    _promoteLegendType(state) {
        if (state.type !== 'vector') return;
        if (state.legendType && !state.legendTypeAuto) return;

        let promoted = null;
        if (this._colorPaintChanged(state)) {
            const paint = this._effectivePaint(state);
            // Mutually exclusive by operator; categorical first as the narrower match.
            if (deriveCategoricalLegend(paint)) promoted = 'categorical';
            else if (deriveContinuousLegend(paint)) promoted = 'continuous';
        }

        if (promoted) {
            state.legendType = promoted;
            state.legendTypeAuto = true;
        } else if (state.legendTypeAuto) {
            state.legendType = null;
            state.legendTypeAuto = false;
        }
    }

    /**
     * Tear down a layer's legend section so the next `_showLegend` rebuilds it
     * from current state, re-hiding the group wrapper and the panel if that
     * left nothing visible.
     */
    _dropLegendItem(layerId) {
        if (!this._legendItems) return;
        const item = this._legendItems.get(layerId);
        if (item) item.remove();
        this._legendItems.delete(layerId);
        this._hexLegendRefs?.delete(layerId);

        this._syncLegendPanel();
    }

    /**
     * Rebuild a layer's legend after something changed what it should say — a
     * restyle (#333) or a version switch. Sections are built once and cached, so
     * the stale one has to go before `_showLegend` will re-render. A layer
     * restyled past what we can describe simply loses its legend rather than
     * advertising a ramp that's no longer on the map.
     */
    _refreshLegend(layerId) {
        this._dropLegendItem(layerId);
        this._showLegendIfVisible(layerId);
        this._syncToggleGroupLegends(layerId);
    }

    /**
     * Whether a layer contributes a legend entry: continuous rasters (colorbar),
     * any layer resolving to a categorical class list (config or derived from a
     * `match` recolor, #334), and continuous vector layers (graduated
     * choropleths) whose colorbar can be sourced from config or derived from
     * their paint expression (#258).
     *
     * The categorical check runs before the type-gated ones because a `match`
     * restyle can turn *any* vector layer discrete — including one whose config
     * declared `continuous` or which is a hex layer.
     */
    _hasLegend(state) {
        return !state.legendHidden && !!this._resolvedLegendType(state);
    }

    /**
     * What a layer's legend actually renders as *now* — as opposed to
     * `state.legendType`, which is what config declared. They diverge whenever a
     * restyle has recolored the layer past its declared type (a hex layer
     * recolored with `match` resolves 'categorical'), and `get_map_state`
     * reports this one so the agent can see the legend it's being asked about
     * (#334).
     *
     * @returns {'raster'|'categorical'|'continuous'|'hex'|null} null when the
     *   layer contributes no legend.
     */
    _resolvedLegendType(state) {
        if (state.type === 'raster') return state.rgb || state.tileError ? null : 'raster';
        const query = this._queryStyle(state);
        if (query) return query.kind;
        if (this._categoricalLegend(state)) return 'categorical';
        if (state.legendType === 'continuous' && this._continuousVectorLegend(state)) return 'continuous';
        if (state.legendType === 'hex' && this._hexLegend(state)) return 'hex';
        return null;
    }

    /**
     * Resolve a layer's discrete swatch rows, or null when it isn't a
     * categorical legend.
     *
     * Once a restyle has replaced the color expression, a `match` in the new
     * paint is the only truthful source: config `legend_classes` described the
     * colors the layer shipped with, and a restyle that recolors past them
     * leaves them describing nothing on screen (#334). So a changed paint means
     * derived-or-nothing — config classes are never shown over a recolor. A
     * published style's own class names are the exception, while its colours
     * are the ones on the map.
     *
     * @returns {{ classes: Array<Object>, derived: boolean } | null} `classes`
     *   are in the shape `_showLegend` renders (`name` + `color-hint`).
     */
    _categoricalLegend(state) {
        const query = this._queryStyle(state);
        if (query) {
            return query.kind !== 'categorical' ? null : {
                classes: query.classes.map(c => ({ value: c.value, name: this._legendClassLabel(state, c.value) ?? c.value, 'color-hint': c.color })),
                derived: true,
            };
        }
        // Derivation is vector-only — a raster's colors come from its TiTiler
        // colormap, never a paint expression — so a categorical raster always
        // takes the config path below (STAC `classification:classes`).
        const named = state.legendColour && state.legendColour === JSON.stringify(primaryColorValue(this._effectivePaint(state)));
        if (state.type === 'vector' && this._colorPaintChanged(state) && !named) {
            const derived = deriveCategoricalLegend(this._effectivePaint(state));
            if (!derived) return null;
            const classes = derived.classes.map(c => ({
                value: c.value,
                // Nothing on the client knows what the code means — the tiles
                // carry the code, and its meaning lives in the SQL that produced
                // it. Fall back to the value itself, which `set_legend` labels.
                name: this._legendClassLabel(state, c.value)
                    ?? (Array.isArray(c.value)
                        ? c.value.map(v => this._fmtLegendValue(v)).join(', ')
                        : this._fmtLegendValue(c.value)),
                'color-hint': c.color,
            }));
            return { classes, derived: true };
        }

        if (!(state.legendType === 'categorical' && state.legendClasses?.length > 0)) return null;
        // Author-declared classes, with any agent-supplied label taking priority
        // (the agent is renaming what the user is looking at right now).
        const classes = state.legendClasses.map(cls => {
            const label = this._legendClassLabel(state, cls.value);
            return label == null ? cls : { ...cls, name: label };
        });
        return { classes, derived: false };
    }

    /**
     * A raster's classes as one stepped colour bar, or null for rows
     * (SchmidtDSE/glen#602). Only a raster's own classes: a recoloured vector's
     * classes come from its paint, in no order.
     */
    _steppedLegend(state, categorical) {
        if (state.type !== 'raster' || categorical.derived) return null;
        return steppedLegend(categorical.classes, state.legendStepped ?? null);
    }

    /**
     * An agent-supplied label for one legend class, or null. Values arrive from
     * the model as strings even when the paint matches numbers, so compare
     * stringified (and join array-valued match arms the way they render).
     */
    _legendClassLabel(state, value) {
        if (!state.legendLabels) return null;
        const key = Array.isArray(value) ? value.join(',') : String(value);
        return state.legendLabels[key] ?? null;
    }

    /**
     * Determine which H3 resolution a hex layer is currently rendering, so its
     * legend can show the matching value domain. The server pyramid serves one
     * resolution per tile keyed off zoom, so we sample the rendered features'
     * `res` property rather than trying to reproduce the server's zoom→res
     * formula client-side. Falls back to the cached value, then the finest
     * resolution, when nothing is rendered yet (e.g. right after add, or for
     * GeoJSON layers whose features carry no `res`).
     *
     * @returns {number|null}
     */
    _currentHexRes(state) {
        const byRes = state.hexValueStats?.by_res || {};
        const available = Object.keys(byRes).map(Number).sort((a, b) => a - b);
        if (available.length === 0) return null;
        if (available.length === 1) return available[0];

        let res = null;
        try {
            const feats = this.map.queryRenderedFeatures({ layers: [state.mapLayerId] });
            const counts = new Map();
            for (const f of feats) {
                const r = f?.properties?.res;
                if (r == null) continue;
                counts.set(Number(r), (counts.get(Number(r)) || 0) + 1);
            }
            let best = -Infinity;
            for (const [r, c] of counts) {
                if (c > best) { best = c; res = r; }
            }
        } catch {
            // map not ready / layer not queryable — fall through to fallback
        }

        if (res == null || byRes[res] == null) {
            res = (state.hexCurrentRes != null && byRes[state.hexCurrentRes] != null)
                ? state.hexCurrentRes
                : available[available.length - 1];
        }
        return res;
    }

    /**
     * Resolve a hex layer's colorbar for the resolution currently on screen:
     * the layer's palette (min→max) plus that resolution's value domain
     * from `hexValueStats.by_res`. Mirrors the map's `buildFillColorExpression`
     * ramp. Returns null only when no resolution stats exist.
     *
     * @returns {{ colors: string[], range: [number, number], res: number } | null}
     */
    _hexLegend(state) {
        // A restyle replaces the per-res `case`/`match` expression this legend
        // mirrors, so neither the registered palette nor the per-res domain
        // describes the map any more (#333). Mirror the new expression when it's
        // a parseable ramp — its stops are now the whole value axis, at every
        // zoom — and contribute nothing when it isn't (flat color, `match`, …),
        // rather than showing the palette the layer was added with.
        if (this._colorPaintChanged(state)) {
            const derived = deriveContinuousLegend(this._effectivePaint(state));
            if (!derived) return null;
            return { colors: derived.gradient, range: derived.range, res: this._currentHexRes(state) };
        }

        const byRes = state.hexValueStats?.by_res || {};
        const res = this._currentHexRes(state);
        if (res == null) return null;
        const stats = byRes[res];
        if (!stats || typeof stats.min !== 'number' || typeof stats.max !== 'number') return null;
        const colors = PALETTES[state.hexPalette] || PALETTES.viridis;
        return { colors, range: [stats.min, stats.max], res };
    }

    /**
     * The fill colour of a hex layer whose value domain is a single number
     * (min === max), or null — the colour the fill builders paint it: the
     * top stop for a flat GeoJSON layer, the midpoint for one pyramid
     * resolution. Only for the
     * layer's own ramp: a restyled layer's legend mirrors its new expression.
     */
    _singleValueHexColor(state) {
        if (state.legendType !== 'hex' || this._colorPaintChanged(state)) return null;
        const hex = this._hexLegend(state);
        if (!hex || hex.range[0] !== hex.range[1]) return null;
        return (state.hexFlat ? hex.colors.at(-1) : middleColor(hex.colors)) ?? null;
    }

    /**
     * The note under a hex colorbar: the resolution on screen, and "log scale"
     * when the layer's own ramp is logarithmic (#481). The end labels stay the
     * real min and max either way. A restyled layer's ramp is no longer the
     * one it was added with, so it gets no scale note.
     */
    _hexLegendNote(state, hex) {
        const parts = [];
        if (hex?.res != null) parts.push(`H3 resolution ${hex.res}`);
        if (state.hexScale === 'log' && !this._colorPaintChanged(state)) parts.push('log scale');
        return parts.join(' · ');
    }

    /** Format a legend value: grouped integers, floats to 3 significant digits. */
    _fmtLegendValue(v) {
        if (typeof v !== 'number' || !isFinite(v)) return String(v);
        // far from 1, plain digits run across the legend: 3.34e-23, 1.5e12 (SchmidtDSE/glen#631)
        const a = Math.abs(v);
        if (a !== 0 && (a < 1e-3 || a >= 1e9)) {
            const [m, e] = v.toExponential(2).split('e');
            return `${m.replace(/\.?0+$/, '')}e${Number(e)}`;
        }
        if (Number.isInteger(v)) return v.toLocaleString('en-US');
        return v.toLocaleString('en-US', { maximumSignificantDigits: 3 });
    }

    /**
     * Resolve a continuous vector layer's colorbar — explicit `legendGradient` /
     * `legendRange` config wins, otherwise derive both from the layer's paint
     * `interpolate`/`step` color expression. Returns null when neither is
     * available (so the layer simply contributes no legend).
     *
     * Once a restyle has replaced the color expression, the derived values win
     * instead: the config gradient/range described the paint the layer shipped
     * with, and keeping it would caption the new ramp with the old numbers (#333).
     *
     * @returns {{ colors: string[], range: [number, number] } | null}
     */
    _continuousVectorLegend(state) {
        if (state.type !== 'vector') return null;
        const query = this._queryStyle(state);
        if (query) return query.kind === 'continuous' ? { colors: query.colors, range: query.range } : null;
        const derived = deriveContinuousLegend(this._effectivePaint(state));
        const configWins = !this._colorPaintChanged(state);
        const colors = (configWins && Array.isArray(state.legendGradient) && state.legendGradient.length >= 2)
            ? state.legendGradient
            : derived?.gradient;
        const range = (configWins && Array.isArray(state.legendRange) && state.legendRange.length === 2)
            ? state.legendRange
            : derived?.range;
        if (!colors || colors.length < 2 || !range) return null;
        return { colors, range };
    }

    /**
     * Render the legend for a layer that loads visible, so default-on layers
     * show their legend at boot (registerLayer sets visibility directly and
     * never routes through showLayer).
     */
    _showLegendIfVisible(layerId) {
        const state = this.layers.get(layerId);
        if (state?.visible && this._hasLegend(state)) this._showLegend(layerId);
    }

    _ensureLegend() {
        if (this._legendEl) return;

        const legend = document.createElement('div');
        legend.id = 'legend';
        legend.innerHTML = `
            <div id="legend-header">
                <h3>Legend</h3>
                <button id="legend-toggle" title="Toggle legend" aria-label="Show legend" aria-expanded="true" aria-controls="legend-content">−</button>
            </div>
            <div id="legend-content"></div>
        `;
        mountOverlay(legend, SLOT.LEGEND);
        this._legendEl = legend;
        this._legendContent = legend.querySelector('#legend-content');

        legend.querySelector('#legend-toggle').addEventListener('click', () => {
            const collapsed = this._legendContent.classList.toggle('collapsed');
            const toggle = legend.querySelector('#legend-toggle');
            toggle.textContent = collapsed ? '+' : '−';
            toggle.setAttribute('aria-expanded', String(!collapsed));
        });
    }

    /**
     * The colour ramp a raster is drawn with, for a hex layer that should
     * match it (SchmidtDSE/glen#540). Its colormap becomes one of the hex
     * PALETTES.
     * @param {string} layerId
     * @returns {Promise<{palette?: string, range?: number[], error?: string}>}
     */
    async rasterRamp(layerId) {
        const state = this.layers.get(layerId);
        if (!state) return { error: `there is no layer '${layerId}'; get_map_state lists the layer ids` };
        if (state.type !== 'raster') return { error: `'${layerId}' is not a raster layer` };
        if (state.legendType === 'categorical') return { error: `'${layerId}' is coloured by class, so it has no range to match` };
        const range = String(state.rescale || '').split(',').map(Number);
        if (state.rgb || !state.colormap || range.length !== 2 || !range.every(Number.isFinite) || !(range[0] < range[1])) {
            return { error: `'${layerId}' has no colour map and range to match` };
        }
        const palette = state.colormap;
        if (!Object.hasOwn(PALETTES, palette)) {
            let table;
            try {
                const resp = await this.tileServers.fetch(`/colorMaps/${palette}`);
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                table = await resp.json();
            } catch (err) {
                return { error: `the colour map '${palette}' of '${layerId}' could not be read (${err.message})` };
            }
            if (!addPalette(palette, table)) return { error: `the colour map '${palette}' of '${layerId}' jumps between colours, so a hex layer cannot draw it` };
        }
        return { palette, range };
    }

    async _getColormapGradient(colormap) {
        if (this._colormapCache.has(colormap)) return this._colormapCache.get(colormap);
        try {
            const resp = await this.tileServers.fetch(`/colorMaps/${colormap}`);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            const stops = [0, 28, 57, 85, 113, 141, 170, 198, 226, 255].map(i => {
                const [r, g, b, a] = data[String(i)] || [128, 128, 128, 255];
                return `rgba(${r},${g},${b},${(a / 255).toFixed(2)})`;
            });
            const gradient = `linear-gradient(to right, ${stops.join(', ')})`;
            this._colormapCache.set(colormap, gradient);
            return gradient;
        } catch {
            return 'linear-gradient(to right, #eee, #333)';
        }
    }

    /**
     * Resolve the element a layer's legend section should append into, mirroring
     * the layer panel's grouping (`generateControls`). Layers with a `group` are
     * clustered under one lazily-created `.legend-group` wrapper (heading = group
     * name); ungrouped layers append straight into `#legend-content` (flat,
     * backward compatible). Also un-hides the wrapper so a re-shown member brings
     * its group heading back.
     * @param {Object} state - entry from this.layers
     * @param {string} layerId
     * @returns {HTMLElement}
     */
    _legendParentFor(state, layerId) {
        if (this._legendInline) {
            const slot = this._legendRowSlot(state, layerId);
            if (slot) return slot;
        }
        if (!state.group) return this._legendContent;
        let wrapper = this._legendGroups.get(state.group);
        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.className = 'legend-group';
            // Group name comes from config (untrusted) — textContent, never HTML.
            const title = document.createElement('h4');
            title.className = 'legend-group-title';
            title.textContent = state.group;
            wrapper.appendChild(title);
            this._legendGroups.set(state.group, wrapper);
            this._legendContent.appendChild(wrapper);
        }
        wrapper.style.display = '';
        return wrapper;
    }

    /**
     * Under the phone sheet a layer's legend sits under its row in the layer
     * panel, as in a GIS table of contents, and the map keeps the legends of
     * layers with no row (SchmidtDSE/glen#562). Moves every section there, or
     * back to the map's legend panel.
     * @param {boolean} on
     */
    setLegendInline(on) {
        this._legendInline = Boolean(on);
        this._rehomeLegends();
        this._syncLegendPanel();
    }

    /** Put every legend section where it now belongs. */
    _rehomeLegends() {
        if (!this._legendItems?.size) return;
        for (const [layerId, item] of this._legendItems) {
            const state = this.layers.get(layerId);
            if (!state) continue;
            const parent = this._legendParentFor(state, layerId);
            if (item.parentElement !== parent) parent.appendChild(item);
        }
        this._syncLegendPanel();
    }

    /**
     * The slot under a layer's row that holds its legend, made on first use,
     * or null when the layer has no row (\`sidebar: false\`). A toggle group's
     * members share the group's row.
     */
    _legendRowSlot(state, layerId) {
        return this._rowSlot(layerId, 'layer-legend');
    }

    /**
     * The row a layer's legend and controls go under: its own, or its toggle
     * group's. Null when it has no row.
     */
    _panelRowFor(layerId) {
        const root = this._controlsContainerEl;
        if (!root) return null;
        const state = this.layers.get(layerId);
        const tg = state?.toggleGroup && this._toggleGroups?.get(state.toggleGroup);
        return tg
            ? [...root.querySelectorAll('.layer-toggle-group')].find(el => el.dataset.toggleGroup === tg.name) || null
            : this._layerRow(layerId);
    }

    /**
     * A slot under a layer's row, made on first use. Slots keep one order
     * whichever is made first: what the layer is, its controls, its legend.
     */
    _rowSlot(layerId, className) {
        const row = this._panelRowFor(layerId);
        if (!row) return null;
        let slot = row.querySelector(`:scope > .${className}`);
        if (!slot) {
            slot = document.createElement('div');
            slot.className = className;
            const order = ['layer-info', 'layer-controls', 'layer-legend'];
            const later = order.slice(order.indexOf(className) + 1)
                .map(c => row.querySelector(`:scope > .${c}`)).find(Boolean);
            if (later) later.before(slot);
            else row.appendChild(slot);
        }
        return slot;
    }

    /**
     * Say what each layer is (SchmidtDSE/glen#563): a function from a layer
     * id to its details (`layerDetails` in layer-info.js), or null when the
     * catalog has none. Set before the rows are built; a row gets an ⓘ only
     * when its layer has details.
     * @param {((layerId: string) => object|null)|null} fn
     */
    setLayerInfo(fn) {
        this._layerInfo = fn;
    }

    /** The ⓘ after a row's name, opening what the layer is under the row. */
    _addInfoButton(wrapper, layerId, name) {
        const info = this._layerInfo?.(layerId);
        if (!info) return;
        wrapper.classList.add('has-info');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'layer-info-btn';
        btn.innerHTML = infoIcon(15);
        btn.title = `About ${name}`;
        btn.setAttribute('aria-label', `About ${name}`);
        btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const slot = this._rowSlot(layerId, 'layer-info');
            if (!slot) return;
            if (!slot.firstChild) {
                slot.id = `${wrapper.id}-info`;
                slot.hidden = true;
                slot.appendChild(buildLayerInfo(document, info));
                btn.setAttribute('aria-controls', slot.id);
            }
            slot.hidden = !slot.hidden;
            btn.setAttribute('aria-expanded', String(!slot.hidden));
        });
        wrapper.querySelector(':scope > label')?.after(btn);
    }

    /**
     * Move a layer's own controls (filter slider, time-series player,
     * trajectory playback) from Settings to under its row, where they act
     * (SchmidtDSE/glen#562). They are made with the layer, before the panel's
     * rows exist, so they start in Settings and move once the rows do. A
     * layer with no row keeps its control in Settings.
     */
    _rehomeLayerControls() {
        const list = settingsList(document);
        if (!list) return;
        let moved = false;
        for (const el of [...list.querySelectorAll(':scope > .setting[data-layer-id]')]) {
            const slot = this._rowSlot(el.dataset.layerId, 'layer-controls');
            if (!slot) continue;
            slot.appendChild(el);
            moved = true;
        }
        if (moved) refreshSettings(document);
    }

    /**
     * Show the map's legend panel, and each group heading in it, only while a
     * section inside is showing.
     */
    _syncLegendPanel() {
        if (!this._legendEl) return;
        // the phone sheet shows the key beside what it explains
        if (this._mapKeyEl) this._mapKeyEl.style.display = this._legendInline ? 'none' : '';
        const showing = el => el.style.display !== 'none';
        for (const wrapper of this._legendGroups?.values() || []) {
            const any = [...wrapper.querySelectorAll('.legend-section')].some(showing);
            wrapper.style.display = any ? '' : 'none';
        }
        const any = [...this._legendContent.querySelectorAll('.legend-section')].some(showing);
        this._legendEl.style.display = any ? '' : 'none';
    }

    /**
     * The colours of something drawn over the layers, as the report's Table
     * draws its scores (SchmidtDSE/glen#722): a titled ramp first in the
     * map's legend. A layer that fills the same features (the same tiles as
     * `over`) steps back meanwhile: no legend, and its fill transparent, so
     * the colours on the map are the ramp's and its hover still works. It
     * stays on, and null brings it back.
     * @param {{title: string, colors: string[], ends: string[], over: string}|null} key
     *   `over` is the id of the map layer the colours are drawn on
     */
    setMapKey(key) {
        this._mapKey = key || null;
        this._mapKeyEl?.remove();
        this._mapKeyEl = null;
        if (key) {
            this._ensureLegend();
            const item = document.createElement('div');
            item.className = 'legend-section';
            const heading = document.createElement('h4');
            heading.textContent = key.title;
            const bar = document.createElement('div');
            bar.className = 'legend-colorbar';
            bar.style.background = `linear-gradient(to right, ${key.colors.map(c => this._safeColorHint(c)).filter(Boolean).join(', ')})`;
            const labels = document.createElement('div');
            labels.className = 'legend-labels';
            for (const end of key.ends) {
                const span = document.createElement('span');
                span.textContent = end;
                labels.appendChild(span);
            }
            item.append(heading, bar, labels);
            this._legendContent.prepend(item);
            this._mapKeyEl = item;
        }
        this._stepBack();
        this._syncLegendPanel();
    }

    /** Whether the map key's colours are drawn on the features this layer fills. */
    _underMapKey(state) {
        const over = this._mapKey && this.map.getLayer(this._mapKey.over);
        const own = over && state?.mapLayerId && this.map.getLayer(state.mapLayerId);
        if (!own || !['fill', 'circle'].includes(own.type)) return false;
        if ((own.sourceLayer || null) !== (over.sourceLayer || null)) return false;
        if (own.source === over.source) return true;
        const url = id => this.map.getSource(id)?.url || null;
        return url(own.source) !== null && url(own.source) === url(over.source);
    }

    /** Make the layers under the map key transparent and drop their legends, and give back those no longer under it. */
    _stepBack() {
        const held = (this._heldOpacity ||= new Map());   // map layer id → [layerId, { property: value before }]
        const under = new Set();
        for (const [layerId, state] of this.layers) {
            if (!this._underMapKey(state)) continue;
            const id = state.mapLayerId;
            under.add(id);
            if (held.has(id)) continue;
            const before = {};
            for (const p of this.map.getLayer(id).type === 'circle' ? ['circle-opacity', 'circle-stroke-opacity'] : ['fill-opacity']) {
                before[p] = this.map.getPaintProperty(id, p);
                this.map.setPaintProperty(id, p, 0);
            }
            held.set(id, [layerId, before]);
            this._hideLegend(layerId);
        }
        for (const [id, [layerId, before]] of held) {
            if (under.has(id)) continue;
            held.delete(id);
            // a style set meanwhile stays
            for (const [p, v] of Object.entries(before)) if (this.map.getLayer(id) && this.map.getPaintProperty(id, p) === 0) this.map.setPaintProperty(id, p, v);
            this._showLegendIfVisible(layerId);
        }
    }

    async _showLegend(layerId) {
        const state = this.layers.get(layerId);
        if (!state || this._underMapKey(state)) return;

        this._ensureLegend();
        this._legendEl.style.display = '';

        if (this._legendItems.has(layerId)) {
            const share = this._legendShare(layerId);
            if (share.owner !== layerId) { this._hideLegend(layerId); return; }
            const cached = this._legendItems.get(layerId);
            const heading = cached.querySelector('h4');
            if (heading) heading.textContent = this._legendHeading(state, share.title);
            cached.style.display = '';
            if (state.group) this._legendParentFor(state, layerId); // re-show group wrapper
            this._syncLegendPanel();
            return;
        }

        const item = document.createElement('div');
        item.className = 'legend-section';

        const categorical = this._categoricalLegend(state);

        // A single-class categorical layer would render a redundant heading plus
        // one identically-labelled swatch row (the class label usually restates
        // the display name). Drop the per-layer heading in that case — the lone
        // swatch row (and, when grouped, the group heading) already labels it (#328).
        // Only for config classes: a derived row is labelled with a bare value,
        // which restates nothing, so its layer still needs its heading (#334).
        const singleCategorical = categorical && !categorical.derived
            && categorical.classes.length === 1;
        // Same for a hex layer whose values are all one number (glen-sdm's
        // modelled range: every cell is 1). A min→max colorbar from 1 to 1
        // says nothing; one swatch labelled with the layer name does.
        const singleHexColor = this._singleValueHexColor(state);

        // Display name, class names, and color hints come from STAC metadata
        // (untrusted) — build the legend via textContent and validate colors
        // before they reach a style attribute.
        if (!singleCategorical && !singleHexColor) {
            const heading = document.createElement('h4');
            heading.textContent = state.displayName;
            item.appendChild(heading);
        }

        const query = this._queryStyle(state);
        const continuousVector = state.legendType === 'continuous' || query
            ? this._continuousVectorLegend(state)
            : null;

        const steps = categorical && this._steppedLegend(state, categorical);

        if (steps) {
            // Ordered classes, such as loss years, as one bar of colour steps
            // labelled at its ends; each step names its class on hover (#602)
            const bar = document.createElement('div');
            bar.className = 'legend-colorbar legend-steps';
            for (const step of steps) {
                const span = document.createElement('span');
                span.style.background = this._safeColorHint(step.color);
                span.title = step.name;
                bar.appendChild(span);
            }
            const labels = document.createElement('div');
            labels.className = 'legend-labels';
            for (const step of [steps[0], steps[steps.length - 1]]) {
                const span = document.createElement('span');
                span.textContent = step.name;
                labels.appendChild(span);
            }
            item.appendChild(bar);
            item.appendChild(labels);
        } else if (categorical) {
            for (const cls of categorical.classes) {
                const row = document.createElement('div');
                row.className = 'legend-item';
                const swatch = document.createElement('span');
                swatch.style.background = this._safeColorHint(cls['color-hint'] || cls.color_hint);
                row.appendChild(swatch);
                row.appendChild(document.createTextNode(cls.name || `Class ${cls.value}`));
                item.appendChild(row);
            }
        } else if (continuousVector) {
            // Continuous vector (graduated choropleth): build the gradient from
            // the layer's own color stops — no TiTiler colormap/rescale (#258).
            const safe = continuousVector.colors.map(c => this._safeColorHint(c)).filter(Boolean);
            const gradient = safe.length >= 2
                ? `linear-gradient(to right, ${safe.join(', ')})`
                : 'linear-gradient(to right, #eee, #333)';
            const [minVal, maxVal] = query ? continuousVector.range.map(v => this._fmtLegendValue(v)) : continuousVector.range;
            const bar = document.createElement('div');
            bar.className = 'legend-colorbar';
            bar.style.background = gradient;
            const labels = document.createElement('div');
            labels.className = 'legend-labels';
            for (const v of [minVal, maxVal]) {
                const span = document.createElement('span');
                span.textContent = `${v}`;
                labels.appendChild(span);
            }
            item.appendChild(bar);
            item.appendChild(labels);
        } else if (singleHexColor) {
            const row = document.createElement('div');
            row.className = 'legend-item';
            const swatch = document.createElement('span');
            swatch.style.background = this._safeColorHint(singleHexColor);
            row.appendChild(swatch);
            row.appendChild(document.createTextNode(state.displayName));
            item.appendChild(row);
        } else if (state.legendType === 'hex') {
            // Hex choropleth (#316): fixed 3-stop palette, min→max, over the
            // value domain of the resolution currently on screen. Labels update
            // on zoom via _updateHexLegends (per-res scaling ~7×/step).
            const hex = this._hexLegend(state);
            const safe = (hex?.colors || []).map(c => this._safeColorHint(c)).filter(Boolean);
            const gradient = safe.length >= 2
                ? `linear-gradient(to right, ${safe.join(', ')})`
                : 'linear-gradient(to right, #eee, #333)';
            const bar = document.createElement('div');
            bar.className = 'legend-colorbar';
            bar.style.background = gradient;
            const labels = document.createElement('div');
            labels.className = 'legend-labels';
            const minSpan = document.createElement('span');
            const maxSpan = document.createElement('span');
            minSpan.textContent = `${this._fmtLegendValue(hex?.range[0])}`;
            maxSpan.textContent = `${this._fmtLegendValue(hex?.range[1])}`;
            labels.appendChild(minSpan);
            labels.appendChild(maxSpan);
            const resNote = document.createElement('div');
            resNote.className = 'legend-hex-res';
            // A restyled hex layer can report a legend with no resolution (its
            // ramp is now fixed rather than per-res) — leave the note blank.
            resNote.textContent = this._hexLegendNote(state, hex);
            item.appendChild(bar);
            item.appendChild(labels);
            item.appendChild(resNote);
            if (hex?.res != null) state.hexCurrentRes = hex.res;
            this._hexLegendRefs.set(layerId, { minSpan, maxSpan, resNote });
            this._ensureHexLegendReactivity();
        } else {
            const gradient = await this._getColormapGradient(state.colormap || 'reds');
            const [minVal, maxVal] = (state.rescale || '0,1').split(',');
            const bar = document.createElement('div');
            bar.className = 'legend-colorbar';
            bar.style.background = gradient;
            const labels = document.createElement('div');
            labels.className = 'legend-labels';
            for (const v of [minVal, maxVal]) {
                const span = document.createElement('span');
                span.textContent = `${v}`;
                labels.appendChild(span);
            }
            item.appendChild(bar);
            item.appendChild(labels);
        }

        if (query) {
            const note = document.createElement('div');
            note.className = 'legend-hex-res';
            note.textContent = [query.scale === 'log' && 'log scale', 'grey: no value'].filter(Boolean).join(' · ');
            item.appendChild(note);
        }

        // Decided after the await above, so a sibling shown meanwhile counts.
        const share = this._legendShare(layerId);
        const heading = item.querySelector('h4');
        if (heading) heading.textContent = this._legendHeading(state, share.title);

        this._legendParentFor(state, layerId).appendChild(item);
        this._legendItems.set(layerId, item);
        if (share.owner !== layerId || this._underMapKey(state)) this._hideLegend(layerId);
        this._syncLegendPanel();
    }

    /**
     * What a layer's legend would draw, as a comparable string, or null when
     * it can't be shared (hex legends relabel per zoom). Mirrors the branches
     * of `_showLegend`.
     */
    _legendSignature(state) {
        const query = this._queryStyle(state);
        const unit = query?.label || state.legendLabel || null;
        const categorical = this._categoricalLegend(state);
        if (categorical) {
            return JSON.stringify(['categorical', unit, categorical.classes.map(c =>
                [c.name || `Class ${c.value}`, c['color-hint'] || c.color_hint || null])]);
        }
        if (state.legendType === 'continuous' || query) {
            const cv = this._continuousVectorLegend(state);
            if (cv) return JSON.stringify(['continuous', unit, cv.colors, cv.range]);
        }
        if (state.legendType === 'hex') return null;
        return JSON.stringify(['colorbar', unit, state.colormap || 'reds', state.rescale || '0,1']);
    }

    /**
     * Toggle groups (#349): visible members whose legends would draw the same
     * thing (same classes and colours, or same colormap and range) share one
     * section, owned by the first of them and titled with the group name.
     * Members whose legends differ, such as CONUS and Alaska stretches, keep
     * their own sections, since one colorbar would misstate one of them.
     * @returns {{owner: string, title: string}}
     */
    /**
     * A legend section's heading: the title, and a colorbar's unit once in
     * brackets ("Fishing effort (fishing hours)") rather than after each end
     * value (SchmidtDSE/glen#584). A unit the title already names is not
     * repeated; rows of classes show no unit, as before.
     */
    _legendHeading(state, title) {
        const query = this._queryStyle(state);
        // A query's label is a phrase, often with a unit in brackets of its own.
        if (query?.label) return `${title}: ${query.label}`;
        const unit = state?.legendLabel;
        if (!unit || this._categoricalLegend(state) || this._singleValueHexColor(state)) return title;
        if (String(title || '').toLowerCase().includes(String(unit).toLowerCase())) return title;
        return title ? `${title} (${unit})` : unit;
    }

    _legendShare(layerId) {
        const state = this.layers.get(layerId);
        const tg = state?.toggleGroup && this._toggleGroups?.get(state.toggleGroup);
        const sig = tg ? this._legendSignature(state) : null;
        if (!sig) return { owner: layerId, title: state?.displayName };
        const peers = tg.members.filter(id => {
            if (id === layerId) return true;
            const st = this.layers.get(id);
            return st?.visible && this._hasLegend(st) && this._legendSignature(st) === sig;
        });
        return { owner: peers[0], title: peers.length > 1 ? tg.name : state.displayName };
    }

    /**
     * Re-decide which members of a layer's toggle group own a legend section,
     * after one of them was shown, hidden, restyled or switched version.
     */
    _syncToggleGroupLegends(layerId) {
        const state = this.layers.get(layerId);
        const tg = state?.toggleGroup && this._toggleGroups?.get(state.toggleGroup);
        if (!tg || !this._legendItems) return;
        for (const id of tg.members) {
            const st = this.layers.get(id);
            // A visible member with no section yet has its render in flight,
            // and `_showLegend` makes the same decision when it lands.
            if (!st?.visible || !this._hasLegend(st) || !this._legendItems.has(id)) continue;
            this._showLegend(id);   // cached path: synchronous, shows or hides
        }
    }

    _hideLegend(layerId) {
        const item = this._legendItems.get(layerId);
        if (item) item.style.display = 'none';
        // Hide a group wrapper, and the panel, once nothing in them shows
        this._syncLegendPanel();
    }

    /**
     * Register a single moveend handler that relabels visible hex legends to
     * the value domain of the resolution now on screen. Lazy — only wired once
     * a hex legend actually exists.
     */
    _ensureHexLegendReactivity() {
        if (this._hexLegendReactive) return;
        this._hexLegendReactive = true;
        this.map.on('moveend', () => this._updateHexLegends());
    }

    /** Relabel each visible hex legend for the resolution currently rendered. */
    _updateHexLegends() {
        for (const [layerId, refs] of this._hexLegendRefs) {
            const state = this.layers.get(layerId);
            if (!state || !state.visible) continue;
            const item = this._legendItems.get(layerId);
            if (!item || item.style.display === 'none') continue;
            const hex = this._hexLegend(state);
            if (!hex) continue;
            if (hex.res != null) state.hexCurrentRes = hex.res;
            refs.minSpan.textContent = `${this._fmtLegendValue(hex.range[0])}`;
            refs.maxSpan.textContent = `${this._fmtLegendValue(hex.range[1])}`;
            if (refs.resNote) refs.resNote.textContent = this._hexLegendNote(state, hex);
        }
    }

    // ---- Utilities ----

    _wireTooltip(mapLayerId, layerId) {
        this.map.on('mousemove', mapLayerId, (e) => {
            const state = this.layers.get(layerId);
            const query = this._queryStyle(state);
            const fields = state?.tooltipFields || [];
            if (fields.length === 0 && !query) return;
            if (!e.features || e.features.length === 0) return;
            const props = e.features[0].properties;
            const present = fields
                .filter(f => props[f] !== undefined && props[f] !== null && props[f] !== '')
                .map(f => [f, this._formatTooltipValue(f, props[f])]);
            // The value a query coloured this feature by (SchmidtDSE/glen#159).
            const value = query?.values.get(String(props[query.input[1][1]]));
            if (value !== undefined) present.push([query.label || 'Value', this._fmtLegendValue(value)]);
            if (present.length === 0) { this._tooltip.style.display = 'none'; return; }
            // Field names and feature values are untrusted (LLM-chosen /
            // dataset-supplied) — build the table via textContent, never HTML.
            const table = document.createElement('table');
            for (const [name, text] of present) {
                const tr = document.createElement('tr');
                const th = document.createElement('th');
                th.textContent = name;
                const td = document.createElement('td');
                td.textContent = String(text);
                tr.appendChild(th);
                tr.appendChild(td);
                table.appendChild(tr);
            }
            this._tooltip.replaceChildren(table);
            this._tooltip.style.display = 'block';
            this._tooltip.style.left = (e.originalEvent.clientX + 12) + 'px';
            this._tooltip.style.top = (e.originalEvent.clientY - 12) + 'px';
            this.map.getCanvas().style.cursor = 'pointer';
        });

        this.map.on('mouseleave', mapLayerId, () => {
            this._tooltip.style.display = 'none';
            this.map.getCanvas().style.cursor = '';
        });
    }

    /**
     * STAC `color-hint` values land in a style attribute — accept only hex
     * colors (with or without leading '#'), grey fallback for anything else.
     */
    _safeColorHint(raw) {
        if (raw == null || !/^#?[0-9a-fA-F]{3,8}$/.test(String(raw))) return '#888888';
        const hex = String(raw);
        return hex.startsWith('#') ? hex : `#${hex}`;
    }

    _formatTooltipValue(field, value) {
        const lf = field.toLowerCase();
        if (typeof value === 'number' && (lf.includes('value') || lf.includes('price') || lf.includes('cost'))) {
            return '$' + value.toLocaleString('en-US', { maximumFractionDigits: 0 });
        }
        if (typeof value === 'number' && (lf.includes('acres') || lf.includes('area'))) {
            return value.toLocaleString('en-US', { maximumFractionDigits: 1 });
        }
        if (typeof value === 'number' && !Number.isInteger(value)) {
            // A computed value, not 33.0824519025573: two decimals, or three
            // digits below 1. A coordinate needs five.
            if (/(^|_)(lat|lon|lng|latitude|longitude)(_|\d|$)/.test(lf)) return Number(value.toFixed(5));
            return Math.abs(value) >= 1 ? Number(value.toFixed(2)) : Number(value.toPrecision(3));
        }
        return value;
    }

    describeFilter(filter) {
        if (!filter || !Array.isArray(filter)) return 'No filter';

        const op = filter[0];
        if (['==', '!=', '>', '<', '>=', '<='].includes(op)) {
            const opText = { '==': 'equals', '!=': 'not equals', '>': '>', '<': '<', '>=': '>=', '<=': '<=' };
            return `${filter[1]} ${opText[op]} ${filter[2]}`;
        }
        if (op === 'in') return `${filter[1]} in [${filter.slice(2).join(', ')}]`;
        if (op === 'all') return filter.slice(1).map(f => this.describeFilter(f)).join(' AND ');
        if (op === 'any') return '(' + filter.slice(1).map(f => this.describeFilter(f)).join(' OR ') + ')';
        if (op === 'has') return `has '${filter[1]}'`;
        return JSON.stringify(filter);
    }
}

/** Two filters together: a feature shows when it passes both; either may be null. */
function bothFilters(a, b) {
    return a && b ? ['all', a, b] : (a || b || null);
}
