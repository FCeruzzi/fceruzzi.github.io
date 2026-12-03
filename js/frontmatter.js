/**
 * Minimal front matter (YAML subset) parser/serializer for blog articles,
 * used by the editor's .md import/export. Supported syntax:
 *
 *   ---
 *   title: "Quoted or bare string"
 *   tags: [web, "secure coding"]
 *   date: 2026-11-20
 *   ---
 *   Markdown body...
 */

const FIELD_ALIASES = { date: 'publishedAt', published: 'publishedAt', cover_alt: 'coverAlt', 'cover-alt': 'coverAlt' };

function parseScalar(raw) {
    const v = raw.trim();
    if (v === '') return '';
    if (v.startsWith('"')) {
        try {
            return JSON.parse(v);
        } catch {
            throw new Error(`Invalid double-quoted string: ${v}`);
        }
    }
    if (v.startsWith("'")) {
        if (!v.endsWith("'") || v.length < 2) throw new Error(`Invalid single-quoted string: ${v}`);
        return v.slice(1, -1).replace(/''/g, "'");
    }
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (v === 'null' || v === '~') return null;
    return v.replace(/\s+#.*$/, '');
}

function splitInlineList(inner) {
    const items = [];
    let cur = '';
    let quote = null;
    for (let i = 0; i < inner.length; i++) {
        const c = inner[i];
        if (quote) {
            cur += c;
            if (c === '\\' && quote === '"' && i + 1 < inner.length) {
                cur += inner[++i];
            } else if (c === quote) {
                quote = null;
            }
        } else if (c === '"' || c === "'") {
            quote = c;
            cur += c;
        } else if (c === ',') {
            items.push(cur);
            cur = '';
        } else {
            cur += c;
        }
    }
    if (cur.trim() !== '') items.push(cur);
    return items.map(parseScalar).filter((x) => x !== '' && x != null).map(String);
}

function parseValue(raw) {
    const v = raw.trim();
    if (v.startsWith('[')) {
        if (!v.endsWith(']')) throw new Error(`Unterminated list: ${v}`);
        return splitInlineList(v.slice(1, -1));
    }
    return parseScalar(v);
}

/**
 * Parse a Markdown document with optional front matter.
 * Returns { data, content } where data keys are normalized (date -> publishedAt).
 */
export function parseFrontMatter(text) {
    const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    if (!src.startsWith('---\n')) return { data: {}, content: src };
    const end = src.indexOf('\n---', 4);
    if (end === -1) throw new Error('Front matter is not closed with ---');
    const header = src.slice(4, end);
    let body = src.slice(end + 4);
    body = body.replace(/^[^\n]*\n/, ''); // rest of the closing --- line
    const data = {};
    let pendingKey = null;
    for (const line of header.split('\n')) {
        if (!line.trim() || line.trim().startsWith('#')) continue;
        const item = line.match(/^\s+-\s+(.*)$/);
        if (item && pendingKey) {
            data[pendingKey] = [...(Array.isArray(data[pendingKey]) ? data[pendingKey] : []), String(parseScalar(item[1]))];
            continue;
        }
        const m = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
        if (!m) throw new Error(`Cannot parse front matter line: ${line}`);
        const key = FIELD_ALIASES[m[1]] || m[1];
        if (m[2].trim() === '') {
            pendingKey = key;
            data[key] = [];
            continue;
        }
        pendingKey = null;
        data[key] = parseValue(m[2]);
    }
    return { data, content: body.replace(/^\n+/, '') };
}

function q(s) {
    return JSON.stringify(String(s ?? ''));
}

function exportDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const s = d.toISOString();
    return s.endsWith('T00:00:00.000Z') ? s.slice(0, 10) : s;
}

/** Serialize a post (API shape) to a .md document with front matter. */
export function stringifyPost(post) {
    const lines = ['---'];
    lines.push(`title: ${q(post.title)}`);
    if (post.slug) lines.push(`slug: ${post.slug}`);
    const date = exportDate(post.publishedAt);
    if (date) lines.push(`date: ${date}`);
    lines.push(`author: ${q(post.author || 'Francesco Ceruzzi')}`);
    lines.push(`tags: [${(post.tags || []).map(q).join(', ')}]`);
    if (post.summary) lines.push(`summary: ${q(post.summary)}`);
    if (post.cover) lines.push(`cover: ${q(post.cover)}`);
    if (post.coverAlt) lines.push(`coverAlt: ${q(post.coverAlt)}`);
    lines.push(`lang: ${post.lang || 'en'}`);
    lines.push(`status: ${post.status || 'draft'}`);
    lines.push('---', '');
    return lines.join('\n') + String(post.content || '').replace(/\s*$/, '\n');
}

/** Convert parsed front matter into an editor/API payload. */
export function frontMatterToPost({ data, content }, fallbackSlug = '') {
    const tags = Array.isArray(data.tags) ? data.tags : (typeof data.tags === 'string' ? data.tags.split(',') : []);
    return {
        title: data.title != null ? String(data.title) : '',
        slug: data.slug != null ? String(data.slug) : fallbackSlug,
        publishedAt: data.publishedAt ? String(data.publishedAt) : '',
        author: data.author != null ? String(data.author) : 'Francesco Ceruzzi',
        tags: tags.map((t) => String(t).trim()).filter(Boolean),
        summary: data.summary != null ? String(data.summary) : '',
        cover: data.cover != null ? String(data.cover) : '',
        coverAlt: data.coverAlt != null ? String(data.coverAlt) : '',
        lang: data.lang ? String(data.lang) : 'en',
        status: data.status ? String(data.status) : 'published',
        content,
    };
}
