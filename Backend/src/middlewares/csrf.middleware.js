/**
 * @file csrf.middleware.js
 * @description State-changing request CSRF defense-in-depth middleware
 */

const { isAllowedOrigin } = require('../config/origins');

/**
 * Validates inbound state-changing requests (POST, PUT, PATCH, DELETE) against cross-site request forgery.
 * Enforces Origin/Referer verification and custom header requirements on cookie-authenticated requests.
 * Preserves safe-method pass-through and Bearer-only non-browser API client support.
 */
function csrfProtection(req, res, next) {
    // 1. Safe HTTP methods do not mutate state
    const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
    if (safeMethods.includes(req.method)) {
        return next();
    }

    // 2. Public auth onboarding endpoints (login and register establish credentials without ambient cookies)
    const publicPaths = ['/api/auth/login', '/api/auth/register'];
    if (publicPaths.includes(req.path)) {
        return next();
    }

    // 3. If non-browser client sends Bearer token in Authorization header without cookies, ambient CSRF does not apply
    const hasCookieToken = Boolean(req.cookies?.token);
    const hasAuthHeader = Boolean(req.headers?.authorization && req.headers.authorization.startsWith('Bearer '));
    if (!hasCookieToken && hasAuthHeader) {
        return next();
    }

    // 4. For cookie-authenticated state-changing requests:
    if (hasCookieToken) {
        // Enforce custom header requirement as defense-in-depth (cannot be sent by simple HTML forms)
        const customHeader = req.headers['x-requested-with'] || req.headers['x-careerai-csrf'];
        if (!customHeader) {
            return res.status(403).json({
                message: "CSRF verification failed: Missing required custom CSRF header.",
                error: "Forbidden by CSRF protection"
            });
        }

        const origin = req.headers.origin;
        const referer = req.headers.referer;

        // If Origin is present, validate against allowlist
        if (origin) {
            if (!isAllowedOrigin(origin)) {
                return res.status(403).json({
                    message: "CSRF verification failed: Unauthorized request origin.",
                    error: "Forbidden by CSRF protection"
                });
            }
            return next();
        }

        // If Origin is absent, validate Referer against allowlist
        if (referer) {
            try {
                const refererOrigin = new URL(referer).origin;
                if (!isAllowedOrigin(refererOrigin)) {
                    return res.status(403).json({
                        message: "CSRF verification failed: Unauthorized referer origin.",
                        error: "Forbidden by CSRF protection"
                    });
                }
                return next();
            } catch {
                return res.status(403).json({
                    message: "CSRF verification failed: Malformed referer header.",
                    error: "Forbidden by CSRF protection"
                });
            }
        }

        // If BOTH Origin and Referer are absent on a cookie-authenticated mutation, reject unconditionally with 403
        return res.status(403).json({
            message: "CSRF verification failed: Missing origin and referer on cookie request.",
            error: "Forbidden by CSRF protection"
        });
    }

    // Requests with neither cookie nor bearer on state-changing endpoints pass to downstream auth middleware (returning 401)
    next();
}

module.exports = { csrfProtection };
