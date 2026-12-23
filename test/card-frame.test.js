// @vitest-environment jsdom
/**
 * The one card around every figure (SchmidtDSE/glen#669, step 2): the
 * report's cards and the Charts section's are built by card-frame.js, with
 * the same head, states and enlarge dialog.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CardFrame, openEnlarged, ENLARGE_TYPES } from '../app/card-frame.js';
import { loadReport } from '../app/report-config.js';
import { Report } from '../app/report.js';
import { ChartRenderer } from '../app/chart-renderer.js';

beforeEach(() => {
    document.body.innerHTML = '<div id="pane"></div>';
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new Event('close')); };
});

describe('the card frame', () => {
    it('builds the head, subtitle, body, note and status, leaving out what is empty', () => {
        const f = new CardFrame(document, { type: 'bar', title: 'Area', note: 'From PAD-US', className: 'chart-card' });
        expect(f.el.tagName).toBe('FIGURE');
        expect([...f.el.classList]).toEqual(['report-card', 'report-card--bar', 'chart-card']);
        expect([...f.el.children].map(e => e.className)).toEqual(['report-card-head', 'report-card-subtitle', 'report-card-body', 'report-card-note', 'report-card-status']);
        expect(f.titleEl.textContent).toBe('Area');
        expect(f.subtitleEl.hidden).toBe(true);
        expect(f.noteEl.hidden).toBe(false);
        // no title and no buttons: no head
        expect(new CardFrame(document, { type: 'number' }).head.hidden).toBe(true);
    });

    it('offers only the buttons asked for, each calling back', () => {
        const onEnlarge = vi.fn(), onFold = vi.fn(), onRemove = vi.fn();
        const f = new CardFrame(document, { title: 'T', onEnlarge, onFold, onRemove });
        f.el.querySelector('.report-card-enlarge').click();
        f.el.querySelector('.report-card-fold').click();
        f.el.querySelector('.report-card-remove').click();
        expect(onEnlarge).toHaveBeenCalled();
        expect(onFold).toHaveBeenCalledWith(true);   // open now, so the click folds it
        expect(onRemove).toHaveBeenCalled();
        expect(new CardFrame(document, { title: 'T' }).actions.children).toHaveLength(0);
    });

    it('shows a message while there is no figure, and a status line over one kept', () => {
        const f = new CardFrame(document, { title: 'T', onEnlarge: () => {} });
        f.setBusy(true);
        f.message('Loading…');
        expect(f.el.getAttribute('aria-busy')).toBe('true');
        expect(f.body.querySelector('.report-card-empty').textContent).toBe('Loading…');
        expect(f.enlargeButton.hidden).toBe(true);

        f.body.replaceChildren(document.createElement('svg'));
        f.canEnlarge(true);
        f.setStatus({ loading: true });
        expect(f.statusEl.textContent).toBe('Updating…');
        expect(f.el.classList.contains('report-card--loading')).toBe(true);
        expect(f.body.children).toHaveLength(1);   // the figure stays, dimmed
        f.setStatus({ error: 'boom' });
        expect(f.statusEl.textContent).toBe('boom');
        expect(f.statusEl.classList.contains('report-card-status--error')).toBe(true);
        expect(f.el.getAttribute('aria-busy')).toBe('false');
        f.setStatus({ loading: true, first: true });
        expect(f.statusEl.textContent).toBe('Loading…');
        expect(f.body.children).toHaveLength(0);
    });

    it('folds to its head, and keeps its states across a new type', () => {
        const f = new CardFrame(document, { type: 'bar', title: 'T', onFold: () => {} });
        f.setFolded(true);
        expect(f.el.classList.contains('report-card--folded')).toBe(true);
        expect(f.foldButton.getAttribute('aria-expanded')).toBe('false');
        f.setType('line');
        expect([...f.el.classList]).toEqual(['report-card', 'report-card--line', 'report-card--folded']);
    });

    it('enlarges a figure in a dialog that removes itself on closing', () => {
        const draw = vi.fn(() => document.createElement('svg'));
        const dialog = openEnlarged(document, { title: 'Big', draw });
        expect(dialog.classList.contains('report-card-dialog')).toBe(true);
        expect(dialog.querySelector('.report-card-title').textContent).toBe('Big');
        expect(draw.mock.calls[0][0].width).toBeGreaterThan(300);
        expect(dialog.querySelector('.report-card-dialog-body svg')).not.toBe(null);
        dialog.querySelector('.report-card-close').click();
        expect(document.querySelector('dialog')).toBe(null);
    });

    it('names the chart types worth enlarging', () => {
        expect([...ENLARGE_TYPES].sort()).toEqual(['bar', 'histogram', 'line', 'scatter', 'strip']);
    });
});

describe('the report and the Charts section share it', () => {
    it('gives a report\'s bar card an enlarge button once it draws, and none to a number', async () => {
        const spec = await loadReport({
            sections: [{ id: 's', queries: { a: 'A' }, cards: [
                { type: 'number', query: 'a', field: 'n', label: 'Total' },
                { type: 'bar', query: 'a', title: 'By kind', category: 'k', series: [{ field: 'n', label: 'Area' }] },
            ] }],
        }, { base: 'https://app.test/' });
        let resolve;
        const query = vi.fn(() => new Promise(r => { resolve = r; }));
        const report = new Report({ spec, query, pane: document.getElementById('pane') });
        await report.start();
        const bar = document.querySelector('.report-card--bar');
        expect(document.querySelector('.report-card--number .report-card-enlarge')).toBe(null);
        expect(bar.querySelector('.report-card-enlarge').hidden).toBe(true);   // nothing drawn yet

        resolve([{ k: 'a', n: 3 }, { k: 'b', n: 5 }]);
        await vi.waitFor(() => expect(bar.querySelector('.report-card-enlarge').hidden).toBe(false));
        bar.querySelector('.report-card-enlarge').click();
        const dialog = document.querySelector('dialog.report-card-dialog');
        expect(dialog.querySelector('.report-card-title').textContent).toBe('By kind');
        expect(dialog.querySelector('.report-card-dialog-body svg')).not.toBe(null);
    });

    it('builds a chart\'s card the same way, with its placement\'s buttons', async () => {
        const mount = document.getElementById('pane');
        const cr = new ChartRenderer({ doc: document, mount });
        await cr.render({ chart_type: 'bar', x: 'k', y: 'n', title: 'Chart' }, [{ k: 'a', n: 1 }]);
        const card = mount.querySelector('.chart-card');
        expect(card.tagName).toBe('FIGURE');
        expect(card.classList.contains('report-card')).toBe(true);
        expect(card.querySelector('.report-card-head .report-card-title').textContent).toBe('Chart');
        expect([...card.querySelectorAll('.report-card-actions button')].map(b => b.className))
            .toEqual(['report-card-enlarge', 'report-card-fold', 'report-card-remove']);
        card.querySelector('.report-card-enlarge').click();
        expect(document.querySelector('dialog.report-card-dialog .report-card-dialog-body svg')).not.toBe(null);
    });
});
