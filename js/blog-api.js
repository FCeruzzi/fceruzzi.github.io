/** Small client for the blog API. */
import { API_ORIGIN } from './blog-config.js';

// The session token lives in sessionStorage: like a session cookie it is gone
// when the tab closes, and the server ends it after 30 minutes of inactivity.
const TOKEN_KEY = 'blogAdminToken';
// The recognized-device code (90 days): with it the login skips the account
// lockout and the global pause. Alone it opens nothing, the password is needed.
const DEVICE_KEY = 'blogAdminDevice';
const CODE_RE = /^[A-Za-z0-9_-]{43}$/;

let memoryToken = null; // when storage is unavailable

export class ApiError extends Error {
    constructor(status, code, message, details = {}) {
        super(message || code);
        this.status = status;
        this.code = code;
        /** Field errors ({ field: [messages] }) for invalid_input. */
        this.errors = details.errors || null;
        /** Seconds to wait, for 429 answers. */
        this.retryAfter = Number(details.retryAfter) || 0;
    }
}

export function getToken() {
    try {
        const token = sessionStorage.getItem(TOKEN_KEY);
        if (token && CODE_RE.test(token)) return token;
        if (token) sessionStorage.removeItem(TOKEN_KEY);
        return null;
    } catch {
        return memoryToken;
    }
}

export function setToken(token) {
    memoryToken = token;
    try {
        sessionStorage.setItem(TOKEN_KEY, token);
    } catch {
        /* storage unavailable: the session lasts until reload */
    }
}

export function clearToken() {
    memoryToken = null;
    try {
        sessionStorage.removeItem(TOKEN_KEY);
    } catch {
        /* ignore */
    }
}

function getDevice() {
    try {
        const code = localStorage.getItem(DEVICE_KEY);
        return code && CODE_RE.test(code) ? code : '';
    } catch {
        return '';
    }
}

function setDevice(code) {
    try {
        if (code && CODE_RE.test(code)) localStorage.setItem(DEVICE_KEY, code);
    } catch {
        /* storage unavailable: this browser just isn't recognized */
    }
}

async function request(path, { method = 'GET', body, headers = {}, auth = false } = {}) {
    const h = new Headers(headers);
    if (auth) {
        const token = getToken();
        if (token) h.set('Authorization', `Bearer ${token}`);
    }
    let payload = body;
    if (body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
        payload = JSON.stringify(body);
        h.set('Content-Type', 'application/json');
    }
    let res;
    try {
        res = await fetch(API_ORIGIN + path, { method, headers: h, body: payload, credentials: 'omit', cache: 'no-cache' });
    } catch {
        throw new ApiError(0, 'network_error', 'The blog API is unreachable');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
        const retryAfter = (data && data.retryAfter) || Number(res.headers.get('Retry-After')) || 0;
        throw new ApiError(res.status, (data && data.error) || 'http_error', (data && data.message) || res.statusText, {
            errors: data && data.errors,
            retryAfter,
        });
    }
    return data;
}

function query(params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    }
    const s = qs.toString();
    return s ? `?${s}` : '';
}

export const api = {
    listPosts: (params = {}) => request(`/api/posts${query(params)}`, { auth: params.status === 'all' }),
    /** lang: the version to read (otherwise the main one); edit: every version, for the editor. */
    getPost: (slug, { auth = false, lang, edit = false } = {}) =>
        request(`/api/posts/${encodeURIComponent(slug)}${query({ lang, edit: edit ? 1 : undefined })}`, { auth }),
    meta: () => request('/api/meta'),
    async login(username, password) {
        const res = await request('/api/auth/login', { method: 'POST', body: { username, password, device: getDevice() } });
        setToken(res.token);
        setDevice(res.device);
        return res;
    },
    logout: () => request('/api/auth/logout', { method: 'POST', auth: true }),
    me: () => request('/api/auth/me', { auth: true }),
    setup: (newPassword, confirmPassword) =>
        request('/api/auth/setup', { method: 'POST', body: { newPassword, confirmPassword }, auth: true }),
    changePassword: (currentPassword, newPassword, confirmPassword) =>
        request('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword, confirmPassword }, auth: true }),
    audit: () => request('/api/auth/audit', { auth: true }),
    createPost: (data) => request('/api/posts', { method: 'POST', body: data, auth: true }),
    updatePost: (slug, data) => request(`/api/posts/${encodeURIComponent(slug)}`, { method: 'PUT', body: data, auth: true }),
    deletePost: (slug) => request(`/api/posts/${encodeURIComponent(slug)}`, { method: 'DELETE', auth: true }),
    uploadMedia: (blob) => request('/api/media', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' }, auth: true }),
};

/** Resolve stored /media/... references against the API origin. */
export function mediaUrl(src) {
    return typeof src === 'string' && src.startsWith('/media/') ? API_ORIGIN + src : src;
}
