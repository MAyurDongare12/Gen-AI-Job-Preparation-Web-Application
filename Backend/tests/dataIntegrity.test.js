const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mongoose = require('mongoose');
const {
    validateAndGroundResumeData,
    buildFallbackResumeData,
    renderResumeHtml,
    generateSimplePdfFromResumeData,
    calculateAtsScore,
    generateReferralOutreach,
    simulateSalaryNegotiation
} = require('../src/services/ai.service');
const interviewReportModel = require('../src/models/interviewReport.model');
const userModel = require('../src/models/user.model');
const {
    getInterviewReportByIdController,
    deleteInterviewReportController,
    evaluateMockAnswerController,
    getAtsResumeDataController,
    generateResumePdfController,
    salaryNegotiationController
} = require('../src/controllers/interview.controller');

describe('Candidate Data Integrity, Authenticity & Cross-Account Security Suite', () => {
    describe('Candidate Identity & Resume Grounding (Phase 2 & 2.1 Item 1)', () => {
        it('never treats username handle or email local-part as a candidate full name when fullName is absent', () => {
            const authUserWithHandleOnly = {
                username: 'dev_priya99',
                email: 'priya.sharma@example.com'
            };
            const resumeData = buildFallbackResumeData({
                resume: 'No resume provided.',
                selfDescription: 'I build backend APIs with Node.js and PostgreSQL.',
                jobDescription: 'Hiring Senior Go & Kubernetes Engineer. Contact recruiter@corp.com or +1-555-019-9999.',
                authenticatedUser: authUserWithHandleOnly
            });

            assert.equal(resumeData.header.name, '');
            assert.equal(resumeData.header.email, 'priya.sharma@example.com');
            assert.equal(resumeData.header.phone, '');
            assert.notEqual(resumeData.header.name, 'dev_priya99');
            assert.notEqual(resumeData.header.name, 'Priya Sharma');
            assert.notEqual(resumeData.header.name, 'Your Name');

            // Ensure JD skills & recruiter contact never leaked into candidate skills/contact
            const skillsLower = resumeData.technicalSkills.map(s => s.toLowerCase());
            assert.ok(skillsLower.includes('node.js'));
            assert.ok(skillsLower.includes('postgresql'));
            assert.equal(skillsLower.includes('go'), false);
            assert.equal(skillsLower.includes('kubernetes'), false);
        });

        it('uses an explicitly confirmed fullName when provided and strips hallucinated degrees/skills/experience', () => {
            const hallucinatedAiOutput = {
                header: {
                    name: 'John Doe',
                    title: 'Senior Cloud Architect',
                    location: 'City, State',
                    phone: '555-123-4567',
                    email: 'fake@example.com',
                    linkedin: 'linkedin.com/in/your-handle',
                    github: 'github.com/your-username'
                },
                summary: 'Seasoned architect.',
                skills: {
                    languages: ['Python', 'Go', 'Rust'],
                    frameworks: ['React.js', 'FastAPI'],
                    databases: ['PostgreSQL', 'Cassandra'],
                    cloudDevOps: ['Kubernetes', 'Terraform'],
                    coreConcepts: ['Microservices']
                },
                workExperience: [
                    {
                        role: 'Staff Engineer',
                        company: 'Acme Cloud Corp',
                        bullets: ['Scaled distributed systems by 300%']
                    }
                ],
                projects: [
                    {
                        title: 'Task Tracker CLI',
                        techStack: 'Python',
                        bullets: ['Built a CLI task manager in Python']
                    },
                    {
                        title: 'Global High-Frequency Trading Engine',
                        techStack: 'Rust, Kafka',
                        bullets: ['Processed 1M orders per second']
                    }
                ],
                education: [
                    {
                        degree: 'B.S. in Computer Science',
                        institution: 'Stanford University'
                    }
                ],
                certifications: [
                    'AWS Certified Solutions Architect',
                    'Meta Front-End Developer'
                ]
            };

            const groundedWithConfirmedName = validateAndGroundResumeData(hallucinatedAiOutput, {
                resume: '',
                selfDescription: 'I know Python and SQL and built a Task Tracker CLI.',
                authenticatedUser: { fullName: 'Aarav Patel', username: 'aarav_handle', email: 'aarav@example.com' }
            });

            assert.equal(groundedWithConfirmedName.header.name, 'Aarav Patel');
            assert.equal(groundedWithConfirmedName.header.email, 'aarav@example.com');
            assert.equal(groundedWithConfirmedName.header.phone, '');
            assert.equal(groundedWithConfirmedName.header.location, '');
            assert.equal(groundedWithConfirmedName.header.linkedin, '');
            assert.equal(groundedWithConfirmedName.header.github, '');

            assert.deepEqual(groundedWithConfirmedName.skills.languages, ['Python']);
            assert.deepEqual(groundedWithConfirmedName.skills.frameworks, []);
            assert.deepEqual(groundedWithConfirmedName.skills.databases, []);
            assert.deepEqual(groundedWithConfirmedName.skills.cloudDevOps, []);
            assert.deepEqual(groundedWithConfirmedName.workExperience, []);
            assert.deepEqual(groundedWithConfirmedName.education, []);
            assert.deepEqual(groundedWithConfirmedName.certifications, []);
            assert.equal(groundedWithConfirmedName.projects.length, 1);
            assert.equal(groundedWithConfirmedName.projects[0].title, 'Task Tracker CLI');

            const groundedWithoutFullName = validateAndGroundResumeData(hallucinatedAiOutput, {
                resume: '',
                selfDescription: 'I know Python.',
                authenticatedUser: { username: 'aarav_handle', email: 'aarav.patel@example.com' }
            });
            assert.equal(groundedWithoutFullName.header.name, '');
        });

        it('never renders "Your Name" placeholder in HTML or fallback PDF output', () => {
            const emptyHeaderData = {
                header: { name: '', email: 'candidate@example.com' },
                skills: { languages: ['JavaScript'] },
                workExperience: [],
                projects: [],
                education: [],
                certifications: []
            };
            const html = renderResumeHtml(emptyHeaderData);
            assert.equal(html.includes('Your Name'), false);

            const pdfBuffer = generateSimplePdfFromResumeData(emptyHeaderData);
            assert.equal(pdfBuffer.toString('binary').includes('Your Name'), false);
        });
    });

    describe('Truthful ATS Scoring & Frontend State Matrix (Phase 2.1 Item 2)', () => {
        it('returns null score with insufficient_data status when resumeData is null or empty (never 0 or 85)', () => {
            const nullEval = calculateAtsScore({ resumeData: null, jobDescription: 'React Engineer' });
            assert.equal(nullEval.totalScore, null);
            assert.equal(nullEval.status, 'insufficient_data');

            const emptyEval = calculateAtsScore({
                resumeData: { header: { name: 'Candidate' }, workExperience: [], projects: [], education: [] },
                jobDescription: 'React Engineer'
            });
            assert.equal(emptyEval.totalScore, null);
            assert.equal(emptyEval.status, 'insufficient_data');
        });

        it('distinguishes a genuine calculated score of 0 from insufficient_data', () => {
            const substantiveZeroMatchResume = {
                header: { name: '', email: '' },
                summary: 'Developer',
                skills: { languages: [], frameworks: [], databases: [], cloudDevOps: [], coreConcepts: [] },
                workExperience: [{ role: 'Helper', company: '', bullets: [] }],
                projects: [],
                education: []
            };
            const zeroEval = calculateAtsScore({
                resumeData: substantiveZeroMatchResume,
                jobDescription: 'Senior Kubernetes Architect'
            });
            assert.equal(zeroEval.totalScore, 0);
            assert.equal(zeroEval.status, 'needs_work');
        });

        it('does not inflate sparse resumes to >= 82', () => {
            const sparseResume = {
                header: { name: 'Candidate', email: 'c@example.com' },
                summary: 'Entry-level developer learning backend.',
                skills: { languages: ['Python'], frameworks: [], databases: [], cloudDevOps: [], coreConcepts: [] },
                workExperience: [],
                projects: [],
                education: []
            };
            const evalResult = calculateAtsScore({
                resumeData: sparseResume,
                jobDescription: 'Senior React, TypeScript, GraphQL, AWS Engineer'
            });

            assert.ok(evalResult.totalScore > 0 && evalResult.totalScore < 50, `Expected truthful low score, got ${evalResult.totalScore}`);
            assert.equal(evalResult.breakdown.xyzFormula.pass, false);
            assert.equal(evalResult.breakdown.keywords.pass, false);
        });

        it('scores strong quantified resumes accurately without artificial caps', () => {
            const strongResume = {
                header: { name: 'Candidate', email: 'c@example.com' },
                summary: 'Senior Full Stack Engineer with production distributed systems experience.',
                skills: {
                    languages: ['JavaScript', 'TypeScript'],
                    frameworks: ['React', 'Node.js'],
                    databases: ['PostgreSQL'],
                    cloudDevOps: ['Docker'],
                    coreConcepts: []
                },
                workExperience: [
                    {
                        role: 'Senior Engineer',
                        company: 'TechCo',
                        bullets: [
                            'Architected API caching layer reducing p99 latency by 45% across 10k req/sec.',
                            'Engineered automated CI/CD pipeline saving 12 hours per week for 15 engineers.'
                        ]
                    }
                ],
                projects: [],
                education: [{ degree: 'B.Tech', institution: 'State University' }]
            };
            const evalResult = calculateAtsScore({
                resumeData: strongResume,
                jobDescription: 'Looking for JavaScript, TypeScript, React, Node.js, PostgreSQL, Docker experience.'
            });

            assert.ok(evalResult.totalScore >= 85, `Expected high score for strong match, got ${evalResult.totalScore}`);
            assert.equal(evalResult.breakdown.xyzFormula.pass, true);
            assert.equal(evalResult.breakdown.keywords.pass, true);
        });

        it('frontend resolveAtsDisplayState covers all 4 states: genuine zero, insufficient data, pending inspection, calculation failure', async () => {
            const helperUrl = pathToFileURL(
                path.resolve(__dirname, '../../Frontend/src/features/interview/utils/atsDisplayState.js')
            ).href;
            const { resolveAtsDisplayState } = await import(helperUrl);

            // 1. Genuine calculated zero
            const genuineZero = resolveAtsDisplayState({
                isLoading: false,
                error: null,
                atsScore: 0,
                atsStatus: 'needs_work'
            });
            assert.equal(genuineZero.state, 'calculated');
            assert.equal(genuineZero.hasNumericScore, true);
            assert.equal(genuineZero.scoreText, '0');
            assert.equal(genuineZero.scoreBadgeText, '0 / 100');
            assert.equal(genuineZero.statusLabel, 'Low Match');

            // 2. Insufficient data (never renders 0 or numeric score)
            const insufficient = resolveAtsDisplayState({
                isLoading: false,
                error: null,
                atsScore: null,
                atsStatus: 'insufficient_data'
            });
            assert.equal(insufficient.state, 'insufficient_data');
            assert.equal(insufficient.hasNumericScore, false);
            assert.equal(insufficient.scoreText, '--');
            assert.equal(insufficient.scoreBadgeText, '-- / 100');
            assert.equal(insufficient.statusLabel, 'Insufficient data');

            const insufficientEvenWithZeroScore = resolveAtsDisplayState({
                isLoading: false,
                error: null,
                atsScore: 0,
                atsStatus: 'insufficient_data'
            });
            assert.equal(insufficientEvenWithZeroScore.hasNumericScore, false);
            assert.equal(insufficientEvenWithZeroScore.statusLabel, 'Insufficient data');

            // 3. Pending inspection
            const pending = resolveAtsDisplayState({
                isLoading: false,
                error: null,
                atsScore: null,
                atsStatus: null
            });
            assert.equal(pending.state, 'pending_inspection');
            assert.equal(pending.hasNumericScore, false);
            assert.equal(pending.scoreText, '--');
            assert.equal(pending.scoreBadgeText, '-- / 100');
            assert.equal(pending.statusLabel, 'Pending Inspection');

            // 4. Calculation failure
            const failedByError = resolveAtsDisplayState({
                isLoading: false,
                error: 'Request failed with status 500',
                atsScore: null,
                atsStatus: null
            });
            assert.equal(failedByError.state, 'calculation_failure');
            assert.equal(failedByError.hasNumericScore, false);
            assert.equal(failedByError.scoreText, '--');
            assert.equal(failedByError.scoreBadgeText, '-- / 100');
            assert.equal(failedByError.statusLabel, 'Calculation Failed');

            const failedByStatus = resolveAtsDisplayState({
                isLoading: false,
                error: null,
                atsScore: null,
                atsStatus: 'calculation_failure'
            });
            assert.equal(failedByStatus.state, 'calculation_failure');
            assert.equal(failedByStatus.statusLabel, 'Calculation Failed');
        });
    });

    describe('Cross-Account Security & Identity Propagation (Phase 2 & 2.1 Items 1, 4)', () => {
        it('evaluateMockAnswerController scopes report lookup strictly by authenticated req.user.id (IDOR defense)', async (t) => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;
            const victimReportId = new mongoose.Types.ObjectId().toString();
            const attackerUserId = new mongoose.Types.ObjectId().toString();
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            const findByIdSpy = t.mock.method(interviewReportModel, 'findById', () => {
                throw new Error('findById should NOT be called directly without user ownership filter');
            });
            const findOneSpy = t.mock.method(interviewReportModel, 'findOne', (query) => {
                assert.equal(String(query._id), victimReportId);
                assert.equal(String(query.user), attackerUserId);
                return { select: async () => null };
            });

            let statusCode = null;
            let jsonBody = null;
            const req = {
                user: { id: attackerUserId },
                body: {
                    interviewReportId: victimReportId,
                    question: 'Explain event loop.',
                    answer: 'It processes callback queues on the main thread.'
                }
            };
            const res = {
                status(code) { statusCode = code; return this; },
                json(payload) { jsonBody = payload; return this; }
            };

            try {
                await evaluateMockAnswerController(req, res);
                assert.equal(statusCode, 200);
                assert.equal(findByIdSpy.mock.callCount(), 0);
                assert.equal(findOneSpy.mock.callCount(), 1);
                assert.ok(jsonBody?.evaluation);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });

        it('two-account isolation: Candidate B supplying Candidate A report ID gets 404 across report, ATS, PDF, and delete endpoints', async (t) => {
            const candidateAReportId = new mongoose.Types.ObjectId().toString();
            const candidateBUserId = new mongoose.Types.ObjectId().toString();
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            t.mock.method(interviewReportModel, 'findOne', async (query) => {
                assert.equal(String(query._id), candidateAReportId);
                assert.equal(String(query.user), candidateBUserId);
                return null;
            });
            t.mock.method(interviewReportModel, 'findOneAndDelete', async (query) => {
                assert.equal(String(query._id), candidateAReportId);
                assert.equal(String(query.user), candidateBUserId);
                return null;
            });

            const invokeAndAssert404 = async (controller, params) => {
                let status = null;
                let body = null;
                await controller(
                    { params, user: { id: candidateBUserId }, query: {} },
                    {
                        status(code) { status = code; return this; },
                        json(payload) { body = payload; return this; },
                        setHeader() {},
                        end() {}
                    }
                );
                assert.equal(status, 404);
                assert.equal(body.interviewReport, undefined);
                assert.equal(body.resumeData, undefined);
            };

            try {
                await invokeAndAssert404(getInterviewReportByIdController, { interviewId: candidateAReportId });
                await invokeAndAssert404(getAtsResumeDataController, { interviewReportId: candidateAReportId });
                await invokeAndAssert404(generateResumePdfController, { interviewReportId: candidateAReportId });
                await invokeAndAssert404(deleteInterviewReportController, { interviewId: candidateAReportId });
            } finally {
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });

        it('getAtsResumeDataController & generateResumePdfController use confirmed fullName only, never username or email-derived names', async (t) => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;
            const reportId = new mongoose.Types.ObjectId().toString();
            const userId = new mongoose.Types.ObjectId().toString();
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            t.mock.method(interviewReportModel, 'findOne', async (query) => {
                assert.equal(String(query._id), reportId);
                assert.equal(String(query.user), userId);
                return {
                    _id: reportId,
                    title: 'Backend Engineer',
                    resume: 'No resume provided.',
                    selfDescription: 'Built Node.js APIs with MongoDB.',
                    jobDescription: 'Backend Engineer with Node.js and MongoDB.'
                };
            });

            let mockUserRecord = { username: 'rohan_handle99', email: 'rohan.verma@example.com' };
            t.mock.method(userModel, 'findById', () => ({
                select: async () => mockUserRecord
            }));

            let atsJson = null;
            let pdfStatus = 200;
            let pdfBytes = null;
            const pdfHeaders = {};

            try {
                // Case 1: Only username handle & email exist -> header.name remains blank (never username or email-derived)
                await getAtsResumeDataController(
                    { params: { interviewReportId: reportId }, user: { id: userId } },
                    { status() { return this; }, json(p) { atsJson = p; return this; } }
                );
                await generateResumePdfController(
                    { params: { interviewReportId: reportId }, user: { id: userId }, query: {} },
                    {
                        setHeader(k, v) { pdfHeaders[k] = v; },
                        status(c) { pdfStatus = c; return this; },
                        json() { return this; },
                        end(buf) { pdfBytes = buf; return this; }
                    }
                );

                assert.equal(atsJson.resumeData.header.name, '');
                assert.equal(atsJson.resumeData.header.email, 'rohan.verma@example.com');
                assert.equal(typeof atsJson.atsScore, 'number');
                assert.equal(pdfStatus, 200);
                assert.ok(Buffer.isBuffer(pdfBytes));
                assert.equal(pdfHeaders['Content-Disposition'].includes('rohan_handle99'), false);
                assert.equal(pdfHeaders['Content-Disposition'].includes('Rohan_Verma'), false);

                // Case 2: Confirmed fullName exists -> header.name and PDF filename use fullName
                mockUserRecord = { fullName: 'Rohan Verma', username: 'rohan_handle99', email: 'rohan.verma@example.com' };
                await getAtsResumeDataController(
                    { params: { interviewReportId: reportId }, user: { id: userId } },
                    { status() { return this; }, json(p) { atsJson = p; return this; } }
                );
                await generateResumePdfController(
                    { params: { interviewReportId: reportId }, user: { id: userId }, query: {} },
                    {
                        setHeader(k, v) { pdfHeaders[k] = v; },
                        status(c) { pdfStatus = c; return this; },
                        json() { return this; },
                        end(buf) { pdfBytes = buf; return this; }
                    }
                );

                assert.equal(atsJson.resumeData.header.name, 'Rohan Verma');
                assert.match(pdfHeaders['Content-Disposition'], /Rohan_Verma/);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });
    });

    describe('Feature Defaults & Grounding (Phase 2 & 2.1 Item 1)', () => {
        it('generateReferralOutreach does not fabricate $8M GMV, 25k req/sec, or 42% latency claims when background is blank', async () => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;
            try {
                const outreach = await generateReferralOutreach({
                    candidateBackground: '',
                    targetCompany: 'Stripe',
                    targetRole: 'Backend Engineer',
                    hookDetails: ''
                });
                const serialized = JSON.stringify(outreach);
                assert.equal(serialized.includes('$8M'), false);
                assert.equal(serialized.includes('25k req/sec'), false);
                assert.equal(serialized.includes('42%'), false);
                assert.equal(outreach.tiers.length, 3);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
            }
        });

        it('salaryNegotiationController never uses username handle, keeps [Your Name] if unconfirmed, and uses confirmed name when supplied', async (t) => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;
            const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            const userId = new mongoose.Types.ObjectId().toString();
            t.mock.method(userModel, 'findById', () => ({
                select: async () => ({ username: 'handle_only_99' }) // no fullName
            }));

            try {
                let status400 = null;
                await salaryNegotiationController(
                    { body: { role: '', currentOffer: { base: 0 } }, user: {} },
                    { status(c) { status400 = c; return this; }, json() { return this; } }
                );
                assert.equal(status400, 400);

                // Without explicit candidateName or fullName: keeps [Your Name], never uses username
                let noNamePayload = null;
                await salaryNegotiationController(
                    {
                        body: { role: 'Backend Engineer', currentOffer: { base: 130000 } },
                        user: { id: userId }
                    },
                    { status() { return this; }, json(p) { noNamePayload = p; return this; } }
                );
                assert.ok(noNamePayload?.data?.counterOfferEmailDraft?.body.includes('[Your Name]'));
                assert.equal(noNamePayload?.data?.counterOfferEmailDraft?.body.includes('handle_only_99'), false);

                // With explicit candidateName
                const sim = await simulateSalaryNegotiation({
                    role: 'Backend Engineer',
                    location: 'Austin, TX',
                    yoe: 3,
                    currentOffer: { base: 130000, bonus: 10, equity: 20000, signon: 10000 },
                    candidateName: 'Neha Kulkarni'
                });
                assert.ok(sim.counterOfferEmailDraft.body.includes('Neha Kulkarni'));
                assert.equal(sim.counterOfferEmailDraft.body.includes('[Your Name]'), false);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
                if (originalReadyState) {
                    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
                } else {
                    delete mongoose.connection.readyState;
                }
            }
        });
    });
});
