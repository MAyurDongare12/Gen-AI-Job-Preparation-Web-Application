const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../src/app');
const { validateJwtSecret, getJwtSecret } = require('../src/config/jwtSecret');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const userModel = require('../src/models/user.model');
const { salaryNegotiationController } = require('../src/controllers/interview.controller');
const {
    simulateSalaryNegotiation,
    normalizeCounterOfferSubject,
    sanitizeUnknownYoeClaims
} = require('../src/services/ai.service');

const SALARY_PAYLOAD_HELPER = path.resolve(__dirname, '../../Frontend/src/features/salary/utils/salaryPayload.js');

describe('Phase 2.46 Salary War Room Data Integrity Suite', () => {
    describe('Frontend buildSalaryNegotiationPayload', () => {
        it('keeps blank YOE as null (never coerces to 0) while preserving explicit 0 and positive YOE', async () => {
            const { buildSalaryNegotiationPayload } = await import(pathToFileURL(SALARY_PAYLOAD_HELPER).href);

            const blankYoe = buildSalaryNegotiationPayload({
                role: 'Senior Backend Engineer',
                location: 'Remote',
                yoe: '',
                base: '160000'
            });
            assert.equal(blankYoe.valid, true);
            assert.equal(blankYoe.payload.yoe, null);
            assert.equal(blankYoe.payload.role, 'Senior Backend Engineer');

            const whitespaceYoe = buildSalaryNegotiationPayload({
                role: 'Senior Backend Engineer',
                yoe: '   ',
                base: '160000'
            });
            assert.equal(whitespaceYoe.valid, true);
            assert.equal(whitespaceYoe.payload.yoe, null);

            const explicitZero = buildSalaryNegotiationPayload({
                role: 'New Grad Backend Engineer',
                yoe: '0',
                base: '120000'
            });
            assert.equal(explicitZero.valid, true);
            assert.equal(explicitZero.payload.yoe, 0);

            const positiveYoe = buildSalaryNegotiationPayload({
                role: 'Staff Backend Engineer',
                yoe: '7',
                base: '210000'
            });
            assert.equal(positiveYoe.valid, true);
            assert.equal(positiveYoe.payload.yoe, 7);

            const negativeYoe = buildSalaryNegotiationPayload({
                role: 'Senior Backend Engineer',
                yoe: '-1',
                base: '160000'
            });
            assert.equal(negativeYoe.valid, false);
            assert.match(negativeYoe.error, /0 or greater/i);
        });

        it('preserves existing required validation for empty role or invalid base salary', async () => {
            const { buildSalaryNegotiationPayload } = await import(pathToFileURL(SALARY_PAYLOAD_HELPER).href);

            const emptyRole = buildSalaryNegotiationPayload({ role: '   ', base: '160000' });
            assert.equal(emptyRole.valid, false);
            assert.equal(emptyRole.error, 'Please enter your Target Role Title and Base Salary before running the simulation.');

            const zeroBase = buildSalaryNegotiationPayload({ role: 'Senior Backend Engineer', base: '0' });
            assert.equal(zeroBase.valid, false);
            assert.equal(zeroBase.error, 'Please enter your Target Role Title and Base Salary before running the simulation.');
        });
    });

    describe('Backend YOE & Target Role Email Subject Integrity', () => {
        it('sanitizes hallucinated 0 years of experience text when YOE is unknown', () => {
            const raw = 'Thanks for sharing your thoughts. At 0 years of experience, our initial offer of $160,000 base is fair.';
            const cleaned = sanitizeUnknownYoeClaims(raw);
            assert.equal(/\b0\s+years?\s+of\s+experience\b/i.test(cleaned), false);
            assert.match(cleaned, /our initial offer of \$160,000 base is fair/i);

            const raw2 = 'With zero years of experience, this matches band.';
            const cleaned2 = sanitizeUnknownYoeClaims(raw2);
            assert.equal(/\bzero\s+years?\s+of\s+experience\b/i.test(cleaned2), false);
        });

        it('preserves Senior Backend Engineer and other custom target roles in email subjects without generic drift', () => {
            // Replicates exact Phase 2.43 defect: AI drifted to "Software Engineer Offer"
            const fixedDrift = normalizeCounterOfferSubject(
                'Following up: Software Engineer Offer - [Your Name]',
                'Senior Backend Engineer',
                '[Your Name]'
            );
            assert.equal(fixedDrift, 'Following up: Senior Backend Engineer Offer - [Your Name]');
            assert.equal(/software engineer/i.test(fixedDrift), false);

            // Omits role completely -> deterministically uses submitted target role
            const restoredCustom = normalizeCounterOfferSubject(
                'Compensation Discussion Follow-up',
                'Staff Distributed Systems Architect',
                'Priya Nair'
            );
            assert.equal(restoredCustom, 'Following up: Staff Distributed Systems Architect Offer - Priya Nair');

            // Already contains exact role -> preserved cleanly
            const alreadyExact = normalizeCounterOfferSubject(
                'Alignment on Senior Backend Engineer Offer - Priya Nair',
                'Senior Backend Engineer',
                'Priya Nair'
            );
            assert.equal(alreadyExact, 'Alignment on Senior Backend Engineer Offer - Priya Nair');

            // Explicitly submitted "Software Engineer" remains valid
            const explicitSwe = normalizeCounterOfferSubject(
                'Following up: Software Engineer Offer - [Your Name]',
                'Software Engineer',
                '[Your Name]'
            );
            assert.equal(explicitSwe, 'Following up: Software Engineer Offer - [Your Name]');
        });

        it('simulateSalaryNegotiation preserves target role in fallback subject and never claims 0 years when YOE is null', async () => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;

            try {
                const resBlank = await simulateSalaryNegotiation({
                    role: 'Senior Backend Engineer',
                    location: 'Remote',
                    yoe: null,
                    currentOffer: { base: 160000 }
                });
                assert.ok(resBlank.counterOfferEmailDraft.subject.includes('Senior Backend Engineer'));
                assert.equal(/0\s+years?\s+of\s+experience/i.test(resBlank.recruiterResponse), false);
                assert.ok(resBlank.marketBenchmark.p50 >= 160000);

                const resExplicitZero = await simulateSalaryNegotiation({
                    role: 'Associate Security Engineer',
                    yoe: 0,
                    currentOffer: { base: 110000 }
                });
                assert.ok(resExplicitZero.counterOfferEmailDraft.subject.includes('Associate Security Engineer'));
                assert.equal(resExplicitZero.marketBenchmark.p50, 110000);

                const resPositive = await simulateSalaryNegotiation({
                    role: 'Principal Platform Engineer',
                    yoe: 8,
                    currentOffer: { base: 200000 }
                });
                assert.ok(resPositive.counterOfferEmailDraft.subject.includes('Principal Platform Engineer'));
                assert.equal(resPositive.marketBenchmark.p50, 280000);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
            }
        });

        it('POST /api/interview/salary/negotiate preserves blank vs 0 vs positive YOE, rejects negative YOE, and preserves submitted role', async (t) => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;

            validateJwtSecret();
            const token = jwt.sign(
                { id: new mongoose.Types.ObjectId().toString(), username: 'qa_salary' },
                getJwtSecret(),
                { expiresIn: '1h' }
            );
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(userModel, 'findById', () => ({ select: async () => null }));

            try {
                // Blank YOE + Senior Backend Engineer -> 200, role preserved, no 0 YOE claim
                const resBlank = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        role: 'Senior Backend Engineer',
                        location: 'Remote',
                        yoe: null,
                        currentOffer: { base: 160000, bonus: 0, equity: 0, signon: 0 }
                    });
                assert.equal(resBlank.status, 200);
                assert.ok(resBlank.body.data.counterOfferEmailDraft.subject.includes('Senior Backend Engineer'));
                assert.equal(/0\s+years?\s+of\s+experience/i.test(resBlank.body.data.recruiterResponse), false);

                // Negative YOE -> 400 validation error
                const resNeg = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        role: 'Senior Backend Engineer',
                        yoe: -2,
                        currentOffer: { base: 160000 }
                    });
                assert.equal(resNeg.status, 400);
                assert.match(resNeg.body.message, /0 or greater/i);

                // Empty role -> 400 validation error
                let status400 = null;
                await salaryNegotiationController(
                    { body: { role: '   ', yoe: null, currentOffer: { base: 160000 } }, user: {} },
                    { status(c) { status400 = c; return this; }, json() { return this; } }
                );
                assert.equal(status400, 400);
            } finally {
                if (origReadyDesc) {
                    Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                }
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
            }
        });
    });
});
