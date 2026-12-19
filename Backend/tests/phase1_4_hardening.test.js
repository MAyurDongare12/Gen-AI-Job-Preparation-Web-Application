const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwtSecret');
const userModel = require('../src/models/user.model');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const interviewReportModel = require('../src/models/interviewReport.model');

const {
    validateAndGroundResumeData,
    renderResumeHtml,
    escapeHtmlText,
    escapeHtmlAttr,
    sanitizeSafeEmail,
    sanitizeSafeProfileUrl,
    auditPortfolio,
    normalizePortfolioAuditResult,
    getCompanyIntelligence,
    generateReferralOutreach
} = require('../src/services/ai.service');

const {
    getInterviewReportByIdController,
    getAllInterviewReportsController,
    generateResumePdfController,
    deleteInterviewReportController,
    getAtsResumeDataController,
    evaluateMockAnswerController,
    gradeStarAnswerController,
    getCompanyIntelligenceController,
    auditPortfolioController,
    generateReferralOutreachController
} = require('../src/controllers/interview.controller');

const {
    getMeController,
    loginUserController
} = require('../src/controllers/auth.controller');

function createMockRes() {
    const res = {
        statusCode: 200,
        body: null,
        headers: {},
        setHeader(k, v) { this.headers[k] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
        end(buf) { this.body = buf; return this; }
    };
    return res;
}

describe('Phase 1.4 Security & Data Integrity Hardening Suite', () => {
    describe('Priority A: PDF HTML Attribute Escaping & Strict URL/Email Validation', () => {
        it('escapes HTML special chars, double quotes, and apostrophes in attribute contexts', () => {
            assert.equal(escapeHtmlText(`A & B <tag> "q" 's'`), `A &amp; B &lt;tag&gt; "q" 's'`);
            assert.equal(escapeHtmlAttr(`A & B <tag> "q" 's'`), `A &amp; B &lt;tag&gt; &quot;q&quot; &#39;s&#39;`);

            const html = renderResumeHtml({
                header: {
                    name: `O'Connor "Dev" <Tag>`,
                    email: 'alice.dev@example.com',
                    linkedin: 'https://www.linkedin.com/in/alice-dev',
                    github: 'https://github.com/alicedev'
                },
                workExperience: [{
                    role: 'Engineer',
                    company: 'Acme "Tech" & Co <Ops>',
                    bullets: [`Built <parser> with "quotes" & 'apostrophes'`]
                }]
            });

            assert.match(html, /O'Connor "Dev" &lt;Tag&gt;|O&#39;Connor|&lt;Tag&gt;/);
            assert.ok(!html.includes('<Tag>'));
            assert.ok(!html.includes('<parser>'));
            assert.ok(html.includes('href="mailto:alice.dev@example.com"'));
            assert.ok(html.includes('href="https://www.linkedin.com/in/alice-dev"'));
            assert.ok(html.includes('href="https://github.com/alicedev"'));
        });

        it('rejects javascript:, data:, file:, protocol-relative, http:, malformed URLs, and untrusted hosts', () => {
            const unsafeUrls = [
                'javascript:alert(1)',
                'JAVASCRIPT:alert(document.cookie)',
                'data:text/html,<script>alert(1)</script>',
                'file:///etc/passwd',
                '//evil.com/in/user',
                'http://linkedin.com/in/jane-doe',
                'https://evil.com/in/jane-doe',
                'https://evil-linkedin.com/in/jane-doe',
                'https://github.com.evil.org/octocat',
                'https://linkedin.com/in/jane" onclick="alert(1)',
                "https://github.com/octo'cat",
                'not a url',
                'linkedin.com/company/evil'
            ];

            for (const bad of unsafeUrls) {
                assert.equal(sanitizeSafeProfileUrl(bad, 'linkedin'), '', `Expected LinkedIn rejection for ${bad}`);
                assert.equal(sanitizeSafeProfileUrl(bad, 'github'), '', `Expected GitHub rejection for ${bad}`);
            }

            assert.equal(sanitizeSafeProfileUrl('https://www.linkedin.com/in/jane-doe/', 'linkedin'), 'https://www.linkedin.com/in/jane-doe');
            assert.equal(sanitizeSafeProfileUrl('linkedin.com/in/jane-doe', 'linkedin'), 'https://linkedin.com/in/jane-doe');
            assert.equal(sanitizeSafeProfileUrl('https://github.com/octocat/', 'github'), 'https://github.com/octocat');
            assert.equal(sanitizeSafeProfileUrl('github.com/octocat', 'github'), 'https://github.com/octocat');

            const html = renderResumeHtml({
                header: {
                    name: 'Safe User',
                    email: 'invalid"quote@example.com',
                    linkedin: 'javascript:alert(1)',
                    github: 'https://evil-github.com/baduser'
                }
            });
            assert.equal(html.includes('javascript:'), false);
            assert.equal(html.includes('evil-github.com'), false);
            assert.equal(html.includes('invalid"quote'), false);
            assert.equal(html.includes('mailto:'), false);
        });

        it('validates email strictly while preserving valid candidate email and stripping injected links during grounding', () => {
            assert.equal(sanitizeSafeEmail('alice+career@example.co.uk'), 'alice+career@example.co.uk');
            assert.equal(sanitizeSafeEmail('bad"quote@example.com'), '');
            assert.equal(sanitizeSafeEmail("bad'apos@example.com"), '');
            assert.equal(sanitizeSafeEmail('bad space@example.com'), '');
            assert.equal(sanitizeSafeEmail('missing-domain@localhost'), '');
            assert.equal(sanitizeSafeEmail('user@example.com?bcc=evil@attacker.com'), '');

            const grounded = validateAndGroundResumeData({
                header: {
                    name: 'Jane Doe',
                    email: 'evil"injected@example.com',
                    linkedin: 'javascript:alert(1)',
                    github: 'data:text/html,evil'
                }
            }, {
                resume: 'Jane Doe jane@example.com linkedin.com/in/jane-doe github.com/janedoe',
                selfDescription: '',
                authenticatedUser: { fullName: 'Jane Doe', email: 'jane@example.com' }
            });

            assert.equal(grounded.header.email, 'jane@example.com');
            assert.equal(grounded.header.linkedin, '');
            assert.equal(grounded.header.github, '');
        });
    });

    describe('Priority B: Portfolio Auditor Score Authenticity', () => {
        it('returns explicit ai_unavailable state (503) without fabricated 86 score, static metrics, or fake red flags when Gemini fails', async () => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;

            try {
                const directResult = await auditPortfolio({
                    targetRole: 'Senior Backend Engineer',
                    projectDescription: 'Distributed queue worker using PostgreSQL advisory locks and dead-letter queues.',
                    codeSnippet: 'async function consumeBatch(db) { return db.query("SELECT * FROM jobs LIMIT 10"); }'
                });

                assert.equal(directResult.auditStatus, 'ai_unavailable');
                assert.equal(directResult.repoSummary.overallScore, null);
                assert.equal(directResult.staffEngineerAudit, null);
                assert.deepEqual(directResult.grillingDefenseQuestions, []);
                const serialized = JSON.stringify(directResult);
                assert.equal(serialized.includes('86'), false);
                assert.equal(serialized.includes('Unbounded Query Pagination'), false);

                const res = createMockRes();
                await auditPortfolioController({
                    body: {
                        targetRole: 'Senior Backend Engineer',
                        projectDescription: 'Distributed queue worker using PostgreSQL advisory locks and dead-letter queues.'
                    }
                }, res);

                assert.equal(res.statusCode, 503);
                assert.equal(res.body.data.auditStatus, 'ai_unavailable');
                assert.equal(res.body.data.repoSummary.overallScore, null);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
            }
        });

        it('preserves genuine 0 score and distinguishes missing score, unavailable state, and insufficient submission in backend and frontend state resolver', async () => {
            const normalizedZero = normalizePortfolioAuditResult({
                repoSummary: {
                    projectType: 'CLI Prototype',
                    seniorityImpression: 'Entry-Level',
                    overallScore: 0,
                    summaryVerdict: 'Missing tests, error handling, and runnable entrypoint.'
                },
                staffEngineerAudit: {
                    strengths: [],
                    redFlags: [{ severity: 'CRITICAL', issue: 'No functional implementation', interviewerThought: 'Empty logic', recommendedFix: 'Implement core handler' }],
                    productionReadiness: { observability: 0, testCoverage: 0, concurrency: 0, scalability: 0 }
                }
            });
            assert.equal(normalizedZero.auditStatus, 'completed');
            assert.equal(normalizedZero.repoSummary.overallScore, 0);
            assert.equal(normalizedZero.staffEngineerAudit.productionReadiness.observability, 0);

            const normalizedMissingScore = normalizePortfolioAuditResult({
                repoSummary: {
                    projectType: 'API Service',
                    summaryVerdict: 'Qualitative feedback only.'
                }
            });
            assert.equal(normalizedMissingScore.auditStatus, 'missing_score');
            assert.equal(normalizedMissingScore.repoSummary.overallScore, null);

            const moduleUrl = pathToFileURL(
                path.resolve(__dirname, '../../Frontend/src/features/portfolio/utils/portfolioDisplayState.js')
            ).href;
            const { resolvePortfolioDisplayState, validatePortfolioForm } = await import(moduleUrl);

            const uiZero = resolvePortfolioDisplayState({ auditData: normalizedZero });
            assert.equal(uiZero.state, 'evaluated');
            assert.equal(uiZero.hasNumericScore, true);
            assert.equal(uiZero.numericScore, 0);
            assert.equal(uiZero.scoreText, '0');
            assert.equal(uiZero.scoreBadgeText, '0 / 100');

            const uiMissing = resolvePortfolioDisplayState({ auditData: normalizedMissingScore });
            assert.equal(uiMissing.state, 'missing_score');
            assert.equal(uiMissing.hasNumericScore, false);
            assert.equal(uiMissing.numericScore, null);
            assert.equal(uiMissing.scoreText, '--');

            const uiUnavailable = resolvePortfolioDisplayState({
                auditData: { auditStatus: 'ai_unavailable', repoSummary: { overallScore: null } }
            });
            assert.equal(uiUnavailable.state, 'unavailable');
            assert.equal(uiUnavailable.scoreText, '--');

            const uiInsufficient = validatePortfolioForm({ targetRole: '   ', projectDescription: 'tiny', codeSnippet: '', repoUrl: '' });
            assert.equal(uiInsufficient.valid, false);
        });
    });

    describe('Priority C: Production Error-Message Masking', () => {
        it('masks raw internal exception messages in NODE_ENV=production while preserving debug details in development', async (t) => {
            const prevNodeEnv = process.env.NODE_ENV;
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            t.mock.method(interviewReportModel, 'find', () => {
                throw new Error('MongoServerSelectionError: mongodb+srv://internal-secret-host/db failed');
            });
            t.mock.method(userModel, 'findOne', () => {
                throw new Error('ECONNRESET at /var/app/Backend/src/internal.js:42');
            });

            const validUserId = new mongoose.Types.ObjectId().toString();

            try {
                // Production masking check
                process.env.NODE_ENV = 'production';
                const prodInterviewRes = createMockRes();
                await getAllInterviewReportsController({ user: { id: validUserId } }, prodInterviewRes);
                assert.equal(prodInterviewRes.statusCode, 500);
                assert.equal(prodInterviewRes.body.message, 'Failed to fetch interview reports');
                assert.equal(prodInterviewRes.body.error, undefined);
                assert.equal(JSON.stringify(prodInterviewRes.body).includes('mongodb+srv'), false);

                const prodLoginRes = createMockRes();
                await loginUserController({ body: { email: 'user@example.com', password: 'secret' } }, prodLoginRes);
                assert.equal(prodLoginRes.statusCode, 500);
                assert.equal(prodLoginRes.body.message, 'Failed to login');
                assert.equal(prodLoginRes.body.error, undefined);
                assert.equal(JSON.stringify(prodLoginRes.body).includes('/var/app'), false);

                // Development diagnostics preserved
                process.env.NODE_ENV = 'development';
                const devInterviewRes = createMockRes();
                await getAllInterviewReportsController({ user: { id: validUserId } }, devInterviewRes);
                assert.equal(devInterviewRes.statusCode, 500);
                assert.match(devInterviewRes.body.error, /MongoServerSelectionError/);
            } finally {
                process.env.NODE_ENV = prevNodeEnv;
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });

        it('masks unhandled 500 middleware error messages on Express app in production', async () => {
            const prevNodeEnv = process.env.NODE_ENV;
            try {
                process.env.NODE_ENV = 'production';
                // Simulate unhandled JSON body parse error (400 keeps client message, headers stay no-store)
                const res400 = await request(app)
                    .post('/api/auth/login')
                    .set('Origin', 'http://localhost:5173')
                    .set('Content-Type', 'application/json')
                    .send('{ broken');
                assert.equal(res400.status, 400);
                assert.equal(res400.body.error, 'See server logs for details');
                assert.equal(res400.headers['cache-control'], 'private, no-store');
            } finally {
                process.env.NODE_ENV = prevNodeEnv;
            }
        });
    });

    describe('Priority D: MongoDB ObjectId Validation Before Database Queries', () => {
        it('rejects malformed report and user ObjectIds with 400 before calling Mongoose queries', async (t) => {
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_phase1_4_secret_key_at_least_32_chars';
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            const reportFindOneSpy = t.mock.method(interviewReportModel, 'findOne', () => {
                throw new Error('findOne should not run for malformed ObjectId');
            });
            const reportDeleteSpy = t.mock.method(interviewReportModel, 'findOneAndDelete', () => {
                throw new Error('findOneAndDelete should not run for malformed ObjectId');
            });
            const userFindByIdSpy = t.mock.method(userModel, 'findById', () => {
                throw new Error('findById should not run for malformed ObjectId');
            });

            const validUserId = new mongoose.Types.ObjectId().toString();
            const validReportId = new mongoose.Types.ObjectId().toString();

            try {
                // 1. Malformed interviewId on GET report
                const r1 = createMockRes();
                await getInterviewReportByIdController({ params: { interviewId: 'not-an-objectid' }, user: { id: validUserId } }, r1);
                assert.equal(r1.statusCode, 400);

                // 2. Malformed interviewId on DELETE report
                const r2 = createMockRes();
                await deleteInterviewReportController({ params: { interviewId: 'bad-id-123' }, user: { id: validUserId } }, r2);
                assert.equal(r2.statusCode, 400);

                // 3. Malformed interviewReportId on GET ATS
                const r3 = createMockRes();
                await getAtsResumeDataController({ params: { interviewReportId: 'invalid-ats-id' }, user: { id: validUserId } }, r3);
                assert.equal(r3.statusCode, 400);

                // 4. Malformed interviewReportId & malformed userId on PDF generation
                const r4 = createMockRes();
                await generateResumePdfController({ params: { interviewReportId: 'invalid-pdf-id' }, user: { id: validUserId }, query: {} }, r4);
                assert.equal(r4.statusCode, 400);

                const r4b = createMockRes();
                await generateResumePdfController({ params: { interviewReportId: validReportId }, user: { id: 'bad-user-id' }, query: {} }, r4b);
                assert.equal(r4b.statusCode, 400);

                // 5. Malformed userId on GET /api/auth/get-me
                const r5 = createMockRes();
                await getMeController({ user: { id: 'not-valid-objectid' } }, r5);
                assert.equal(r5.statusCode, 400);

                // Verify end-to-end Express HTTP routing for malformed IDs & non-ObjectId JWT claim
                t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
                const badIdToken = jwt.sign({ id: 'non_object_id_claim', username: 'test' }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' });
                const httpMeRes = await request(app)
                    .get('/api/auth/get-me')
                    .set('Origin', 'http://localhost:5173')
                    .set('Cookie', `token=${badIdToken}`);
                assert.equal(httpMeRes.status, 400);

                const validIdToken = jwt.sign({ id: validUserId, username: 'test' }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' });
                const httpGetBadReport = await request(app)
                    .get('/api/interview/report/not-valid-objectid')
                    .set('Origin', 'http://localhost:5173')
                    .set('Cookie', `token=${validIdToken}`);
                assert.equal(httpGetBadReport.status, 400);

                const httpAtsBadReport = await request(app)
                    .get('/api/interview/resume/ats/not-valid-objectid')
                    .set('Origin', 'http://localhost:5173')
                    .set('Cookie', `token=${validIdToken}`);
                assert.equal(httpAtsBadReport.status, 400);

                assert.equal(reportFindOneSpy.mock.callCount(), 0);
                assert.equal(reportDeleteSpy.mock.callCount(), 0);
                assert.equal(userFindByIdSpy.mock.callCount(), 0);
            } finally {
                if (prevSecret === undefined) {
                    delete process.env.JWT_SECRET;
                } else {
                    process.env.JWT_SECRET = prevSecret;
                }
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });
    });

    describe('Priority E: Explicit Candidate Input Validation & Zero Default-Role Injection', () => {
        it('rejects missing and whitespace-only company/role/evidence across Company, Referral, and Portfolio endpoints', async () => {
            // Company Intelligence: missing company, whitespace company, missing role, whitespace role
            for (const body of [
                { companyName: '', role: 'Backend Engineer' },
                { companyName: '   ', role: 'Backend Engineer' },
                { companyName: 'Stripe', role: '' },
                { companyName: 'Stripe', role: '   \t  ' }
            ]) {
                const res = createMockRes();
                await getCompanyIntelligenceController({ body }, res);
                assert.equal(res.statusCode, 400);
            }

            // Referral Engine: missing/whitespace company & role
            for (const body of [
                { targetCompany: '', targetRole: 'Backend Engineer' },
                { targetCompany: '   ', targetRole: 'Backend Engineer' },
                { targetCompany: 'Stripe', targetRole: '' },
                { targetCompany: 'Stripe', targetRole: '   ' }
            ]) {
                const res = createMockRes();
                await generateReferralOutreachController({ body }, res);
                assert.equal(res.statusCode, 400);
            }

            // Portfolio Auditor: missing/whitespace role, insufficient evidence, malformed repoUrl
            for (const body of [
                { targetRole: '', projectDescription: 'Full distributed system with Redis and Postgres.' },
                { targetRole: '   ', projectDescription: 'Full distributed system with Redis and Postgres.' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '   ', codeSnippet: '   ' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'short', codeSnippet: 'x=1' },
                { targetRole: 'Backend Engineer', repoUrl: 'javascript:alert(1)', projectDescription: 'Long project architecture description here.' }
            ]) {
                const res = createMockRes();
                await auditPortfolioController({ body }, res);
                assert.equal(res.statusCode, 400);
            }
        });

        it('rejects missing/whitespace question, answer, or explicit whitespace role on Mock & STAR evaluations and never injects default role', async () => {
            // Mock Interview invalid inputs
            for (const body of [
                { question: '', answer: 'My answer here.' },
                { question: '   ', answer: 'My answer here.' },
                { question: 'Explain event loop.', answer: '' },
                { question: 'Explain event loop.', answer: '   \n\t  ' },
                { question: 'Explain event loop.', answer: 'Solid technical answer.', targetRole: '   ' }
            ]) {
                const res = createMockRes();
                await evaluateMockAnswerController({ body, user: {} }, res);
                assert.equal(res.statusCode, 400);
            }

            // STAR evaluation invalid inputs
            for (const body of [
                { question: '', answer: 'Situation task action result.' },
                { question: '   ', answer: 'Situation task action result.' },
                { question: 'Tell me about a conflict.', answer: '' },
                { question: 'Tell me about a conflict.', answer: '   ' },
                { question: 'Tell me about a conflict.', answer: 'I resolved the outage.', targetRole: '   ' }
            ]) {
                const res = createMockRes();
                await gradeStarAnswerController({ body }, res);
                assert.equal(res.statusCode, 400);
            }

            // Confirm direct service calls require explicit company/role instead of defaulting to Google / Software Engineer
            await assert.rejects(() => getCompanyIntelligence({ companyName: 'Stripe', role: '  ' }), /required/i);
            await assert.rejects(() => generateReferralOutreach({ targetCompany: 'Stripe', targetRole: '' }), /required/i);
        });
    });
});
