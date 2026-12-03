/** Chrome shared by the public blog pages (masthead links, status blocks, tag chips). */
import { FEED_URL } from './blog-config.js';
import { h, tr } from './blog-render.js';

function applyPlaceholders() {
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        el.setAttribute('placeholder', tr(el.getAttribute('data-i18n-placeholder'), el.getAttribute('placeholder') || ''));
    });
}

export function initBlogChrome(active) {
    applyPlaceholders();
    document.addEventListener('langchange', applyPlaceholders);
    document.querySelectorAll('[data-feed-link]').forEach((a) => a.setAttribute('href', FEED_URL));
    if (!document.querySelector('link[rel="alternate"][type="application/rss+xml"]')) {
        document.head.append(h('link', { rel: 'alternate', type: 'application/rss+xml', title: 'Francesco Ceruzzi — Blog', href: FEED_URL }));
    }
    document.querySelectorAll('[data-blog-nav]').forEach((a) => {
        a.classList.toggle('active', a.getAttribute('data-blog-nav') === active);
        if (a.getAttribute('data-blog-nav') === active) a.setAttribute('aria-current', 'page');
    });
}

/** Loading / empty / error message, optionally with a retry button. */
export function statusBlock(text, { loading = false, retry = null, detail = '' } = {}) {
    const block = h('div', { class: `blog-status${loading ? ' is-loading' : ''}`, role: loading ? 'status' : null },
        h('p', { class: 'blog-status-text' }, h('span', { class: 'syntax-comment' }, '// '), text));
    if (detail && !loading) block.append(h('p', { class: 'blog-status-detail' }, detail));
    if (retry) block.append(h('button', { type: 'button', class: 'btn btn-primary', onclick: retry }, tr('blog.retry', 'retry')));
    return block;
}

export function tagChips(tags, { active = '', base = 'archive.html' } = {}) {
    return h('ul', { class: 'tag-chips', 'aria-label': tr('blog.tags', 'tags') },
        tags.map((t) => h('li', null,
            h('a', { class: `tag-chip${t === active ? ' active' : ''}`, href: `${base}?tag=${encodeURIComponent(t)}` }, `#${t}`))));
}
