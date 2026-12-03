# Vendored libraries

Served locally (no third-party CDN at runtime, compatible with the blog CSP `script-src 'self'`).

| File | Library | Version | License | Source |
|---|---|---|---|---|
| `marked.umd.js` | marked (Markdown parser) | 18.2.0 | MIT (`LICENSE-marked.txt`) | npm `marked@18.2.0` → `lib/marked.umd.js` |
| `purify.min.js` | DOMPurify (HTML sanitizer) | 3.4.17 | Apache-2.0 / MPL-2.0 (`LICENSE-dompurify.txt`) | npm `dompurify@3.4.17` → `dist/purify.min.js` |
| `highlight.min.js` | highlight.js (common languages) | 11.12.0 | BSD-3-Clause (`LICENSE-highlightjs.txt`) | npm `@highlightjs/cdn-assets@11.12.0` |
| `hljs-languages/*.min.js` | highlight.js extra languages (powershell, dockerfile, http, x86asm) | 11.12.0 | BSD-3-Clause | same package, `languages/` |

To update: `npm pack <pkg>@<version>`, extract, copy the same files, update this table.
