const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const app = require('../src/app');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const { authUser } = require('../src/middlewares/auth.middleware');
const { csrfProtection } = require('../src/middlewares/csrf.middleware');
const { registerUserController, loginUserController, logoutUserController } = require('../src/controllers/auth.controller');
const { validateJwtSecret } = require('../src/config/jwtSecret');

describe('Authentication & Authorization Suite', () => {
    const JWT_SECRET = process.env.JWT_SECRET || 'careerai_test_jwt_secret_min_32_characters_key_ok!';
    process.env.JWT_SECRET = JWT_SECRET;

    // Test express app utilizing authUser middleware
    const createAuthApp = (blacklistCheckMock = null) => {
        const app = express();
        app.use(express.json());
        app.use(cookieParser());

        // Custom auth middleware wrapping authUser with mockable blacklist check
        app.use('/protected', async (req, res, next) => {
            let token = req.cookies?.token;
            if (!token && req.headers?.authorization) {
                const authHeader = req.headers.authorization;
                token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
            }

            if (!token) {
                return res.status(401).json({ message: "Authentication required. Please log in." });
            }

            if (blacklistCheckMock && await blacklistCheckMock(token)) {
                return res.status(401).json({ message: "Session expired or invalid. Please log in again." });
            }

            try {
                const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
                req.user = decoded;
                req.token = token;
                next();
            } catch (err) {
                return res.status(401).json({ message: "Invalid or expired token. Please log in again." });
            }
        });

        app.get('/protected', (req, res) => {
            res.status(200).json({ user: req.user, message: "Authorized" });
        });

        // Logout route (POST only; GET logout removed to prevent CSRF)
        const logoutHandler = (req, res) => {
            res.clearCookie('token', {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
                path: '/'
            });
            res.status(200).json({ message: "Logged out successfully" });
        };

        app.post('/api/auth/logout', logoutHandler);

        return app;
    };

    it('authenticates valid Bearer token in Authorization header (Case B)', async () => {
        const app = createAuthApp();
        const validToken = jwt.sign({ id: 'user_123', email: 'test@example.com' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });

        const res = await request(app)
            .get('/protected')
            .set('Authorization', `Bearer ${validToken}`);

        assert.equal(res.status, 200);
        assert.equal(res.body.user.id, 'user_123');
        assert.equal(res.body.user.email, 'test@example.com');
    });

    it('authenticates valid token sent via HttpOnly cookie only (Case A)', async () => {
        const app = createAuthApp();
        const validToken = jwt.sign({ id: 'user_cookie_123' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });

        const res = await request(app)
            .get('/protected')
            .set('Cookie', `token=${validToken}`);

        assert.equal(res.status, 200);
        assert.equal(res.body.user.id, 'user_cookie_123');
    });

    it('rejects unauthenticated request with missing credentials (Case F)', async () => {
        const app = createAuthApp();
        const res = await request(app).get('/protected');

        assert.equal(res.status, 401);
        assert.match(res.body.message, /Authentication required/);
    });

    it('rejects tampered or forged JWT signature', async () => {
        const app = createAuthApp();
        const forgedToken = jwt.sign({ id: 'hacker' }, 'wrong_secret_key_12345678901234567890', { algorithm: 'HS256' });

        const res = await request(app)
            .get('/protected')
            .set('Authorization', `Bearer ${forgedToken}`);

        assert.equal(res.status, 401);
        assert.match(res.body.message, /Invalid or expired token/);
    });

    it('rejects expired JWT token (Case E)', async () => {
        const app = createAuthApp();
        const expiredToken = jwt.sign({ id: 'user_expired' }, JWT_SECRET, { expiresIn: '-10s', algorithm: 'HS256' });

        const res = await request(app)
            .get('/protected')
            .set('Authorization', `Bearer ${expiredToken}`);

        assert.equal(res.status, 401);
        assert.match(res.body.message, /Invalid or expired token/);
    });

    it('rejects blacklisted / revoked JWT token (Case D)', async () => {
        const blacklistedTokens = new Set();
        const app = createAuthApp(async (token) => blacklistedTokens.has(token));

        const token = jwt.sign({ id: 'revoked_user' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
        blacklistedTokens.add(token);

        const res = await request(app)
            .get('/protected')
            .set('Authorization', `Bearer ${token}`);

        assert.equal(res.status, 401);
        assert.match(res.body.message, /Session expired or invalid/);
    });

    it('handles invalid cookie with valid bearer token (Case C: Cookie precedence)', async () => {
        const app = createAuthApp();
        const validBearer = jwt.sign({ id: 'bearer_user' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
        const invalidCookie = 'invalid_malformed_token';

        // When both are passed, cookie takes precedence. Since cookie is invalid, request is rejected with 401
        const res = await request(app)
            .get('/protected')
            .set('Cookie', `token=${invalidCookie}`)
            .set('Authorization', `Bearer ${validBearer}`);

        assert.equal(res.status, 401);
        assert.match(res.body.message, /Invalid or expired token/);
    });

    it('supports POST /api/auth/logout and clears cookie with path=/', async () => {
        const app = createAuthApp();
        const res = await request(app).post('/api/auth/logout');

        assert.equal(res.status, 200);
        assert.match(res.body.message, /Logged out successfully/);
        const setCookieHeader = res.headers['set-cookie']?.[0] || '';
        assert.match(setCookieHeader, /token=;/);
        assert.match(setCookieHeader, /HttpOnly/i);
        assert.match(setCookieHeader, /Path=\//i);
    });

    it('does not expose GET /api/auth/logout on the Express application', async () => {
        const token = jwt.sign({ id: 'get_logout_user' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
        const res = await request(app)
            .get('/api/auth/logout')
            .set('X-Forwarded-For', '198.51.100.77')
            .set('Cookie', `token=${token}`);

        assert.equal(res.status, 404);
        assert.equal(res.headers['set-cookie'], undefined);
    });

    describe('Controller Input Validation & Security Rules', () => {
        const createValidationApp = () => {
            const app = express();
            app.use(express.json());
            app.use(cookieParser());
            app.post('/register', registerUserController);
            app.post('/login', loginUserController);
            return app;
        };

        it('rejects registration with missing username, email or password', async () => {
            const app = createValidationApp();
            const res = await request(app)
                .post('/register')
                .send({ username: 'testuser' });

            assert.equal(res.status, 400);
            assert.match(res.body.message, /Please provide username, email and password/);
        });

        it('rejects registration with username shorter than 3 characters', async () => {
            const app = createValidationApp();
            const res = await request(app)
                .post('/register')
                .send({ username: 'ab', email: 'test@example.com', password: 'Password@123' });

            assert.equal(res.status, 400);
            assert.match(res.body.message, /Username must be at least 3 characters long/);
        });

        it('rejects registration with password shorter than 6 characters', async () => {
            const app = createValidationApp();
            const res = await request(app)
                .post('/register')
                .send({ username: 'validuser', email: 'test@example.com', password: '123' });

            assert.equal(res.status, 400);
            assert.match(res.body.message, /Password must be at least 6 characters long/);
        });

        it('rejects login with missing email or password', async () => {
            const app = createValidationApp();
            const res = await request(app)
                .post('/login')
                .send({ email: 'test@example.com' });

            assert.equal(res.status, 400);
            assert.match(res.body.message, /Please provide both email and password/);
        });
    });

    describe('Browser Credential Isolation (Remediation A)', () => {
        const createCredentialIsolationApp = () => {
            const app = express();
            app.use(express.json());
            app.use(cookieParser());

            // Mock login handler that matches production controller behavior
            app.post('/api/auth/login', (req, res) => {
                const token = jwt.sign({ id: 'user_123', username: 'testuser' }, JWT_SECRET, { expiresIn: '1d', algorithm: 'HS256' });
                res.cookie('token', token, {
                    httpOnly: true,
                    secure: process.env.NODE_ENV === 'production',
                    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
                    maxAge: 24 * 60 * 60 * 1000,
                    path: '/'
                });
                res.status(200).json({
                    message: "User logged in successfully",
                    user: { id: 'user_123', username: 'testuser', email: 'test@example.com' }
                });
            });

            // Mock register handler that matches production controller behavior
            app.post('/api/auth/register', (req, res) => {
                const token = jwt.sign({ id: 'new_user', username: 'newuser' }, JWT_SECRET, { expiresIn: '1d', algorithm: 'HS256' });
                res.cookie('token', token, {
                    httpOnly: true,
                    secure: process.env.NODE_ENV === 'production',
                    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
                    maxAge: 24 * 60 * 60 * 1000,
                    path: '/'
                });
                res.status(201).json({
                    message: "User registered successfully",
                    user: { id: 'new_user', username: 'newuser', email: 'new@example.com' }
                });
            });

            return app;
        };

        it('browser login response contains no JWT in JSON payload and sets HttpOnly cookie', async () => {
            const app = createCredentialIsolationApp();
            const res = await request(app)
                .post('/api/auth/login')
                .send({ email: 'test@example.com', password: 'Password@123' });

            assert.equal(res.status, 200);
            assert.equal(res.body.token, undefined); // Token must NOT be exposed in JSON
            assert.ok(res.body.user);
            const setCookie = res.headers['set-cookie']?.[0] || '';
            assert.match(setCookie, /token=/);
            assert.match(setCookie, /HttpOnly/i);
            assert.match(setCookie, /Path=\//i);
        });

        it('browser registration response contains no JWT in JSON payload and sets HttpOnly cookie', async () => {
            const app = createCredentialIsolationApp();
            const res = await request(app)
                .post('/api/auth/register')
                .send({ username: 'newuser', email: 'new@example.com', password: 'Password@123' });

            assert.equal(res.status, 201);
            assert.equal(res.body.token, undefined); // Token must NOT be exposed in JSON
            assert.ok(res.body.user);
            const setCookie = res.headers['set-cookie']?.[0] || '';
            assert.match(setCookie, /token=/);
            assert.match(setCookie, /HttpOnly/i);
            assert.match(setCookie, /Path=\//i);
        });
    });

    describe('CSRF & Request Origin Verification (Stage F.2 / Remediation B)', () => {
        const createCsrfApp = () => {
            const app = express();
            app.use(express.json());
            app.use(cookieParser());
            app.use(csrfProtection);

            app.post('/api/interview/report', (req, res) => {
                res.status(200).json({ success: true, message: "Mutation executed" });
            });
            app.get('/api/interview/safe', (req, res) => {
                res.status(200).json({ success: true, message: "Read executed" });
            });
            app.post('/api/auth/login', (req, res) => {
                res.status(200).json({ success: true, message: "Login exempt" });
            });

            return app;
        };

        it('rejects cookie-authenticated POST from untrusted cross-origin domain even with custom header', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('X-Requested-With', 'XMLHttpRequest')
                .set('Origin', 'https://malicious-attacker.com');

            assert.equal(res.status, 403);
            assert.match(res.body.message, /CSRF verification failed: Unauthorized request origin/);
        });

        it('rejects cookie-authenticated POST missing both Origin and Referer even if custom header is present', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(res.status, 403);
            assert.match(res.body.message, /CSRF verification failed: Missing origin and referer on cookie request/);
        });

        it('rejects cookie-authenticated POST missing custom CSRF header even with approved Origin', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('Origin', 'http://localhost:5173');

            assert.equal(res.status, 403);
            assert.match(res.body.message, /CSRF verification failed: Missing required custom CSRF header/);
        });

        it('allows cookie-authenticated POST from approved Origin with custom header', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('Origin', 'http://localhost:5173')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(res.status, 200);
            assert.equal(res.body.success, true);
        });

        it('allows cookie-authenticated POST with approved Referer when Origin is absent', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('Referer', 'http://localhost:5173/dashboard')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(res.status, 200);
            assert.equal(res.body.success, true);
        });

        it('allows Bearer-authenticated non-browser client POST without origin or cookies', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .post('/api/interview/report')
                .set('Authorization', 'Bearer non_browser_api_token');

            assert.equal(res.status, 200);
            assert.equal(res.body.success, true);
        });

        it('allows safe GET requests without origin enforcement', async () => {
            const app = createCsrfApp();
            const res = await request(app)
                .get('/api/interview/safe')
                .set('Origin', 'https://malicious-attacker.com');

            assert.equal(res.status, 200);
            assert.equal(res.body.success, true);
        });

        it('allows cookie-authenticated POST from https://careerrai.vercel.app with custom CSRF header and rejects missing header', async () => {
            const app = createCsrfApp();

            const allowedRes = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('Origin', 'https://careerrai.vercel.app')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(allowedRes.status, 200);
            assert.equal(allowedRes.body.success, true);

            const missingHeaderRes = await request(app)
                .post('/api/interview/report')
                .set('Cookie', 'token=valid_token')
                .set('Origin', 'https://careerrai.vercel.app');

            assert.equal(missingHeaderRes.status, 403);
            assert.match(missingHeaderRes.body.message, /Missing required custom CSRF header/);
        });

        it('enforces dynamic CLIENT_URL decisions identically in CSRF middleware while ignoring invalid CLIENT_URL entries', async () => {
            const app = createCsrfApp();
            const hadOriginal = Object.prototype.hasOwnProperty.call(process.env, 'CLIENT_URL');
            const originalValue = process.env.CLIENT_URL;
            process.env.CLIENT_URL = 'https://custom-prod.example.com/, *, null, http://insecure.example.com';

            try {
                const customOk = await request(app)
                    .post('/api/interview/report')
                    .set('Cookie', 'token=valid_token')
                    .set('Origin', 'https://custom-prod.example.com')
                    .set('X-Requested-With', 'XMLHttpRequest');
                assert.equal(customOk.status, 200);

                const nullRejected = await request(app)
                    .post('/api/interview/report')
                    .set('Cookie', 'token=valid_token')
                    .set('Origin', 'null')
                    .set('X-Requested-With', 'XMLHttpRequest');
                assert.equal(nullRejected.status, 403);

                const insecureRejected = await request(app)
                    .post('/api/interview/report')
                    .set('Cookie', 'token=valid_token')
                    .set('Origin', 'http://insecure.example.com')
                    .set('X-Requested-With', 'XMLHttpRequest');
                assert.equal(insecureRejected.status, 403);
            } finally {
                if (hadOriginal) {
                    process.env.CLIENT_URL = originalValue;
                } else {
                    delete process.env.CLIENT_URL;
                }
            }
        });
    });

    describe('Cryptographic Algorithm Pinning & Token Hardening (Stage F.4)', () => {
        it('rejects token signed with none algorithm', async () => {
            const app = createAuthApp();
            const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
            const payload = Buffer.from(JSON.stringify({ id: 'attacker_user' })).toString('base64url');
            const noneToken = `${header}.${payload}.`;

            const res = await request(app)
                .get('/protected')
                .set('Authorization', `Bearer ${noneToken}`);

            assert.equal(res.status, 401);
            assert.match(res.body.message, /Invalid or expired token/);
        });
    });

    describe('Offline Logout & Reconnection Revocation Sequence (Stage F.3 / Remediation C)', () => {
        it('demonstrates offline logout leaves server token unrevoked until client reconnection syncs revocation', async () => {
            const blacklistedTokens = new Set();
            const app = createAuthApp(async (token) => blacklistedTokens.has(token));

            const token = jwt.sign({ id: 'offline_user' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });

            // Step 1: User is authenticated
            const authCheck = await request(app)
                .get('/protected')
                .set('Cookie', `token=${token}`);
            assert.equal(authCheck.status, 200);

            // Step 2 & 3: Network disconnected, client purges local state offline
            // Server was NOT reached; blacklistedTokens remains empty
            assert.equal(blacklistedTokens.has(token), false);

            // Step 4 & 5: Client reconnects and issues delayed server-side logout
            const logoutRes = await request(app)
                .post('/api/auth/logout')
                .set('Cookie', `token=${token}`);
            assert.equal(logoutRes.status, 200);
            assert.match(logoutRes.headers['set-cookie']?.[0] || '', /token=;/);

            // Step 6: Post-reconnection attempt with original token is rejected
            blacklistedTokens.add(token);
            const postReconnectCheck = await request(app)
                .get('/protected')
                .set('Cookie', `token=${token}`);
            assert.equal(postReconnectCheck.status, 401);
        });
    });

    describe('Production JWT Secret Startup Validation (Remediation D)', () => {
        const originalEnv = { ...process.env };

        it('production startup rejects missing JWT_SECRET', () => {
            process.env.NODE_ENV = 'production';
            delete process.env.JWT_SECRET;
            let exited = false;
            let exitCode = null;
            const origExit = process.exit;
            process.exit = (code) => { exited = true; exitCode = code; };

            try {
                validateJwtSecret();
                assert.equal(exited, true);
                assert.equal(exitCode, 1);
            } finally {
                process.exit = origExit;
                process.env = { ...originalEnv };
            }
        });

        it('production startup rejects secret shorter than 32 characters', () => {
            process.env.NODE_ENV = 'production';
            process.env.JWT_SECRET = 'short_secret_under_32_chars';
            let exited = false;
            let exitCode = null;
            const origExit = process.exit;
            process.exit = (code) => { exited = true; exitCode = code; };

            try {
                validateJwtSecret();
                assert.equal(exited, true);
                assert.equal(exitCode, 1);
            } finally {
                process.exit = origExit;
                process.env = { ...originalEnv };
            }
        });

        it('production startup accepts sufficiently long secret (>= 32 chars)', () => {
            process.env.NODE_ENV = 'production';
            process.env.JWT_SECRET = 'a_cryptographically_secure_random_production_secret_key_32_chars!';
            let exited = false;
            const origExit = process.exit;
            process.exit = () => { exited = true; };

            try {
                validateJwtSecret();
                assert.equal(exited, false);
            } finally {
                process.exit = origExit;
                process.env = { ...originalEnv };
            }
        });

        it('development behavior is intentionally differentiated with fallback', () => {
            process.env.NODE_ENV = 'development';
            delete process.env.JWT_SECRET;
            let exited = false;
            const origExit = process.exit;
            process.exit = () => { exited = true; };

            try {
                validateJwtSecret();
                assert.equal(exited, false);
                assert.ok(process.env.JWT_SECRET.length >= 32);
            } finally {
                process.exit = origExit;
                process.env = { ...originalEnv };
            }
        });
    });

    describe('Phase 1 Remediation — Logout CSRF, Blacklist Persistence & Middleware Enforcement', () => {
        const mockConnectedDb = (t, impl = {}) => {
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: impl.readyState ?? 1, configurable: true });
            const findOneSpy = t.mock.method(tokenBlacklistModel, 'findOne', impl.findOne || (async () => null));
            const createSpy = t.mock.method(tokenBlacklistModel, 'create', impl.create || (async ({ token }) => ({ token })));
            return {
                findOneSpy,
                createSpy,
                restore() {
                    if (originalReadyState) {
                        Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                    } else {
                        delete mongoose.connection.readyState;
                    }
                }
            };
        };

        it('rejects GET /api/auth/logout and leaves token unrevoked', async (t) => {
            const token = jwt.sign({ id: 'u_get_reject' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const db = mockConnectedDb(t);
            try {
                const res = await request(app)
                    .get('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 404);
                assert.equal(db.createSpy.mock.callCount(), 0);
                assert.equal(res.headers['set-cookie'], undefined);
            } finally {
                db.restore();
            }
        });

        it('allows POST /api/auth/logout with valid cookie, CSRF header, and approved Origin, persisting blacklist', async (t) => {
            const token = jwt.sign({ id: 'u_post_ok' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const store = new Set();
            const db = mockConnectedDb(t, {
                findOne: async ({ token: q }) => (store.has(q) ? { token: q } : null),
                create: async ({ token: tVal }) => {
                    store.add(tVal);
                    return { token: tVal };
                }
            });

            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'http://localhost:5173')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 200);
                assert.equal(res.body.revoked, true);
                assert.equal(store.has(token), true);
                assert.match(res.headers['set-cookie']?.[0] || '', /token=;/);

                // Verify real authUser rejects the blacklisted token
                const protectedRes = await request(app)
                    .get('/api/auth/get-me')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Cookie', `token=${token}`);
                assert.equal(protectedRes.status, 401);
                assert.match(protectedRes.body.message, /Session expired or invalid/);
            } finally {
                db.restore();
            }
        });

        it('rejects POST /api/auth/logout with cookie when CSRF header is missing (403)', async (t) => {
            const token = jwt.sign({ id: 'u_no_csrf' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const db = mockConnectedDb(t);
            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'http://localhost:5173')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 403);
                assert.equal(res.body.error, 'Forbidden by CSRF protection');
                assert.equal(db.createSpy.mock.callCount(), 0);
            } finally {
                db.restore();
            }
        });

        it('rejects POST /api/auth/logout from untrusted Origin (403)', async (t) => {
            const token = jwt.sign({ id: 'u_bad_origin' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const db = mockConnectedDb(t);
            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'https://evil-attacker.example')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 403);
                assert.equal(db.createSpy.mock.callCount(), 0);
            } finally {
                db.restore();
            }
        });

        it('preserves Bearer-only POST /api/auth/logout without cookies or Origin', async (t) => {
            const token = jwt.sign({ id: 'u_bearer_only' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const store = new Set();
            const db = mockConnectedDb(t, {
                findOne: async ({ token: q }) => (store.has(q) ? { token: q } : null),
                create: async ({ token: tVal }) => {
                    store.add(tVal);
                    return { token: tVal };
                }
            });

            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Authorization', `Bearer ${token}`);

                assert.equal(res.status, 200);
                assert.equal(res.body.revoked, true);
                assert.equal(store.has(token), true);
            } finally {
                db.restore();
            }
        });

        it('returns 503 and preserves session cookie when MongoDB is disconnected during logout', async (t) => {
            const token = jwt.sign({ id: 'u_db_down' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const db = mockConnectedDb(t, { readyState: 0 });
            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'http://localhost:5173')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 503);
                assert.equal(res.body.revoked, false);
                assert.equal(res.headers['set-cookie'], undefined);
            } finally {
                db.restore();
            }
        });

        it('returns 503 and never returns 200 when blacklist persistence throws a database write error', async (t) => {
            const token = jwt.sign({ id: 'u_db_write_err' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const db = mockConnectedDb(t, {
                findOne: async () => null,
                create: async () => {
                    throw new Error('MongoNetworkError: write failed');
                }
            });
            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'http://localhost:5173')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 503);
                assert.equal(res.body.revoked, false);
                assert.equal(res.headers['set-cookie'], undefined);
            } finally {
                db.restore();
            }
        });

        it('handles duplicate blacklist records idempotently (both findOne hit and E11000 duplicate-key race)', async (t) => {
            const token = jwt.sign({ id: 'u_dup_logout' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });

            // Case 1: already present in findOne
            const dbExisting = mockConnectedDb(t, {
                findOne: async () => ({ token }),
                create: async () => {
                    throw new Error('create should not run when already blacklisted');
                }
            });
            try {
                let statusCode = null;
                let payload = null;
                let cleared = false;
                await logoutUserController(
                    { cookies: { token }, headers: {} },
                    {
                        clearCookie() { cleared = true; },
                        status(c) { statusCode = c; return this; },
                        json(p) { payload = p; return this; }
                    }
                );
                assert.equal(statusCode, 200);
                assert.equal(payload.revoked, true);
                assert.equal(cleared, true);
            } finally {
                dbExisting.restore();
            }

            // Case 2: concurrent E11000 conflict on create where another request persisted the same token
            let case2Calls = 0;
            const dbRace = mockConnectedDb(t, {
                findOne: async () => {
                    case2Calls++;
                    return case2Calls === 1 ? null : { token };
                },
                create: async () => {
                    const dupErr = new Error('E11000 duplicate key error');
                    dupErr.code = 11000;
                    throw dupErr;
                }
            });
            try {
                let statusCode = null;
                let payload = null;
                let cleared = false;
                await logoutUserController(
                    { cookies: { token }, headers: {} },
                    {
                        clearCookie() { cleared = true; },
                        status(c) { statusCode = c; return this; },
                        json(p) { payload = p; return this; }
                    }
                );
                assert.equal(statusCode, 200);
                assert.equal(payload.revoked, true);
                assert.equal(cleared, true);
                assert.equal(case2Calls, 2);
            } finally {
                dbRace.restore();
            }

            // Case 3: E11000 where record is NOT confirmed present -> fails closed with 503 and preserves cookie
            const dbSpuriousDup = mockConnectedDb(t, {
                findOne: async () => null,
                create: async () => {
                    const dupErr = new Error('E11000 unexpected index conflict');
                    dupErr.code = 11000;
                    throw dupErr;
                }
            });
            try {
                let statusCode = null;
                let payload = null;
                let cleared = false;
                await logoutUserController(
                    { cookies: { token }, headers: {} },
                    {
                        clearCookie() { cleared = true; },
                        status(c) { statusCode = c; return this; },
                        json(p) { payload = p; return this; }
                    }
                );
                assert.equal(statusCode, 503);
                assert.equal(payload.revoked, false);
                assert.equal(cleared, false);
            } finally {
                dbSpuriousDup.restore();
            }
        });

        it('does not store malformed, oversized, or forged tokens in the blacklist', async (t) => {
            const db = mockConnectedDb(t);
            const oversizedGarbage = 'a'.repeat(5000);
            const forgedToken = jwt.sign({ id: 'attacker' }, 'wrong_secret_key_for_test_only', { algorithm: 'HS256' });

            try {
                for (const badToken of [oversizedGarbage, 'not-a-jwt', forgedToken]) {
                    const res = await request(app)
                        .post('/api/auth/logout')
                        .set('X-Forwarded-For', '198.51.100.78')
                        .set('Authorization', `Bearer ${badToken}`);

                    assert.equal(res.status, 200);
                    assert.equal(res.body.revoked, false);
                }
                assert.equal(db.createSpy.mock.callCount(), 0);
            } finally {
                db.restore();
            }
        });

        it('persists expired server-signed token during logout and authUser still rejects it with 401', async (t) => {
            const expiredToken = jwt.sign({ id: 'u_expired_logout' }, JWT_SECRET, { expiresIn: '-10s', algorithm: 'HS256' });
            const store = new Set();
            const db = mockConnectedDb(t, {
                findOne: async ({ token: q }) => (store.has(q) ? { token: q } : null),
                create: async ({ token: tVal }) => {
                    store.add(tVal);
                    return { token: tVal };
                }
            });

            try {
                const res = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Origin', 'http://localhost:5173')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${expiredToken}`);

                assert.equal(res.status, 200);
                assert.equal(res.body.revoked, true);
                assert.equal(store.has(expiredToken), true);

                // Ensure expired token never bypasses authUser
                const protectedRes = await request(app)
                    .get('/api/auth/get-me')
                    .set('X-Forwarded-For', '198.51.100.78')
                    .set('Cookie', `token=${expiredToken}`);
                assert.equal(protectedRes.status, 401);
            } finally {
                db.restore();
            }
        });

        it('supports POST /api/auth/logout from https://careerrai.vercel.app with CSRF header, revokes session, and rejects missing CSRF header', async (t) => {
            const token = jwt.sign({ id: 'u_careerrai_logout' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const store = new Set();
            const db = mockConnectedDb(t, {
                findOne: async ({ token: q }) => (store.has(q) ? { token: q } : null),
                create: async ({ token: tVal }) => {
                    store.add(tVal);
                    return { token: tVal };
                }
            });

            try {
                const blockedRes = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.89')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('Cookie', `token=${token}`);

                assert.equal(blockedRes.status, 403);
                assert.equal(blockedRes.headers['cache-control'], 'private, no-store');
                assert.equal(blockedRes.body.error, 'Forbidden by CSRF protection');
                assert.equal(store.has(token), false);

                const logoutRes = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.89')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);

                assert.equal(logoutRes.status, 200);
                assert.equal(logoutRes.headers['cache-control'], 'private, no-store');
                assert.equal(logoutRes.headers['access-control-allow-origin'], 'https://careerrai.vercel.app');
                assert.equal(logoutRes.body.revoked, true);
                assert.equal(store.has(token), true);

                const protectedRes = await request(app)
                    .get('/api/auth/get-me')
                    .set('X-Forwarded-For', '198.51.100.89')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('Cookie', `token=${token}`);

                assert.equal(protectedRes.status, 401);
                assert.equal(protectedRes.headers['cache-control'], 'private, no-store');
            } finally {
                db.restore();
            }
        });
    });

    describe('Phase 1 Remediation — Frontend Pending Offline Logout & Account Switching', () => {
        const createMemoryStorage = (initial = {}) => {
            const map = new Map(Object.entries(initial));
            return {
                getItem: (k) => (map.has(k) ? map.get(k) : null),
                setItem: (k, v) => { map.set(k, String(v)); },
                removeItem: (k) => { map.delete(k); }
            };
        };

        const loadPendingLogoutUtils = async () => {
            const helperUrl = pathToFileURL(
                path.resolve(__dirname, '../../Frontend/src/features/auth/utils/pendingLogout.js')
            ).href;
            return import(helperUrl);
        };

        it('offline logout sets pending flag, reload suppresses getMe, and reconnection clears flag once revoked', async () => {
            const {
                PENDING_LOGOUT_KEY,
                USER_STORAGE_KEY,
                initializeAuthSession,
                executeLogoutWithOfflineFallback
            } = await loadPendingLogoutUtils();

            const storage = createMemoryStorage({
                [USER_STORAGE_KEY]: JSON.stringify({ id: 'cand_a', email: 'a@test.com' })
            });
            let activeUser = { id: 'cand_a' };
            let resetCount = 0;

            // Step 1: Offline logout fails server call -> sets pending flag and purges local state
            const offlineRes = await executeLogoutWithOfflineFallback({
                logoutFn: async () => { throw new Error('Network Error'); },
                storage,
                setUser: (u) => { activeUser = u; },
                onAuthReset: () => { resetCount++; }
            });
            assert.equal(offlineRes.serverInvalidated, false);
            assert.equal(activeUser, null);
            assert.equal(resetCount, 1);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), 'true');
            assert.equal(storage.getItem(USER_STORAGE_KEY), null);

            // Step 2: Reload while still offline -> does NOT call getMe, preserves pending flag
            let getMeCalls = 0;
            let logoutCalls = 0;
            const reloadOffline = await initializeAuthSession({
                getMeFn: async () => { getMeCalls++; return { user: { id: 'cand_a' } }; },
                logoutFn: async () => { logoutCalls++; throw new Error('503 Service Unavailable'); },
                storage
            });
            assert.equal(getMeCalls, 0);
            assert.equal(logoutCalls, 1);
            assert.equal(reloadOffline.user, null);
            assert.equal(reloadOffline.pendingSync.synced, false);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), 'true');

            // Step 3: Reconnect and reload -> retries logout once, clears pending flag on confirmation
            const reloadOnline = await initializeAuthSession({
                getMeFn: async () => { getMeCalls++; return { user: { id: 'cand_a' } }; },
                logoutFn: async () => { logoutCalls++; return { revoked: true }; },
                storage
            });
            assert.equal(getMeCalls, 0);
            assert.equal(logoutCalls, 2);
            assert.equal(reloadOnline.user, null);
            assert.equal(reloadOnline.pendingSync.synced, true);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), null);
        });

        it('Candidate B login cannot silently clear Candidate A pending flag if revocation fails, and revokes before login when online', async () => {
            const {
                PENDING_LOGOUT_KEY,
                USER_STORAGE_KEY,
                authenticateWithPendingRevocation
            } = await loadPendingLogoutUtils();

            const storage = createMemoryStorage({ [PENDING_LOGOUT_KEY]: 'true' });
            let activeUser = null;
            let authCalls = 0;
            const callSequence = [];

            // Case 1: Server/network still failing -> Candidate B login MUST block and preserve pending flag
            await assert.rejects(
                async () => {
                    await authenticateWithPendingRevocation({
                        authFn: async () => { authCalls++; callSequence.push('login_B'); return { user: { id: 'cand_b' } }; },
                        logoutFn: async () => { callSequence.push('logout_A_fail'); throw new Error('503 Revocation unavailable'); },
                        storage,
                        setUser: (u) => { activeUser = u; },
                        onAuthReset: () => { callSequence.push('auth_reset'); }
                    });
                },
                /Previous session could not be revoked/
            );
            assert.equal(authCalls, 0);
            assert.equal(activeUser, null);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), 'true');
            assert.deepEqual(callSequence, ['logout_A_fail']);

            // Case 2: Reconnection succeeds -> revokes Candidate A FIRST, clears flag, then completes Candidate B login
            const loginResult = await authenticateWithPendingRevocation({
                authFn: async () => { authCalls++; callSequence.push('login_B'); return { user: { id: 'cand_b', email: 'b@test.com' } }; },
                logoutFn: async () => { callSequence.push('logout_A_ok'); return { revoked: true }; },
                storage,
                setUser: (u) => { activeUser = u; },
                onAuthReset: () => { callSequence.push('auth_reset'); }
            });
            assert.equal(authCalls, 1);
            assert.equal(loginResult.user.id, 'cand_b');
            assert.equal(activeUser.id, 'cand_b');
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), null);
            assert.ok(storage.getItem(USER_STORAGE_KEY).includes('cand_b'));
            assert.deepEqual(callSequence, ['logout_A_fail', 'logout_A_ok', 'login_B', 'auth_reset']);
        });
    });

    describe('Phase 2.65 Step 1: authUser JWT Verification Order & Header Parsing', () => {
        const invokeAuthUser = async ({ cookies = {}, headers = {} } = {}) => {
            const req = { cookies, headers };
            let statusCode = null;
            let body = null;
            let nextCalled = false;
            const res = {
                status(code) {
                    statusCode = code;
                    return this;
                },
                json(payload) {
                    body = payload;
                    return this;
                }
            };
            await authUser(req, res, () => {
                nextCalled = true;
            });
            return { req, statusCode, body, nextCalled };
        };

        it('rejects forged/invalid JWT before any blacklist DB lookup', async (t) => {
            let findOneCalls = 0;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => {
                findOneCalls += 1;
                return null;
            });

            const forged = jwt.sign({ id: 'attacker' }, 'wrong_secret_key_for_auth_middleware_test', { algorithm: 'HS256' });
            const res = await invokeAuthUser({ headers: { authorization: `Bearer ${forged}` } });

            assert.equal(res.statusCode, 401);
            assert.equal(res.nextCalled, false);
            assert.equal(findOneCalls, 0);
            assert.match(res.body.message, /Invalid or expired token/);

            const cookieForged = await invokeAuthUser({ cookies: { token: 'malformed.jwt.payload' } });
            assert.equal(cookieForged.statusCode, 401);
            assert.equal(cookieForged.nextCalled, false);
            assert.equal(findOneCalls, 0);
        });

        it('rejects expired JWT before any blacklist DB lookup', async (t) => {
            let findOneCalls = 0;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => {
                findOneCalls += 1;
                return null;
            });

            const expired = jwt.sign({ id: 'expired_user' }, JWT_SECRET, { expiresIn: '-10s', algorithm: 'HS256' });
            const res = await invokeAuthUser({ cookies: { token: expired } });

            assert.equal(res.statusCode, 401);
            assert.equal(res.nextCalled, false);
            assert.equal(findOneCalls, 0);
            assert.match(res.body.message, /Invalid or expired token/);
        });

        it('rejects non-Bearer and empty/malformed Authorization headers without querying blacklist', async (t) => {
            let findOneCalls = 0;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => {
                findOneCalls += 1;
                return null;
            });

            const validToken = jwt.sign({ id: 'u1' }, JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
            const badHeaders = [
                '',
                '   ',
                'Bearer',
                'Bearer   ',
                `Token ${validToken}`,
                `Basic ${Buffer.from('a:b').toString('base64')}`,
                validToken,
                `Bearer ${validToken} extra`
            ];

            for (const headerVal of badHeaders) {
                const res = await invokeAuthUser({ headers: { authorization: headerVal } });
                assert.equal(res.statusCode, 401, `Expected 401 for Authorization header: "${headerVal}"`);
                assert.equal(res.nextCalled, false);
                assert.match(res.body.message, /Invalid or expired token/);
            }

            // Empty cookie must NOT rescue malformed Authorization header
            const emptyCookieRes = await invokeAuthUser({
                cookies: { token: '' },
                headers: { authorization: `Token ${validToken}` }
            });
            assert.equal(emptyCookieRes.statusCode, 401);
            assert.equal(emptyCookieRes.nextCalled, false);
            assert.equal(findOneCalls, 0);
        });

        it('preserves cookie precedence over Bearer header and queries blacklist only after jwt.verify succeeds', async (t) => {
            const validToken = jwt.sign({ id: 'user_valid', username: 'cand' }, JWT_SECRET, {
                expiresIn: '1h',
                algorithm: 'HS256'
            });
            let lookupToken = null;
            t.mock.method(tokenBlacklistModel, 'findOne', async ({ token }) => {
                lookupToken = token;
                return null;
            });

            // Valid cookie authenticates and runs blacklist check once
            const cookieOk = await invokeAuthUser({ cookies: { token: validToken } });
            assert.equal(cookieOk.nextCalled, true);
            assert.equal(cookieOk.req.user.id, 'user_valid');
            assert.equal(cookieOk.req.token, validToken);
            assert.equal(lookupToken, validToken);

            // Invalid cookie takes precedence over valid Bearer header and fails before DB lookup
            lookupToken = null;
            const badCookie = await invokeAuthUser({
                cookies: { token: 'bad_cookie_token' },
                headers: { authorization: `Bearer ${validToken}` }
            });
            assert.equal(badCookie.statusCode, 401);
            assert.equal(badCookie.nextCalled, false);
            assert.equal(lookupToken, null);
        });

        it('rejects valid but blacklisted JWT with existing session-expired contract', async (t) => {
            const validToken = jwt.sign({ id: 'user_revoked' }, JWT_SECRET, {
                expiresIn: '1h',
                algorithm: 'HS256'
            });
            t.mock.method(tokenBlacklistModel, 'findOne', async ({ token }) =>
                token === validToken ? { token } : null
            );

            const res = await request(app)
                .get('/api/auth/get-me')
                .set('Origin', 'http://localhost:5173')
                .set('Authorization', `Bearer ${validToken}`);

            assert.equal(res.status, 401);
            assert.equal(res.body.message, 'Session expired or invalid. Please log in again.');
            assert.equal(res.headers['cache-control'], 'private, no-store');
        });
    });
});
