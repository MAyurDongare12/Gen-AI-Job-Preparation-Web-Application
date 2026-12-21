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
const {
    normalizeOfferCurrency,
    computeOfferCompensation,
    formatOfferMoney,
    formatCompactOfferMoney
} = require('../src/utils/salaryCurrency');

const SALARY_PAYLOAD_HELPER = path.resolve(__dirname, '../../Frontend/src/features/salary/utils/salaryPayload.js');
const SALARY_COMP_HELPER = path.resolve(__dirname, '../../Frontend/src/features/salary/utils/salaryCompensation.js');

describe('Phase 2.46 & 2.56 Multi-Currency Salary War Room Suite', () => {
    describe('Currency formatting, selection & persistence', () => {
        it('formats INR using Indian numbering (lakh & crore) and USD using standard US formatting', async () => {
            const {
                DEFAULT_CURRENCY,
                formatCurrencyAmount,
                formatCompactCurrencyAmount,
                getStoredCurrencyPreference,
                hasEnteredMonetaryValues,
                saveCurrencyPreference,
                SALARY_CURRENCY_STORAGE_KEY
            } = await import(pathToFileURL(SALARY_COMP_HELPER).href);

            assert.equal(hasEnteredMonetaryValues({ base: '', equity: '', signon: '' }), false);
            assert.equal(hasEnteredMonetaryValues({ base: '800000' }), true);
            assert.equal(hasEnteredMonetaryValues({ equity: '0' }), true);
            assert.equal(hasEnteredMonetaryValues({ signon: '50000' }), true);

            assert.equal(DEFAULT_CURRENCY, 'INR');
            assert.equal(formatCurrencyAmount(800000, 'INR'), '₹8,00,000');
            assert.equal(formatCurrencyAmount(12500000, 'INR'), '₹1,25,00,000');
            assert.equal(formatCompactCurrencyAmount(1250000, 'INR'), '₹12.5 lakh');
            assert.equal(formatCompactCurrencyAmount(980000, 'INR', { annualSuffix: 'LPA' }), '₹9.8 LPA');
            assert.equal(formatCompactCurrencyAmount(1080000, 'INR'), '₹10.8 lakh');
            assert.equal(formatCompactCurrencyAmount(12500000, 'INR'), '₹1.25 Cr');

            assert.equal(formatCurrencyAmount(140000, 'USD'), '$140,000');
            assert.equal(formatCurrencyAmount(250000, 'USD'), '$250,000');
            assert.equal(formatCompactCurrencyAmount(140000, 'USD'), '$140k');
            assert.equal(formatCompactCurrencyAmount(1250000, 'USD'), '$1.25M');

            // Backend CJS formatter parity
            assert.equal(formatOfferMoney(800000, 'INR'), '₹8,00,000');
            assert.equal(formatCompactOfferMoney(980000, 'INR', { annualLpa: true }), '₹9.8 LPA');
            assert.equal(formatOfferMoney(140000, 'USD'), '$140,000');

            // Storage preference persistence and safe fallback
            const map = new Map();
            const memoryStorage = {
                getItem: (k) => (map.has(k) ? map.get(k) : null),
                setItem: (k, v) => map.set(k, v)
            };
            assert.equal(getStoredCurrencyPreference(memoryStorage), 'INR');
            assert.equal(saveCurrencyPreference('USD', memoryStorage), 'USD');
            assert.equal(map.get(SALARY_CURRENCY_STORAGE_KEY), 'USD');
            assert.equal(getStoredCurrencyPreference(memoryStorage), 'USD');

            map.set(SALARY_CURRENCY_STORAGE_KEY, 'INVALID');
            assert.equal(getStoredCurrencyPreference(memoryStorage), 'INR');

            const brokenStorage = {
                getItem: () => { throw new Error('SecurityError'); },
                setItem: () => { throw new Error('QuotaExceededError'); }
            };
            assert.equal(getStoredCurrencyPreference(brokenStorage), 'INR');
            assert.equal(saveCurrencyPreference('USD', brokenStorage), 'USD');
        });
    });

    describe('Deterministic compensation breakdown calculations', () => {
        it('handles base-only, base+bonus, base+equity, full INR offer, zero values, decimals, and large values without FX conversion', async () => {
            const { calculateCompensationBreakdown } = await import(pathToFileURL(SALARY_COMP_HELPER).href);

            // Exact prompt INR walkthrough
            const fullInr = calculateCompensationBreakdown({
                base: 800000,
                bonusPercent: 10,
                equity: 100000,
                signon: 100000
            });
            assert.equal(fullInr.baseSalary, 800000);
            assert.equal(fullInr.annualBonus, 80000);
            assert.equal(fullInr.annualizedEquity, 100000);
            assert.equal(fullInr.recurringAnnualComp, 980000);
            assert.equal(fullInr.joiningBonus, 100000);
            assert.equal(fullInr.firstYearTotalComp, 1080000);
            assert.equal(fullInr.hasVariableOrEquity, true);

            // Joining bonus only affects First-Year total, NEVER recurring annual
            const backendBreak = computeOfferCompensation({
                base: 800000,
                bonus: 10,
                equity: 100000,
                signon: 100000
            });
            assert.equal(backendBreak.recurringAnnualComp, 980000);
            assert.equal(backendBreak.firstYearTotalComp, 1080000);

            // Base salary only
            const baseOnly = calculateCompensationBreakdown({ base: 140000 });
            assert.equal(baseOnly.annualBonus, 0);
            assert.equal(baseOnly.recurringAnnualComp, 140000);
            assert.equal(baseOnly.firstYearTotalComp, 140000);
            assert.equal(baseOnly.hasVariableOrEquity, false);

            // Base + performance bonus
            const baseBonus = calculateCompensationBreakdown({ base: 1200000, bonusPercent: 15 });
            assert.equal(baseBonus.annualBonus, 180000);
            assert.equal(baseBonus.recurringAnnualComp, 1380000);
            assert.equal(baseBonus.firstYearTotalComp, 1380000);

            // Base + equity
            const baseEquity = calculateCompensationBreakdown({ base: 140000, equity: 35000 });
            assert.equal(baseEquity.recurringAnnualComp, 175000);
            assert.equal(baseEquity.firstYearTotalComp, 175000);

            // Zero values
            const zeroOffer = calculateCompensationBreakdown({ base: 0, bonusPercent: 0, equity: 0, signon: 0 });
            assert.equal(zeroOffer.recurringAnnualComp, 0);
            assert.equal(zeroOffer.firstYearTotalComp, 0);

            // Decimal precision (prevents binary floating point drift)
            const dec = calculateCompensationBreakdown({
                base: 100000,
                bonusPercent: 10.1,
                equity: 25000.55,
                signon: 10000.25
            });
            assert.equal(dec.annualBonus, 10100);
            assert.equal(dec.recurringAnnualComp, 135100.55);
            assert.equal(dec.firstYearTotalComp, 145100.8);

            // Large INR crore & USD values
            const croreOffer = calculateCompensationBreakdown({
                base: 12500000,
                bonusPercent: 20,
                equity: 5000000,
                signon: 1500000
            });
            assert.equal(croreOffer.annualBonus, 2500000);
            assert.equal(croreOffer.recurringAnnualComp, 20000000);
            assert.equal(croreOffer.firstYearTotalComp, 21500000);
        });
    });

    describe('Frontend buildSalaryNegotiationPayload', () => {
        it('defaults currency to INR, preserves explicit USD/INR without conversion, and preserves blank vs 0 vs positive YOE', async () => {
            const { buildSalaryNegotiationPayload } = await import(pathToFileURL(SALARY_PAYLOAD_HELPER).href);

            const inrDefault = buildSalaryNegotiationPayload({
                role: 'Senior Backend Engineer',
                location: 'Bengaluru',
                yoe: '',
                base: '800000',
                bonus: '10',
                equity: '100000',
                signon: '100000'
            });
            assert.equal(inrDefault.valid, true);
            assert.equal(inrDefault.payload.currency, 'INR');
            assert.equal(inrDefault.payload.currentOffer.base, 800000);
            assert.equal(inrDefault.payload.yoe, null);
            assert.equal(inrDefault.breakdown.recurringAnnualComp, 980000);
            assert.equal(inrDefault.breakdown.firstYearTotalComp, 1080000);

            const usdExplicit = buildSalaryNegotiationPayload({
                currency: 'USD',
                role: 'Senior Backend Engineer',
                location: 'Remote',
                yoe: '0',
                base: '160000'
            });
            assert.equal(usdExplicit.valid, true);
            assert.equal(usdExplicit.payload.currency, 'USD');
            assert.equal(usdExplicit.payload.currentOffer.base, 160000);
            assert.equal(usdExplicit.payload.yoe, 0);
        });

        it('rejects negative/invalid numeric components and unsupported currencies', async () => {
            const { buildSalaryNegotiationPayload } = await import(pathToFileURL(SALARY_PAYLOAD_HELPER).href);

            const badCurrency = buildSalaryNegotiationPayload({ currency: 'EUR', role: 'SWE', base: '100000' });
            assert.equal(badCurrency.valid, false);
            assert.match(badCurrency.error, /INR or USD/i);

            const emptyRole = buildSalaryNegotiationPayload({ role: '   ', base: '800000' });
            assert.equal(emptyRole.valid, false);

            const zeroBase = buildSalaryNegotiationPayload({ role: 'Senior Backend Engineer', base: '0' });
            assert.equal(zeroBase.valid, false);

            const negBase = buildSalaryNegotiationPayload({ role: 'Senior Backend Engineer', base: '-5000' });
            assert.equal(negBase.valid, false);

            const negYoe = buildSalaryNegotiationPayload({ role: 'Senior Backend Engineer', yoe: '-1', base: '800000' });
            assert.equal(negYoe.valid, false);
            assert.match(negYoe.error, /0 or greater/i);

            const negBonus = buildSalaryNegotiationPayload({ role: 'SWE', base: '800000', bonus: '-10' });
            assert.equal(negBonus.valid, false);

            const badEquity = buildSalaryNegotiationPayload({ role: 'SWE', base: '800000', equity: 'abc' });
            assert.equal(badEquity.valid, false);

            const negSignon = buildSalaryNegotiationPayload({ role: 'SWE', base: '800000', signon: '-1' });
            assert.equal(negSignon.valid, false);
        });
    });

    describe('Backend Currency, YOE & Target Role Integrity', () => {
        it('validates normalized currencies while preserving legacy default behavior when omitted', () => {
            assert.equal(normalizeOfferCurrency(undefined, 'USD'), 'USD');
            assert.equal(normalizeOfferCurrency('inr'), 'INR');
            assert.equal(normalizeOfferCurrency('USD'), 'USD');
            assert.equal(normalizeOfferCurrency('EUR'), null);
        });

        it('sanitizes hallucinated 0 years of experience text when YOE is unknown', () => {
            const raw = 'Thanks for sharing your thoughts. At 0 years of experience, our initial offer is fair.';
            const cleaned = sanitizeUnknownYoeClaims(raw);
            assert.equal(/\b0\s+years?\s+of\s+experience\b/i.test(cleaned), false);

            const raw2 = 'With zero years of experience, this matches band.';
            const cleaned2 = sanitizeUnknownYoeClaims(raw2);
            assert.equal(/\bzero\s+years?\s+of\s+experience\b/i.test(cleaned2), false);
        });

        it('preserves submitted target roles in email subjects without generic drift', () => {
            const fixedDrift = normalizeCounterOfferSubject(
                'Following up: Software Engineer Offer - [Your Name]',
                'Senior Backend Engineer',
                '[Your Name]'
            );
            assert.equal(fixedDrift, 'Following up: Senior Backend Engineer Offer - [Your Name]');
            assert.equal(/software engineer/i.test(fixedDrift), false);

            const restoredCustom = normalizeCounterOfferSubject(
                'Compensation Discussion Follow-up',
                'Staff Distributed Systems Architect',
                'Priya Nair'
            );
            assert.equal(restoredCustom, 'Following up: Staff Distributed Systems Architect Offer - Priya Nair');
        });

        it('simulateSalaryNegotiation respects INR and USD accurately without cross-currency symbol leaks', async () => {
            const prevKey = process.env.GOOGLE_GENAI_API_KEY;
            const prevKey2 = process.env.GEMINI_API_KEY;
            delete process.env.GOOGLE_GENAI_API_KEY;
            delete process.env.GEMINI_API_KEY;

            try {
                // INR offer fallback check: strictly uses ₹ and LPA/INR totals, zero $ symbols
                const inrRes = await simulateSalaryNegotiation({
                    role: 'Senior Backend Engineer',
                    location: 'Bengaluru',
                    yoe: null,
                    currency: 'INR',
                    currentOffer: { base: 800000, bonus: 10, equity: 100000, signon: 100000 }
                });
                assert.equal(inrRes.marketBenchmark.currency, 'INR');
                assert.equal(inrRes.marketBenchmark.totalCompensationOffer, 980000);
                assert.equal(inrRes.marketBenchmark.firstYearTotalCompensation, 1080000);
                assert.match(inrRes.marketBenchmark.percentileRank, /Simulated Reference/i);
                assert.equal(/verified market|employer pay band/i.test(inrRes.marketBenchmark.percentileRank), false);
                assert.equal(inrRes.recruiterResponse.includes('$'), false);
                assert.ok(inrRes.recruiterResponse.includes('₹'));
                assert.equal(inrRes.counterOfferEmailDraft.body.includes('$'), false);
                assert.ok(inrRes.counterOfferEmailDraft.body.includes('₹8,80,000'));
                assert.ok(inrRes.counterOfferEmailDraft.subject.includes('Senior Backend Engineer'));
                assert.equal(/0\s+years?\s+of\s+experience/i.test(inrRes.recruiterResponse), false);

                // USD regression check
                const usdResZero = await simulateSalaryNegotiation({
                    role: 'Associate Security Engineer',
                    currency: 'USD',
                    yoe: 0,
                    currentOffer: { base: 110000 }
                });
                assert.equal(usdResZero.marketBenchmark.currency, 'USD');
                assert.equal(usdResZero.marketBenchmark.p50, 110000);
                assert.equal(usdResZero.counterOfferEmailDraft.body.includes('₹'), false);
                assert.ok(usdResZero.counterOfferEmailDraft.body.includes('$121,000'));

                const usdResPositive = await simulateSalaryNegotiation({
                    role: 'Principal Platform Engineer',
                    currency: 'USD',
                    yoe: 8,
                    currentOffer: { base: 200000 }
                });
                assert.equal(usdResPositive.marketBenchmark.p50, 280000);
            } finally {
                if (prevKey !== undefined) process.env.GOOGLE_GENAI_API_KEY = prevKey;
                if (prevKey2 !== undefined) process.env.GEMINI_API_KEY = prevKey2;
            }
        });

        it('POST /api/interview/salary/negotiate preserves INR/USD currency, rejects invalid currency/components, and enforces role & YOE integrity', async (t) => {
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
                // INR offer with blank YOE -> 200, INR preserved, accurate totals
                const resInr = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        currency: 'INR',
                        role: 'Senior Backend Engineer',
                        location: 'Bengaluru',
                        yoe: null,
                        currentOffer: { base: 800000, bonus: 10, equity: 100000, signon: 100000 }
                    });
                assert.equal(resInr.status, 200);
                assert.equal(resInr.body.data.marketBenchmark.currency, 'INR');
                assert.equal(resInr.body.data.marketBenchmark.totalCompensationOffer, 980000);
                assert.equal(resInr.body.data.marketBenchmark.firstYearTotalCompensation, 1080000);
                assert.ok(resInr.body.data.counterOfferEmailDraft.subject.includes('Senior Backend Engineer'));
                assert.equal(resInr.body.data.counterOfferEmailDraft.body.includes('$'), false);

                // Unsupported currency -> 400
                const resBadCur = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        currency: 'EUR',
                        role: 'Senior Backend Engineer',
                        currentOffer: { base: 100000 }
                    });
                assert.equal(resBadCur.status, 400);
                assert.match(resBadCur.body.message, /INR or USD/i);

                // Negative equity -> 400
                const resNegEq = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        currency: 'INR',
                        role: 'Senior Backend Engineer',
                        currentOffer: { base: 800000, equity: -5000 }
                    });
                assert.equal(resNegEq.status, 400);

                // Negative YOE -> 400 validation error
                const resNegYoe = await request(app)
                    .post('/api/interview/salary/negotiate')
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`)
                    .send({
                        currency: 'USD',
                        role: 'Senior Backend Engineer',
                        yoe: -2,
                        currentOffer: { base: 160000 }
                    });
                assert.equal(resNegYoe.status, 400);
                assert.match(resNegYoe.body.message, /0 or greater/i);

                // Empty role -> 400 validation error
                let status400 = null;
                await salaryNegotiationController(
                    { body: { currency: 'INR', role: '   ', yoe: null, currentOffer: { base: 800000 } }, user: {} },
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
