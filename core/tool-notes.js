/**
 * tool-notes.js — What a tool's description says in this app
 * (SchmidtDSE/glen#716).
 *
 * A module that only adds buttons registers no tool, so the agent would not
 * know the buttons are there. It adds a note to the tool they belong to:
 *
 *   ctx.addToolNote('query', 'Under each result the user has …');
 *
 * Notes are put in, and tools that need another one are left out, when the
 * agent asks for its tool list. So neither the order of the plugins nor an
 * MCP server that connects late or again makes a difference.
 */

/**
 * Tools the agent is offered only beside another, without which their result
 * is of no use to it. They stay registered, for the page's own calls.
 */
const NEEDS = {
    register_hex_tiles: 'add_hex_tile_layer',
    get_hex_tile_status: 'add_hex_tile_layer',
};

/**
 * Give a tool registry notes, by wrapping its getToolsForLLM.
 * @param {Object} registry - glen-harness's ToolRegistry
 * @returns {(name: string, text: string|((has: (tool: string) => boolean) => ?string)) => void}
 *   adds a note to a tool; a function is asked each time and may give none
 */
export function createToolNotes(registry) {
    const notes = new Map();
    const has = (name) => registry.tools.has(name);
    const list = registry.getToolsForLLM.bind(registry);
    registry.getToolsForLLM = () => list()
        .filter((t) => !NEEDS[t.function.name] || has(NEEDS[t.function.name]))
        .map((t) => {
            const said = (notes.get(t.function.name) || [])
                .map((n) => (typeof n === 'function' ? n(has) : n)).filter(Boolean);
            if (!said.length) return t;
            return { ...t, function: { ...t.function, description: [t.function.description, ...said].filter(Boolean).join('\n\n') } };
        });
    return (name, text) => {
        if (text) notes.set(name, [...(notes.get(name) || []), text]);
    };
}
