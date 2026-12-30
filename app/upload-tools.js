/**
 * upload-tools.js — The GeoJSON upload's agent side, shared by the full app
 * (`upload_enabled`) and glen core's uploads plugin (core/plugins/uploads.js).
 *
 * `UploadManager` (upload-manager.js) owns the button and the files; this
 * module gives the agent `get_uploaded_dataset`, which returns only where the
 * files are (a URL, or a path under /upload/ when the SQL runs in the
 * browser, SchmidtDSE/glen#463) so the geometry never enters the model's
 * context (geo-agent#325, points #435), and tells the chat when a file arrives.
 */

/** How long the tool waits for a file that is still being stored. */
export const STORE_WAIT_MS = 15_000;

/** A file the visitor sees on the map and the SQL cannot read, for the agent (SchmidtDSE/glen#734). */
function unstoredFile(u) {
    return {
        display_name: u.displayName,
        kind: u.kind || 'polygon',
        feature_count: u.featureCount,
        ...(u.attributes ? { attributes: u.attributes } : {}),
        status: u.status,
        ...(u.error ? { error: u.error } : {}),
    };
}

function unstoredHint(files) {
    const some = (status) => files.some(u => u.status === status);
    return 'Files under `not_queryable` are on the map, but SQL cannot read them. Tell the user so, and do not look for the data anywhere else. '
        + (some('storing') ? 'One with status "storing" is still being stored. This call already waited for it, so do not call again now; the user can ask again in a minute. ' : '')
        + (some('failed') ? 'One with status "failed" could not be stored: give the error, and suggest uploading the file again.' : '');
}

/**
 * The `get_uploaded_dataset` tool.
 * @param {import('./upload-manager.js').UploadManager} uploadManager
 * @param {string[]} POINT_CELL_COLUMNS - the H3 columns a point upload's SQL source adds
 * @param {number} [waitMs]
 * @returns {Object} a tool definition
 */
export function createUploadedDatasetTool(uploadManager, POINT_CELL_COLUMNS, waitMs = STORE_WAIT_MS) {
    return {
        name: 'get_uploaded_dataset',
        description:
            'Get the files the user uploaded to the map: polygon boundaries, or points such as their own ' +
            'occurrence records. Returns where each file is (`url`: a URL, a path such as /upload/<name>.geojson, ' +
            'or an s3:// parquet file the query server stored); ' +
            'the agent does NOT receive the geometry. ' +
            'A file with a `sql_source` (points, and any file the server stored) is read through it: rows with H3 cell ' +
            'columns h10…h0 (UBIGINT, like the catalog\'s hex columns), which join to any H3-indexed dataset on a shared ' +
            'column such as h10. Read any other boundary in the query tool with ST_Read(url) and use it as an area-of-interest mask. ' +
            'Call this when the user refers to "the uploaded file", "my boundary", "my points", "my observations", ' +
            '"the shape I added", "this area", or asks a question about uploaded data. Returns success:false if nothing is uploaded.',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => {
            await uploadManager.whenStored?.(waitMs);
            const uploads = uploadManager.getUploads();
            const unstored = uploadManager.getUnstored?.() ?? [];
            if (!uploads.length && unstored.length) {
                return JSON.stringify({ success: false, not_queryable: unstored.map(unstoredFile), hint: unstoredHint(unstored) });
            }
            if (!uploads.length) {
                return JSON.stringify({ success: false, error: 'No uploaded dataset. Ask the user to upload a GeoJSON of polygons or points first.' });
            }
            const hints = [];
            if (uploads.some(u => u.stored)) {
                hints.push(
                    "Stored uploads (`stored: true`): the server holds the file as parquet rows that already carry H3 cells. " +
                    "Use its sql_source exactly as given, as a table in FROM or a CTE; never ST_Read it and never recompute its cells. " +
                    "A polygon file has one row per res-10 cell per feature part, with `feature`, `part` and the file's columns but no geometry; " +
                    "a point file has one row per point. Join on h10 and h0: " +
                    "WITH up AS (SELECT DISTINCT h0, h10 FROM <sql_source>) SELECT ... FROM up JOIN data d ON d.h10 = up.h10 AND d.h0 = up.h0. " +
                    "Take DISTINCT cells for the area as a whole, since a cell under two features appears twice. " +
                    "For a coarser dataset join on its resolution's column (h8, say) with DISTINCT, as the cells nest.",
                );
            }
            if (uploads.some(u => u.kind !== 'point' && !u.stored)) {
                hints.push(
                    "Boundaries: read the file with ST_Read in SQL, never inline the geometry. For an H3-indexed dataset, convert the " +
                    "boundary once to cells and JOIN, also on h0, which catalog hex data is partitioned by: " +
                    "WITH parts AS (SELECT UNNEST(ST_Dump(ST_SimplifyPreserveTopology(ST_Union_Agg(geom), 0.0002))).geom AS g FROM ST_Read('<url>')), " +
                    "cells AS (SELECT DISTINCT UNNEST(h3_polygon_wkt_to_cells(ST_AsText(g), <res>)) AS cell FROM parts) " +
                    "SELECT d.* FROM cells JOIN data d ON d.h<res> = cells.cell AND d.h0 = h3_cell_to_parent(cells.cell, 0). " +
                    "Keep the ST_Dump: h3_polygon_wkt_to_cells takes one POLYGON and returns no cells for a MULTIPOLYGON. " +
                    "The 0.0002-degree simplification (about 20 m) changes no cell at res 10 or coarser and makes a detailed boundary fill many times faster. " +
                    "Pick <res> to keep cell counts reasonable (coarser for large areas). " +
                    "Use this hex join, not an exact geometry test, whenever the dataset has H3 columns: it is much faster. " +
                    "Only for a dataset without H3 columns, mask with geometry: " +
                    "WITH aoi AS (SELECT ST_Union_Agg(geom) AS g FROM ST_Read('<url>')) " +
                    "SELECT ... FROM data, aoi WHERE ST_Within(data.geom, aoi.g).",
                );
            }
            if (uploads.some(u => u.kind === 'point' && !u.stored)) {
                hints.push(
                    "Points: use the dataset's sql_source exactly as given, as a table in FROM or a CTE; " +
                    "do not recompute the cells yourself. " +
                    "WITH pts AS (SELECT * FROM <sql_source>) SELECT ... FROM pts JOIN data d ON d.h10 = pts.h10 AND d.h0 = pts.h0. " +
                    "Join on the finest resolution both sides have (h10 for catalog hex data at resolution 10), and always on h0 too, " +
                    "which catalog hex data is partitioned by, so only the partitions the points fall in are read. " +
                    "A coarser join overcounts: a point matches if anything in its larger cell does. " +
                    "Use this hex join, not an exact geometry test (ST_Within against a polygon file): at h10 it gives the same answer " +
                    "in a fraction of the time. " +
                    "To map counts, aggregate by a cell column, e.g. SELECT h8, count(*) AS n FROM <sql_source> GROUP BY h8.",
                );
            }
            if (unstored.length) hints.push(unstoredHint(unstored));
            // the server drops the geometry of a polygon file it stores as cells
            const columns = (u) => (u.stored && u.kind !== 'point' ? u.columns.filter(c => c.name !== 'geometry') : u.columns);
            return JSON.stringify({
                success: true,
                datasets: uploads.map(u => ({
                    url: u.url,
                    display_name: u.displayName,
                    kind: u.kind || 'polygon',
                    geometry_type: u.geometryType,
                    feature_count: u.featureCount,
                    property_keys: u.propertyKeys,
                    ...(u.columns ? { columns: columns(u) } : u.attributes ? { attributes: u.attributes } : {}),
                    ...(u.stored ? { stored: true } : {}),
                    ...(u.sqlSource ? { sql_source: u.sqlSource, cell_columns: POINT_CELL_COLUMNS } : {}),
                })),
                ...(unstored.length ? { not_queryable: unstored.map(unstoredFile) } : {}),
                hint: hints.join(' '),
            });
        },
    };
}

/**
 * Tell the chat and the agent when a file is uploaded, or fails to upload.
 * @param {{ agent: Object, ui: Object, target?: EventTarget }} deps
 */
export function wireUploadNotices({ agent, ui, target = window }) {
    target.addEventListener('geojson-uploaded', (e) => {
        const name = e.detail?.displayName || 'the file';
        const points = e.detail?.kind === 'point';
        ui.addMessage('system', points
            ? `Uploaded "${name}" (${e.detail.featureCount} points) to the map. Ask me anything about these points.`
            : `Uploaded "${name}" to the map. Ask me anything about this area.`);
        agent.messages.push({
            role: 'user',
            content: points
                ? '[The user has uploaded a set of points to the map. Use the get_uploaded_dataset tool to get its ' +
                  'SQL source, with H3 cell columns, when answering questions about these points.]'
                : '[The user has uploaded a polygon boundary to the map. ' +
                  'Use the get_uploaded_dataset tool to find where it is when answering spatial queries about this area.]',
        });
    });
    target.addEventListener('geojson-upload-error', (e) => {
        ui.addMessage('system', `Upload failed: ${e.detail?.message || 'unknown error'}`);
    });
}
