/** Blog home: Project Zero–style feed (title, date badge, author, excerpt, "read more"). */
import { api } from './blog-api.js';
import { badgeDate, currentLang, h, langBadge, onLangChange, postHref, renderMarkdown, tr } from './blog-render.js';
import { initBlogChrome, statusBlock, tagChips } from './blog-common.js';

const feed = document.getElementById('feed');
const pager = document.getElementById('feedPager');
const params = new URLSearchParams(window.location.search);
const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
let data = null;
let loading = 0;

function entry(p) {
    const href = postHref(p.slug);
    const excerpt = h('div', { class: 'prose prose-excerpt', lang: p.lang });
    excerpt.append(renderMarkdown(p.excerpt || p.summary || '', { headings: false, excerpt: true }));
    return h('article', { class: 'post-entry' },
        h('h2', { class: 'post-entry-title', lang: p.lang }, h('a', { href }, p.title)),
        h('div', { class: 'post-meta' },
            h('a', { class: 'date-badge', href, title: p.publishedAt || '' }, badgeDate(p.publishedAt)),
            h('span', { class: 'post-author' }, p.author),
            h('span', { class: 'post-reading' }, `${p.readingMinutes} ${tr('blog.minRead', 'min read')}`),
            langBadge(p.lang)),
        p.tags && p.tags.length ? tagChips(p.tags) : null,
        excerpt,
        h('div', { class: 'read-more-wrap' }, h('a', { class: 'btn-slide', href }, tr('blog.readMore', 'read more →'))));
}

function pageHref(n) {
    return n <= 1 ? 'index.html' : `index.html?page=${n}`;
}

function render() {
    feed.replaceChildren();
    pager.replaceChildren();
    if (!data.items.length) {
        feed.append(statusBlock(page > 1 ? tr('blog.noResults', 'No posts match these filters') : tr('blog.empty', 'No posts yet')));
        if (page > 1) pager.append(h('a', { class: 'giant-link', href: pageHref(1) }, tr('blog.newerPosts', '↑ newer posts')));
        return;
    }
    data.items.forEach((p) => feed.append(entry(p)));
    if (page > 1) pager.append(h('a', { class: 'giant-link', href: pageHref(page - 1) }, tr('blog.newerPosts', '↑ newer posts')));
    if (page < data.pages) pager.append(h('a', { class: 'giant-link', href: pageHref(page + 1) }, tr('blog.olderPosts', 'older posts ↓')));
    pager.append(h('a', { class: 'pager-archive', href: 'archive.html' }, tr('blog.allPosts', 'all posts →')));
}

/** The posts in the site's language (each post falls back to its main language). */
async function load() {
    const id = ++loading;
    if (!data) feed.replaceChildren(statusBlock(tr('blog.loading', 'loading…'), { loading: true }));
    try {
        const res = await api.listPosts({ page, lang: currentLang() });
        if (id !== loading) return; // a newer language was chosen meanwhile
        data = res;
        render();
    } catch (err) {
        if (id !== loading) return;
        console.error(err);
        data = null;
        feed.replaceChildren(statusBlock(tr('blog.error', 'Could not load the posts.'), { retry: load, detail: err.message }));
    }
}

initBlogChrome('latest');
onLangChange(() => {
    if (data) render(); // labels in the new language at once, then the versions
    load();
});
load();
