/**
 * draw.js — glen core plugin: draw a polygon on the map and let the agent
 * use it, as the full app does with `draw_enabled` (SchmidtDSE/glen#441).
 *
 * Adds the full app's draw button (app/map-draw.js), the `get_drawn_region`
 * tool, and the chat notices when a region is drawn or cleared
 * (app/draw-tools.js). The region comes back as WKT with an H3 resolution, so
 * it is most useful with an SQL server from plugins/mcp.js.
 *
 * The page's link keeps the drawn area (`?drawn=`, SchmidtDSE/glen#506), and
 * opening the link draws it again.
 *
 *   "plugins": ["…/core/plugins/draw.js"]
 */

import { formatDrawn, linkParams, parseDrawn, updateLink } from '../../app/link-state.js';

const plugin = {
    name: 'draw',

    async setup(ctx) {
        const [{ MapDraw }, { createDrawnRegionTool, wireDrawNotices }] = await Promise.all([
            import('../../app/map-draw.js'),
            import('../../app/draw-tools.js'),
        ]);
        const mapDraw = new MapDraw(ctx.map.map);
        await mapDraw.init();
        ctx.draw = mapDraw;
        ctx.tools.registerLocal(createDrawnRegionTool(mapDraw));
        // Read before the first drawing can change it, drawn once the chat is
        // listening, so the agent hears of it as of any drawing.
        const linked = parseDrawn(linkParams().get('drawn'));
        const keep = () => updateLink({ drawn: formatDrawn(mapDraw.getGeometries()[0]) });
        for (const e of ['region-drawn', 'region-edited', 'region-cleared']) globalThis.window?.addEventListener(e, keep);
        ctx.onReady(({ agent, ui }) => {
            if (agent && ui) wireDrawNotices({ agent, ui });
            if (linked && !mapDraw.hasRegion()) mapDraw.setRegion(linked);
        });
    },
};

export default plugin;
