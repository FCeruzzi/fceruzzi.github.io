/**
 * Shared rendering helpers for the blog pages and the editor preview.
 * Markdown -> HTML with marked, sanitized with DOMPurify, code highlighted
 * with highlight.js (globals loaded from js/vendor/ before this module).
 */
import { mediaUrl } from './blog-api.js';

/* global marked, DOMPurify, hljs */

// ---- i18n bridge (js/i18n.js is a classic script) -------------------------

export function tr(key, fallback = key) {
    if (typeof window.t !== 'function') return fallback;
    const v = window.t(key);
    return v === key ? fallback : v;
}

export function currentLang() {
    return typeof window.getCurrentLang === 'function' ? window.getCurrentLang() : 'en';
}

export function onLangChange(fn) {
    document.addEventListener('langchange', fn);
}

// ---- Small DOM helper (text is always inserted as text, never as HTML) ----

export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) {
        if (c == null || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

// ---- Dates ----------------------------------------------------------------

/** Project Zero style badge date: 2026-NOV-23 (month localized, uppercase). */
export function badgeDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const month = new Intl.DateTimeFormat(currentLang(), { month: 'short', timeZone: 'UTC' })
        .format(d).replace(/\./g, '').toUpperCase();
    return `${d.getUTCFullYear()}-${month}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function longDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat(currentLang(), { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(d);
}

export function postHref(slug, base = '') {
    return `${base}post.html?slug=${encodeURIComponent(slug)}`;
}

// ---- Markdown -------------------------------------------------------------

const markdown = new marked.Marked({ gfm: true, breaks: false });

const PURIFY_CONFIG = {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'object', 'embed', 'link', 'meta', 'base', 'video', 'audio', 'source'],
    FORBID_ATTR: ['style', 'srcset', 'formaction'],
    ALLOW_DATA_ATTR: false,
};

export function slugifyHeading(text) {
    return String(text || '')
        .normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'section';
}

/** [^id] references + "[^id]: text" definitions -> numbered footnotes. */
function extractFootnotes(md, stripUnresolved = false) {
    const defs = new Map();
    const kept = [];
    let fence = false;
    for (const line of String(md).split('\n')) {
        if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
        const m = !fence && line.match(/^\[\^([\w-]{1,40})\]:\s+(.+)$/);
        if (m) defs.set(m[1], m[2]);
        else kept.push(line);
    }
    if (!defs.size && !stripUnresolved) return { body: md, notes: '' };
    const order = [];
    fence = false;
    const replaceRefs = (text) => text.replace(/\[\^([\w-]{1,40})\]/g, (all, id) => {
        if (!defs.has(id)) return stripUnresolved ? '' : all;
        if (!order.includes(id)) order.push(id);
        const n = order.indexOf(id) + 1;
        return `<sup class="fn-ref"><a href="#fn-${id}" id="fnref-${id}">${n}</a></sup>`;
    });
    const body = kept.map((line) => {
        if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
        if (fence) return line;
        // leave inline code spans (e.g. `[^a-z]`) untouched
        return line.split(/(`+[^`]*`+)/).map((seg, i) => (i % 2 ? seg : replaceRefs(seg))).join('');
    }).join('\n');
    const items = order.map((id) => `<li id="fn-${id}">${markdown.parseInline(defs.get(id))} <a href="#fnref-${id}" class="fn-back" aria-label="↩">↩</a></li>`).join('');
    return { body, notes: items ? `<section class="footnotes"><ol>${items}</ol></section>` : '' };
}

function isOnlyImage(p) {
    const nodes = [...p.childNodes].filter((n) => !(n.nodeType === Node.TEXT_NODE && !n.textContent.trim()));
    if (nodes.length !== 1) return null;
    const n = nodes[0];
    if (n.nodeName === 'IMG') return n;
    if (n.nodeName === 'A' && n.children.length === 1 && n.firstElementChild.nodeName === 'IMG' && !n.textContent.trim()) return n.firstElementChild;
    return null;
}

function processImages(root) {
    root.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('src') || '';
        img.setAttribute('src', mediaUrl(src));
        img.setAttribute('loading', 'lazy');
        img.setAttribute('decoding', 'async');
    });
    root.querySelectorAll('p').forEach((p) => {
        const img = isOnlyImage(p);
        if (!img) return;
        const caption = img.getAttribute('title') || img.getAttribute('alt') || '';
        img.removeAttribute('title');
        const figure = document.createElement('figure');
        figure.className = 'post-figure';
        figure.append(img.parentElement.nodeName === 'A' ? img.parentElement : img);
        if (caption) {
            const fc = document.createElement('figcaption');
            fc.textContent = caption;
            figure.append(fc);
        }
        p.replaceWith(figure);
    });
}

function processLinks(root) {
    root.querySelectorAll('a[href]').forEach((a) => {
        const href = a.getAttribute('href');
        if (/^https?:\/\//i.test(href)) {
            try {
                if (new URL(href).host !== window.location.host) {
                    a.setAttribute('target', '_blank');
                    a.setAttribute('rel', 'noopener noreferrer');
                }
            } catch {
                /* leave as is */
            }
        }
    });
}

function processTables(root) {
    root.querySelectorAll('table').forEach((table) => {
        const wrap = document.createElement('div');
        wrap.className = 'table-wrap';
        table.replaceWith(wrap);
        wrap.append(table);
    });
}

function processCode(root) {
    root.querySelectorAll('pre > code').forEach((code) => {
        const pre = code.parentElement;
        const m = (code.className || '').match(/language-([\w+#-]+)/);
        const lang = m ? m[1].toLowerCase() : '';
        if (lang && typeof hljs !== 'undefined' && hljs.getLanguage(lang)) {
            try {
                hljs.highlightElement(code);
            } catch {
                /* keep plain text */
            }
        }
        const copy = h('button', { type: 'button', class: 'code-copy', 'aria-label': tr('blog.copy', 'copy') }, tr('blog.copy', 'copy'));
        copy.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(code.textContent);
                copy.textContent = tr('blog.copied', 'copied!');
            } catch {
                copy.textContent = '✕';
            }
            setTimeout(() => { copy.textContent = tr('blog.copy', 'copy'); }, 1600);
        });
        const block = h('div', { class: 'code-block' },
            h('div', { class: 'code-head' }, h('span', { class: 'code-lang' }, lang || 'text'), copy));
        pre.replaceWith(block);
        block.append(pre);
    });
}

function processHeadings(root) {
    const used = new Set();
    root.querySelectorAll('h2, h3, h4').forEach((hd) => {
        let id = `h-${slugifyHeading(hd.textContent)}`;
        let n = 2;
        while (used.has(id)) id = `h-${slugifyHeading(hd.textContent)}-${n++}`;
        used.add(id);
        hd.id = id;
        if (hd.tagName !== 'H4') {
            hd.append(h('a', { class: 'heading-anchor', href: `#${id}`, 'aria-label': 'link' }, '#'));
        }
    });
}

/**
 * Render Markdown into a sanitized, enhanced DocumentFragment.
 * Used for full articles, feed excerpts and the editor preview.
 */
export function renderMarkdown(md, { headings = true, excerpt = false } = {}) {
    const { body, notes } = extractFootnotes(String(md || ''), excerpt);
    const dirty = markdown.parse(body) + notes;
    const clean = DOMPurify.sanitize(dirty, PURIFY_CONFIG);
    const tpl = document.createElement('template');
    tpl.innerHTML = clean;
    const root = tpl.content;
    processImages(root);
    processLinks(root);
    processTables(root);
    processCode(root);
    if (headings) processHeadings(root);
    return root;
}

/** Table of contents entries for h2/h3 inside a rendered article. */
export function collectToc(container) {
    return [...container.querySelectorAll('h2[id], h3[id]')].map((hd) => ({
        id: hd.id,
        level: hd.tagName === 'H2' ? 2 : 3,
        text: [...hd.childNodes].filter((n) => !(n.nodeType === 1 && n.classList.contains('heading-anchor'))).map((n) => n.textContent).join('').trim(),
    }));
}

// ---- Lightbox for article figures ----------------------------------------

export function enableLightbox(container) {
    container.addEventListener('click', (e) => {
        const img = e.target.closest('.post-figure img');
        if (!img || img.closest('a')) return;
        e.preventDefault();
        const close = () => {
            overlay.remove();
            document.removeEventListener('keydown', onKey);
            img.focus({ preventScroll: true });
        };
        const onKey = (ev) => { if (ev.key === 'Escape') close(); };
        const btn = h('button', { type: 'button', class: 'lightbox-close', 'aria-label': tr('blog.close', 'close') }, '×');
        const overlay = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': img.alt || 'image' },
            h('img', { src: img.currentSrc || img.src, alt: img.alt || '' }), btn);
        overlay.addEventListener('click', close);
        document.addEventListener('keydown', onKey);
        document.body.append(overlay);
        btn.focus();
    });
    container.querySelectorAll('.post-figure img').forEach((img) => {
        if (!img.closest('a')) {
            img.setAttribute('tabindex', '0');
            img.addEventListener('keydown', (e) => { if (e.key === 'Enter') img.click(); });
        }
    });
}

// ---- Document metadata ----------------------------------------------------

function setMetaTag(attr, key, value) {
    let tag = document.head.querySelector(`meta[${attr}="${key}"]`);
    if (!tag) {
        tag = document.createElement('meta');
        tag.setAttribute(attr, key);
        document.head.append(tag);
    }
    tag.setAttribute('content', value);
}

export function setPageMeta({ title, description, image, url, type = 'website' }) {
    if (title) document.title = title;
    if (description) {
        setMetaTag('name', 'description', description);
        setMetaTag('property', 'og:description', description);
    }
    if (title) setMetaTag('property', 'og:title', title);
    if (image) setMetaTag('property', 'og:image', image);
    if (url) setMetaTag('property', 'og:url', url);
    setMetaTag('property', 'og:type', type);
}

// ---- Languages of the articles ----------------------------------------------

export const BLOG_LANGS = ['en', 'it', 'fr', 'de'];

/** Each language in itself, as in the site's language buttons. */
export const LANG_ENDONYMS = { en: 'English', it: 'Italiano', fr: 'Français', de: 'Deutsch' };

/** The name of `code` in the language `inLang` ("inglese", "anglais", "Englisch"). */
export function langName(code, inLang = currentLang()) {
    try {
        return new Intl.DisplayNames([inLang], { type: 'language' }).of(code) || code.toUpperCase();
    } catch {
        return LANG_ENDONYMS[code] || code.toUpperCase();
    }
}

/** A badge when the version shown is not in the reader's language. */
export function langBadge(lang, readerLang = currentLang()) {
    return lang && lang !== readerLang ? h('span', { class: 'lang-badge', title: langName(lang) }, lang.toUpperCase()) : null;
}
