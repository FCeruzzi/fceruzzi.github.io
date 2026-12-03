/**
 * Blog runtime configuration (no build step).
 */

/** Address of the blog API. */
export const API_URL = 'https://fceruzzi-blog.fceruzzi.workers.dev';

/** Where the blog API lives, depending on where the site is served from. */
function detectApiOrigin() {
    // A page served together with its API says so with
    // <meta name="blog-api" content="same-origin">.
    const meta = document.querySelector('meta[name="blog-api"]');
    if (meta && meta.content === 'same-origin') return '';
    const { hostname, port, search } = window.location;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
        // Local development: ?api=http://localhost:<port> picks the API.
        const override = new URLSearchParams(search).get('api');
        if (override && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(override)) return override;
        // Port 3000: local preview with the API on the same origin.
        if (port === '3000') return '';
        return 'http://localhost:8787';
    }
    return API_URL;
}

export const API_ORIGIN = detectApiOrigin();
export const FEED_URL = `${API_ORIGIN}/feed.xml`;
export const AUTHOR = 'Francesco Ceruzzi';
