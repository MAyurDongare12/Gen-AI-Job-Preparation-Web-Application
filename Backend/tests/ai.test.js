const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    parseAiJsonResponse,
    withRetry,
    generateAiContent,
    generatePdfFromHtml,
    generateResumePdf,
    createConcurrencySemaphore,
    defaultPdfSemaphore,
    AiTimeoutError,
    PdfServiceBusyError,
    GEMINI_ATTEMPT_TIMEOUT_MS,
    GEMINI_TOTAL_RETRY_BUDGET_MS,
    PUPPETEER_OPERATION_TIMEOUT_MS,
    PDF_SEMAPHORE_MAX_CONCURRENT,
    PDF_SEMAPHORE_QUEUE_TIMEOUT_MS,
    PDF_SEMAPHORE_MAX_QUEUE_SIZE
} = require('../src/services/ai.service');
const aiService = require('../src/services/ai.service');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwtSecret');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const interviewReportModel = require('../src/models/interviewReport.model');
const userModel = require('../src/models/user.model');
const { generateResumePdfController } = require('../src/controllers/interview.controller');

describe('AI Resilience & Schema Parsing Suite', () => {
    describe('parseAiJsonResponse', () => {
        it('parses pure JSON string correctly', () => {
            const raw = '{"title": "Senior Frontend Engineer", "matchScore": 88}';
            const parsed = parseAiJsonResponse(raw);
            assert.deepEqual(parsed, { title: "Senior Frontend Engineer", matchScore: 88 });
        });

        it('strips Markdown code fences ```json ... ``` and parses correctly', () => {
            const raw = '```json\n{\n  "title": "Backend Architect",\n  "skills": ["Node.js", "MongoDB"]\n}\n```';
            const parsed = parseAiJsonResponse(raw);
            assert.equal(parsed.title, "Backend Architect");
            assert.deepEqual(parsed.skills, ["Node.js", "MongoDB"]);
        });

        it('extracts embedded JSON when wrapped in conversational preamble', () => {
            const raw = 'Certainly! Here is the requested structured assessment:\n\n{"score": 95, "status": "approved"}\n\nHope this helps!';
            const parsed = parseAiJsonResponse(raw);
            assert.equal(parsed.score, 95);
            assert.equal(parsed.status, "approved");
        });

        it('returns fallback value on unparseable garbage input without throwing', () => {
            const raw = 'This is pure text with no JSON brackets whatsoever.';
            const fallback = { fallback: true };
            const parsed = parseAiJsonResponse(raw, fallback);
            assert.deepEqual(parsed, fallback);
        });

        it('handles null, undefined, or empty inputs gracefully', () => {
            assert.equal(parseAiJsonResponse(null), null);
            assert.equal(parseAiJsonResponse(''), null);
            assert.equal(parseAiJsonResponse(undefined, 'default'), 'default');
        });
    });

    describe('withRetry Transient Error Backoff', () => {
        it('executes successfully on first attempt without retrying', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                return 'success';
            }, 3, 10);

            assert.equal(result, 'success');
            assert.equal(calls, 1);
        });

        it('retries on 503 Service Unavailable and succeeds on subsequent attempt', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                if (calls < 2) {
                    const err = new Error('Service Unavailable');
                    err.status = 503;
                    throw err;
                }
                return 'recovered';
            }, 3, 10);

            assert.equal(result, 'recovered');
            assert.equal(calls, 2);
        });

        it('retries on 429 / RESOURCE_EXHAUSTED errors', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                if (calls < 3) {
                    const err = new Error('RESOURCE_EXHAUSTED: Rate limit exceeded');
                    throw err;
                }
                return 'rate_limit_recovered';
            }, 3, 10);

            assert.equal(result, 'rate_limit_recovered');
            assert.equal(calls, 3);
        });

        it('fails fast on 400 Bad Request without retrying', async () => {
            let calls = 0;
            await assert.rejects(
                async () => {
                    await withRetry(async () => {
                        calls++;
                        const err = new Error('Bad Request: Invalid prompt payload');
                        err.status = 400;
                        throw err;
                    }, 3, 10);
                },
                (err) => {
                    assert.equal(err.status, 400);
                    return true;
                }
            );

            // Exactly 1 attempt should have been made for 400 error
            assert.equal(calls, 1);
        });
    });

    describe('Phase 2.65 Step 3A: Gemini Timeout, AbortController & Total Retry Budget', () => {
        it('passes 25s attempt timeout & AbortSignal to SDK, aborts stalled requests, and ignores late rejections without unhandledRejection', async () => {
            assert.equal(GEMINI_ATTEMPT_TIMEOUT_MS, 25000);
            assert.equal(GEMINI_TOTAL_RETRY_BUDGET_MS, 45000);

            let unhandledTriggered = false;
            const onUnhandled = () => { unhandledTriggered = true; };
            process.on('unhandledRejection', onUnhandled);

            let capturedSignal = null;
            let capturedRequestTimeout = null;
            let attempts = 0;

            const fakeClient = {
                getGenerativeModel() {
                    return {
                        generateContent(_prompt, requestOptions) {
                            attempts += 1;
                            capturedSignal = requestOptions?.signal;
                            capturedRequestTimeout = requestOptions?.timeout;
                            return new Promise((_resolve, reject) => {
                                setTimeout(() => {
                                    reject(new Error('Late upstream socket failure after timeout'));
                                }, 120);
                            });
                        }
                    };
                }
            };

            try {
                await assert.rejects(
                    () => generateAiContent('Prompt text', {}, {
                        _client: fakeClient,
                        attemptTimeoutMs: 40,
                        totalTimeoutMs: 200,
                        maxRetries: 3,
                        baseDelayMs: 10
                    }),
                    (err) => {
                        assert.equal(err instanceof AiTimeoutError, true);
                        assert.equal(err.code, 'AI_TIMEOUT');
                        assert.equal(err.aborted, true);
                        return true;
                    }
                );

                assert.ok(capturedSignal instanceof AbortSignal);
                assert.equal(capturedSignal.aborted, true, 'AbortController must abort underlying request signal on timeout');
                assert.equal(capturedRequestTimeout, 40);
                // Timed-out attempt must not spawn uncontrolled retry attempts
                assert.equal(attempts, 1);

                await new Promise((r) => setTimeout(r, 150));
                assert.equal(unhandledTriggered, false, 'Late rejection after timeout must never trigger unhandledRejection');
            } finally {
                process.removeListener('unhandledRejection', onUnhandled);
            }
        });

        it('enforces overall retry deadline across delays and preserves 404 model fallback within budget', async () => {
            // 1. Transient 503 whose backoff exceeds totalTimeoutMs stops cleanly before sleeping past deadline
            let retryCalls = 0;
            const started = Date.now();
            await assert.rejects(
                () => withRetry(
                    async () => {
                        retryCalls += 1;
                        const err = new Error('Transient 503');
                        err.status = 503;
                        throw err;
                    },
                    4,
                    80,
                    { totalTimeoutMs: 45, attemptTimeoutMs: 30 }
                ),
                (err) => err.code === 'AI_TIMEOUT'
            );
            const elapsed = Date.now() - started;
            assert.equal(retryCalls, 1);
            assert.ok(elapsed < 120, `Expected bounded exit before retry delay, took ${elapsed}ms`);

            // 2. Primary 404 falls back to secondary model while budget remains
            const calledModels = [];
            const fallbackClient = {
                getGenerativeModel({ model }) {
                    calledModels.push(model);
                    return {
                        async generateContent() {
                            if (calledModels.length === 1) {
                                const err = new Error('Model not found');
                                err.status = 404;
                                throw err;
                            }
                            return { response: { text: () => '{"ok":true}' } };
                        }
                    };
                }
            };

            const result = await generateAiContent('Fallback test', {}, {
                _client: fallbackClient,
                attemptTimeoutMs: 500,
                totalTimeoutMs: 2000
            });
            assert.equal(result.response.text(), '{"ok":true}');
            assert.equal(calledModels.length, 2);
            assert.notEqual(calledModels[0], calledModels[1]);
        });
    });

    describe('Phase 2.65 Step 3C & 3D: Puppeteer Timeouts, Cleanup & Bounded Concurrency Semaphore', () => {
        it('passes explicit 25s native operation timeouts and cleans up page/browser without masking original errors', async () => {
            assert.equal(PUPPETEER_OPERATION_TIMEOUT_MS, 25000);
            assert.equal(PDF_SEMAPHORE_MAX_CONCURRENT, 1);
            assert.equal(PDF_SEMAPHORE_QUEUE_TIMEOUT_MS, 15000);
            assert.equal(PDF_SEMAPHORE_MAX_QUEUE_SIZE, 5);
            assert.equal(defaultPdfSemaphore.getState().maxConcurrent, 1);

            let recordedLaunchTimeout = null;
            let recordedDefaultTimeout = null;
            let recordedSetContentTimeout = null;
            let recordedPdfTimeout = null;
            let pageCloseCalls = 0;
            let browserCloseCalls = 0;

            const sem = createConcurrencySemaphore({ maxConcurrent: 1, maxQueueSize: 5, queueTimeoutMs: 500 });

            const okPuppeteer = {
                async launch(opts) {
                    recordedLaunchTimeout = opts.timeout;
                    return {
                        connected: true,
                        on() {},
                        async newPage() {
                            return {
                                setDefaultTimeout(ms) { recordedDefaultTimeout = ms; },
                                setDefaultNavigationTimeout() {},
                                async setJavaScriptEnabled() {},
                                async setRequestInterception() {},
                                on() {},
                                off() {},
                                isClosed() { return false; },
                                async setContent(_html, opts) { recordedSetContentTimeout = opts.timeout; },
                                async pdf(opts) {
                                    recordedPdfTimeout = opts.timeout;
                                    return Buffer.from('%PDF-1.4\n%%EOF');
                                },
                                async close() { pageCloseCalls += 1; }
                            };
                        },
                        async close() { browserCloseCalls += 1; }
                    };
                }
            };

            const pdfBuf = await generatePdfFromHtml('<html><body>OK</body></html>', {
                _puppeteer: okPuppeteer,
                _semaphore: sem
            });
            assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
            assert.equal(recordedLaunchTimeout, 25000);
            assert.equal(recordedDefaultTimeout, 25000);
            assert.equal(recordedSetContentTimeout, 25000);
            assert.equal(recordedPdfTimeout, 25000);
            assert.equal(pageCloseCalls, 1);
            assert.equal(browserCloseCalls, 1);
            assert.equal(sem.getState().activeCount, 0);

            // Failure during setContent where BOTH page.close and browser.close throw must keep original timeout error
            const closeThrowPuppeteer = {
                async launch() {
                    return {
                        connected: true,
                        on() {},
                        async newPage() {
                            return {
                                setDefaultTimeout() {},
                                setDefaultNavigationTimeout() {},
                                async setJavaScriptEnabled() {},
                                async setRequestInterception() {},
                                on() {},
                                off() {},
                                isClosed() { return false; },
                                async setContent() { return new Promise(() => {}); }, // stalls
                                async pdf() { throw new Error('should not reach pdf'); },
                                async close() { throw new Error('secondary page.close failure'); }
                            };
                        },
                        async close() { throw new Error('secondary browser.close failure'); }
                    };
                }
            };

            await assert.rejects(
                () => generatePdfFromHtml('<html></html>', {
                    _puppeteer: closeThrowPuppeteer,
                    _semaphore: sem,
                    operationTimeoutMs: 35
                }),
                (err) => {
                    assert.match(err.message, /page\.setContent timed out/);
                    assert.equal(err.message.includes('secondary'), false);
                    return true;
                }
            );
            assert.equal(sem.getState().activeCount, 0, 'Slot must release after failure even when close throws');

            // Launch timeout closes late-resolved browser cleanly without leaking slot
            let lateBrowserClosed = false;
            const stalledLaunchPuppeteer = {
                launch() {
                    return new Promise((resolve) => {
                        setTimeout(() => {
                            resolve({
                                async close() { lateBrowserClosed = true; }
                            });
                        }, 60);
                    });
                }
            };

            await assert.rejects(
                () => generatePdfFromHtml('<html></html>', {
                    _puppeteer: stalledLaunchPuppeteer,
                    _semaphore: sem,
                    launchTimeoutMs: 25
                }),
                /browser launch timed out/
            );
            assert.equal(sem.getState().activeCount, 0);
            await new Promise((r) => setTimeout(r, 70));
            assert.equal(lateBrowserClosed, true);

            // page.pdf timeout cleans up page and browser
            let pdfTimeoutCleanup = { pageClosed: 0, browserClosed: 0 };
            const stalledPdfPuppeteer = {
                async launch() {
                    return {
                        connected: true,
                        on() {},
                        async newPage() {
                            return {
                                setDefaultTimeout() {},
                                setDefaultNavigationTimeout() {},
                                async setJavaScriptEnabled() {},
                                async setRequestInterception() {},
                                on() {},
                                off() {},
                                isClosed() { return false; },
                                async setContent() {},
                                async pdf() { return new Promise(() => {}); },
                                async close() { pdfTimeoutCleanup.pageClosed += 1; }
                            };
                        },
                        async close() { pdfTimeoutCleanup.browserClosed += 1; }
                    };
                }
            };
            await assert.rejects(
                () => generatePdfFromHtml('<html></html>', {
                    _puppeteer: stalledPdfPuppeteer,
                    _semaphore: sem,
                    operationTimeoutMs: 30
                }),
                /page\.pdf timed out/
            );
            assert.deepEqual(pdfTimeoutCleanup, { pageClosed: 1, browserClosed: 1 });
            assert.equal(sem.getState().activeCount, 0);
        });

        it('enforces single-active generation, bounded queue, queue timeouts, and post-cleanup release order', async () => {
            const sem = createConcurrencySemaphore({
                maxConcurrent: 1,
                maxQueueSize: 2,
                queueTimeoutMs: 500,
                retryAfterSeconds: 7
            });

            // 1. 3 concurrent requests never exceed 1 active Chromium instance, and cleanup completes BEFORE next launch
            let currentActive = 0;
            let maxObservedActive = 0;
            const timeline = [];
            let seq = 0;

            const trackingPuppeteer = {
                async launch() {
                    const id = ++seq;
                    currentActive += 1;
                    maxObservedActive = Math.max(maxObservedActive, currentActive);
                    timeline.push(`launch:${id}`);
                    return {
                        connected: true,
                        on() {},
                        async newPage() {
                            return {
                                setDefaultTimeout() {},
                                setDefaultNavigationTimeout() {},
                                async setJavaScriptEnabled() {},
                                async setRequestInterception() {},
                                on() {},
                                off() {},
                                isClosed() { return false; },
                                async setContent() {
                                    await new Promise((r) => setTimeout(r, 20));
                                },
                                async pdf() { return Buffer.from(`%PDF-${id}`); },
                                async close() { timeline.push(`pageClose:${id}`); }
                            };
                        },
                        async close() {
                            await new Promise((r) => setTimeout(r, 15));
                            currentActive -= 1;
                            timeline.push(`browserClose:${id}`);
                        }
                    };
                }
            };

            // Start 3 concurrent requests (1 active + 2 queued <= maxQueueSize 2)
            const [r1, r2, r3] = await Promise.all([
                generatePdfFromHtml('<p>1</p>', { _puppeteer: trackingPuppeteer, _semaphore: sem }),
                generatePdfFromHtml('<p>2</p>', { _puppeteer: trackingPuppeteer, _semaphore: sem }),
                generatePdfFromHtml('<p>3</p>', { _puppeteer: trackingPuppeteer, _semaphore: sem })
            ]);
            assert.equal(maxObservedActive, 1);
            assert.equal(r1.subarray(0, 5).toString('utf8'), '%PDF-');
            assert.equal(r2.subarray(0, 5).toString('utf8'), '%PDF-');
            assert.equal(r3.subarray(0, 5).toString('utf8'), '%PDF-');
            // browserClose:1 must happen BEFORE launch:2, and browserClose:2 BEFORE launch:3
            assert.ok(timeline.indexOf('browserClose:1') < timeline.indexOf('launch:2'));
            assert.ok(timeline.indexOf('browserClose:2') < timeline.indexOf('launch:3'));
            assert.equal(sem.getState().activeCount, 0);

            // 2. Bounded queue rejects overload (4th caller when maxConcurrent=1 & maxQueueSize=2 -> HTTP 503 immediately)
            let releaseManual;
            const blockingSlot = await sem.acquire();
            const q1 = sem.acquire();
            const q2 = sem.acquire();
            await assert.rejects(
                () => sem.acquire(),
                (err) => err instanceof PdfServiceBusyError && err.status === 503 && err.code === 'PDF_QUEUE_FULL' && err.retryAfterSeconds === 7
            );
            // Idempotent release even if called twice
            const slot1Promise = q1;
            const slot2Promise = q2;
            blockingSlot.release();
            blockingSlot.release(); // second call must be a no-op
            const s1 = await slot1Promise;
            assert.equal(sem.getState().activeCount, 1);
            s1.release();
            const s2 = await slot2Promise;
            s2.release();
            assert.equal(sem.getState().activeCount, 0);

            // 3. Queue timeout rejects waiter with HTTP 503 and cleans queue
            const shortTimeoutSem = createConcurrencySemaphore({
                maxConcurrent: 1,
                maxQueueSize: 2,
                queueTimeoutMs: 35,
                retryAfterSeconds: 9
            });
            const held = await shortTimeoutSem.acquire();
            await assert.rejects(
                () => generatePdfFromHtml('<p>waiter</p>', {
                    _puppeteer: trackingPuppeteer,
                    _semaphore: shortTimeoutSem
                }),
                (err) => err instanceof PdfServiceBusyError && err.status === 503 && err.code === 'PDF_QUEUE_TIMEOUT' && err.retryAfterSeconds === 9
            );
            assert.equal(shortTimeoutSem.getState().queuedCount, 0);
            held.release();
            assert.equal(shortTimeoutSem.getState().activeCount, 0);
        });

        it('propagates 503 semaphore errors from generateResumePdf & controller with Retry-After while keeping ordinary render fallback', async (t) => {
            const busySem = createConcurrencySemaphore({
                maxConcurrent: 1,
                maxQueueSize: 0,
                queueTimeoutMs: 50,
                retryAfterSeconds: 6
            });
            const held = await busySem.acquire();
            const stubResumeData = {
                header: { name: 'Jane Developer', email: 'jane@example.com' },
                summary: 'Backend engineer focused on Node.js and PostgreSQL.',
                skills: ['Node.js', 'PostgreSQL'],
                workExperience: [{ role: 'Backend Engineer', company: 'Acme', bullets: ['Scaled APIs'] }],
                projects: [],
                education: [],
                certifications: []
            };

            try {
                // 503 must propagate out of generateResumePdf instead of silently falling back to simple PDF
                await assert.rejects(
                    () => generateResumePdf({
                        resume: 'Jane Developer Node.js PostgreSQL',
                        selfDescription: 'Backend engineer',
                        jobDescription: 'Senior Backend Engineer',
                        authenticatedUser: { fullName: 'Jane Developer', email: 'jane@example.com' },
                        _structuredResumeData: stubResumeData,
                        _pdfOptions: { _semaphore: busySem }
                    }),
                    (err) => err.status === 503 && err.code === 'PDF_QUEUE_FULL'
                );

                // Ordinary Puppeteer rendering failure STILL uses pure-Node simple PDF fallback cleanly
                const idleSem = createConcurrencySemaphore({ maxConcurrent: 1, maxQueueSize: 2, queueTimeoutMs: 200 });
                const failingRenderPuppeteer = {
                    async launch() { throw new Error('Ordinary headless Chrome crash'); }
                };
                const fallbackBuf = await generateResumePdf({
                    resume: 'Jane Developer Node.js PostgreSQL',
                    selfDescription: 'Backend engineer',
                    jobDescription: 'Senior Backend Engineer',
                    authenticatedUser: { fullName: 'Jane Developer', email: 'jane@example.com' },
                    _structuredResumeData: stubResumeData,
                    _pdfOptions: { _semaphore: idleSem, _puppeteer: failingRenderPuppeteer }
                });
                assert.equal(Buffer.isBuffer(fallbackBuf), true);
                assert.equal(fallbackBuf.subarray(0, 5).toString('utf8'), '%PDF-');
                assert.equal(idleSem.getState().activeCount, 0);
            } finally {
                held.release();
            }

            // End-to-end controller HTTP 503 + Retry-After header + 404/500 preservation
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step3_jwt_secret_at_least_32_characters';
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

            const userId = new mongoose.Types.ObjectId().toString();
            const reportId = new mongoose.Types.ObjectId().toString();
            const token = jwt.sign({ id: userId }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' });

            t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
            t.mock.method(userModel, 'findById', () => ({ select: async () => ({ fullName: 'Jane', email: 'jane@example.com' }) }));
            t.mock.method(interviewReportModel, 'findOne', async () => ({
                _id: reportId,
                user: userId,
                title: 'Backend Engineer',
                resume: 'Node.js resume text',
                jobDescription: 'Backend role',
                selfDescription: '5 yrs Node.js'
            }));
            t.mock.method(aiService, 'generateResumePdf', async () => {
                throw new PdfServiceBusyError('Busy queue', 8, 'PDF_QUEUE_TIMEOUT');
            });

            try {
                const res503 = await request(app)
                    .get(`/api/interview/resume/pdf/${reportId}`)
                    .set('Origin', 'https://careerrai.vercel.app')
                    .set('Cookie', `token=${token}`);

                assert.equal(res503.status, 503);
                assert.equal(res503.headers['retry-after'], '8');
                assert.equal(res503.headers['cache-control'], 'private, no-store');
                assert.match(res503.body.message, /Busy queue/);

                // Preserve CastError -> 404 handling on controller
                t.mock.method(interviewReportModel, 'findOne', async () => {
                    const castErr = new Error('Cast failed');
                    castErr.name = 'CastError';
                    throw castErr;
                });
                const castRes = {
                    statusCode: 200,
                    body: null,
                    headers: {},
                    setHeader(k, v) { this.headers[k] = v; return this; },
                    status(c) { this.statusCode = c; return this; },
                    json(p) { this.body = p; return this; },
                    end(b) { this.body = b; return this; }
                };
                await generateResumePdfController({ params: { interviewReportId: reportId }, user: { id: userId }, query: {} }, castRes);
                assert.equal(castRes.statusCode, 404);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });
    });
});
