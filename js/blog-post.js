/**
 * Single article page: header, cover, rendered Markdown, TOC, share, prev/next.
 * The version shown is the one in the site's language, or the one a link asks
 * for with ?lang=xx; when it is missing, the article's main language.
 */
import { api, mediaUrl } from './blog-api.js';
import {
    BLOG_LANGS, LANG_ENDONYMS, badgeDate, collectToc, currentLang, enableLightbox, h, langBadge, langName,
    longDate, onLangChange, postHref, renderMarkdown, setPageMeta, tr,
} from './blog-render.js';
import { initBlogChrome, statusBlock, tagChips } from './blog-common.js';

const root = document.getElementById('post');
const params = new URLSearchParams(window.location.search);
const slug = params.get('slug') || '';
// A version asked for by the link (?lang=it); the site's language otherwise.
let linkLang = BLOG_LANGS.includes(params.get('lang')) ? params.get('lang') : null;
let data = null;
let tocObserver = null;
let loading = 0;

const wantedLang = () => linkLang || currentLang();

/** Link to an article, keeping the version asked for by the link. */
function articleHref(s, lang = linkLang) {
    return lang ? `${postHref(s)}&lang=${lang}` : postHref(s);
}

/** The address of the version shown, for sharing: with ?lang= when there are more versions. */
function shareUrl(post) {
    const url = new URL(window.location.href);
    url.hash = '';
    if ((post.langs || []).length > 1) url.searchParams.set('lang', post.lang);
    else url.searchParams.delete('lang');
    return url.href;
}

const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));

/** Note when the language asked for is missing, and links to the other versions. */
function versionsRow(post) {
    const wanted = wantedLang();
    const missing = post.lang !== wanted;
    const others = (post.langs || []).filter((l) => l !== post.lang);
    if (!missing && !others.length) return null;
    return h('div', { class: 'post-versions' },
        missing ? h('p', { class: 'post-lang-note' },
            fill(tr('blog.notInLang', 'Not available in {wanted}: here is the {shown} version'), { wanted: langName(wanted), shown: langName(post.lang) })) : null,
        others.length ? h('p', { class: 'post-also' },
            h('span', { class: 'syntax-comment' }, `// ${tr('blog.alsoIn', 'also available in')}`),
            others.map((l) => h('a', { class: 'post-also-link', href: articleHref(post.slug, l), hreflang: l, lang: l }, LANG_ENDONYMS[l] || l.toUpperCase()))) : null);
}

function metaRow(post) {
    const updated = post.updatedAt && post.publishedAt
        && new Date(post.updatedAt) - new Date(post.publishedAt) > 24 * 3600 * 1000;
    return h('div', { class: 'post-meta' },
        h('span', { class: 'date-badge', title: longDate(post.publishedAt) }, badgeDate(post.publishedAt) || 'DRAFT'),
        h('span', { class: 'post-author' }, post.author),
        h('span', { class: 'post-reading' }, `${post.readingMinutes} ${tr('blog.minRead', 'min read')}`),
        langBadge(post.lang),
        updated ? h('span', { class: 'post-updated' }, `${tr('blog.updated', 'updated')} ${longDate(post.updatedAt)}`) : null);
}

function tocList(entries) {
    return h('ol', { class: 'toc-list' }, entries.map((e) =>
        h('li', { class: `toc-l${e.level}` }, h('a', { href: `#${e.id}`, 'data-toc': e.id }, e.text))));
}

function watchToc(body, links) {
    if (tocObserver) tocObserver.disconnect();
    if (!('IntersectionObserver' in window) || !links.length) return;
    const byId = new Map();
    links.forEach((a) => {
        const id = a.getAttribute('data-toc');
        byId.set(id, [...(byId.get(id) || []), a]);
    });
    tocObserver = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
            if (!en.isIntersecting) return;
            links.forEach((a) => a.classList.remove('active'));
            (byId.get(en.target.id) || []).forEach((a) => a.classList.add('active'));
        });
    }, { rootMargin: '-80px 0px -70% 0px' });
    body.querySelectorAll('h2[id], h3[id]').forEach((hd) => tocObserver.observe(hd));
}

function shareRow(post) {
    const url = shareUrl(post);
    const copyBtn = h('button', { type: 'button', class: 'share-btn' }, tr('blog.copyLink', 'copy link'));
    copyBtn.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(url);
            copyBtn.textContent = tr('blog.copied', 'copied!');
        } catch {
            copyBtn.textContent = url;
        }
        setTimeout(() => { copyBtn.textContent = tr('blog.copyLink', 'copy link'); }, 2000);
    });
    return h('div', { class: 'post-share' },
        h('span', { class: 'share-label syntax-comment' }, `// ${tr('blog.share', 'share')}`),
        copyBtn,
        h('a', { class: 'share-btn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`, target: '_blank', rel: 'noopener noreferrer' }, 'LinkedIn'),
        h('a', { class: 'share-btn', href: `mailto:?subject=${encodeURIComponent(post.title)}&body=${encodeURIComponent(url)}` }, 'email'));
}

function adjacentNav(prev, next) {
    if (!prev && !next) return null;
    const card = (p, label, cls) => (p
        ? h('a', { class: `adjacent-card ${cls}`, href: articleHref(p.slug) }, h('span', { class: 'adjacent-label' }, label), h('span', { class: 'adjacent-title' }, p.title))
        : h('span', { class: `adjacent-card ${cls} is-empty` }));
    return h('nav', { class: 'post-adjacent', 'aria-label': 'posts' },
        card(prev, tr('blog.prev', '← older'), 'is-prev'),
        card(next, tr('blog.next', 'newer →'), 'is-next'));
}

function render() {
    const { post, prev, next } = data;
    const body = h('div', { class: 'prose post-body', id: 'postBody', lang: post.lang });
    body.append(renderMarkdown(post.content));
    // Project Zero's end-of-article mark on the last paragraph (before footnotes)
    const blocks = [...body.children].filter((el) => !el.classList.contains('footnotes'));
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && lastBlock.tagName === 'P') lastBlock.classList.add('has-end-mark');
    const toc = collectToc(body);

    const header = h('header', { class: 'post-header' },
        post.tags.length ? tagChips(post.tags) : null,
        h('h1', { class: 'post-title', lang: post.lang }, post.title),
        metaRow(post),
        versionsRow(post),
        post.summary ? h('p', { class: 'post-lede', lang: post.lang }, post.summary) : null);

    const cover = post.cover
        ? h('figure', { class: 'post-cover' }, h('img', { src: mediaUrl(post.cover), alt: post.coverAlt || '', lang: post.lang, decoding: 'async' }))
        : null;

    const mobileToc = toc.length >= 2
        ? h('details', { class: 'toc-mobile' }, h('summary', null, tr('blog.toc', 'contents')), tocList(toc))
        : null;
    const aside = toc.length >= 2
        ? h('aside', { class: 'post-toc', 'aria-label': tr('blog.toc', 'contents') },
            h('p', { class: 'toc-title syntax-comment' }, `// ${tr('blog.toc', 'contents')}`), tocList(toc))
        : null;

    const article = h('article', { class: `post${aside ? ' has-toc' : ''}` },
        header,
        cover,
        h('div', { class: 'post-layout' }, h('div', { class: 'post-main' }, mobileToc, body), aside),
        h('footer', { class: 'post-footer' },
            post.tags.length ? tagChips(post.tags) : null,
            shareRow(post),
            adjacentNav(prev, next),
            h('a', { class: 'back-link', href: 'index.html' }, tr('blog.back', '← back to the blog'))));

    root.replaceChildren(article);
    enableLightbox(body);
    watchToc(body, [...article.querySelectorAll('[data-toc]')]);

    setPageMeta({
        title: `${post.title} — Francesco Ceruzzi`,
        description: post.summary || '',
        image: post.cover ? new URL(mediaUrl(post.cover), window.location.href).href : '',
        url: shareUrl(post),
        type: 'article',
    });

    if (window.location.hash) {
        const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
        if (target) requestAnimationFrame(() => target.scrollIntoView());
    }
}

async function load() {
    if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        root.replaceChildren(statusBlock(tr('blog.notFound', 'Post not found.')), h('a', { class: 'back-link', href: 'index.html' }, tr('blog.back', '← back to the blog')));
        return;
    }
    const id = ++loading;
    const reload = !!data;
    if (!reload) root.replaceChildren(statusBlock(tr('blog.loading', 'loading…'), { loading: true }));
    try {
        const res = await api.getPost(slug, { lang: wantedLang() });
        if (id !== loading) return; // a newer language was chosen meanwhile
        data = res;
        const y = window.scrollY;
        render();
        if (reload) window.scrollTo(0, y);
    } catch (err) {
        if (id !== loading) return;
        if (err.status === 404) {
            document.title = `${tr('blog.notFound', 'Post not found.')} — Francesco Ceruzzi`;
            root.replaceChildren(statusBlock(tr('blog.notFound', 'Post not found.')), h('a', { class: 'back-link', href: 'index.html' }, tr('blog.back', '← back to the blog')));
        } else {
            console.error(err);
            root.replaceChildren(statusBlock(tr('blog.error', 'Could not load the posts.'), { retry: load, detail: err.message }));
        }
    }
}

initBlogChrome('post');
// The site's language changes the version too: the one asked for by the link no longer counts.
onLangChange(() => {
    if (linkLang) {
        linkLang = null;
        const url = new URL(window.location.href);
        url.searchParams.delete('lang');
        window.history.replaceState(window.history.state, '', url);
    }
    if (data) {
        const y = window.scrollY;
        render(); // labels in the new language at once, then the version
        window.scrollTo(0, y);
    }
    load();
});
load();
