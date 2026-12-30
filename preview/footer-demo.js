/**
 * footer-demo.js — Shows every control the chat footer can hold, for the
 * preview's footer variant. A preview has no model service, and New chat waits
 * for a conversation, so neither the menus nor the broom would show otherwise.
 * The menus open and take a pick, but there is no model behind them.
 */
function fill(select, names) {
    select.replaceChildren(...names.map((name) => {
        const option = select.ownerDocument.createElement('option');
        option.value = name;
        option.textContent = name;
        return option;
    }));
    select.style.display = '';
}

export default {
    name: 'footer-demo',
    setup(ctx) {
        ctx.onReady(() => {
            // A pick stays in the menu; the chat never hears of a model that is not there.
            document.getElementById('chat-footer-right').addEventListener('change', (e) => e.stopPropagation(), true);
            fill(document.getElementById('model-selector'), ['deepseek-v4-flash (NRP)', 'qwen4', 'nemotron-3.5']);
            fill(document.getElementById('reasoning-effort'), ['🧠 low', '🧠 medium', '🧠 high']);
            document.getElementById('reasoning-btn').style.display = 'none';
            document.getElementById('new-chat-btn').hidden = false;
        });
    },
};
