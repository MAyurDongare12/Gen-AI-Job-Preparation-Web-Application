const getApiUrl = () => {
    // Development mode: route directly to local Express server (port 3000)
    // Supports all local development hosts (localhost, 127.0.0.1, [::1], LAN IPs, .local domains)
    if (import.meta.env.DEV) {
        if (import.meta.env.VITE_API_BASE_URL) {
            return import.meta.env.VITE_API_BASE_URL;
        }
        if (typeof window !== 'undefined') {
            return `${window.location.protocol}//${window.location.hostname}:3000`;
        }
        return "http://localhost:3000";
    }

    // Production browser: strictly same-origin relative base URL via Vercel proxy rewrite.
    // Unconditionally returns "" in production to enforce same-origin proxy usage,
    // ignoring any legacy VITE_API_BASE_URL values. In production builds,
    // import.meta.env.DEV is replaced with false and dead-code eliminated.
    return "";
};

export const API_URL = getApiUrl();
