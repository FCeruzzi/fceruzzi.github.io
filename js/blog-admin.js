/**
 * Blog editor: login, post list, Markdown editor with live preview, one tab
 * per language version (EN, IT, FR, DE), scheduled publishing, image uploads,
 * local autosave, .md import/export. On a read-only deployment saving is
 * disabled and Export .md keeps the article.
 */
import { ApiError, api, clearToken, getToken, mediaUrl } from './blog-api.js';
import { badgeDate, h, renderMarkdown } from './blog-render.js';
import { frontMatterToPost, parseFrontMatter, stringifyPost } from './frontmatter.js';
import { initBlogChrome } from './blog-common.js';

const $ = (id) => document.getElementById(id);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const LANGS = ['en', 'it', 'fr', 'de'];
const LANG_NAMES = { en: 'English', it: 'Italian', fr: 'French', de: 'German' };
// Inputs of the language version shown in the active tab, and their fields.
const VERSION_INPUTS = { fTitle: 'title', fSummary: 'summary', fCoverAlt: 'coverAlt', fContent: 'content' };
const state = {
    readOnly: false,
    authEnabled: false,
    loggedIn: false,
    user: null, // { username, needsSetup }
    posts: [],
    current: null, // slug of the post being edited (null = new)
    serverPost: null,
    dirty: false,
    versions: {}, // { en: { title, summary, coverAlt, content }, it: {...}, ... }
    tab: 'en', // language version shown
};

// ---- Utilities ---------------------------------------------------------------

function slugify(input, max = 80) {
    return String(input || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
}

function wordCount(md) {
    return (String(md).match(/[\p{L}\p{N}_'-]+/gu) || []).length;
}

function readingMinutes(md) {
    return Math.max(1, Math.round(wordCount(md) / 220));
}

function timeStr() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function fromLocalInput(v) {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** "3 Dec 2026, 09:00" in the editor's time zone. */
function formatWhen(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

/** draft, scheduled (published with a future date) or published. */
function postState(p) {
    if (p.state) return p.state;
    if (p.status !== 'published' || !p.publishedAt) return 'draft';
    return Date.parse(p.publishedAt) > Date.now() ? 'scheduled' : 'published';
}

function stateLabel(p) {
    const s = postState(p);
    return s === 'scheduled' ? `scheduled for ${formatWhen(p.publishedAt)}` : s;
}

function debounce(fn, ms) {
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
}

const VIEWS = ['loginView', 'setupView', 'passwordView', 'auditView', 'listView', 'editorView'];

function show(view) {
    VIEWS.forEach((v) => { $(v).hidden = v !== view; });
    window.scrollTo(0, 0);
}

function banner(msg, kind = 'info') {
    const b = $('adminBanner');
    if (!msg) {
        b.hidden = true;
        return;
    }
    b.hidden = false;
    b.className = `admin-banner is-${kind}`;
    b.textContent = msg;
}

function setSaveState(msg, isError = false) {
    const el = $('saveState');
    el.textContent = msg;
    el.classList.toggle('is-error', isError);
}

function updateStatus() {
    const el = $('adminStatus');
    const ready = state.loggedIn && state.user && !state.user.needsSetup;
    el.textContent = state.readOnly ? '● read-only (test)'
        : state.loggedIn && state.user ? `● ${state.user.username}` : '● logged out';
    el.className = `admin-status ${state.readOnly ? 'is-ro' : state.loggedIn ? 'is-on' : 'is-off'}`;
    $('logoutBtn').hidden = !state.loggedIn;
    $('passwordBtn').hidden = !ready;
    $('auditBtn').hidden = !ready;
    document.querySelectorAll('[data-username]').forEach((i) => { i.value = state.user ? state.user.username : ''; });
}

/** "5 min", "45 s" (rounded up to the minute beyond one minute). */
function formatWait(seconds) {
    return seconds >= 60 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`;
}

/** The message for a failed auth request, with the waiting time when rate limited. */
function authMessage(err) {
    if (err instanceof ApiError && err.status === 429 && err.retryAfter && err.code !== 'login_paused') {
        return `Too many failed attempts: try again in ${formatWait(err.retryAfter)}.`;
    }
    return err.message;
}

function clearFieldErrors(form) {
    form.querySelectorAll('.field-errors').forEach((ul) => ul.replaceChildren());
    form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
}

/** Server-side field errors ({ field: [messages] }) under the matching inputs. */
function showFieldErrors(form, errors) {
    clearFieldErrors(form);
    for (const [field, messages] of Object.entries(errors || {})) {
        const ul = form.querySelector(`[data-errors-for="${field}"]`);
        const input = form.elements[field];
        if (ul) ul.replaceChildren(...messages.map((m) => h('li', {}, m)));
        if (input) input.setAttribute('aria-invalid', 'true');
    }
}

function signedOut(message = '') {
    clearToken();
    state.loggedIn = false;
    state.user = null;
    state.dirty = false;
    updateStatus();
    show('loginView');
    $('loginError').textContent = message;
    $('loginPassword').value = '';
    ($('loginUsername').value ? $('loginPassword') : $('loginUsername')).focus();
}

/**
 * Returns true if the error was about the session (and handled): expired
 * (401: back to the login, the local draft is kept) or first access not
 * completed (403 setup_required).
 */
function handleAuthError(err) {
    if (!(err instanceof ApiError) || state.readOnly) return false;
    if (err.status === 401) {
        signedOut('Session expired: log in again (your draft is kept locally).');
        return true;
    }
    if (err.status === 403 && err.code === 'setup_required') {
        openSetup();
        return true;
    }
    return false;
}

// ---- Startup / login -----------------------------------------------------------

async function init() {
    try {
        const m = await api.meta();
        state.readOnly = !!m.readOnly;
        state.authEnabled = !!m.authEnabled;
    } catch (err) {
        banner(`Cannot reach the blog API (${err.message}).`, 'error');
        updateStatus();
        show('loginView');
        return;
    }
    if (state.readOnly) {
        banner('Read-only preview: saving and uploads are disabled. Write here, check the preview, then use "Export .md" to keep the article.', 'warn');
        updateStatus();
        await openList();
        return;
    }
    if (getToken()) {
        try {
            const { user } = await api.me();
            await signedIn(user);
            return;
        } catch {
            clearToken();
        }
    }
    updateStatus();
    if (!state.authEnabled) banner('Login is not available yet.', 'warn');
    show('loginView');
    $('loginUsername').focus();
}

async function signedIn(user) {
    state.loggedIn = true;
    state.user = user;
    updateStatus();
    if (user.needsSetup) openSetup();
    else await openList();
}

$('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('loginUsername').value.trim();
    const pw = $('loginPassword').value;
    $('loginError').textContent = '';
    $('loginSubmit').disabled = true;
    try {
        const { user } = await api.login(username, pw);
        banner('');
        await signedIn(user);
    } catch (err) {
        $('loginError').textContent = authMessage(err);
    } finally {
        $('loginPassword').value = '';
        $('loginSubmit').disabled = false;
    }
});

async function logout() {
    if (state.dirty && !window.confirm('Discard unsaved changes? (A local draft is kept.)')) return;
    try {
        await api.logout();
    } catch {
        /* already expired */
    }
    signedOut();
}

$('logoutBtn').addEventListener('click', logout);
$('setupLogout').addEventListener('click', logout);

// ---- First access and password change -----------------------------------------

function openSetup() {
    const form = $('setupForm');
    form.reset();
    clearFieldErrors(form);
    $('setupError').textContent = '';
    updateStatus();
    show('setupView');
    $('setupNew').focus();
}

$('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    $('setupError').textContent = '';
    $('setupSubmit').disabled = true;
    try {
        const res = await api.setup($('setupNew').value, $('setupConfirm').value);
        form.reset();
        clearFieldErrors(form);
        state.user = res.user;
        updateStatus();
        banner(res.message || 'Password set.', 'info');
        await openList();
    } catch (err) {
        if (handleAuthError(err)) return;
        if (err.errors) showFieldErrors(form, err.errors);
        $('setupError').textContent = authMessage(err);
    } finally {
        $('setupSubmit').disabled = false;
    }
});

function openPassword() {
    if (state.dirty && !window.confirm('Leave the editor? Unsaved changes stay in the local draft.')) return;
    state.dirty = false;
    const form = $('passwordForm');
    form.reset();
    clearFieldErrors(form);
    $('passwordError').textContent = '';
    updateStatus();
    show('passwordView');
    $('pwCurrent').focus();
}

$('passwordBtn').addEventListener('click', openPassword);
$('passwordCancel').addEventListener('click', () => openList());

$('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    $('passwordError').textContent = '';
    $('passwordSubmit').disabled = true;
    try {
        const res = await api.changePassword($('pwCurrent').value, $('pwNew').value, $('pwConfirm').value);
        form.reset();
        clearFieldErrors(form);
        banner(`${res.message || 'Password updated.'} Your other sessions were closed.`, 'info');
        await openList();
    } catch (err) {
        if (handleAuthError(err)) return;
        if (err.errors) showFieldErrors(form, err.errors);
        $('passwordError').textContent = authMessage(err);
    } finally {
        $('passwordSubmit').disabled = false;
    }
});

// ---- Audit log --------------------------------------------------------------------

const AUDIT_LABELS = {
    login: 'login',
    login_failed: 'login failed',
    login_paused: 'login paused',
    setup_completed: 'first access completed',
    password_changed: 'password changed',
    password_reset: 'password reset (script)',
    bootstrap: 'account created (script)',
};

function auditTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

async function openAudit() {
    if (state.dirty && !window.confirm('Leave the editor? Unsaved changes stay in the local draft.')) return;
    state.dirty = false;
    show('auditView');
    const box = $('auditList');
    box.replaceChildren(h('p', { class: 'admin-muted' }, 'Loading…'));
    try {
        const { entries } = await api.audit();
        if (!entries.length) {
            box.replaceChildren(h('p', { class: 'admin-muted' }, 'No events yet.'));
            return;
        }
        const rows = entries.map((e) => {
            const bad = e.action === 'login_failed' || e.action === 'login_paused';
            return h('tr', { class: bad ? 'is-alert' : null },
                h('td', { class: 'audit-when' }, auditTime(e.at)),
                h('td', {}, h('span', { class: `audit-action${bad ? ' is-alert' : ''}` }, AUDIT_LABELS[e.action] || e.action)),
                h('td', {}, e.target || e.actor || ''),
                h('td', { class: 'audit-ip' }, e.ip || ''),
                h('td', { class: 'admin-sub' }, e.details || ''));
        });
        box.replaceChildren(h('div', { class: 'admin-table-wrap' },
            h('table', { class: 'admin-table admin-audit' },
                h('thead', {}, h('tr', {}, ['when', 'event', 'account', 'address', 'details'].map((c) => h('th', {}, c)))),
                h('tbody', {}, rows))));
    } catch (err) {
        if (!handleAuthError(err)) box.replaceChildren(h('p', { class: 'admin-error' }, err.message));
    }
}

$('auditBtn').addEventListener('click', openAudit);
$('auditBack').addEventListener('click', () => openList());

// ---- Post list ---------------------------------------------------------------

async function openList() {
    show('listView');
    const list = $('postList');
    list.replaceChildren(h('p', { class: 'admin-muted' }, 'Loading…'));
    try {
        const all = [];
        for (let page = 1; page <= 20; page++) {
            const res = await api.listPosts({ page, limit: 50, status: state.loggedIn ? 'all' : undefined });
            all.push(...res.items);
            if (page >= res.pages) break;
        }
        state.posts = all;
        renderList();
    } catch (err) {
        if (!handleAuthError(err)) list.replaceChildren(h('p', { class: 'admin-error' }, err.message));
    }
}

/** EN IT ... with the main language marked. */
function langCodes(p) {
    const main = p.mainLang || p.lang;
    return h('span', { class: 'lang-list' }, (p.langs && p.langs.length ? p.langs : [main]).map((l) =>
        h('span', { class: `lang-code${l === main ? ' is-main' : ''}`, title: `${LANG_NAMES[l] || l}${l === main ? ' (main language)' : ''}` }, l.toUpperCase())));
}

function renderList() {
    const list = $('postList');
    if (!state.posts.length) {
        list.replaceChildren(h('p', { class: 'admin-muted' }, 'No posts yet: create the first one.'));
        return;
    }
    list.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'admin-table' },
        h('thead', null, h('tr', null, ['status', 'date', 'title', 'languages', ''].map((c) => h('th', null, c)))),
        h('tbody', null, state.posts.map((p) => {
            const st = postState(p);
            return h('tr', null,
                h('td', null, h('span', { class: `status-pill is-${st}` }, st)),
                h('td', { class: 'mono' }, p.publishedAt ? badgeDate(p.publishedAt) : '—',
                    st === 'scheduled' ? h('div', { class: 'admin-sub is-scheduled' }, `appears ${formatWhen(p.publishedAt)}`) : null),
                h('td', null,
                    h('a', { href: '#', lang: p.lang, onclick: (e) => { e.preventDefault(); openEditor(p.slug); } }, p.title),
                    h('div', { class: 'admin-sub' }, `/${p.slug}${p.tags.length ? ' · ' + p.tags.map((t) => `#${t}`).join(' ') : ''}`)),
                h('td', null, langCodes(p)),
                h('td', { class: 'admin-actions' },
                    h('button', { type: 'button', class: 'btn-mini', onclick: () => openEditor(p.slug) }, 'edit'),
                    st === 'published' ? h('a', { class: 'btn-mini', href: `post.html?slug=${encodeURIComponent(p.slug)}`, target: '_blank', rel: 'noopener' }, 'view') : null));
        })))));
}

$('newPostBtn').addEventListener('click', () => openEditor(null));

/**
 * A .md file as one language version plus the shared fields. The language
 * comes from the front matter (lang:) or from the name: slug.it.md is the
 * Italian version of "slug", slug.md the main one.
 */
async function readMdFile(file) {
    if (file.size > 1_000_000) throw new Error('file too large (max 1 MB)');
    const base = file.name.replace(/\.(md|markdown)$/i, '');
    const named = base.match(/^(.+)\.(en|it|fr|de)$/i);
    const { data, content } = parseFrontMatter(await file.text());
    const post = frontMatterToPost({ data, content }, slugify(named ? named[1] : base));
    const fromData = String(data.lang || '').toLowerCase();
    const lang = LANGS.includes(fromData) ? fromData : named ? named[2].toLowerCase() : 'en';
    return { ...post, lang };
}

$('importInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
        const p = await readMdFile(file);
        await openEditor(null, { ...p, translations: { [p.lang]: versionFields(p) } });
        banner(`Imported ${file.name} as the ${LANG_NAMES[p.lang]} version: review it and save.`, 'info');
    } catch (err) {
        banner(`Import failed: ${err.message}`, 'error');
    }
});

// ---- Editor ------------------------------------------------------------------

const emptyVersion = () => ({ title: '', summary: '', coverAlt: '', content: '' });

function versionFields(v) {
    return { title: v.title || '', summary: v.summary || '', coverAlt: v.coverAlt || '', content: v.content || '' };
}

const isEmptyVersion = (v) => !v || Object.values(VERSION_INPUTS).every((k) => !String(v[k] || '').trim());

function mainLangOf(p) {
    if (LANGS.includes(p.mainLang)) return p.mainLang;
    return LANGS.includes(p.lang) ? p.lang : 'en';
}

/** Every language version of a post; the old single-language shape too. */
function versionsOf(p) {
    const out = Object.fromEntries(LANGS.map((l) => [l, emptyVersion()]));
    if (p.translations && typeof p.translations === 'object') {
        for (const l of LANGS) if (p.translations[l]) out[l] = versionFields(p.translations[l]);
    } else if (!isEmptyVersion(p)) {
        out[mainLangOf(p)] = versionFields(p);
    }
    return out;
}

function emptyPost() {
    return { slug: '', publishedAt: '', lang: 'en', author: 'Francesco Ceruzzi', tags: [], cover: '', status: 'draft', translations: {} };
}

function fillForm(p, { tab = null } = {}) {
    const main = mainLangOf(p);
    state.versions = versionsOf(p);
    $('fLang').value = main;
    $('fSlug').value = p.slug || '';
    $('fDate').value = toLocalInput(p.publishedAt);
    $('fAuthor').value = p.author || 'Francesco Ceruzzi';
    $('fTags').value = (p.tags || []).join(', ');
    $('fCover').value = p.cover || '';
    const radio = document.querySelector(`input[name="status"][value="${p.status === 'published' ? 'published' : 'draft'}"]`);
    if (radio) radio.checked = true;
    showTab(LANGS.includes(tab) ? tab : main);
    updateCoverPreview();
    updateDateHint();
}

/** Shows the version of `lang` in the title, summary, alt text and text fields. */
function showTab(lang) {
    state.tab = lang;
    const v = state.versions[lang];
    for (const [id, field] of Object.entries(VERSION_INPUTS)) {
        $(id).value = v[field];
        $(id).setAttribute('lang', lang);
    }
    updateTabs();
    updateSummaryCount();
}

/** Copies the fields of the active tab into its version. */
function syncVersion() {
    const v = state.versions[state.tab];
    for (const [id, field] of Object.entries(VERSION_INPUTS)) v[field] = $(id).value;
}

function updateTabs() {
    const main = $('fLang').value;
    document.querySelectorAll('#langTabs [data-lang]').forEach((b) => {
        const l = b.dataset.lang;
        const filled = !isEmptyVersion(state.versions[l]);
        const active = l === state.tab;
        b.classList.toggle('is-filled', filled);
        b.classList.toggle('is-main', l === main);
        b.setAttribute('aria-selected', String(active));
        b.tabIndex = active ? 0 : -1;
        b.title = `${LANG_NAMES[l]}: ${filled ? 'written' : 'no version'}${l === main ? ' (main language)' : ''}`;
        b.replaceChildren(...[h('span', { class: 'lang-tab-dot', 'aria-hidden': 'true' }), l.toUpperCase(), l === main ? h('small', null, 'main') : null].filter(Boolean));
    });
    const tab = state.tab;
    const empty = isEmptyVersion(state.versions[tab]);
    $('removeVersionBtn').hidden = tab === main || empty;
    $('versionHint').textContent = tab === main
        ? `${LANG_NAMES[tab]} is the main language: readers get this version when theirs is missing. Title and text are required.`
        : empty
            ? `No ${LANG_NAMES[tab]} version yet: ${LANG_NAMES[tab]} readers get the ${LANG_NAMES[main]} one. Write a title and a text to add it.`
            : `${LANG_NAMES[tab]} version: title and text are required. Empty every field (or "remove this version") to have none.`;
}

function currentStatus() {
    return (document.querySelector('input[name="status"]:checked') || {}).value || 'draft';
}

/** Under the date: when readers will see the post. */
function updateDateHint() {
    const el = $('dateHint');
    const iso = fromLocalInput($('fDate').value);
    let text = 'draft: not visible to readers';
    let scheduled = false;
    if (currentStatus() === 'published') {
        scheduled = !!iso && Date.parse(iso) > Date.now();
        text = scheduled ? `scheduled: it will appear on ${formatWhen(iso)}`
            : iso ? 'published: visible to readers' : 'published: visible from when you save';
    }
    el.textContent = text;
    el.classList.toggle('is-scheduled', scheduled);
}

/** The fields the versions share. */
function readShared() {
    return {
        slug: $('fSlug').value.trim(),
        publishedAt: fromLocalInput($('fDate').value),
        lang: $('fLang').value,
        author: $('fAuthor').value.trim(),
        tags: $('fTags').value.split(',').map((s) => s.trim()).filter(Boolean),
        cover: $('fCover').value.trim(),
        status: currentStatus(),
    };
}

/** The post as the API takes it: shared fields plus the versions written. */
function readForm() {
    syncVersion();
    const translations = {};
    for (const l of LANGS) {
        const v = state.versions[l];
        if (!isEmptyVersion(v)) translations[l] = { title: v.title.trim(), summary: v.summary.trim(), coverAlt: v.coverAlt.trim(), content: v.content };
    }
    return { ...readShared(), translations };
}

/** A version half written, or no main version: the tab to look at and why. */
function versionProblem(p) {
    for (const l of LANGS) {
        const v = p.translations[l];
        if (v && (!v.title || !v.content.trim())) {
            return { lang: l, message: `The ${LANG_NAMES[l]} version needs ${v.title ? 'a text' : 'a title'} (or leave all its fields empty).` };
        }
    }
    if (!p.translations[p.lang]) {
        return { lang: p.lang, message: `Write the ${LANG_NAMES[p.lang]} version, or choose another main language.` };
    }
    return null;
}

const draftKey = () => `blogDraft:${state.current || 'new'}`;

function saveLocal() {
    try {
        localStorage.setItem(draftKey(), JSON.stringify({ savedAt: Date.now(), post: readForm(), tab: state.tab }));
        setSaveState(`Draft saved locally at ${timeStr()}`);
    } catch {
        /* storage full or unavailable */
    }
}

function clearLocal(key = draftKey()) {
    try {
        localStorage.removeItem(key);
    } catch {
        /* ignore */
    }
}

function checkLocalDraft(serverPost) {
    const box = $('draftRestore');
    box.hidden = true;
    let d = null;
    try {
        d = JSON.parse(localStorage.getItem(draftKey()) || 'null');
    } catch {
        d = null;
    }
    if (!d || !d.post) return;
    const serverTime = serverPost && serverPost.updatedAt ? Date.parse(serverPost.updatedAt) : 0;
    if (d.savedAt <= serverTime || JSON.stringify(d.post) === JSON.stringify(readForm())) return;
    $('draftRestoreText').textContent = `A local draft from ${new Date(d.savedAt).toLocaleString()} is newer than this version.`;
    box.hidden = false;
    $('draftRestoreBtn').onclick = () => {
        fillForm(d.post, { tab: d.tab });
        box.hidden = true;
        markDirty();
        refresh();
    };
    $('draftDiscardBtn').onclick = () => {
        clearLocal();
        box.hidden = true;
    };
}

/**
 * The post with every version. Signed in: one request (?edit=1). On the
 * read-only preview there is no login, so one request per language.
 */
async function loadEditable(slug) {
    if (state.loggedIn) return (await api.getPost(slug, { auth: true, edit: true })).post;
    const { post } = await api.getPost(slug);
    const translations = { [post.lang]: versionFields(post) };
    for (const l of post.langs || []) {
        if (!translations[l]) translations[l] = versionFields((await api.getPost(slug, { lang: l })).post);
    }
    return { ...post, lang: post.mainLang || post.lang, translations };
}

async function openEditor(slug = null, preset = null) {
    if (state.dirty && !$('editorView').hidden && !window.confirm('Discard unsaved changes? (A local draft is kept.)')) return;
    let post = preset ? { ...emptyPost(), ...preset } : emptyPost();
    if (slug) {
        try {
            post = await loadEditable(slug);
        } catch (err) {
            if (!handleAuthError(err)) banner(err.message, 'error');
            return;
        }
    }
    state.current = slug;
    state.serverPost = slug ? post : null;
    fillForm(post);
    $('fSlugAuto').checked = !slug && !(preset && preset.slug);
    $('deleteBtn').hidden = !slug || state.readOnly;
    $('viewBtn').hidden = !slug || postState(post) !== 'published';
    $('saveBtn').disabled = state.readOnly;
    $('saveBtn').title = state.readOnly ? 'Disabled on the read-only test deployment' : 'Save (Ctrl+S)';
    show('editorView');
    checkLocalDraft(state.serverPost);
    state.dirty = false;
    refresh();
    setSaveState(slug ? `Editing /${slug} — ${stateLabel(post)}` : 'New post — not saved yet');
    $('fTitle').focus();
}

function markDirty() {
    state.dirty = true;
}

const autosave = debounce(saveLocal, 800);
const refresh = () => {
    updatePreview();
    updateStats();
};
const refreshSoon = debounce(refresh, 250);

function onFormInput(e) {
    const t = e && e.target;
    syncVersion();
    const main = $('fLang').value;
    if (t && t.id in VERSION_INPUTS) updateTabs();
    if (t === $('fTitle') && state.tab === main && $('fSlugAuto').checked) $('fSlug').value = slugify($('fTitle').value);
    if (t === $('fLang')) {
        if ($('fSlugAuto').checked) $('fSlug').value = slugify(state.versions[main].title);
        updateTabs();
    }
    if (t === $('fSlug')) $('fSlugAuto').checked = false;
    if (t === $('fSummary')) updateSummaryCount();
    if (t === $('fCover')) updateCoverPreview();
    if (t === $('fDate') || (t && t.name === 'status')) updateDateHint();
    markDirty();
    autosave();
    refreshSoon();
}

$('postForm').addEventListener('input', onFormInput);
$('postForm').addEventListener('change', onFormInput);
$('postForm').addEventListener('submit', (e) => {
    e.preventDefault();
    save();
});

// ---- Language tabs ---------------------------------------------------------------

function selectTab(lang, { focus = false } = {}) {
    syncVersion();
    showTab(lang);
    refresh();
    if (focus) document.querySelector(`#langTabs [data-lang="${lang}"]`).focus();
}

$('langTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang]');
    if (b) selectTab(b.dataset.lang);
});

$('langTabs').addEventListener('keydown', (e) => {
    const i = LANGS.indexOf(state.tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: LANGS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    selectTab(LANGS[(next + LANGS.length) % LANGS.length], { focus: true });
});

$('removeVersionBtn').addEventListener('click', () => {
    const l = state.tab;
    if (!window.confirm(`Remove the ${LANG_NAMES[l]} version? It is deleted from the post when you save.`)) return;
    state.versions[l] = emptyVersion();
    showTab(l);
    markDirty();
    autosave();
    refresh();
});

function updateSummaryCount() {
    $('summaryCount').textContent = `${$('fSummary').value.length}/500`;
}

function updateCoverPreview() {
    const box = $('coverPreview');
    const src = $('fCover').value.trim();
    box.replaceChildren();
    if (src && (src.startsWith('/media/') || src.startsWith('https://'))) box.append(h('img', { src: mediaUrl(src), alt: '' }));
}

function updateStats() {
    const md = $('fContent').value;
    $('editorStats').textContent = `${wordCount(md)} words · ~${readingMinutes(md)} min read · ${md.length.toLocaleString()} chars`;
}

/** Preview of the version in the active tab. */
function updatePreview() {
    const p = readShared();
    const l = state.tab;
    const v = state.versions[l];
    const tags = p.tags.map((t) => slugify(t, 32)).filter(Boolean);
    const scheduled = p.status === 'published' && p.publishedAt && Date.parse(p.publishedAt) > Date.now();
    const content = v.content.replace(/^[ \t]*<!--more-->[ \t]*$/m, '\n<div class="more-marker">feed excerpt ends here</div>\n');
    const body = h('div', { class: 'prose post-body', lang: l });
    body.append(renderMarkdown(content));
    $('previewPane').replaceChildren(h('article', { class: 'post post-preview' },
        h('header', { class: 'post-header' },
            tags.length ? h('ul', { class: 'tag-chips' }, tags.map((t) => h('li', null, h('span', { class: 'tag-chip' }, `#${t}`)))) : null,
            h('h1', { class: 'post-title', lang: l }, v.title || (isEmptyVersion(v) ? `No ${LANG_NAMES[l]} version` : 'Untitled')),
            h('div', { class: 'post-meta' },
                h('span', { class: 'date-badge' }, p.publishedAt ? badgeDate(p.publishedAt) : 'DRAFT'),
                h('span', { class: 'post-author' }, p.author),
                h('span', { class: 'post-reading' }, `${readingMinutes(v.content)} min read`),
                l !== 'en' ? h('span', { class: 'lang-badge' }, l.toUpperCase()) : null,
                scheduled ? h('span', { class: 'status-pill is-scheduled' }, 'scheduled') : null),
            v.summary ? h('p', { class: 'post-lede', lang: l }, v.summary) : null),
        p.cover ? h('figure', { class: 'post-cover' }, h('img', { src: mediaUrl(p.cover), alt: v.coverAlt })) : null,
        body));
}

async function save() {
    if (state.readOnly) {
        banner('Read-only preview: saving is disabled. Use "Export .md" to keep the article.', 'warn');
        return;
    }
    const payload = readForm();
    const problem = versionProblem(payload);
    if (problem) {
        if (problem.lang !== state.tab) selectTab(problem.lang);
        setSaveState(problem.message, true);
        return;
    }
    if (payload.status === 'published' && !payload.publishedAt) payload.publishedAt = new Date().toISOString();
    $('saveBtn').disabled = true;
    setSaveState('Saving…');
    try {
        const res = state.current ? await api.updatePost(state.current, payload) : await api.createPost(payload);
        const post = res.post;
        clearLocal();
        state.current = post.slug;
        state.serverPost = post;
        fillForm(post, { tab: state.tab });
        $('fSlugAuto').checked = false;
        $('deleteBtn').hidden = false;
        $('viewBtn').hidden = postState(post) !== 'published';
        state.dirty = false;
        refresh();
        setSaveState(`Saved at ${timeStr()} — ${stateLabel(post)}`);
    } catch (err) {
        if (!handleAuthError(err)) setSaveState(`Error: ${err.message}`, true);
    } finally {
        $('saveBtn').disabled = state.readOnly;
    }
}

$('deleteBtn').addEventListener('click', async () => {
    const title = state.versions[$('fLang').value].title || state.current;
    if (!state.current || !window.confirm(`Delete "${title}" in every language? This cannot be undone.`)) return;
    try {
        await api.deletePost(state.current);
        clearLocal();
        state.dirty = false;
        banner('Post deleted.', 'info');
        await openList();
    } catch (err) {
        if (!handleAuthError(err)) setSaveState(`Error: ${err.message}`, true);
    }
});

$('backToList').addEventListener('click', async () => {
    if (state.dirty && !window.confirm('Discard unsaved changes? (A local draft is kept.)')) return;
    state.dirty = false;
    await openList();
});

$('viewBtn').addEventListener('click', () => {
    if (!state.current) return;
    const lang = isEmptyVersion(state.versions[state.tab]) ? '' : `&lang=${state.tab}`;
    window.open(`post.html?slug=${encodeURIComponent(state.current)}${lang}`, '_blank', 'noopener');
});

/** Exports the version in the active tab: slug.md (main language) or slug.<lang>.md. */
$('exportBtn').addEventListener('click', () => {
    syncVersion();
    const shared = readShared();
    const l = state.tab;
    const v = state.versions[l];
    if (isEmptyVersion(v)) {
        setSaveState(`The ${LANG_NAMES[l]} version is empty: nothing to export.`, true);
        return;
    }
    const slug = shared.slug || slugify(state.versions[shared.lang].title) || slugify(v.title) || 'untitled';
    const name = l === shared.lang ? `${slug}.md` : `${slug}.${l}.md`;
    const blob = new Blob([stringifyPost({ ...shared, ...v, lang: l, slug })], { type: 'text/markdown;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setSaveState(`Exported ${name}`);
});

/** Imports a .md file into the version of its language; empty shared fields are filled too. */
$('editorImportInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
        const p = await readMdFile(file);
        const l = p.lang;
        syncVersion();
        if (!isEmptyVersion(state.versions[l]) && !window.confirm(`Replace the ${LANG_NAMES[l]} version with ${file.name}?`)) return;
        state.versions[l] = versionFields(p);
        if (!$('fSlug').value.trim() && p.slug) {
            $('fSlug').value = p.slug;
            $('fSlugAuto').checked = false;
        }
        if (!$('fTags').value.trim() && p.tags.length) $('fTags').value = p.tags.join(', ');
        if (!$('fCover').value.trim() && p.cover) $('fCover').value = p.cover;
        if (!$('fDate').value && p.publishedAt) $('fDate').value = toLocalInput(p.publishedAt);
        showTab(l);
        updateCoverPreview();
        updateDateHint();
        markDirty();
        autosave();
        refresh();
        setSaveState(`Imported ${file.name} into the ${LANG_NAMES[l]} version`);
    } catch (err) {
        setSaveState(`Import failed: ${err.message}`, true);
    }
});

// ---- Markdown toolbar ----------------------------------------------------------

const ta = $('fContent');

function afterEdit() {
    ta.focus();
    onFormInput({ target: ta });
}

function surround(before, after = before, placeholder = 'text') {
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const sel = value.slice(s, e) || placeholder;
    ta.setRangeText(before + sel + after, s, e, 'end');
    ta.selectionStart = s + before.length;
    ta.selectionEnd = s + before.length + sel.length;
    afterEdit();
}

function prefixLines(prefix) {
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    const lines = value.slice(lineStart, e).split('\n');
    ta.setRangeText(lines.map((l, i) => (typeof prefix === 'function' ? prefix(i) : prefix) + l).join('\n'), lineStart, e, 'select');
    afterEdit();
}

function insertBlock(text) {
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const before = value.slice(0, s);
    const sep = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    ta.setRangeText(`${sep}${text}\n`, s, e, 'end');
    afterEdit();
}

function insertAtCursor(text) {
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    afterEdit();
}

function replaceInContent(search, replacement, tab = state.tab) {
    if (tab !== state.tab) {
        // The upload started in another language tab: fix the text of that version.
        const v = state.versions[tab];
        if (v.content.includes(search)) {
            v.content = v.content.replace(search, () => replacement);
            markDirty();
            autosave();
            updateTabs();
        }
        return;
    }
    const i = ta.value.indexOf(search);
    if (i === -1) insertAtCursor(replacement);
    else {
        ta.setRangeText(replacement, i, i + search.length, 'preserve');
        afterEdit();
    }
}

const ACTIONS = {
    bold: () => surround('**', '**', 'bold text'),
    italic: () => surround('_', '_', 'italic text'),
    h2: () => prefixLines('## '),
    h3: () => prefixLines('### '),
    link: () => surround('[', '](https://)', 'link text'),
    quote: () => prefixLines('> '),
    code: () => surround('`', '`', 'code'),
    codeblock: () => insertBlock('```java\n// code\n```'),
    ul: () => prefixLines('- '),
    ol: () => prefixLines((i) => `${i + 1}. `),
    table: () => insertBlock('| Column | Column |\n|---|---|\n| value | value |'),
    more: () => insertBlock('<!--more-->'),
    footnote: () => {
        const n = (ta.value.match(/^\[\^\d+\]:/gm) || []).length + 1;
        insertAtCursor(`[^${n}]`);
        ta.value = `${ta.value.replace(/\s*$/, '')}\n\n[^${n}]: Footnote text.\n`;
        afterEdit();
    },
    image: () => $('imageUploadInput').click(),
};

$('mdToolbar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-md]');
    if (btn && ACTIONS[btn.dataset.md]) ACTIONS[btn.dataset.md]();
});

document.addEventListener('keydown', (e) => {
    if ($('editorView').hidden) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
    } else if (mod && document.activeElement === ta && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        ACTIONS.bold();
    } else if (mod && document.activeElement === ta && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        ACTIONS.italic();
    }
});

// ---- Images ----------------------------------------------------------------

async function prepareImage(file) {
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type)) throw new Error('only PNG, JPEG, WebP, GIF or AVIF images are accepted');
    if (file.type === 'image/gif') return file; // keep animations
    let bitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        return file;
    }
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const hgt = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, hgt);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
    if (!blob || blob.type !== 'image/webp') return file;
    if (scale === 1 && blob.size >= file.size) return file;
    return blob;
}

async function uploadImages(files, { cover = false } = {}) {
    if (state.readOnly) {
        banner('Read-only preview: uploads are disabled.', 'warn');
        return;
    }
    for (const file of files) {
        const name = (file.name || 'image').replace(/\.[a-z0-9]+$/i, '').replace(/[[\]()]/g, '');
        const placeholder = `![Uploading ${name}…]()`;
        const tab = state.tab;
        if (!cover) insertAtCursor(placeholder);
        try {
            const blob = await prepareImage(file);
            if (blob.size > MAX_IMAGE_BYTES) throw new Error('image larger than 5 MB');
            const { url } = await api.uploadMedia(blob);
            if (cover) {
                $('fCover').value = url;
                if (!$('fCoverAlt').value && state.tab === tab) $('fCoverAlt').value = name;
                updateCoverPreview();
                onFormInput({ target: $('fCover') });
            } else {
                replaceInContent(placeholder, `![${name}](${url})`, tab);
            }
            setSaveState(`Uploaded ${name}`);
        } catch (err) {
            if (!cover) replaceInContent(placeholder, '', tab);
            if (!handleAuthError(err)) setSaveState(`Upload failed: ${err.message}`, true);
        }
    }
}

$('imageUploadInput').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    uploadImages(files);
});

$('coverUploadInput').addEventListener('change', (e) => {
    const files = [...e.target.files].slice(0, 1);
    e.target.value = '';
    uploadImages(files, { cover: true });
});

ta.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) {
        e.preventDefault();
        ta.classList.add('is-dragover');
    }
});
ta.addEventListener('dragleave', () => ta.classList.remove('is-dragover'));
ta.addEventListener('drop', (e) => {
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    ta.classList.remove('is-dragover');
    if (!files.length) return;
    e.preventDefault();
    uploadImages(files);
});
ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    uploadImages(files);
});

// ---- Mobile tabs + unload guard ----------------------------------------------

$('tabWrite').addEventListener('click', () => {
    $('editorSplit').classList.remove('show-preview');
    $('tabWrite').classList.add('active');
    $('tabPreview').classList.remove('active');
});
$('tabPreview').addEventListener('click', () => {
    refresh();
    $('editorSplit').classList.add('show-preview');
    $('tabPreview').classList.add('active');
    $('tabWrite').classList.remove('active');
});

window.addEventListener('beforeunload', (e) => {
    if (state.dirty && !state.readOnly) {
        e.preventDefault();
        e.returnValue = '';
    }
});

initBlogChrome('admin');
init();
