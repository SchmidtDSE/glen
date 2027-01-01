/**
 * map-control-tools.js — the agent tools that act only on the map: layers,
 * filters, sliders, styles, tooltips, legends, the camera, geocoding and the
 * projection.
 *
 * These tools read and query no data. glen core (core/map-tools.js) adds its
 * Portolan tools beside them, and plugins add theirs.
 *
 * The descriptions are neutral about where data values come from. An app
 * whose agent has other tools passes `hints` that point at them, as glen core
 * does.
 */

// A paint value that is a number, or an expression (an array). `items: {}`
// keeps a constrained decoder from collapsing the array to [] (#243).
export const NUM_OR_EXPR = { type: ['number', 'array'], items: {} };

/**
 * The layer-choice rule appended to several descriptions. The live layer list
 * is in the system prompt once, not in each tool (#225).
 */
export const PICK_LAYER_NUDGE = 'Pick the layer by displayName semantic match, not by ID suffix. When several layers could plausibly match the user\'s intent (e.g. "districts" could mean congressional, state senate, or state house), choose on displayName — the ID suffix is not a reliable disambiguator.';

/** Descriptions for an agent whose only data knowledge is its system prompt. */
export const DEFAULT_HINTS = Object.freeze({
    filterValues: 'IMPORTANT: Never guess categorical values used in filters. Use values documented in your system prompt or given by the user.',
    styleValues: 'IMPORTANT: For categorical coloring (e.g., a "match" expression), never guess or assume valid values. Use values documented in your system prompt or given by the user.',
    tooltipFields: 'Property names must exactly match the feature properties in the vector tiles, as listed in your system prompt. Unknown names render nothing (no error).',
    legendIntro: `Label a layer's legend. Use after you color a layer with a \`match\` expression whose values do not explain themselves.

The legend already mirrors the map's colors automatically: a \`match\` recolor renders one swatch per category, a gradient recolor renders a colorbar. What it cannot know is what your values MEAN: a swatch shows the bare value until you name it here.

`,
    styleNotes: `After a \`match\` recolor, the legend shows one swatch per value labelled with the bare value — call set_legend with \`labels\` to name them, rather than writing the color key out in chat.

A ramp or step paints features that lack the property black. Hide them through the opacity and leave the color expression whole, so the legend can still read it: {"fill-opacity": ["case", ["==", ["typeof", ["get", "PROP"]], "number"], 0.6, 0]}.

`,
    geocode: `Resolve a free-text place reference — street address, city, landmark, or named region — to real coordinates. Use this WHENEVER the user names a place rather than giving coordinates: "show me Yosemite", "fly to Chicago".

NEVER invent, recall, or estimate coordinates from your own memory — always call this tool so the coordinate is traceable to a geocoder.

Returns up to \`limit\` ranked candidates. Each candidate has:
  - lat, lon          — pass to fly_to as center [lon, lat] (lon first!)
  - bbox [w,s,e,n]    — for framing/fit-bounds; null for precise point addresses
  - display_name      — the normalized, matched location
  - match_quality     — "high" | "medium" | "low"

How to use the result:
  - Echo the resolved \`display_name\` back to the user so they can confirm the location is the one they meant.
  - If more than one candidate is returned, or the top match_quality is "low" (e.g. "Springfield"), ASK the user which one they mean — do NOT silently pick the first.
  - Then act: fly_to the coordinate.`,
});

const FLY_TO = 'Animate the map to a location. Use when the user asks to navigate to, zoom in on, or center the map on a place or set of coordinates.\n\nIMPORTANT: The center parameter is [longitude, latitude] (lon first, lat second — MapLibre order).\n\nFor a named place, call geocode first; never recall coordinates from memory.';

const FLY_TO_EXTENT = `Move the map. Give one of:
- layer_id: frame the whole extent of that layer's data;
- bbox: [west, south, east, north] in degrees;
- center: [longitude, latitude] (longitude first), with an optional zoom (0–22).
For a named place, call geocode first; never recall coordinates from memory.`;

/**
 * Promisified `navigator.geolocation.getCurrentPosition`. Rejects (rather than
 * hanging) when geolocation isn't available in the environment.
 * @returns {Promise<GeolocationPosition>}
 */
/**
 * A slider the agent asks for: a two-handle range unless it names another
 * mode, starting at `value`, and never animated (an app's configured slider
 * may still have a play button).
 */
export function sliderArgs({ animate, value, ...args } = {}) {
    return { mode: 'range', ...args, ...(value != null && value !== '' && { default: value }) };
}

export function getCurrentPositionAsync(options = { enableHighAccuracy: true, timeout: 10000 }) {
    return new Promise((resolve, reject) => {
        const geo = typeof navigator !== 'undefined' && navigator.geolocation;
        if (!geo) {
            reject(new Error('Geolocation is not available in this browser.'));
            return;
        }
        geo.getCurrentPosition(resolve, reject, options);
    });
}

/** When get_map_state's view answers a question, and what "here" means (SchmidtDSE/glen#715). */
const VIEW_USE = ' Call it when the answer depends on where the map is, such as its zoom or the place it shows. '
    + 'When the user asks about "here", "this area" or "this site", use the region they drew or the feature they chose, if there is one; '
    + 'otherwise use the view\'s bounds, [west, south, east, north], and say that your answer is for the area on screen. '
    + 'If the view is much wider than the place they seem to mean, such as a whole country, ask which place.';

/**
 * The map-control tools, in the order the v3 full app listed them.
 *
 * @param {import('./map-manager.js').MapManager} mapManager
 * @param {Object} [options]
 * @param {{ forwardGeocode: Function }|null} [options.geocoder] - adds `geocode`
 * @param {boolean} [options.geolocateTool] - adds `get_user_location` (privacy opt-in)
 * @param {Object} [options.hints] - description text; see DEFAULT_HINTS
 * @param {(layerId: string) => number[]|null} [options.layerExtent] - lets fly_to frame
 *   a layer or a bbox; returns [w, s, e, n] or null
 * @param {boolean} [options.reportView] - get_map_state also reports the camera
 * @param {(layerId: string) => Object|undefined} [options.resetStyle] - handles
 *   reset_style for layers MapManager cannot reset itself; return undefined to defer
 * @returns {Array<Object>} tool definitions for ToolRegistry.registerLocal
 */
export function createMapControlTools(mapManager, {
    geocoder = null,
    geolocateTool = false,
    hints = {},
    layerExtent = null,
    reportView = false,
    resetStyle = null,
} = {}) {
    const h = { ...DEFAULT_HINTS, ...hints };
    const pickLayerNudge = PICK_LAYER_NUDGE;

    return [
        {
            name: 'show_layer',
            description: `Show/display a layer on the map. Use when the user asks to "show", "display", or "visualize" a layer. A hidden layer goes on top of the others when it is shown; one already on keeps its place.

${pickLayerNudge}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to show' }
                },
                required: ['layer_id']
            },
            execute: (args) => {
                return JSON.stringify(mapManager.showLayer(args.layer_id));
            },
        },

        {
            name: 'hide_layer',
            description: `Hide/remove a layer from the map. Use when the user asks to "hide", "remove", or "turn off" a layer.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to hide' }
                },
                required: ['layer_id']
            },
            execute: (args) => {
                return JSON.stringify(mapManager.hideLayer(args.layer_id));
            },
        },

        {
            name: 'move_layer',
            description: `Change which layer is drawn over which. Use when the user asks to put a layer on top, at the back, or above or below another, or when one layer covers another they want to see. Give one of position, above or below. A hidden layer is shown first. The result's layer_order lists the visible layers from top to bottom.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to move' },
                    position: { type: 'string', enum: ['top', 'bottom'], description: 'Over or under all the other layers' },
                    above: { type: 'string', description: 'Layer ID to draw it just over' },
                    below: { type: 'string', description: 'Layer ID to draw it just under' },
                },
                required: ['layer_id']
            },
            execute: ({ layer_id, position, above, below } = {}) =>
                JSON.stringify(mapManager.moveLayer(layer_id, {
                    // a model may fill the ones it does not use with ""
                    position: position || undefined, above: above || undefined, below: below || undefined,
                })),
        },

        {
            name: 'set_filter',
            description: `Apply a MapLibre filter expression to a vector layer. Use when the user asks to filter features by property values.

${h.filterValues}

Filter syntax (use MapLibre expressions — NOT legacy filter arrays):
- Equality: ["==", ["get", "property"], "value"]
- Inequality: ["!=", ["get", "property"], "value"]
- Comparison: [">", ["get", "property"], 100]
- In list: ["match", ["get", "property"], ["val1", "val2", "val3"], true, false]
- AND: ["all", ["==", ["get", "p1"], "v1"], [">", ["get", "p2"], 100]]
- OR: ["any", ["==", ["get", "p"], "v1"], ["==", ["get", "p"], "v2"]]

IMPORTANT: Do NOT use the legacy ["in", "property", val1, val2] form — it is silently ignored in current MapLibre. Always use ["match", ["get", "property"], [...values], true, false] for list membership.

${pickLayerNudge}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Vector layer ID to filter' },
                    filter: {
                        type: 'array',
                        // `items: {}` (any JSON value, including nested arrays) is
                        // REQUIRED: under grammar-constrained tool decoding, an array
                        // schema with no `items` compiles to a grammar that can only
                        // emit `[]`, silently collapsing every filter to empty (#243).
                        items: {},
                        description: 'MapLibre filter expression array'
                    }
                },
                required: ['layer_id', 'filter']
            },
            execute: (args) => JSON.stringify(mapManager.setFilter(args.layer_id, args.filter)),
        },

        {
            name: 'clear_filter',
            description: `Remove ALL filters from a layer, showing every feature regardless of properties. Use when the user wants to see everything (e.g. "show all GAP codes", "remove filter", "show everything").

Note: some layers have a config default filter applied at startup. This tool removes that too. Use reset_filter instead if you want to restore the default.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to clear filters from' }
                },
                required: ['layer_id']
            },
            execute: (args) => JSON.stringify(mapManager.clearFilter(args.layer_id)),
        },

        {
            name: 'reset_filter',
            description: `Reset a layer's filter to its config default (the filter it had when the app loaded). If the layer had no default filter, this clears all filters. Use when the user asks to "reset to default", "restore original view", or "go back to how it was".`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to reset filter on' }
                },
                required: ['layer_id']
            },
            execute: (args) => JSON.stringify(mapManager.resetFilter(args.layer_id)),
        },

        {
            name: 'create_slider',
            description: `Add a slider that filters a vector layer by a numeric feature property, such as a year. The reader drags it and the map shows only the matching features, with no query.

mode "range" (default): two handles, showing features whose field lies between them, e.g. fires from 2000 to 2025.
mode ">=" or "<=": one handle, showing features at or above, or at or below, its value.
mode "==": one handle, showing only features equal to its value.

A layer has one slider; a new one replaces it.

${pickLayerNudge}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Vector layer ID to filter' },
                    field: { type: 'string', description: 'Numeric feature property to filter on (e.g. "YEAR_")' },
                    min: { type: 'number', description: 'Low end of the slider' },
                    max: { type: 'number', description: 'High end of the slider' },
                    step: { type: 'number', description: 'Step size (default 1)' },
                    mode: { type: 'string', enum: ['range', '>=', '<=', '=='], description: 'How the field compares with the slider. Default range.' },
                    value: { type: 'string', description: 'Where the handles start: "low,high" for a range, one number otherwise. Default: the whole range shown.' },
                    label: { type: 'string', description: 'Label shown on the slider (defaults to the field name)' },
                },
                required: ['layer_id', 'field', 'min', 'max'],
            },
            execute: async (args) => JSON.stringify(await mapManager.createSlider(sliderArgs(args))),
        },

        {
            name: 'set_tooltip',
            description: `Set which feature properties appear in the hover tooltip for a vector layer. Pass an array of property names; the tooltip displays them in order. Pass an empty array to disable the tooltip for that layer.

Use when the user asks to "show X on hover", "include Y in the tooltip", or "stop showing the tooltip".

${h.tooltipFields}

${pickLayerNudge}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Vector layer ID' },
                    fields: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Property names to display, in order. Pass [] to disable the tooltip.'
                    },
                },
                required: ['layer_id', 'fields'],
            },
            execute: (args) => JSON.stringify(mapManager.setTooltip(args.layer_id, args.fields)),
        },

        {
            name: 'reset_tooltip',
            description: `Reset a layer's tooltip fields to its default (the app's, or those of the published style on show). If the layer had no default tooltip, this disables the tooltip. Use when the user asks to "reset the tooltip", "restore the default hover", or "go back to how it was".`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Vector layer ID' },
                },
                required: ['layer_id'],
            },
            execute: (args) => JSON.stringify(mapManager.resetTooltip(args.layer_id)),
        },

        {
            name: 'set_legend',
            description: `${h.legendIntro}So: whenever you post a color key in chat, call this instead — that key belongs on the map.

  set_legend { "layer_id": "hex-1a66…",
               "labels": { "1": "Amphibians", "2": "Reptiles", "3": "Birds", "4": "Mammals", "5": "Plants" } }

Fields (all optional except layer_id):
  labels    class value → name, for a categorical/swatch legend. Keys are the values in
            your \`match\` expression, as strings. Merged with labels already set.
  title     heading for the layer, in both the legend and the layer panel.
  units     a colorbar's unit, shown once after its title (e.g. "observations", "kg/ha").
  visible   false hides this layer's legend section; true brings it back.

Colors and value ranges are NOT settable — they are read from the layer's paint, so the legend can never disagree with the map. To change the colors, call set_style; the legend follows.

Call get_map_state to see what a legend currently says (its \`legend.type\`, and \`legend.classes\` with the label each class shows now). Use reset_legend to return to the app's own labels.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID whose legend to label' },
                    labels: {
                        type: 'object',
                        description: 'Class value → display name, e.g. {"1": "Amphibians", "2": "Reptiles"}. Keys are the values from the layer\'s `match` expression, as strings.',
                        additionalProperties: { type: 'string' },
                    },
                    title: { type: 'string', description: 'Heading for this layer in the legend and layer panel' },
                    units: { type: 'string', description: 'A colorbar\'s unit, shown after its title, e.g. "species"' },
                    visible: { type: 'boolean', description: 'false hides this layer\'s legend section' },
                },
                required: ['layer_id'],
            },
            execute: (args) => JSON.stringify(mapManager.setLegend(args.layer_id, {
                labels: args.labels,
                title: args.title,
                units: args.units,
                visible: args.visible,
            })),
        },

        {
            name: 'reset_legend',
            description: `Discard legend labels, title, units, and hiding you set with set_legend, returning the layer to the app's own legend. Does not change the map's colors — a legend derived from a restyle stays derived. Use when the user asks to "reset the legend" or "put the labels back".`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID whose legend to reset' },
                },
                required: ['layer_id'],
            },
            execute: (args) => JSON.stringify(mapManager.resetLegend(args.layer_id)),
        },

        {
            name: 'set_style',
            description: `Update a layer's paint/style properties. Provide MapLibre paint properties — every property name carries a layer-type prefix (\`fill-\`, \`line-\`, \`circle-\`, \`raster-\`).

${h.styleValues}

Supported paint properties by MapLibre layer type:
  fill (polygons):   fill-color, fill-opacity, fill-outline-color, fill-pattern
  line (lines, polygon outlines): line-color, line-width, line-opacity, line-blur, line-dasharray
  circle (points):   circle-color, circle-radius, circle-opacity, circle-stroke-color, circle-stroke-width
  raster:            raster-opacity, raster-brightness-min, raster-brightness-max, raster-contrast, raster-saturation, raster-hue-rotate

Examples:
  Simple: { "fill-color": "red", "fill-opacity": 0.5 }
  Data-driven categorical: { "fill-color": ["match", ["get", "PROP"], "val1", "#c1", "val2", "#c2", "#default"] }
  Data-driven gradient: { "fill-color": ["interpolate", ["linear"], ["get", "PROP"], 0, "#low", 100, "#high"] }
  Stepped: { "fill-color": ["step", ["get", "PROP"], "#c1", 10, "#c2", 50, "#c3"] }

${h.styleNotes}${pickLayerNudge}`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to style' },
                    style: {
                        type: 'object',
                        description: 'MapLibre paint properties object, e.g. {"fill-color": "#ff0000", "fill-opacity": 0.8}. Never a string.',
                        // Named properties give constrained decoders something to
                        // generate; a property-less object schema collapsed to "" (#409).
                        // Number-valued ones are typed, or models send "0.8" as a string,
                        // which MapLibre rejects.
                        properties: {
                            'fill-color': { description: 'Fill color, or an expression' },
                            'fill-opacity': { ...NUM_OR_EXPR, description: 'Fill opacity 0–1, or an expression' },
                            'fill-outline-color': { description: 'Fill outline color' },
                            'line-color': { description: 'Line color, or an expression' },
                            'line-width': { ...NUM_OR_EXPR, description: 'Line width in pixels, or an expression' },
                            'line-opacity': { ...NUM_OR_EXPR, description: 'Line opacity 0–1' },
                            'circle-color': { description: 'Circle color, or an expression' },
                            'circle-radius': { ...NUM_OR_EXPR, description: 'Circle radius in pixels, or an expression' },
                            'circle-opacity': { ...NUM_OR_EXPR, description: 'Circle opacity 0–1' },
                            'fill-extrusion-color': { description: 'Extrusion color, or an expression' },
                            'fill-extrusion-opacity': { ...NUM_OR_EXPR, description: 'Extrusion opacity 0–1' },
                            'raster-opacity': { ...NUM_OR_EXPR, description: 'Raster opacity 0–1' },
                        },
                        additionalProperties: true,
                    }
                },
                required: ['layer_id', 'style']
            },
            execute: (args) => JSON.stringify(mapManager.setStyle(args.layer_id, args.style)),
        },

        {
            name: 'reset_style',
            description: `Reset a layer's style to its default appearance.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Layer ID to reset' }
                },
                required: ['layer_id']
            },
            execute: (args) => JSON.stringify(resetStyle?.(args.layer_id) ?? mapManager.resetStyle(args.layer_id)),
        },

        {
            name: 'get_map_state',
            description: `Get what the page shows now: ${reportView ? 'the view (its center, zoom and bounds), ' : ''}the basemap, the visible layers from top to bottom (layer_order), and each map layer with whether it is visible, its filter and its legend, after any sections the app adds. The legend of a hidden layer, or one with many classes, is given as its class count; pass layer_id for that one layer with every class and its label.${reportView ? VIEW_USE : ''} Call it when the user asks about something they see on the map that no layer explains, such as a road, river, town or building: it is probably in the basemap. Then say that it is part of the background picture, which you cannot see or query, and offer a dataset you have that covers the same thing, if there is one.`,
            inputSchema: {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Only this layer, with its legend\'s classes in full' },
                },
                required: []
            },
            execute: (args = {}) => {
                const opts = args?.layer_id ? { layerId: args.layer_id } : {};
                return JSON.stringify(reportView ? withView(mapManager, opts) : mapManager.getMapState(opts));
            },
        },

        {
            name: 'fly_to',
            description: h.flyTo ?? (layerExtent ? FLY_TO_EXTENT : FLY_TO),
            inputSchema: layerExtent ? {
                type: 'object',
                properties: {
                    layer_id: { type: 'string', description: 'Frame this layer\'s extent' },
                    bbox: { type: 'array', items: { type: 'number' }, description: '[west, south, east, north]' },
                    center: { type: 'array', items: { type: 'number' }, description: '[longitude, latitude]' },
                    zoom: { type: 'number', description: 'Zoom level 0–22' },
                },
            } : {
                type: 'object',
                properties: {
                    center: {
                        type: 'array',
                        items: { type: 'number' },
                        description: 'Target [longitude, latitude]'
                    },
                    zoom: {
                        type: 'number',
                        description: 'Target zoom level (0–22). Optional — omit to keep current zoom.'
                    }
                },
                required: ['center']
            },
            execute: (args) => JSON.stringify(layerExtent ? flyTo(mapManager, layerExtent, args) : mapManager.flyTo(args)),
        },

        // ---- Geocoding ----
        ...(geocoder ? [{
            name: 'geocode',
            description: h.geocode,
            inputSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Free-text place reference: address, city, landmark, or region name.' },
                    limit: { type: 'number', description: 'Max candidates to return (1–10, default 5). Use a small limit unless disambiguating.' },
                },
                required: ['query'],
            },
            execute: async (args) => {
                try {
                    const results = await geocoder.forwardGeocode(args.query, { limit: args.limit ?? 5 });
                    if (!results.length) {
                        return JSON.stringify({
                            success: true,
                            count: 0,
                            results: [],
                            message: `No location found for "${args.query}". Ask the user to add detail (city, state, or a more specific address).`,
                        });
                    }
                    return JSON.stringify({ success: true, count: results.length, source: results[0].source, results });
                } catch (err) {
                    return JSON.stringify({ success: false, error: `Geocoding failed: ${err.message}` });
                }
            },
        }] : []),

        // ---- Geolocation (device location; opt-in) ----
        ...(geolocateTool ? [createUserLocationTool()] : []),
    ];
}

/** The globe / mercator switch, listed last by the full app. */
export function createProjectionTool(mapManager) {
    return {
        name: 'set_projection',
        description: 'Switch the map between globe (spherical 3D) and mercator (flat 2D) projection. Use when the user asks to "show a globe", "switch to globe view", "go back to flat map", etc.',
        inputSchema: {
            type: 'object',
            properties: {
                type: {
                    type: 'string',
                    enum: ['globe', 'mercator'],
                    description: 'Projection type: "globe" for spherical Earth, "mercator" for flat map'
                }
            },
            required: ['type']
        },
        execute: (args) => {
            mapManager.setProjection(args.type);
            return JSON.stringify({ success: true, projection: args.type });
        },
    };
}

/**
 * fly_to with a layer's extent, a bbox, or a centre and zoom.
 * @param {(layerId: string) => number[]|null} layerExtent
 */
export function flyTo(mapManager, layerExtent, { layer_id, bbox, center, zoom } = {}) {
    if (layer_id) {
        bbox = layerExtent(layer_id);
        if (!bbox) return { success: false, error: `${layer_id} is not a layer with a known extent.` };
    }
    if (Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite)) {
        const [w, s, e, n] = bbox;
        if (s > n || Math.abs(s) > 90 || Math.abs(n) > 90) return { success: false, error: 'bbox must be [west, south, east, north] in degrees.' };
        mapManager.map.fitBounds([[w, s], [e, n]], { padding: 40, maxZoom: 16 });
        return { success: true, bbox: [w, s, e, n] };
    }
    if (Array.isArray(center) && center.length === 2) {
        if (Math.abs(center[1]) > 90) return { success: false, error: 'center is [longitude, latitude]; the latitude is out of range.' };
        return mapManager.flyTo({ center, zoom });
    }
    return { success: false, error: 'Give layer_id, bbox, or center.' };
}

/**
 * Build the `set_time` tool for raster time series (#421) and animated
 * trajectory layers. Registered only when the app has such a layer, so other
 * apps' prompts carry no extra schema.
 *
 * @param {import('./map-manager.js').MapManager} mapManager
 * @returns {Object} a tool definition
 */
export function createSetTimeTool(mapManager) {
    return {
        name: 'set_time',
        description: `Set the date shown by a time-series raster layer or an animated trajectory layer, choose which dates a raster plays, and start or stop playback. Time-series layers report a \`timeSeries\` block in get_map_state, and trajectory layers an \`animation\` block, each with the date on screen and the first and last dates.

Use it when the user asks for a date ("show SST anomaly on 1 March"), a period ("animate the last three months", "play 2015 to 2016"), a speed, or to stop the animation.

- date: jump to the frame nearest this date (YYYY-MM-DD, or YYYY-MM for monthly series).
- start / end: the first and last dates to play. Giving either replaces the layer's configured window.
- step: play every Nth frame (e.g. 4 for every fourth day). The most recent frame is always kept.
- frame_ms: how long each frame is shown, in milliseconds.
- play: true to start playback, false to stop.
- speed: a trajectory layer's playback speed, as a multiple of its normal speed (1, 2, 4).

An imagery layer (satellite scenes found by a search) takes date, or start and end. A date may be a year (YYYY: the season now on show, starting in that year; while the window follows a Settings control, a year it offers moves that control), a month (YYYY-MM: that month) or a day (the days around it); start and end take the same forms and search from the first to the last. get_map_state's \`imagery\` block gives the window, the scenes on show with their dates and cloud cover (the last search's while \`searching\` is true; a mosaic lists none), and \`window_set_by\`. When the window follows a Settings control (\`window_set_by: "controls"\`), a year that control offers moves the control itself (the result names it in \`control_set\`), so the reader sees the change; any other date holds until the reader moves a control the window uses, and date "controls" hands the window back to the controls. Scenes are searched only from the layer's minimum zoom.

A trajectory layer takes only date, play and speed. When its \`animation\` block has \`cycle: "year"\`, it plays every year's tracks on one seasonal clock, and a date is a day of the year (MM-DD); give "05-01" to show 1 May.

The layer is shown if it is hidden. The result gives the date on screen and the range now playing; report those rather than the dates you asked for, since a date snaps to the nearest available frame.`,
        inputSchema: {
            type: 'object',
            properties: {
                layer_id: { type: 'string', description: 'Time-series raster or trajectory layer ID' },
                date: { type: 'string', description: 'Date to show: YYYY-MM-DD or YYYY-MM, or MM-DD on a seasonal trajectory layer. On an imagery layer also YYYY (the season on show, in that year), or "controls" to hand its window back to the Settings controls.' },
                start: { type: 'string', description: 'First date to play; on an imagery layer, the first date to search (YYYY, YYYY-MM or YYYY-MM-DD)' },
                end: { type: 'string', description: 'Last date to play; on an imagery layer, the last date to search (YYYY, YYYY-MM or YYYY-MM-DD)' },
                step: { type: 'integer', description: 'Play every Nth frame' },
                frame_ms: { type: 'integer', description: 'Milliseconds each frame is shown' },
                play: { type: 'boolean', description: 'true to start playback, false to stop' },
                speed: { type: 'number', description: 'Trajectory layer playback speed, a multiple of normal' },
            },
            required: ['layer_id'],
        },
        execute: async (args) => JSON.stringify(await mapManager.setTime(args)),
    };
}

/** getMapState plus the camera position and the extent on screen. */
function withView(mapManager, opts = {}) {
    const state = mapManager.getMapState(opts);
    if (state.success === false) return state;
    const m = mapManager.map;
    const c = m.getCenter();
    // The view before the layers, which may be long (SchmidtDSE/glen#695).
    return { success: state.success ?? true, view: { center: [round(c.lng, 4), round(c.lat, 4)], zoom: round(m.getZoom(), 2), bounds: viewBounds(m.getBounds()) }, ...state };
}

/**
 * The extent on screen as [west, south, east, north] (SchmidtDSE/glen#715),
 * longitudes within ±180. West is greater than east across the antimeridian.
 */
function viewBounds(b) {
    const [w, s, e, n] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    const wrap = (x) => ((x + 180) % 360 + 360) % 360 - 180;
    const [west, east] = e - w >= 360 ? [-180, 180] : [wrap(w), wrap(e) === -180 ? 180 : wrap(e)];
    return [west, s, east, n].map(v => round(v, 4));
}

function round(v, d) {
    const f = 10 ** d;
    return Math.round(v * f) / f;
}

/**
 * `get_user_location`: the device's location, for "near me" questions. It
 * reaches the user's physical location, so an app opts in (glen core's
 * geolocate plugin, `agent_tool`).
 */
export function createUserLocationTool() {
    return {
        name: 'get_user_location',
        description: `Get the user's CURRENT PHYSICAL location from their device (GPS/network), returning { latitude, longitude, accuracy_m }. Use this when the relevant place is *where the user is* — "near me", "my area", "what county/district am I in", "carbon here". For a place the user NAMES (a city, address, landmark), use \`geocode\` instead.

The browser asks the user for permission. If they deny it (success:false), tell them you couldn't access their location and offer to let them name a place instead (\`geocode\`).

Returns a single point. This tool does NOT move the map — call \`fly_to\` yourself if you want to recenter. To answer "what's here", feed the coordinate into a containing-polygon / point-in-hex query.`,
        inputSchema: { type: 'object', properties: {} },
        execute: async () => {
            try {
                const pos = await getCurrentPositionAsync();
                return JSON.stringify({
                    success: true,
                    latitude: pos.coords.latitude,
                    longitude: pos.coords.longitude,
                    accuracy_m: pos.coords.accuracy,
                });
            } catch (err) {
                const reason = err?.code === 1 ? 'The user denied location permission.'
                    : err?.code === 2 ? 'The location is currently unavailable.'
                    : err?.code === 3 ? 'The location request timed out.'
                    : (err?.message || 'Unknown error.');
                return JSON.stringify({ success: false, error: `Could not get the user's location: ${reason}` });
            }
        },
    };
}
