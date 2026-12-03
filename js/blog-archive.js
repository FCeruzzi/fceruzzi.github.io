/** Blog archive: all posts grouped by year, with search, tag and year filters. */
import { api } from './blog-api.js';
import { badgeDate, currentLang, h, langBadge, onLangChange, postHref, tr } from './blog-render.js';
import { initBlogChrome, statusBlock } from './blog-common.js';

const listEl = document.getElementById('archiveList');
const filtersEl = document.getElementById('archiveFilters');
const summaryEl = document.getElementById('archiveSummary');
const searchInput = document.getElementById('archiveSearch');

const params = new URLSearchParams(window.location.search);
const filters = {
    q: (params.get('q') || '').trim().slice(0, 100),
    tag: (params.get('tag') || '').trim().toLowerCase(),
    year: (params.get('year') || '').trim(),
};
let posts = null;
let meta = null;
let loading = 0;

function hrefWith(changes) {
    const next = { ...filters, ...changes };
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v) qs.set(k, v);
    const s = qs.toString();
    return s ? `archive.html?${s}` : 'archive.html';
}

/** Every post matching the filters, titles in the site's language when translated. */
async function fetchAll() {
    const all = [];
    const lang = currentLang();
    for (let page = 1; page <= 20; page++) {
        const res = await api.listPosts({ page, limit: 50, q: filters.q, tag: filters.tag, year: filters.year, lang });
        all.push(...res.items);
        if (page >= res.pages) break;
    }
    return all;
}

function renderFilters() {
    filtersEl.replaceChildren();
    if (!meta) return;
    const years = [...new Set(meta.archive.map((a) => a.year))];
    const yearCount = (y) => meta.archive.filter((a) => a.year === y).reduce((s, a) => s + a.count, 0);
    if (years.length) {
        filtersEl.append(h('div', { class: 'filter-row' },
            h('span', { class: 'filter-label syntax-keyword' }, 'year'),
            years.map((y) => h('a', { class: `tag-chip${filters.year === y ? ' active' : ''}`, href: hrefWith({ year: filters.year === y ? '' : y }) }, `${y} `, h('span', { class: 'chip-count' }, String(yearCount(y)))))));
    }
    if (meta.tags.length) {
        filtersEl.append(h('div', { class: 'filter-row' },
            h('span', { class: 'filter-label syntax-keyword' }, tr('blog.tags', 'tags')),
            meta.tags.map((t) => h('a', { class: `tag-chip${filters.tag === t.tag ? ' active' : ''}`, href: hrefWith({ tag: filters.tag === t.tag ? '' : t.tag }) }, `#${t.tag} `, h('span', { class: 'chip-count' }, String(t.count))))));
    }
}

function renderList() {
    listEl.replaceChildren();
    const active = filters.q || filters.tag || filters.year;
    summaryEl.replaceChildren(...[
        h('span', { class: 'syntax-comment' }, `// ${posts.length} ${tr('blog.postsCount', 'posts')}`),
        filters.q ? h('span', { class: 'archive-query' }, ` — ${tr('blog.resultsFor', 'results for')} "${filters.q}"`) : null,
        active ? h('a', { class: 'clear-filters', href: 'archive.html' }, tr('blog.clearFilters', 'clear filters')) : null,
    ].filter(Boolean));
    if (!posts.length) {
        listEl.append(statusBlock(active ? tr('blog.noResults', 'No posts match these filters') : tr('blog.empty', 'No posts yet')));
        return;
    }
    let year = null;
    let group = null;
    for (const p of posts) {
        const y = (p.publishedAt || '').slice(0, 4) || '—';
        if (y !== year) {
            year = y;
            group = h('div', { class: 'archive-group' });
            listEl.append(h('h2', { class: 'archive-year' }, h('span', { class: 'syntax-comment' }, '// '), y), group);
        }
        group.append(h('div', { class: 'archive-row' },
            h('a', { class: 'date-badge', href: postHref(p.slug) }, badgeDate(p.publishedAt)),
            h('a', { class: 'archive-link', href: postHref(p.slug), lang: p.lang }, p.title),
            langBadge(p.lang),
            p.tags.length ? h('span', { class: 'archive-tags' }, p.tags.map((t) => `#${t}`).join(' ')) : null));
    }
}

async function load() {
    const id = ++loading;
    if (!posts) listEl.replaceChildren(statusBlock(tr('blog.loading', 'loading…'), { loading: true }));
    try {
        const [m, p] = await Promise.all([api.meta(), fetchAll()]);
        if (id !== loading) return; // a newer language was chosen meanwhile
        [meta, posts] = [m, p];
        renderFilters();
        renderList();
    } catch (err) {
        if (id !== loading) return;
        console.error(err);
        posts = null;
        listEl.replaceChildren(statusBlock(tr('blog.error', 'Could not load the posts.'), { retry: load, detail: err.message }));
    }
}

if (searchInput) searchInput.value = filters.q;
initBlogChrome('archive');
onLangChange(() => {
    if (posts) {
        renderFilters();
        renderList();
    }
    load(); // titles in the new language
});
load();
