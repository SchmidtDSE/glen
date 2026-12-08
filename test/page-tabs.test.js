// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resolvePages, isMarkdownFile, pageHtml, tabForHash, addPagePanes, mountPages } from '../app/page-tabs.js';
import { panelSection, SECTION } from '../app/panel-sections.js';
import { sidebarTabs, openingTab } from '../app/sidebar-tabs.js';
import { markdownRenderer } from '../core/boot.js';

const tick = () => new Promise(r => setTimeout(r, 0));

/** The app's pages as sidebar tabs (SchmidtDSE/glen#572). */
describe('resolvePages', () => {
    it('gives each page an id from its label, and a tab name that no view has', () => {
        const pages = resolvePages([
            { label: 'About', file: 'about.md' },
            { id: 'methods', label: 'How the scores work', markdown: '# M' },
            { label: 'Data sources', sources: true },
        ]);
        expect(pages.map(p => [p.id, p.tab, p.label])).toEqual([
            ['about', 'page-about', 'About'],
            ['methods', 'page-methods', 'How the scores work'],
            ['data-sources', 'page-data-sources', 'Data sources'],
        ]);
        expect(pages[0].file).toBe('about.md');
        expect(pages[1].markdown).toBe('# M');
        expect(pages[2].sources).toBe(true);
        expect(pages[0].sources).toBe(false);
    });

    it('drops a page with no label or a repeated id, and anything not a list', () => {
        expect(resolvePages([{ file: 'x.md' }, { label: ' ' }, { label: 'About' }, { label: 'about' }]).map(p => p.id)).toEqual(['about']);
        expect(resolvePages(null)).toEqual([]);
        expect(resolvePages({ label: 'About' })).toEqual([]);
    });
});

describe('page content', () => {
    const md = async () => (text) => `<md>${text}</md>`;
    const loadText = async (f) => `text of ${f}`;

    it('tells markdown files by their extension', () => {
        expect(isMarkdownFile('about.md')).toBe(true);
        expect(isMarkdownFile('docs/Methods.MARKDOWN?v=2')).toBe(true);
        expect(isMarkdownFile('about.html')).toBe(false);
    });

    it('renders markdown, inline or from a file, and keeps HTML as written', async () => {
        expect(await pageHtml({ markdown: '# Hi' }, { loadText, markdown: md })).toBe('<md># Hi</md>');
        expect(await pageHtml({ file: 'about.md' }, { loadText, markdown: md })).toBe('<md>text of about.md</md>');
        expect(await pageHtml({ file: 'about.html' }, { loadText, markdown: md })).toBe('text of about.html');
        expect(await pageHtml({ html: '<p>x</p>', markdown: 'ignored' }, { loadText, markdown: md })).toBe('<p>x</p>');
    });

    it('adds the sources list to a page that asks for it, and loads no markdown for a page without any', async () => {
        const markdown = vi.fn(md);
        const html = await pageHtml({ sources: true }, { loadText, markdown, sources: () => '<ol>list</ol>' });
        expect(html).toBe('<div class="page-sources"><ol>list</ol></div>');
        expect(markdown).not.toHaveBeenCalled();
    });
});

describe('tabForHash', () => {
    const pages = resolvePages([{ label: 'About' }, { label: 'Sources', sources: true }]);
    it('opens a page by its id, and #data opens the page with the sources list', () => {
        expect(tabForHash('#about', pages)).toBe('page-about');
        expect(tabForHash('#data', pages)).toBe('page-sources');
        expect(tabForHash('#data', resolvePages([{ label: 'About' }]))).toBe(null);
        expect(tabForHash('#other', pages)).toBe(null);
        expect(tabForHash('', pages)).toBe(null);
    });
});

describe('page tabs in the sidebar', () => {
    let sidebar, pane, pages;
    function build({ chat = true, labels, list = [{ label: 'About', markdown: '# About' }, { label: 'Data', sources: true }] } = {}) {
        document.body.innerHTML = '<aside id="sidebar"><div id="sidebar-header"></div>'
            + '<div id="sidebar-layers-pane"><div class="menu-header"></div></div></aside>';
        sidebar = document.getElementById('sidebar');
        pane = document.getElementById('sidebar-layers-pane');
        panelSection(pane, SECTION.MAP, { title: 'Basemap' });
        panelSection(pane, SECTION.LAYERS, { title: 'Layers' });
        pages = resolvePages(list);
        addPagePanes(sidebar, pages, pane);
        return sidebarTabs(sidebar, { chat, labels, pages });
    }
    const tab = name => document.querySelector(`.sidebar-tab[data-tab="${name}"]`);
    const shown = () => [...document.querySelectorAll('.sidebar-tab:not([hidden])')].map(b => b.textContent);
    let mounted = [];
    const mount = (...args) => { const m = mountPages(...args); mounted.push(m); return m; };
    beforeEach(() => {
        mounted.forEach(m => m.stop());
        mounted = [];
        localStorage.clear();
        history.replaceState(null, '', '/app/');
    });

    it('puts a tab for each page after the others, with an empty pane hidden until it opens', () => {
        const tabs = build();
        expect(shown()).toEqual(['Layers', 'Chat', 'About', 'Data']);
        const about = document.getElementById('sidebar-page-about');
        expect(about.previousElementSibling).toBe(pane);
        expect(about.getAttribute('role')).toBe('tabpanel');
        expect(about.hidden).toBe(true);
        tabs.setTab('page-about', { chosen: true });
        expect(document.body.dataset.tab).toBe('page-about');
        expect(about.hidden).toBe(false);
        expect(document.getElementById('sidebar-page-data').hidden).toBe(true);
        expect(pane._glenViews.covered).toBe(true);
        tabs.setTab('layers', { chosen: true });
        expect(about.hidden).toBe(true);
        expect(pane._glenViews.covered).toBe(false);
    });

    it('takes the app\'s own labels for any tab', () => {
        build({ labels: { layers: 'Map layers', chat: 'Ask', 'page-about': 'About the app', table: 7 } });
        expect([...document.querySelectorAll('.sidebar-tab')].map(b => b.textContent))
            .toEqual(['Map layers', 'Report', 'Table', 'Ask', 'About the app', 'Data']);
    });

    it('reopens the page the visitor last chose', () => {
        build().setTab('page-data', { chosen: true });
        expect(build().active).toBe('page-data');
        expect(openingTab({ stored: 'page-gone', chat: false, view: 'layers', pages: ['page-data'] })).toBe('layers');
    });

    it('stays on a page when the panel changes view by itself', () => {
        const tabs = build({ chat: false });
        tabs.setTab('page-about');
        pane._glenViews.setView('layers');
        expect(tabs.active).toBe('page-about');
    });

    it('fills a page the first time it opens, once, and shows it busy meanwhile', async () => {
        const tabs = build();
        const loadText = vi.fn();
        const markdown = vi.fn(async () => (t) => `<h1>${t.slice(2)}</h1>`);
        mount(pages, { tabs, deps: { loadText, markdown, sources: () => '<ol class="ds-list"></ol>' } });
        const about = document.getElementById('sidebar-page-about');
        expect(about.innerHTML).toBe('');
        tabs.setTab('page-about', { chosen: true });
        expect(about.getAttribute('aria-busy')).toBe('true');
        await Promise.resolve();
        expect(tab('page-about').classList.contains('is-busy')).toBe(true);
        await tick(); await tick();
        expect(about.querySelector('article.page-body h1').textContent).toBe('About');
        expect(about.hasAttribute('aria-busy')).toBe(false);
        tabs.setTab('layers'); tabs.setTab('page-about');
        await tick();
        expect(markdown).toHaveBeenCalledTimes(1);
        expect(loadText).not.toHaveBeenCalled();
    });

    it('fills the page it opens on, and opens a page named by the link\'s fragment', async () => {
        history.replaceState(null, '', '/app/?map=1#data');
        const tabs = build();
        mount(pages, { tabs, deps: { loadText: vi.fn(), markdown: vi.fn(), sources: () => '<ol class="ds-list"></ol>' } });
        expect(tabs.active).toBe('page-data');
        expect(location.hash).toBe('');
        expect(location.search).toBe('?map=1');
        await tick(); await tick();
        expect(document.querySelector('#sidebar-page-data .page-sources .ds-list')).not.toBe(null);
        location.hash = '#about';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        expect(tabs.active).toBe('page-about');
    });

    it('says so when a page cannot be loaded, and tries again on the next open', async () => {
        const tabs = build({ list: [{ label: 'About', file: 'about.md' }] });
        const loadText = vi.fn().mockRejectedValueOnce(new Error('about.md: HTTP 404')).mockResolvedValue('# Back');
        mount(pages, { tabs, deps: { loadText, markdown: async () => (t) => `<p>${t}</p>` } });
        tabs.setTab('page-about');
        await tick(); await tick();
        const about = document.getElementById('sidebar-page-about');
        expect(about.querySelector('.page-error').textContent).toBe('This page could not be loaded (about.md: HTTP 404).');
        tabs.setTab('layers'); tabs.setTab('page-about');
        await tick(); await tick();
        expect(about.querySelector('.page-body p').textContent).toBe('# Back');
    });
});

describe('markdownRenderer', () => {
    it('uses the page\'s marked when it has one', async () => {
        const win = { marked: { parse: (t) => `<b>${t}</b>` } };
        const chatDeps = vi.fn();
        const render = await markdownRenderer({ chatDeps }, { win })();
        expect(render('x')).toBe('<b>x</b>');
        expect(chatDeps).not.toHaveBeenCalled();
    });

    it('loads only marked, from the harness\'s pinned list, once', async () => {
        const win = {};
        const add = vi.fn(async (scripts) => { win.marked = { parse: (t) => t.toUpperCase() }; return scripts; });
        const chatDeps = vi.fn(async () => ({ CHAT_SCRIPTS: [{ global: 'marked', src: 'm.js' }, { global: 'DOMPurify', src: 'p.js' }] }));
        const get = markdownRenderer({ chatDeps }, { win, add });
        const [a, b] = await Promise.all([get(), get()]);
        expect(a('x')).toBe('X');
        expect(a).toBe(b);
        expect(chatDeps).toHaveBeenCalledTimes(1);
        expect(add.mock.calls[0][0].map(s => s.src)).toEqual(['m.js']);
    });

    it('fails when marked did not load, and tries again next time', async () => {
        const win = {};
        const add = vi.fn(async () => {});
        const get = markdownRenderer({ chatDeps: async () => ({ CHAT_SCRIPTS: [{ global: 'marked' }] }) }, { win, add });
        await expect(get()).rejects.toThrow('the markdown library did not load');
        await expect(get()).rejects.toThrow();
        expect(add).toHaveBeenCalledTimes(2);
    });
});
