import { describe, it, expect, vi } from 'vitest';
import { createDrawnRegionTool, wireDrawNotices } from '../app/draw-tools.js';
import { createUploadedDatasetTool, wireUploadNotices } from '../app/upload-tools.js';

const chat = () => ({ agent: { messages: [] }, ui: { addMessage: vi.fn() }, target: new EventTarget() });

describe('draw tools (shared by the full app and glen core)', () => {
    it('returns the region as WKT, or says none is drawn', () => {
        const drawn = createDrawnRegionTool({ getRegionWKT: () => 'POLYGON((0 0,1 0,1 1,0 0))', getSuggestedH3Resolution: () => 7 });
        expect(JSON.parse(drawn.execute())).toMatchObject({ success: true, wkt: 'POLYGON((0 0,1 0,1 1,0 0))', suggested_h3_resolution: 7 });
        expect(JSON.parse(createDrawnRegionTool({ getRegionWKT: () => null }).execute()).success).toBe(false);
    });

    it('tells the chat, and keeps one draw note in the agent history', () => {
        const c = chat();
        wireDrawNotices(c);
        c.target.dispatchEvent(new Event('region-drawn'));
        c.target.dispatchEvent(new Event('region-cleared'));
        c.target.dispatchEvent(new Event('region-drawn'));
        expect(c.ui.addMessage).toHaveBeenCalledTimes(3);
        expect(c.agent.messages).toHaveLength(1);
        expect(c.agent.messages[0].content).toMatch(/^\[The user has drawn a region/);
    });
});

describe('upload tools (shared by the full app and glen core)', () => {
    it('returns the uploads\' URLs and a point upload\'s SQL source, never the geometry', async () => {
        const tool = createUploadedDatasetTool({ getUploads: () => [
            { url: 'https://s3/u/a.geojson', displayName: 'Park', kind: 'polygon', geometryType: 'Polygon', featureCount: 1, propertyKeys: ['name'], attributes: [{ name: 'name', type: 'string' }] },
            { url: 'https://s3/u/b.geojson', displayName: 'Sightings', kind: 'point', featureCount: 40, sqlSource: '(SELECT 1)' },
            { url: '/upload/c.geojson', displayName: 'Site', kind: 'polygon', featureCount: 1, columns: [{ name: 'geom', type: 'GEOMETRY' }] },
        ] }, ['h10', 'h0']);
        const out = JSON.parse(await tool.execute());
        expect(out.datasets.map(d => d.url)).toEqual(['https://s3/u/a.geojson', 'https://s3/u/b.geojson', '/upload/c.geojson']);
        expect(out.datasets[2].columns).toEqual([{ name: 'geom', type: 'GEOMETRY' }]);
        expect(out.datasets[0].columns).toBeUndefined();
        // every attribute column with its type, as the reader found them (SchmidtDSE/glen#585)
        expect(out.datasets[0].attributes).toEqual([{ name: 'name', type: 'string' }]);
        expect(out.datasets[1]).toMatchObject({ sql_source: '(SELECT 1)', cell_columns: ['h10', 'h0'] });
        expect(out.hint).toMatch(/Boundaries:.*Points:/);
        // h3_polygon_wkt_to_cells gives no cells for a MULTIPOLYGON, so the recipe splits the boundary into polygons.
        expect(out.hint).toMatch(/ST_Dump\(ST_SimplifyPreserveTopology\(ST_Union_Agg\(geom\), 0\.0002\)\)/);
        expect(out.hint).toMatch(/h3_polygon_wkt_to_cells\(ST_AsText\(g\), <res>\)/);
        expect(JSON.parse(await createUploadedDatasetTool({ getUploads: () => [] }, []).execute()).success).toBe(false);
    });

    it('gives a file the query server stored as its SQL source of cells, with its own hint', async () => {
        const tool = createUploadedDatasetTool({ getUploads: () => [
            { url: 's3://b/uploads/public/a.parquet', displayName: 'Fires', kind: 'polygon', featureCount: 3, stored: true, sqlSource: '(SELECT 2)', columns: [{ name: 'h10', type: null }, { name: 'geometry', type: null }] },
        ] }, ['h10', 'h0']);
        const out = JSON.parse(await tool.execute());
        expect(out.datasets[0]).toMatchObject({ url: 's3://b/uploads/public/a.parquet', stored: true, sql_source: '(SELECT 2)', columns: [{ name: 'h10', type: null }] });
        expect(out.hint).toMatch(/^Stored uploads/);
        // no ST_Read recipe for a file the server already holds as cells
        expect(out.hint).not.toMatch(/Boundaries:|ST_Read\('<url>'\)/);
    });

    it('names a file on the map that SQL cannot read, with why, instead of saying there is none (SchmidtDSE/glen#734)', async () => {
        const storing = { displayName: 'Plots', kind: 'polygon', featureCount: 68, attributes: [{ name: 'country', type: 'string' }], status: 'storing' };
        const failed = { displayName: 'Sites', kind: 'point', featureCount: 4, status: 'failed', error: 'HTTP 503' };
        const whenStored = vi.fn(async () => {});
        const run = async (uploads, unstored) => JSON.parse(await createUploadedDatasetTool({ getUploads: () => uploads, getUnstored: () => unstored, whenStored }, [], 7).execute());
        const only = await run([], [storing]);
        expect(whenStored).toHaveBeenCalledWith(7);
        expect(only).toMatchObject({ success: false, not_queryable: [{ display_name: 'Plots', feature_count: 68, status: 'storing' }] });
        expect(only.error).toBeUndefined();
        expect(only.hint).toMatch(/on the map.*do not look for the data anywhere else.*ask again in a minute/);
        expect(only.hint).not.toMatch(/could not be stored/);
        const both = await run([{ url: 'https://s3/u/a.geojson', displayName: 'Park', kind: 'polygon' }], [failed]);
        expect(both).toMatchObject({ success: true, datasets: [{ display_name: 'Park' }], not_queryable: [{ display_name: 'Sites', status: 'failed', error: 'HTTP 503' }] });
        expect(both.hint).toMatch(/uploading the file again/);
    });

    it('tells the chat about an upload or a failure, and nudges the agent', () => {
        const c = chat();
        wireUploadNotices(c);
        c.target.dispatchEvent(new CustomEvent('geojson-uploaded', { detail: { displayName: 'Sightings', kind: 'point', featureCount: 40 } }));
        c.target.dispatchEvent(new CustomEvent('geojson-upload-error', { detail: { message: 'too big' } }));
        expect(c.ui.addMessage.mock.calls.map(x => x[1])).toEqual([
            'Uploaded "Sightings" (40 points) to the map. Ask me anything about these points.',
            'Upload failed: too big',
        ]);
        expect(c.agent.messages[0].content).toMatch(/uploaded a set of points/);
    });
});
