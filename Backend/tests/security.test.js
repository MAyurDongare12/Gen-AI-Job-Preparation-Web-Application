const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const app = require('../src/app');
const { defaultOrigins, getAllowedOrigins, isAllowedOrigin } = require('../src/config/origins');

async function withClientUrl(value, fn) {
    const hadOriginal = Object.prototype.hasOwnProperty.call(process.env, 'CLIENT_URL');
    const originalValue = process.env.CLIENT_URL;
    if (value === undefined) {
        delete process.env.CLIENT_URL;
    } else {
        process.env.CLIENT_URL = value;
    }
    try {
        return await fn();
    } finally {
        if (hadOriginal) {
            process.env.CLIENT_URL = originalValue;
        } else {
            delete process.env.CLIENT_URL;
        }
    }
}

describe('Security Suite', () => {
    describe('CORS Configuration', () => {
        it('allows requests from authorized origin (localhost:5173)', async () => {
            const res = await request(app)
                .get('/health')
                .set('Origin', 'http://localhost:5173');

            assert.equal(res.status, 200);
            assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
            assert.equal(res.headers['access-control-allow-credentials'], 'true');
        });

        it('allows requests from authorized production origin (Netlify)', async () => {
            const res = await request(app)
                .get('/health')
                .set('Origin', 'https://genai-job-preparation-web-app.netlify.app');

            assert.equal(res.status, 200);
            assert.equal(res.headers['access-control-allow-origin'], 'https://genai-job-preparation-web-app.netlify.app');
        });

        it('allows requests from confirmed production Vercel origin (careerrai.vercel.app)', async () => {
            const res = await request(app)
                .get('/health')
                .set('Origin', 'https://careerrai.vercel.app');

            assert.equal(res.status, 200);
            assert.equal(res.headers['access-control-allow-origin'], 'https://careerrai.vercel.app');
            assert.equal(res.headers['access-control-allow-credentials'], 'true');
        });

        it('allows requests from legacy Vercel origin in defaultOrigins', async () => {
            const res = await request(app)
                .get('/health')
                .set('Origin', 'https://gen-ai-job-preparation-web-application.vercel.app');

            assert.equal(res.status, 200);
            assert.equal(res.headers['access-control-allow-origin'], 'https://gen-ai-job-preparation-web-application.vercel.app');
        });

        it('rejects unauthorized origin with 403 Forbidden', async () => {
            const res = await request(app)
                .get('/health')
                .set('Origin', 'https://malicious-attacker.com');

            assert.equal(res.status, 403);
            assert.match(res.body.message, /Origin https:\/\/malicious-attacker\.com is not allowed/);
            assert.equal(res.body.error, 'Forbidden by CORS policy');
        });
    });

    describe('Origin Allowlist & CLIENT_URL Hardening (Phase 2.6)', () => {
        it('includes careerrai.vercel.app and preserves all existing trusted default origins', () => {
            withClientUrl(undefined, () => {
                const allowed = getAllowedOrigins();
                assert.equal(defaultOrigins.includes('https://careerrai.vercel.app'), true);
                assert.equal(allowed.includes('https://careerrai.vercel.app'), true);
                assert.equal(allowed.includes('http://localhost:5173'), true);
                assert.equal(allowed.includes('https://genai-job-preparation-web-app.netlify.app'), true);
                assert.equal(allowed.includes('https://gen-ai-job-preparation-web-application.vercel.app'), true);
            });
        });

        it('accepts valid custom CLIENT_URL, normalizes trailing slash, and supports CORS consistently', async () => {
            await withClientUrl('https://preview.careerrai.example.com/', async () => {
                assert.equal(isAllowedOrigin('https://preview.careerrai.example.com'), true);
                assert.equal(isAllowedOrigin('https://preview.careerrai.example.com/'), true);

                const res = await request(app)
                    .get('/health')
                    .set('Origin', 'https://preview.careerrai.example.com');

                assert.equal(res.status, 200);
                assert.equal(res.headers['access-control-allow-origin'], 'https://preview.careerrai.example.com');
            });
        });

        it('supports multiple comma-separated valid origins, loopback HTTP, and deduplicates duplicates', () => {
            withClientUrl(
                ' https://app-one.example.com/ , https://careerrai.vercel.app , http://[::1]:5173 , https://app-one.example.com , https://app-two.example.com ',
                () => {
                    const allowed = getAllowedOrigins();
                    assert.equal(allowed.includes('https://app-one.example.com'), true);
                    assert.equal(allowed.includes('https://app-two.example.com'), true);
                    assert.equal(allowed.includes('http://[::1]:5173'), true);
                    assert.equal(allowed.filter((o) => o === 'https://careerrai.vercel.app').length, 1);
                    assert.equal(allowed.filter((o) => o === 'https://app-one.example.com').length, 1);
                }
            );
        });

        it('rejects wildcard, literal null, malformed URLs, credentials, remote HTTP, paths, queries, and fragments in CLIENT_URL', () => {
            const invalidEntries = [
                '*',
                'https://*.careerrai.vercel.app',
                'null',
                'NULL',
                'not-a-url',
                '   ',
                'https://user:pass@evil.example.com',
                'https://user@evil.example.com',
                'http://careerrai.vercel.app',
                'http://remote-insecure.example.com',
                'https://path.example.com/login',
                'https://query.example.com/?a=1',
                'https://fragment.example.com/#section'
            ].join(',');

            withClientUrl(invalidEntries, () => {
                const allowed = getAllowedOrigins();
                assert.equal(allowed.length, defaultOrigins.length);
                assert.equal(isAllowedOrigin('*'), false);
                assert.equal(isAllowedOrigin('null'), false);
                assert.equal(isAllowedOrigin('http://careerrai.vercel.app'), false);
                assert.equal(isAllowedOrigin('http://remote-insecure.example.com'), false);
                assert.equal(isAllowedOrigin('https://path.example.com'), false);
                assert.equal(isAllowedOrigin('https://query.example.com'), false);
                assert.equal(isAllowedOrigin('https://fragment.example.com'), false);
                assert.equal(isAllowedOrigin('https://evil.example.com'), false);
            });
        });

        it('rejects untrusted subdomain suffix lookalikes consistently', async () => {
            const res = await request(app)
                .get('/api/auth/get-me')
                .set('Origin', 'https://careerrai.vercel.app.evil.com');

            assert.equal(res.status, 403);
            assert.equal(res.headers['cache-control'], 'private, no-store');
            assert.equal(res.body.error, 'Forbidden by CORS policy');
        });
    });

    describe('Helmet HTTP Security Headers', () => {
        it('sets Cross-Origin-Resource-Policy and security headers', async () => {
            const res = await request(app).get('/health');

            assert.equal(res.status, 200);
            assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin');
            assert.equal(res.headers['x-content-type-options'], 'nosniff');
            assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
        });
    });

    describe('JWT URL Parameter Exposure Hardening', () => {
        it('rejects query parameter token on protected route', async () => {
            const res = await request(app)
                .get('/api/interview/report/someReportId?token=fakeToken')
                .set('Origin', 'http://localhost:5173');

            // Should return 401 because query param tokens are completely eliminated
            assert.equal(res.status, 401);
            assert.match(res.body.message, /Authentication required|Unauthorized/i);
        });
    });

    describe('GET Logout CSRF Removal', () => {
        it('rejects GET /api/auth/logout (404) so logout cannot be triggered via CSRF-exempt GET', async () => {
            const res = await request(app)
                .get('/api/auth/logout')
                .set('Origin', 'http://localhost:5173')
                .set('Cookie', 'token=mock_session_token');

            assert.equal(res.status, 404);
            assert.equal(res.headers['cache-control'], 'private, no-store');
            assert.equal(res.headers['set-cookie'], undefined);
        });
    });

    describe('API Cache-Control Defense', () => {
        it('sets Cache-Control: private, no-store on successful API response', async () => {
            const res = await request(app)
                .post('/api/auth/logout')
                .set('Origin', 'http://localhost:5173')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(res.status, 200);
            assert.equal(res.headers['cache-control'], 'private, no-store');
        });

        it('sets Cache-Control: private, no-store on auth failure (401)', async () => {
            const res = await request(app)
                .get('/api/interview/report/nonexistentId')
                .set('Origin', 'http://localhost:5173');

            assert.equal(res.status, 401);
            assert.equal(res.headers['cache-control'], 'private, no-store');
        });

        it('sets Cache-Control: private, no-store on genuine CSRF rejection (403)', async () => {
            // Authorized Origin passes CORS, but cookie mutation missing custom CSRF header triggers CSRF rejection
            const res = await request(app)
                .post('/api/auth/logout')
                .set('Origin', 'http://localhost:5173')
                .set('Cookie', 'token=mock_session_token_for_csrf_test');

            assert.equal(res.status, 403);
            assert.equal(res.headers['cache-control'], 'private, no-store');
            assert.equal(res.body.error, 'Forbidden by CSRF protection');
            assert.equal(res.body.message, 'CSRF verification failed: Missing required custom CSRF header.');
        });

        it('sets Cache-Control: private, no-store on CORS rejection (403) on API route', async () => {
            const res = await request(app)
                .post('/api/auth/login')
                .set('Origin', 'https://malicious-attacker.com')
                .send({ email: 'test@example.com', password: 'password123' });

            assert.equal(res.status, 403);
            assert.equal(res.headers['cache-control'], 'private, no-store');
            assert.equal(res.body.error, 'Forbidden by CORS policy');
            assert.match(res.body.message, /Origin https:\/\/malicious-attacker\.com is not allowed/);
        });

        it('sets Cache-Control: private, no-store on unhandled API middleware exception (400 via malformed JSON)', async () => {
            const res = await request(app)
                .post('/api/auth/login')
                .set('Origin', 'http://localhost:5173')
                .set('Content-Type', 'application/json')
                .send('{ malformed-json-payload');

            assert.equal(res.status, 400);
            assert.equal(res.headers['cache-control'], 'private, no-store');
            assert.match(res.body.message, /JSON/i);
        });

        it('sets Cache-Control: private, no-store on unknown /api endpoint (404)', async () => {
            const res = await request(app)
                .get('/api/nonexistent-route-for-testing')
                .set('Origin', 'http://localhost:5173');

            assert.equal(res.status, 404);
            assert.equal(res.headers['cache-control'], 'private, no-store');
        });

        it('sets Cache-Control: private, no-store on rate-limit response (429)', async () => {
            const testIp = '198.51.100.42'; // Dedicated IP for rate-limit isolation
            let lastRes;
            for (let i = 0; i < 26; i++) {
                lastRes = await request(app)
                    .post('/api/auth/login')
                    .set('X-Forwarded-For', testIp)
                    .set('Origin', 'http://localhost:5173')
                    .send({ email: 'rate@example.com', password: 'password123' });
            }

            assert.equal(lastRes.status, 429);
            assert.equal(lastRes.headers['cache-control'], 'private, no-store');
            assert.equal(lastRes.body.message, 'Too many authentication attempts. Please try again after 15 minutes.');
        });
    });
});
