const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerHooks } = require('node:module');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../src/app');
const { validateJwtSecret, getJwtSecret } = require('../src/config/jwtSecret');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const interviewReportModel = require('../src/models/interviewReport.model');

const FRONTEND_DIR = path.resolve(__dirname, '../../Frontend');
const INTERVIEW_API_PATH = path.join(FRONTEND_DIR, 'src/features/interview/services/interview.api.js');
const API_CLIENT_PATH = path.join(FRONTEND_DIR, 'src/services/apiClient.js');

let loadCounter = 0;

/**
 * Loads Frontend/src/features/interview/services/interview.api.js in Node ESM
 * with a virtual in-memory stub for apiClient so real exported functions execute
 * and record exact HTTP methods, URLs, payloads, and request configs.
 */
async function loadInterviewApiWithRecorder() {
    const calls = [];
    loadCounter += 1;
    const channelKey = `__careerAiRecordedApiCalls_${loadCounter}`;
    globalThis[channelKey] = calls;

    const apiClientUrl = pathToFileURL(API_CLIENT_PATH).href;
    const stubModuleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(`
        const record = (method, url, data, config) => {
            globalThis[${JSON.stringify(channelKey)}].push({ method, url, data, config });
            return Promise.resolve({ data: { ok: true, method, url } });
        };
        const api = {
            get: (url, config) => record('GET', url, undefined, config),
            post: (url, data, config) => record('POST', url, data, config),
            delete: (url, config) => record('DELETE', url, undefined, config)
        };
        export default api;
    `)}`;

    const hook = registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier.endsWith('/apiClient') || specifier.endsWith('/apiClient.js') || specifier === apiClientUrl) {
                return { url: stubModuleUrl, shortCircuit: true };
            }
            return nextResolve(specifier, context);
        }
    });

    try {
        const moduleUrl = `${pathToFileURL(INTERVIEW_API_PATH).href}?testRun=${loadCounter}`;
        const mod = await import(moduleUrl);
        return {
            mod,
            calls,
            cleanup: () => { delete globalThis[channelKey]; }
        };
    } finally {
        hook.deregister();
    }
}

function collectFrontendFiles(dir) {
    const results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectFrontendFiles(fullPath));
        } else if (/\.(js|jsx)$/.test(entry.name)) {
            results.push(fullPath);
        }
    }
    return results;
}

describe('Phase 2.41 Interview API Trailing-Slash & Proxy Compatibility Suite', () => {
    describe('Frontend interview.api.js Contract Execution', () => {
        it('uses POST /api/interview (no trailing slash) for report generation', async () => {
            const { mod, calls, cleanup } = await loadInterviewApiWithRecorder();
            try {
                await mod.generateInterviewReport({
                    jobDescription: 'Senior Backend Engineer',
                    selfDescription: '6 years Node.js and MongoDB',
                    resumeFile: null
                });

                assert.equal(calls.length, 1);
                assert.equal(calls[0].method, 'POST');
                assert.equal(calls[0].url, '/api/interview');
                assert.equal(calls[0].url.endsWith('/'), false);
                assert.ok(calls[0].data instanceof FormData);
                assert.equal(calls[0].data.get('jobDescription'), 'Senior Backend Engineer');
                assert.equal(calls[0].config?.headers?.['Content-Type'], 'multipart/form-data');
            } finally {
                cleanup();
            }
        });

        it('uses GET /api/interview (no trailing slash) for interview history retrieval', async () => {
            const { mod, calls, cleanup } = await loadInterviewApiWithRecorder();
            try {
                await mod.getAllInterviewReports();

                assert.equal(calls.length, 1);
                assert.equal(calls[0].method, 'GET');
                assert.equal(calls[0].url, '/api/interview');
                assert.equal(calls[0].url.endsWith('/'), false);
            } finally {
                cleanup();
            }
        });

        it('keeps all remaining interview API routes free of trailing slashes and matching backend routes', async () => {
            const { mod, calls, cleanup } = await loadInterviewApiWithRecorder();
            try {
                await mod.getInterviewReportById('abc123');
                await mod.deleteInterviewReport('abc123');
                await mod.generateResumePdf({ interviewReportId: 'abc123' });
                await mod.getAtsResumeData('abc123');
                await mod.evaluateMockAnswerApi({ interviewReportId: 'abc123', persona: 'Alex', question: 'Q', answer: 'A' });
                await mod.gradeStarAnswerApi({ question: 'Q', answer: 'A', targetRole: 'SWE' });
                await mod.simulateSalaryNegotiationApi({ role: 'SWE', location: 'Remote', yoe: 5, currentOffer: '$150k' });
                await mod.getCompanyIntelligenceApi({ companyName: 'Acme', role: 'SWE' });
                await mod.auditPortfolioApi({ projectDescription: 'Distributed queue', targetRole: 'SWE' });
                await mod.generateReferralOutreachApi({ targetCompany: 'Acme', targetRole: 'SWE' });

                const expected = [
                    ['GET', '/api/interview/report/abc123'],
                    ['DELETE', '/api/interview/report/abc123'],
                    ['GET', '/api/interview/resume/pdf/abc123'],
                    ['GET', '/api/interview/resume/ats/abc123'],
                    ['POST', '/api/interview/mock/evaluate'],
                    ['POST', '/api/interview/star/evaluate'],
                    ['POST', '/api/interview/salary/negotiate'],
                    ['POST', '/api/interview/company/intelligence'],
                    ['POST', '/api/interview/portfolio/audit'],
                    ['POST', '/api/interview/referral/outreach']
                ];

                assert.equal(calls.length, expected.length);
                calls.forEach((call, idx) => {
                    assert.equal(call.method, expected[idx][0]);
                    assert.equal(call.url, expected[idx][1]);
                    assert.equal(call.url.endsWith('/'), false);
                });
            } finally {
                cleanup();
            }
        });
    });

    describe('Frontend Vercel Proxy Compatibility Audit', () => {
        it('keeps /api/:path* rewrite active and ensures zero frontend /api/* calls end with a trailing slash', () => {
            const vercelConfig = JSON.parse(
                fs.readFileSync(path.join(FRONTEND_DIR, 'vercel.json'), 'utf8')
            );
            assert.ok(Array.isArray(vercelConfig.rewrites) && vercelConfig.rewrites.length >= 2);
            assert.equal(vercelConfig.rewrites[0].source, '/api/:path*');
            assert.equal(
                vercelConfig.rewrites[0].destination,
                'https://gen-ai-job-preparation-web-application.onrender.com/api/:path*'
            );

            const apiLiterals = [];
            const srcFiles = collectFrontendFiles(path.join(FRONTEND_DIR, 'src'));
            const apiUrlPattern = /['"`](?:[^'"`]*?)(\/api\/[^'"`?\s]*)/g;

            for (const filePath of srcFiles) {
                const content = fs.readFileSync(filePath, 'utf8');
                let match;
                while ((match = apiUrlPattern.exec(content)) !== null) {
                    apiLiterals.push({
                        file: path.relative(FRONTEND_DIR, filePath),
                        url: match[1]
                    });
                }
            }

            assert.ok(apiLiterals.length >= 17, 'Expected all frontend /api/ calls to be audited');
            const trailingSlashCalls = apiLiterals.filter(item => item.url.endsWith('/'));
            assert.deepEqual(trailingSlashCalls, [], 'No frontend /api/ URL may end with a trailing slash');
        });
    });

    describe('Backend Express /api/interview & Existing Routes Integration', () => {
        function issueCookieToken() {
            validateJwtSecret();
            return jwt.sign(
                { id: new mongoose.Types.ObjectId().toString(), username: 'tester' },
                getJwtSecret(),
                { expiresIn: '1h' }
            );
        }

        it('routes POST /api/interview to generateInterviewReportController and returns backend JSON (never 405 or HTML)', async (t) => {
            const unauthRes = await request(app)
                .post('/api/interview')
                .set('Origin', 'https://careerrai.vercel.app')
                .set('X-Requested-With', 'XMLHttpRequest');

            assert.equal(unauthRes.status, 401);
            assert.match(unauthRes.headers['content-type'] || '', /application\/json/);
            assert.equal(unauthRes.headers['cache-control'], 'private, no-store');

            const token = issueCookieToken();
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);

            try {
                const res = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('selfDescription', 'Backend engineer');

                assert.equal(res.status, 400);
                assert.notEqual(res.status, 405);
                assert.match(res.headers['content-type'] || '', /application\/json/);
                assert.equal(res.headers['cache-control'], 'private, no-store');
                assert.match(res.body.message, /job description/i);
                assert.equal(res.text.includes('<!doctype html>'), false);
            } finally {
                if (origReadyDesc) {
                    Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                }
            }
        });

        it('routes GET /api/interview to getAllInterviewReportsController and returns JSON history (never SPA HTML)', async (t) => {
            const unauthRes = await request(app)
                .get('/api/interview')
                .set('Origin', 'https://careerrai.vercel.app');

            assert.equal(unauthRes.status, 401);
            assert.match(unauthRes.headers['content-type'] || '', /application\/json/);

            const token = issueCookieToken();
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(interviewReportModel, 'find', () => ({
                select: () => ({
                    sort: () => ({
                        skip: () => ({
                            limit: async () => ([
                                { _id: new mongoose.Types.ObjectId().toString(), title: 'Staff Engineer', matchScore: 84 }
                            ])
                        })
                    })
                })
            }));
            t.mock.method(interviewReportModel, 'countDocuments', async () => 1);

            try {
                const res = await request(app)
                    .get('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('Cookie', `token=${token}`);

                assert.equal(res.status, 200);
                assert.match(res.headers['content-type'] || '', /application\/json/);
                assert.equal(res.headers['cache-control'], 'private, no-store');
                assert.equal(res.body.message, 'Interview reports fetched successfully');
                assert.equal(res.body.interviewReports.length, 1);
                assert.equal(res.body.interviewReports[0].title, 'Staff Engineer');
            } finally {
                if (origReadyDesc) {
                    Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                }
            }
        });

        it('preserves existing interview endpoints without regressions', async () => {
            const endpoints = [
                ['get', '/api/interview/report/nonexistentId'],
                ['delete', '/api/interview/report/nonexistentId'],
                ['get', '/api/interview/resume/ats/nonexistentId'],
                ['get', '/api/interview/resume/pdf/nonexistentId'],
                ['post', '/api/interview/mock/evaluate'],
                ['post', '/api/interview/star/evaluate'],
                ['post', '/api/interview/salary/negotiate'],
                ['post', '/api/interview/company/intelligence'],
                ['post', '/api/interview/portfolio/audit'],
                ['post', '/api/interview/referral/outreach']
            ];

            for (const [method, url] of endpoints) {
                const req = request(app)[method](url).set('Origin', 'https://careerrai.vercel.app');
                if (method !== 'get') {
                    req.set('X-Requested-With', 'XMLHttpRequest');
                }
                const res = await req;
                assert.equal(res.status, 401, `${method.toUpperCase()} ${url} should reach auth middleware and return 401`);
                assert.match(res.headers['content-type'] || '', /application\/json/);
                assert.equal(res.headers['cache-control'], 'private, no-store');
            }
        });
    });
});
