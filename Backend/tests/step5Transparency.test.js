const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwtSecret');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const interviewReportModel = require('../src/models/interviewReport.model');
const aiService = require('../src/services/ai.service');
const {
    generateInterviewReport,
    evaluateMockAnswer,
    gradeStarAnswer,
    simulateSalaryNegotiation,
    getCompanyIntelligence,
    auditPortfolio,
    validatePortfolioSubmission,
    generateReferralOutreach
} = aiService;
const { auditPortfolioController, buildValidatedInterviewReportPayload } = require('../src/controllers/interview.controller');

function makeFakeAiClient(payloadOrError) {
    return {
        getGenerativeModel() {
            return {
                async generateContent() {
                    if (payloadOrError instanceof Error) {
                        throw payloadOrError;
                    }
                    return {
                        response: {
                            text: () => JSON.stringify(payloadOrError)
                        }
                    };
                }
            };
        }
    };
}

describe('Phase 2.65 Step 5: Portfolio Evidence Verification & AI Fallback Transparency', () => {
    describe('Portfolio Auditor Evidence Validation (Backend & Frontend Parity)', () => {
        it('rejects GitHub URL alone, empty/whitespace descriptions, and sub-threshold evidence on backend & frontend', async () => {
            const urlOnly = {
                targetRole: 'Senior Backend Engineer',
                repoUrl: 'https://github.com/octocat/distributed-queue',
                projectDescription: '',
                codeSnippet: ''
            };
            const urlOnlyWhitespace = {
                targetRole: 'Senior Backend Engineer',
                repoUrl: 'https://github.com/octocat/distributed-queue',
                projectDescription: '    \n\t   ',
                codeSnippet: '     '
            };
            const shortDescWithUrl = {
                targetRole: 'Senior Backend Engineer',
                repoUrl: 'https://github.com/octocat/distributed-queue',
                projectDescription: '12345678901234', // 14 chars (< 15)
                codeSnippet: 'short()' // 7 chars (< 20)
            };
            const shortCodeWithUrl = {
                targetRole: 'Senior Backend Engineer',
                repoUrl: 'https://github.com/octocat/distributed-queue',
                projectDescription: 'tiny',
                codeSnippet: 'const a = 1 + 2 +3;' // 19 chars (< 20)
            };

            const frontendPortfolioMod = await import(
                pathToFileURL(path.resolve(__dirname, '../../Frontend/src/features/portfolio/utils/portfolioDisplayState.js')).href
            );

            for (const badInput of [urlOnly, urlOnlyWhitespace, shortDescWithUrl, shortCodeWithUrl]) {
                const backendCheck = validatePortfolioSubmission(badInput);
                assert.equal(backendCheck.valid, false);
                assert.match(backendCheck.message, /15 characters|20 characters/i);

                const frontendCheck = frontendPortfolioMod.validatePortfolioForm(badInput);
                assert.equal(frontendCheck.valid, false);
                assert.match(frontendCheck.error, /15 characters|20 characters/i);

                const directAudit = await auditPortfolio(badInput);
                assert.equal(directAudit.auditStatus, 'insufficient_data');
                assert.equal(directAudit.repoSummary.overallScore, null);
            }

            // Accepted inputs: valid description alone, valid snippet alone, or description + supplementary URL
            const validDescOnly = validatePortfolioSubmission({
                targetRole: 'Senior Backend Engineer',
                repoUrl: '',
                projectDescription: 'Distributed queue worker with idempotency keys.',
                codeSnippet: ''
            });
            assert.equal(validDescOnly.valid, true);

            const validSnippetOnly = validatePortfolioSubmission({
                targetRole: 'Senior Backend Engineer',
                repoUrl: '',
                projectDescription: '',
                codeSnippet: 'async function lockJob(db, id) { return db.query("SELECT 1", [id]); }'
            });
            assert.equal(validSnippetOnly.valid, true);

            const validDescWithUrl = validatePortfolioSubmission({
                targetRole: 'Senior Backend Engineer',
                repoUrl: 'https://github.com/octocat/distributed-queue',
                projectDescription: 'Distributed queue worker with PostgreSQL advisory locks.',
                codeSnippet: ''
            });
            assert.equal(validDescWithUrl.valid, true);
            assert.equal(validDescWithUrl.cleanRepoUrl, 'https://github.com/octocat/distributed-queue');

            // Verify frontend agrees on valid submissions
            assert.equal(frontendPortfolioMod.validatePortfolioForm({
                targetRole: 'Senior Backend Engineer',
                repoUrl: '',
                projectDescription: 'Distributed queue worker with idempotency keys.',
                codeSnippet: ''
            }).valid, true);
            assert.equal(frontendPortfolioMod.validatePortfolioForm({
                targetRole: 'Senior Backend Engineer',
                repoUrl: '',
                projectDescription: '',
                codeSnippet: 'async function lockJob(db, id) { return db.query("SELECT 1", [id]); }'
            }).valid, true);
        });

        it('rejects URL-only direct POST /api/interview/portfolio-audit calls with HTTP 400 before invoking AI', async (t) => {
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step5_portfolio_jwt_secret_at_least_32_chars';
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            const token = jwt.sign({ id: new mongoose.Types.ObjectId().toString() }, getJwtSecret(), {
                expiresIn: '1h',
                algorithm: 'HS256'
            });

            try {
                const httpRes = await request(app)
                    .post('/api/interview/portfolio/audit')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        targetRole: 'Staff Backend Engineer',
                        repoUrl: 'https://github.com/octocat/hello-world',
                        projectDescription: '',
                        codeSnippet: ''
                    });

                assert.equal(httpRes.status, 400);
                assert.match(httpRes.body.message, /Insufficient portfolio evidence/i);

                const mockRes = {
                    statusCode: 200,
                    body: null,
                    status(c) { this.statusCode = c; return this; },
                    json(p) { this.body = p; return this; }
                };
                await auditPortfolioController({
                    body: {
                        targetRole: 'Staff Backend Engineer',
                        repoUrl: 'https://github.com/octocat/hello-world',
                        projectDescription: 'too short',
                        codeSnippet: 'short'
                    }
                }, mockRes);
                assert.equal(mockRes.statusCode, 400);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
            }
        });
    });

    describe('AI Fallback Metadata Transparency Across All 6 Audited Functions', () => {
        const aiDownClient = makeFakeAiClient(Object.assign(new Error('Simulated Gemini 500 outage'), { status: 500 }));

        it('generateInterviewReport sets isFallback:false/aiStatus:ai on live AI and isFallback:true/aiStatus:fallback on fallback, preserved across report schema', async () => {
            const liveClient = makeFakeAiClient({
                title: 'Principal Systems Engineer',
                matchScore: 89,
                technicalQuestions: [{ question: 'Q1', intention: 'I1', answer: 'A1' }],
                behavioralQuestions: [{ question: 'BQ1', intention: 'BI1', answer: 'BA1' }],
                skillGaps: [{ skill: 'Kafka', severity: 'low' }],
                preparationPlan: [{ day: 1, focus: 'Scaling', tasks: ['Review replication'] }]
            });

            const liveResult = await generateInterviewReport({
                resume: '8 yrs Node.js PostgreSQL Redis',
                selfDescription: 'Senior engineer',
                jobDescription: 'Principal Systems Engineer',
                _aiClient: liveClient
            });
            assert.equal(liveResult.isFallback, false);
            assert.equal(liveResult.aiStatus, 'ai');
            assert.equal('isFallback' in liveResult.technicalQuestions[0], false);
            assert.equal('aiStatus' in liveResult.skillGaps[0], false);

            const fallbackResult = await generateInterviewReport({
                resume: 'Node.js developer',
                selfDescription: '',
                jobDescription: 'Principal Systems Engineer using Kubernetes',
                _aiClient: aiDownClient
            });
            assert.equal(fallbackResult.isFallback, true);
            assert.equal(fallbackResult.aiStatus, 'fallback');
            assert.ok(Array.isArray(fallbackResult.technicalQuestions) && fallbackResult.technicalQuestions.length > 0);
            assert.equal('isFallback' in fallbackResult.technicalQuestions[0], false);
            assert.equal('isFallback' in fallbackResult.preparationPlan[0], false);

            // Persisted schema model keeps isFallback & aiStatus accurately
            const savedFallback = new interviewReportModel({
                user: new mongoose.Types.ObjectId(),
                jobDescription: 'Principal Systems Engineer',
                ...fallbackResult
            });
            assert.equal(savedFallback.validateSync(), undefined);
            assert.equal(savedFallback.isFallback, true);
            assert.equal(savedFallback.aiStatus, 'fallback');
        });

        it('evaluateMockAnswer & gradeStarAnswer mark genuine AI vs deterministic fallback cleanly without nesting metadata', async () => {
            const mockAi = await evaluateMockAnswer({
                question: 'Explain event loop phases.',
                answer: 'Timers, pending callbacks, poll, check, close callbacks with microtasks between phases.',
                _aiClient: makeFakeAiClient({
                    score: 91,
                    verdict: 'Crisp Architecture',
                    strengths: ['Accurate phase order'],
                    improvements: ['Include starvation edge cases'],
                    deliveryInsight: 'Concise.',
                    interviewerReaction: 'Nods.',
                    followUpQuestion: 'What happens with recursive nextTick?'
                })
            });
            assert.equal(mockAi.isFallback, false);
            assert.equal(mockAi.aiStatus, 'ai');
            assert.equal(mockAi.score, 91);

            const mockFallback = await evaluateMockAnswer({
                question: 'Explain event loop phases.',
                answer: 'Timers, poll, check phases handle async callbacks cleanly.',
                _aiClient: aiDownClient
            });
            assert.equal(mockFallback.isFallback, true);
            assert.equal(mockFallback.aiStatus, 'fallback');
            assert.equal(typeof mockFallback.score, 'number');

            const starAi = await gradeStarAnswer({
                question: 'Tell me about an outage.',
                answer: 'I diagnosed the connection pool leak and cut p99 latency by 40%.',
                _aiClient: makeFakeAiClient({
                    totalScore: 88,
                    starBreakdown: {
                        situation: { percentage: 15, text: 'S', assessment: 'Good' },
                        task: { percentage: 15, text: 'T', assessment: 'Good' },
                        action: { percentage: 50, text: 'A', assessment: 'Great' },
                        result: { percentage: 20, text: 'R', assessment: 'Quantified' }
                    },
                    ownershipAnalysis: { ownershipRating: 'High Personal Ownership', tip: 'Nice work' },
                    googleXyzFormula: 'Accomplished X by Y doing Z',
                    coachingTips: ['Keep concise']
                })
            });
            assert.equal(starAi.isFallback, false);
            assert.equal(starAi.aiStatus, 'ai');
            assert.equal('isFallback' in starAi.starBreakdown, false);
            assert.equal('aiStatus' in starAi.ownershipAnalysis, false);

            const starFallback = await gradeStarAnswer({
                question: 'Tell me about an outage.',
                answer: 'I diagnosed the connection pool leak and cut p99 latency by 40%.',
                _aiClient: aiDownClient
            });
            assert.equal(starFallback.isFallback, true);
            assert.equal(starFallback.aiStatus, 'fallback');
            assert.equal('isFallback' in starFallback.starBreakdown, false);
            assert.equal('isFallback' in starFallback.ownershipAnalysis, false);
        });

        it('simulateSalaryNegotiation, getCompanyIntelligence & generateReferralOutreach mark genuine AI vs deterministic fallback cleanly', async () => {
            const salaryAi = await simulateSalaryNegotiation({
                role: 'Senior Backend Engineer',
                currency: 'USD',
                currentOffer: { base: 180000, bonus: 15, equity: 40000, signon: 20000 },
                _aiClient: makeFakeAiClient({
                    marketBenchmark: { currency: 'USD', p25: 170000, p50: 210000, p75: 250000, p90: 290000, percentileRank: 'P65' },
                    recruiterResponse: 'We can review sign-on flexibility.',
                    negotiationTactics: { firmnessScore: 80, goodwillScore: 90, recruiterWillingness: 'Medium', critique: 'Good.' },
                    counterOfferEmailDraft: { subject: 'Following up: Senior Backend Engineer Offer - [Your Name]', body: 'Thank you.' },
                    recommendedNextMoves: ['Anchor on recurring comp']
                })
            });
            assert.equal(salaryAi.isFallback, false);
            assert.equal(salaryAi.aiStatus, 'ai');
            assert.equal('isFallback' in salaryAi.marketBenchmark, false);
            assert.equal('isFallback' in salaryAi.counterOfferEmailDraft, false);

            const salaryFallback = await simulateSalaryNegotiation({
                role: 'Senior Backend Engineer',
                currency: 'INR',
                currentOffer: { base: 3000000, bonus: 10, equity: 500000, signon: 200000 },
                _aiClient: aiDownClient
            });
            assert.equal(salaryFallback.isFallback, true);
            assert.equal(salaryFallback.aiStatus, 'fallback');
            assert.equal(salaryFallback.marketBenchmark.currency, 'INR');
            assert.equal('isFallback' in salaryFallback.marketBenchmark, false);

            const companyAi = await getCompanyIntelligence({
                companyName: 'Stripe',
                role: 'Staff Engineer',
                _aiClient: makeFakeAiClient({
                    companyName: 'Stripe',
                    role: 'Staff Engineer',
                    overview: 'Strong engineering bar.',
                    interviewLoop: [{ round: 1, title: 'Screen', duration: '45 mins', focus: 'Coding' }],
                    engineeringDna: { techStack: ['Ruby', 'Go'], architecturalCulture: 'Rigorous', recentChallenges: 'Payments scale' },
                    killerReverseQuestions: [{ question: 'How do you version APIs?', whyItImpresses: 'Practical' }],
                    insiderTips: ['Write clean tests']
                })
            });
            assert.equal(companyAi.isFallback, false);
            assert.equal(companyAi.aiStatus, 'ai');
            assert.equal('isFallback' in companyAi.engineeringDna, false);

            const companyFallback = await getCompanyIntelligence({
                companyName: 'Stripe',
                role: 'Staff Engineer',
                _aiClient: aiDownClient
            });
            assert.equal(companyFallback.isFallback, true);
            assert.equal(companyFallback.aiStatus, 'fallback');
            assert.equal(companyFallback.companyName, 'Stripe');
            assert.equal('isFallback' in companyFallback.engineeringDna, false);

            const referralAi = await generateReferralOutreach({
                targetCompany: 'Stripe',
                targetRole: 'Backend Engineer',
                candidateBackground: '5 yrs Go/PostgreSQL',
                _aiClient: makeFakeAiClient({
                    strategyOverview: { targetCompany: 'Stripe', targetRole: 'Backend Engineer', recommendedCadence: 'Tue', responseRateProjection: 'Good' },
                    tiers: [{ tierId: 'peer', tierName: 'Peer', subtitle: 'Sub', psychologicalTrigger: 'Why', subject: 'Hi', messageBody: 'Msg', followUpNudge: 'Nudge', wordCount: 1, conversionProbability: '10%' }],
                    dosAndDonts: { dos: ['Keep short'], donts: ['No fluff'] }
                })
            });
            assert.equal(referralAi.isFallback, false);
            assert.equal(referralAi.aiStatus, 'ai');
            assert.equal('isFallback' in referralAi.tiers[0], false);

            const referralFallback = await generateReferralOutreach({
                targetCompany: 'Stripe',
                targetRole: 'Backend Engineer',
                candidateBackground: '5 yrs Go/PostgreSQL',
                _aiClient: aiDownClient
            });
            assert.equal(referralFallback.isFallback, true);
            assert.equal(referralFallback.aiStatus, 'fallback');
            assert.equal(referralFallback.tiers.length, 3);
            assert.equal('isFallback' in referralFallback.tiers[0], false);
        });
    });

    describe('Frontend Fallback Utility State & Notice Messaging Checks', () => {
        it('detects fallback metadata accurately and never attributes fallback output to Gemini', async () => {
            const fallbackMod = await import(
                pathToFileURL(path.resolve(__dirname, '../../Frontend/src/features/interview/utils/aiFallbackDisplay.js')).href
            );

            assert.equal(fallbackMod.isFallbackResult(null), false);
            assert.equal(fallbackMod.isFallbackResult({ isFallback: false, aiStatus: 'ai' }), false);
            assert.equal(fallbackMod.isFallbackResult({ isFallback: true }), true);
            assert.equal(fallbackMod.isFallbackResult({ aiStatus: 'fallback' }), true);
            assert.equal(fallbackMod.isFallbackResult({ isFallback: true, aiStatus: 'fallback' }), true);

            for (const feature of ['report', 'mock', 'star', 'salary', 'company', 'referral']) {
                const copy = fallbackMod.getFallbackNoticeContent(feature);
                assert.ok(copy.title && copy.title.length > 5);
                assert.ok(copy.message && copy.message.length > 20);
                // Must clearly state live AI was unavailable (rather than claiming Gemini generated the fallback)
                assert.match(copy.message, /unavailable|deterministic|baseline/i);
                assert.equal(/generated by gemini/i.test(copy.message), false);
            }
        });
    });

    describe('Phase 2.65 Step 5.1: Historical AI Provenance & Portfolio Evidence Quality', () => {
        it('classifies missing provenance metadata as unknown (never ai) across Mongoose schema, controller, and frontend', async () => {
            // 1. Historical DB document with omitted isFallback / aiStatus
            const historicalDoc = new interviewReportModel({
                user: new mongoose.Types.ObjectId(),
                jobDescription: 'Backend Engineer',
                title: 'Legacy Backend Plan',
                matchScore: 76
            });
            assert.equal(historicalDoc.validateSync(), undefined);
            assert.equal(historicalDoc.isFallback, null);
            assert.equal(historicalDoc.aiStatus, 'unknown');

            // 2. Controller payload builder preserves unknown when AI result omits provenance metadata
            const builtUnknown = buildValidatedInterviewReportPayload({
                aiReport: {
                    title: 'Legacy Shape',
                    matchScore: 80,
                    technicalQuestions: [{ question: 'Q', intention: 'I', answer: 'A' }],
                    behavioralQuestions: [{ question: 'BQ', intention: 'BI', answer: 'BA' }],
                    skillGaps: [{ skill: 'SQL', severity: 'low' }],
                    preparationPlan: [{ day: 1, focus: 'DB', tasks: ['Study indexes'] }]
                },
                userId: new mongoose.Types.ObjectId().toString(),
                resumeText: 'Resume',
                selfDescription: 'Self',
                jobDescription: 'Backend Engineer'
            });
            assert.equal(builtUnknown.isFallback, null);
            assert.equal(builtUnknown.aiStatus, 'unknown');

            // 3. Explicit AI and explicit fallback provenance remain accurate
            const builtAi = buildValidatedInterviewReportPayload({
                aiReport: {
                    title: 'AI Plan',
                    matchScore: 85,
                    isFallback: false,
                    aiStatus: 'ai',
                    technicalQuestions: [{ question: 'Q', intention: 'I', answer: 'A' }],
                    behavioralQuestions: [{ question: 'BQ', intention: 'BI', answer: 'BA' }],
                    skillGaps: [{ skill: 'SQL', severity: 'low' }],
                    preparationPlan: [{ day: 1, focus: 'DB', tasks: ['Study indexes'] }]
                },
                userId: new mongoose.Types.ObjectId().toString(),
                resumeText: 'Resume',
                selfDescription: 'Self',
                jobDescription: 'Backend Engineer'
            });
            assert.equal(builtAi.isFallback, false);
            assert.equal(builtAi.aiStatus, 'ai');

            const builtFallback = buildValidatedInterviewReportPayload({
                aiReport: {
                    title: 'Fallback Plan',
                    matchScore: 60,
                    isFallback: true,
                    aiStatus: 'fallback',
                    technicalQuestions: [{ question: 'Q', intention: 'I', answer: 'A' }],
                    behavioralQuestions: [{ question: 'BQ', intention: 'BI', answer: 'BA' }],
                    skillGaps: [{ skill: 'SQL', severity: 'low' }],
                    preparationPlan: [{ day: 1, focus: 'DB', tasks: ['Study indexes'] }]
                },
                userId: new mongoose.Types.ObjectId().toString(),
                resumeText: 'Resume',
                selfDescription: 'Self',
                jobDescription: 'Backend Engineer'
            });
            assert.equal(builtFallback.isFallback, true);
            assert.equal(builtFallback.aiStatus, 'fallback');

            // 4. Frontend resolver distinguishes ai vs fallback vs unknown and provides neutral legacy notice
            const fallbackMod = await import(
                pathToFileURL(path.resolve(__dirname, '../../Frontend/src/features/interview/utils/aiFallbackDisplay.js')).href
            );
            assert.equal(fallbackMod.resolveAiProvenance({ _id: 'legacy_1', title: 'Old Report' }), 'unknown');
            assert.equal(fallbackMod.resolveAiProvenance(historicalDoc.toObject()), 'unknown');
            assert.equal(fallbackMod.isUnknownProvenance(historicalDoc.toObject()), true);
            assert.equal(fallbackMod.isFallbackResult(historicalDoc.toObject()), false);
            assert.equal(fallbackMod.resolveAiProvenance({ isFallback: false, aiStatus: 'ai' }), 'ai');
            assert.equal(fallbackMod.resolveAiProvenance({ isFallback: true, aiStatus: 'fallback' }), 'fallback');

            const unknownCopy = fallbackMod.getUnknownProvenanceContent();
            assert.match(unknownCopy.title, /Unrecorded|Legacy/i);
            assert.match(unknownCopy.message, /unknown/i);
        });

        it('rejects repeated punctuation, filler spam, and URL-in-text while preserving valid descriptions and symbol-rich code', async () => {
            const frontendPortfolioMod = await import(
                pathToFileURL(path.resolve(__dirname, '../../Frontend/src/features/portfolio/utils/portfolioDisplayState.js')).href
            );

            const noisyOrInsufficientInputs = [
                // Repeated punctuation / symbols only
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '........................', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '', codeSnippet: '!@#$%^&*()_+-=[]{}|;\':",./<>?' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '', codeSnippet: '// // // // // // // // // // //' },
                // Space-padded / single-character / repeated word filler
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'a                    b', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'aaaaaaaaaaaaaaaaaaaaaa', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'test test test test test', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '', codeSnippet: 'todo todo todo todo todo' },
                // URL pasted directly inside description/code fields
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'https://github.com/org/distributed-queue', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '', codeSnippet: 'https://github.com/org/distributed-queue' },
                // Substantive length padded only by trailing punctuation run
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: '', codeSnippet: 'ab12!!!!!!!!!!!!!!!!!!!!!!!!' }
            ];

            for (const badInput of noisyOrInsufficientInputs) {
                const b = validatePortfolioSubmission(badInput);
                const f = frontendPortfolioMod.validatePortfolioForm(badInput);
                assert.equal(b.valid, false, `Backend should reject noise input: ${JSON.stringify(badInput)}`);
                assert.equal(f.valid, false, `Frontend should reject noise input: ${JSON.stringify(badInput)}`);
            }

            const legitimateInputs = [
                // Concise descriptions (>= 15 meaningful chars)
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'Redis rate limiter', codeSnippet: '' },
                { targetRole: 'Backend Engineer', repoUrl: '', projectDescription: 'Distributed queue', codeSnippet: '' },
                // Legitimate symbol-rich short code snippets (>= 20 meaningful chars)
                { targetRole: 'Frontend Engineer', repoUrl: '', projectDescription: '', codeSnippet: '() => ({ a: 1, b: 2 })' },
                { targetRole: 'Systems Engineer', repoUrl: '', projectDescription: '', codeSnippet: 'fn add(a: i32, b: i32) -> i32 { a + b }' },
                { targetRole: 'Database Engineer', repoUrl: '', projectDescription: '', codeSnippet: 'SELECT * FROM users WHERE id = $1;' },
                // Either description OR code snippet suffices even alongside supplementary URL
                { targetRole: 'Backend Engineer', repoUrl: 'https://github.com/org/service', projectDescription: 'Built idempotent payment worker.', codeSnippet: '' }
            ];

            for (const goodInput of legitimateInputs) {
                const b = validatePortfolioSubmission(goodInput);
                const f = frontendPortfolioMod.validatePortfolioForm(goodInput);
                assert.equal(b.valid, true, `Backend should accept valid input: ${JSON.stringify(goodInput)} -> ${b.message}`);
                assert.equal(f.valid, true, `Frontend should accept valid input: ${JSON.stringify(goodInput)} -> ${f.error}`);
            }
        });
    });
});
