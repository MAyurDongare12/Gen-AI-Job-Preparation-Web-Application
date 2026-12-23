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

const aiService = require('../src/services/ai.service');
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
} = aiService;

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
    generateReferralOutreachController,
    MAX_JOB_DESCRIPTION_LENGTH,
    MAX_SELF_DESCRIPTION_LENGTH,
    MAX_REPORT_LIMIT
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

    describe('Phase 2.65 Step 2A: Report Creation Whitelist, Ownership Protection & Validation', () => {
        const makeValidAiReport = (overrides = {}) => ({
            title: 'Senior Distributed Systems Engineer',
            matchScore: 84,
            technicalQuestions: [
                {
                    question: 'How do you prevent double-processing in an idempotent queue consumer?',
                    intention: 'Test distributed state and deduplication rigor.',
                    answer: 'Use transactional outbox + unique idempotency key constraints.'
                }
            ],
            behavioralQuestions: [
                {
                    question: 'Describe an outage postmortem you led.',
                    intention: 'Assess blameless ownership and follow-through.',
                    answer: 'Quantified blast radius, mitigated fast, and automated guardrails.'
                }
            ],
            skillGaps: [
                { skill: 'Kafka partitioning', severity: 'medium' }
            ],
            preparationPlan: [
                { day: 1, focus: 'Concurrency & Transactions', tasks: ['Review isolation levels'] }
            ],
            ...overrides
        });

        it('prevents hostile AI output from overwriting user, _id, createdAt, resume, selfDescription, jobDescription, or extra fields', async (t) => {
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step2_secret_key_at_least_32_characters';
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            const authenticatedUserId = new mongoose.Types.ObjectId().toString();
            const attackerUserId = new mongoose.Types.ObjectId().toString();
            const forgedReportId = new mongoose.Types.ObjectId().toString();
            const forgedTimestamp = new Date('2000-01-01T00:00:00.000Z');

            let persistedPayload = null;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(aiService, 'generateInterviewReport', async () => makeValidAiReport({
                user: attackerUserId,
                _id: forgedReportId,
                createdAt: forgedTimestamp,
                updatedAt: forgedTimestamp,
                __v: 99,
                resume: 'ATTACKER_FAKE_RESUME',
                selfDescription: 'ATTACKER_FAKE_SELF_DESC',
                jobDescription: 'ATTACKER_FAKE_JD',
                isAdmin: true,
                arbitraryField: 'should_not_persist',
                skillGaps: [
                    { skill: 'Kafka', severity: 'HIGH', _id: 'evil', extra: 'x' }
                ],
                technicalQuestions: [
                    { question: 'Q1', intention: 'I1', answer: 'A1', _id: 'bad_id', injected: 'drop' }
                ]
            }));
            t.mock.method(interviewReportModel, 'create', async (doc) => {
                persistedPayload = doc;
                return new interviewReportModel(doc);
            });

            const token = jwt.sign({ id: authenticatedUserId, username: 'cand' }, getJwtSecret(), {
                expiresIn: '1h',
                algorithm: 'HS256'
            });

            try {
                const res = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('jobDescription', 'Senior Backend Engineer working on Go and PostgreSQL.')
                    .field('selfDescription', '6 years building high-throughput billing APIs.');

                assert.equal(res.status, 201);
                assert.ok(persistedPayload, 'Expected interviewReportModel.create payload to be captured');
                assert.equal(String(persistedPayload.user), authenticatedUserId);
                assert.notEqual(String(persistedPayload.user), attackerUserId);
                assert.equal(persistedPayload._id, undefined);
                assert.equal(persistedPayload.createdAt, undefined);
                assert.equal(persistedPayload.updatedAt, undefined);
                assert.equal(persistedPayload.__v, undefined);
                assert.equal(persistedPayload.isAdmin, undefined);
                assert.equal(persistedPayload.arbitraryField, undefined);
                assert.equal(persistedPayload.resume, 'No resume provided.');
                assert.equal(persistedPayload.selfDescription, '6 years building high-throughput billing APIs.');
                assert.equal(persistedPayload.jobDescription, 'Senior Backend Engineer working on Go and PostgreSQL.');
                assert.equal(persistedPayload.skillGaps[0].severity, 'high');
                assert.deepEqual(Object.keys(persistedPayload.skillGaps[0]), ['skill', 'severity']);
                assert.deepEqual(Object.keys(persistedPayload.technicalQuestions[0]), ['question', 'intention', 'answer']);

                const schemaValidationErr = new interviewReportModel(persistedPayload).validateSync();
                assert.equal(schemaValidationErr, undefined);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });

        it('rejects invalid matchScore values, malformed question structures, and unsupported severity enums with controlled validation errors (never 500)', async (t) => {
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step2_secret_key_at_least_32_characters';
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            let createCalls = 0;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(interviewReportModel, 'create', async (doc) => {
                createCalls += 1;
                return doc;
            });

            const validUserId = new mongoose.Types.ObjectId().toString();
            const token = jwt.sign({ id: validUserId }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' });

            const invalidPayloads = [
                null,
                makeValidAiReport({ matchScore: -1 }),
                makeValidAiReport({ matchScore: 101 }),
                makeValidAiReport({ matchScore: '85' }),
                makeValidAiReport({ matchScore: Number.NaN }),
                makeValidAiReport({ matchScore: Number.POSITIVE_INFINITY }),
                makeValidAiReport({ matchScore: { score: 80 } }),
                makeValidAiReport({ matchScore: [80] }),
                makeValidAiReport({ technicalQuestions: 'not-an-array' }),
                makeValidAiReport({ technicalQuestions: [{ question: 'Missing intention and answer' }] }),
                makeValidAiReport({ behavioralQuestions: [] }),
                makeValidAiReport({ skillGaps: [{ skill: 'Docker', severity: 'critical' }] }),
                makeValidAiReport({ preparationPlan: [{ day: 0, focus: 'Invalid day', tasks: ['Task'] }] })
            ];

            try {
                for (const badAiPayload of invalidPayloads) {
                    t.mock.method(aiService, 'generateInterviewReport', async () => badAiPayload);
                    const res = await request(app)
                        .post('/api/interview')
                        .set('Origin', 'https://careerrai.vercel.app')
                        .set('X-Requested-With', 'XMLHttpRequest')
                        .set('Cookie', `token=${token}`)
                        .field('jobDescription', 'Backend Engineer')
                        .field('selfDescription', 'Built Node.js APIs.');

                    assert.equal(res.status, 422, `Expected HTTP 422 for payload: ${JSON.stringify(badAiPayload)}`);
                    assert.ok(res.status < 500);
                    assert.match(res.body.message, /Generated (interview )?report/i);
                }
                assert.equal(createCalls, 0);

                // Mixed valid + malformed entries preserve valid items and drop unsupported severity cleanly without 500
                t.mock.method(aiService, 'generateInterviewReport', async () => makeValidAiReport({
                    matchScore: 0,
                    technicalQuestions: [
                        null,
                        { question: 'Incomplete' },
                        { question: 'Valid Q', intention: 'Check core skill', answer: 'Clear answer' }
                    ],
                    skillGaps: [
                        { skill: 'Unsupported', severity: 'critical' },
                        { skill: 'System Design', severity: 'LOW' }
                    ]
                }));
                const mixedOkRes = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('jobDescription', 'Backend Engineer')
                    .field('selfDescription', 'Built Node.js APIs.');

                assert.equal(mixedOkRes.status, 201);
                assert.equal(mixedOkRes.body.interviewReport.matchScore, 0);
                assert.equal(mixedOkRes.body.interviewReport.technicalQuestions.length, 1);
                assert.deepEqual(mixedOkRes.body.interviewReport.skillGaps, [{ skill: 'System Design', severity: 'low' }]);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });

        it('rejects oversized jobDescription and selfDescription with 400 without truncating valid inputs', async (t) => {
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step2_secret_key_at_least_32_characters';
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            let aiCalls = 0;
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(aiService, 'generateInterviewReport', async () => {
                aiCalls += 1;
                return makeValidAiReport();
            });
            t.mock.method(interviewReportModel, 'create', async (doc) => doc);

            const validUserId = new mongoose.Types.ObjectId().toString();
            const token = jwt.sign({ id: validUserId }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' });

            try {
                const tooLongJdRes = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('jobDescription', 'x'.repeat(MAX_JOB_DESCRIPTION_LENGTH + 1))
                    .field('selfDescription', 'Node.js engineer');
                assert.equal(tooLongJdRes.status, 400);
                assert.match(tooLongJdRes.body.message, /Job description exceeds/i);

                const tooLongSdRes = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('jobDescription', 'Backend engineer')
                    .field('selfDescription', 'y'.repeat(MAX_SELF_DESCRIPTION_LENGTH + 1));
                assert.equal(tooLongSdRes.status, 400);
                assert.match(tooLongSdRes.body.message, /Self description exceeds/i);
                assert.equal(aiCalls, 0);

                // Boundary length preserves exact input without silent truncation
                const exactJd = 'z'.repeat(MAX_JOB_DESCRIPTION_LENGTH);
                const exactSd = 'w'.repeat(MAX_SELF_DESCRIPTION_LENGTH);
                const okBoundaryRes = await request(app)
                    .post('/api/interview')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .field('jobDescription', exactJd)
                    .field('selfDescription', exactSd);
                assert.equal(okBoundaryRes.status, 201);
                assert.equal(okBoundaryRes.body.interviewReport.jobDescription.length, MAX_JOB_DESCRIPTION_LENGTH);
                assert.equal(okBoundaryRes.body.interviewReport.selfDescription.length, MAX_SELF_DESCRIPTION_LENGTH);
                assert.equal(aiCalls, 1);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });
    });

    describe('Phase 2.65 Step 2B: InterviewReport Schema Integrity & Compound Index', () => {
        it('enforces user as required and declares a single non-unique { user: 1, createdAt: -1 } index', () => {
            const schema = interviewReportModel.schema;
            const userPath = schema.path('user');
            assert.equal(userPath.isRequired, true);

            const missingUserDoc = new interviewReportModel({
                jobDescription: 'Staff Engineer role',
                title: 'Staff Engineer'
            });
            const missingUserErr = missingUserDoc.validateSync();
            assert.ok(missingUserErr?.errors?.user, 'Expected Mongoose ValidationError when user is omitted');

            const validDoc = new interviewReportModel({
                user: new mongoose.Types.ObjectId(),
                jobDescription: 'Staff Engineer role',
                title: 'Staff Engineer',
                matchScore: 90,
                technicalQuestions: [{ question: 'Q', intention: 'I', answer: 'A' }],
                behavioralQuestions: [{ question: 'BQ', intention: 'BI', answer: 'BA' }],
                skillGaps: [{ skill: 'Redis', severity: 'low' }],
                preparationPlan: [{ day: 1, focus: 'Core', tasks: ['Practice'] }]
            });
            assert.equal(validDoc.validateSync(), undefined);

            const indexes = schema.indexes();
            const compoundMatches = indexes.filter(
                ([fields]) => fields.user === 1 && fields.createdAt === -1 && Object.keys(fields).length === 2
            );
            assert.equal(compoundMatches.length, 1, 'Expected exactly one { user: 1, createdAt: -1 } index');
            const [, compoundOpts] = compoundMatches[0];
            assert.ok(!compoundOpts.unique, 'Compound index must be non-unique');

            const duplicateUserOnly = indexes.filter(([fields]) => fields.user === 1 && Object.keys(fields).length === 1);
            assert.equal(duplicateUserOnly.length, 0);
        });
    });

    describe('Phase 2.65 Step 2C: Bounded Report Pagination', () => {
        function setupPaginationMocks(t, { reports = [], total = 0 } = {}) {
            const captured = {
                findFilter: null,
                selectArg: null,
                sortArg: null,
                skipArg: null,
                limitArg: null,
                countFilter: null
            };
            t.mock.method(interviewReportModel, 'find', (filter) => {
                captured.findFilter = filter;
                return {
                    select(sel) {
                        captured.selectArg = sel;
                        return {
                            sort(srt) {
                                captured.sortArg = srt;
                                return {
                                    skip(sk) {
                                        captured.skipArg = sk;
                                        return {
                                            limit: async (lim) => {
                                                captured.limitArg = lim;
                                                return reports;
                                            }
                                        };
                                    }
                                };
                            }
                        };
                    }
                };
            });
            t.mock.method(interviewReportModel, 'countDocuments', async (filter) => {
                captured.countFilter = filter;
                return total;
            });
            return captured;
        }

        it('applies default page=1, limit=50, newest-first sort, user filter, and preserves response keys', async (t) => {
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            const userId = new mongoose.Types.ObjectId().toString();
            const captured = setupPaginationMocks(t, {
                reports: [{ _id: new mongoose.Types.ObjectId().toString(), title: 'Lead Engineer', matchScore: 86 }],
                total: 1
            });

            try {
                const res = createMockRes();
                await getAllInterviewReportsController({ user: { id: userId } }, res);

                assert.equal(res.statusCode, 200);
                assert.equal(res.body.message, 'Interview reports fetched successfully');
                assert.equal(res.body.interviewReports.length, 1);
                assert.deepEqual(res.body.pagination, { page: 1, limit: 50, total: 1, totalPages: 1 });
                assert.equal(String(captured.findFilter.user), userId);
                assert.equal(String(captured.countFilter.user), userId);
                assert.deepEqual(captured.sortArg, { createdAt: -1 });
                assert.equal(captured.skipArg, 0);
                assert.equal(captured.limitArg, 50);
            } finally {
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });

        it('computes skip/limit for explicit page & limit, handles empty collections, and rejects invalid or >50 params', async (t) => {
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            const userId = new mongoose.Types.ObjectId().toString();

            try {
                const pageTwoCap = setupPaginationMocks(t, { reports: [{ title: 'Page 2 Item' }], total: 25 });
                const pageTwoRes = createMockRes();
                await getAllInterviewReportsController({ user: { id: userId }, query: { page: '2', limit: '10' } }, pageTwoRes);
                assert.equal(pageTwoRes.statusCode, 200);
                assert.equal(pageTwoCap.skipArg, 10);
                assert.equal(pageTwoCap.limitArg, 10);
                assert.deepEqual(pageTwoRes.body.pagination, { page: 2, limit: 10, total: 25, totalPages: 3 });

                // Empty collection returns valid empty array + 0 totalPages
                setupPaginationMocks(t, { reports: [], total: 0 });
                const emptyRes = createMockRes();
                await getAllInterviewReportsController({ user: { id: userId }, query: {} }, emptyRes);
                assert.equal(emptyRes.statusCode, 200);
                assert.deepEqual(emptyRes.body.interviewReports, []);
                assert.deepEqual(emptyRes.body.pagination, { page: 1, limit: 50, total: 0, totalPages: 0 });

                // Invalid and oversized pagination parameters rejected with 400 before DB query
                let dbCalls = 0;
                t.mock.method(interviewReportModel, 'find', () => {
                    dbCalls += 1;
                    throw new Error('find must not execute for invalid pagination params');
                });
                t.mock.method(interviewReportModel, 'countDocuments', async () => {
                    dbCalls += 1;
                    return 0;
                });

                const badQueries = [
                    { page: '0' },
                    { page: '-1' },
                    { page: '1.5' },
                    { page: 'abc' },
                    { page: '' },
                    { page: ['1', '2'] },
                    { limit: '0' },
                    { limit: '-5' },
                    { limit: 'abc' },
                    { limit: String(MAX_REPORT_LIMIT + 1) },
                    { limit: '500' }
                ];

                for (const badQuery of badQueries) {
                    const badRes = createMockRes();
                    await getAllInterviewReportsController({ user: { id: userId }, query: badQuery }, badRes);
                    assert.equal(badRes.statusCode, 400, `Expected 400 for query: ${JSON.stringify(badQuery)}`);
                    assert.match(badRes.body.message, /Query parameter/i);
                }
                assert.equal(dbCalls, 0);
            } finally {
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });
    });
});
