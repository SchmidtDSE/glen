// @vitest-environment jsdom
// Starting again from the app's defaults: the panel's Reset button and the app's name.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { confirmFresh, guardFreshLink, resetButton } from '../app/link-state.js';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });
const talk = () => { document.body.innerHTML = '<div class="chat-message user">Hi</div>'; };

describe('starting again', () => {
    it('asks first only when there is a conversation to lose', () => {
        const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
        expect(confirmFresh()).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        talk();
        expect(confirmFresh()).toBe(false);
        expect(ask.mock.calls[0][0]).toMatch(/also clears the chat/);
    });

    it('a link stays put on no, and opens in another tab without asking', () => {
        talk();
        const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
        const a = guardFreshLink(document.createElement('a'));
        const click = (init) => { const e = new MouseEvent('click', { cancelable: true, ...init }); a.dispatchEvent(e); return e.defaultPrevented; };
        expect(click()).toBe(true);
        expect(click({ ctrlKey: true })).toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    it('Reset opens the page with none of the reader\'s choices', () => {
        const assign = vi.fn();
        const win = { document, confirm: () => true, location: { href: 'https://a.org/x/?map=5/1/2&app=y&layers=q#data', assign } };
        const btn = resetButton({ createElement: (t) => document.createElement(t), defaultView: win });
        btn.click();
        expect(assign).toHaveBeenCalledWith('https://a.org/x/?app=y');
    });
});
