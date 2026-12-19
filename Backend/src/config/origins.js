/**
 * @file origins.js
 * @description Centralized origin allowlist and validation for CORS and CSRF protection
 */

const defaultOrigins = [
    'http://localhost:5173',
    'http://localhost:5174',
    'http://localhost:5175',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:5174',
    'http://127.0.0.1:5175',
    'https://genai-job-preparation-web-app.netlify.app',
    'https://gen-ai-job-preparation-web-application.vercel.app',
    'https://careerrai.vercel.app'
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Validates and normalizes an origin candidate using strict URL parsing.
 * Permits https: for remote origins and http: strictly for explicit loopback hosts.
 * Rejects wildcards, literal null, credentials, non-root paths, queries, and fragments.
 * @param {string} rawCandidate
 * @returns {string|null} Normalized lowercase URL.origin or null when invalid
 */
function normalizeOriginCandidate(rawCandidate) {
    if (typeof rawCandidate !== 'string') return null;
    const trimmed = rawCandidate.trim();
    if (!trimmed || /\s/.test(trimmed)) return null;
    if (trimmed.includes('*') || trimmed.toLowerCase() === 'null') return null;

    try {
        const parsed = new URL(trimmed);
        const hostname = parsed.hostname.toLowerCase();
        const isHttps = parsed.protocol === 'https:';
        const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(hostname);

        if (!isHttps && !isLoopbackHttp) return null;
        if (parsed.username || parsed.password) return null;
        if (parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
        if (!parsed.origin || parsed.origin === 'null') return null;

        return parsed.origin.toLowerCase();
    } catch {
        return null;
    }
}

/**
 * Returns the active list of permitted origins, merging defaults with validated CLIENT_URL entries if defined
 * @returns {string[]} Array of normalized allowed origins
 */
function getAllowedOrigins() {
    const origins = [];
    const seen = new Set();

    const addUniqueOrigin = (candidate) => {
        const normalized = normalizeOriginCandidate(candidate);
        if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            origins.push(normalized);
        }
    };

    for (const origin of defaultOrigins) {
        addUniqueOrigin(origin);
    }

    if (typeof process.env.CLIENT_URL === 'string' && process.env.CLIENT_URL.trim()) {
        for (const entry of process.env.CLIENT_URL.split(',')) {
            addUniqueOrigin(entry);
        }
    }

    return origins;
}

/**
 * Validates whether an incoming origin matches the permitted origin allowlist
 * @param {string} origin Inbound Origin or Referer host string
 * @returns {boolean} True if origin is authorized
 */
function isAllowedOrigin(origin) {
    const normalized = normalizeOriginCandidate(origin);
    if (!normalized) return false;
    return getAllowedOrigins().includes(normalized);
}

module.exports = {
    defaultOrigins,
    getAllowedOrigins,
    isAllowedOrigin
};
