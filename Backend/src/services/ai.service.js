const { GoogleGenerativeAI } = require('@google/generative-ai');
const puppeteer = require('puppeteer');
const {
    normalizeOfferCurrency,
    CURRENCY_META,
    computeOfferCompensation,
    formatOfferMoney,
    formatCompactOfferMoney
} = require('../utils/salaryCurrency');


const ai = new GoogleGenerativeAI(process.env.GOOGLE_GENAI_API_KEY)

const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const FALLBACK_MODEL = "gemini-2.0-flash";
const GEMINI_ATTEMPT_TIMEOUT_MS = 25000;
const GEMINI_TOTAL_RETRY_BUDGET_MS = 45000;
const PUPPETEER_OPERATION_TIMEOUT_MS = 25000;
const PDF_SEMAPHORE_MAX_CONCURRENT = 1;
const PDF_SEMAPHORE_QUEUE_TIMEOUT_MS = 15000;
const PDF_SEMAPHORE_MAX_QUEUE_SIZE = 5;
const PDF_RETRY_AFTER_SECONDS = 5;

class AiTimeoutError extends Error {
    constructor(message = 'AI generation request timed out.', details = {}) {
        super(message);
        this.name = 'AiTimeoutError';
        this.code = 'AI_TIMEOUT';
        this.status = 504;
        this.statusCode = 504;
        this.isTimeout = true;
        this.aborted = Boolean(details.aborted);
    }
}

class PdfServiceBusyError extends Error {
    constructor(message = 'PDF generation service is currently busy. Please try again shortly.', retryAfterSeconds = PDF_RETRY_AFTER_SECONDS, code = 'PDF_SERVICE_BUSY') {
        super(message);
        this.name = 'PdfServiceBusyError';
        this.code = code;
        this.status = 503;
        this.statusCode = 503;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

class PuppeteerTimeoutError extends Error {
    constructor(message = 'Puppeteer PDF operation timed out.') {
        super(message);
        this.name = 'PuppeteerTimeoutError';
        this.code = 'PUPPETEER_TIMEOUT';
    }
}

function isServiceUnavailablePdfError(err) {
    return Boolean(err) && (err instanceof PdfServiceBusyError || err.status === 503 || err.statusCode === 503);
}

/**
 * In-process bounded semaphore for heavyweight Chromium PDF rendering.
 * Note: This coordinates capacity within a single Node.js process; horizontal
 * multi-instance deployments maintain independent per-process limits.
 */
function createConcurrencySemaphore({
    maxConcurrent = PDF_SEMAPHORE_MAX_CONCURRENT,
    maxQueueSize = PDF_SEMAPHORE_MAX_QUEUE_SIZE,
    queueTimeoutMs = PDF_SEMAPHORE_QUEUE_TIMEOUT_MS,
    retryAfterSeconds = PDF_RETRY_AFTER_SECONDS
} = {}) {
    let activeCount = 0;
    const waitQueue = [];

    const makeSlotToken = () => {
        let released = false;
        return {
            release() {
                if (released) return;
                released = true;

                while (waitQueue.length > 0) {
                    const nextWaiter = waitQueue.shift();
                    if (!nextWaiter || nextWaiter.settled) continue;
                    nextWaiter.settled = true;
                    if (nextWaiter.timer !== null) {
                        clearTimeout(nextWaiter.timer);
                        nextWaiter.timer = null;
                    }
                    // Ownership transfers directly; activeCount remains unchanged.
                    nextWaiter.resolve(makeSlotToken());
                    return;
                }

                activeCount = Math.max(0, activeCount - 1);
            }
        };
    };

    const acquire = () => {
        if (activeCount < maxConcurrent) {
            activeCount += 1;
            return Promise.resolve(makeSlotToken());
        }

        if (waitQueue.length >= maxQueueSize) {
            return Promise.reject(new PdfServiceBusyError(
                'PDF generation queue is full. Please retry in a few seconds.',
                retryAfterSeconds,
                'PDF_QUEUE_FULL'
            ));
        }

        return new Promise((resolve, reject) => {
            const waiter = {
                settled: false,
                timer: null,
                resolve,
                reject
            };

            waiter.timer = setTimeout(() => {
                if (waiter.settled) return;
                waiter.settled = true;
                waiter.timer = null;
                const idx = waitQueue.indexOf(waiter);
                if (idx !== -1) {
                    waitQueue.splice(idx, 1);
                }
                reject(new PdfServiceBusyError(
                    'Timed out waiting for an available PDF generation worker. Please try again shortly.',
                    retryAfterSeconds,
                    'PDF_QUEUE_TIMEOUT'
                ));
            }, queueTimeoutMs);

            if (typeof waiter.timer.unref === 'function') {
                waiter.timer.unref();
            }

            waitQueue.push(waiter);
        });
    };

    const getState = () => ({
        activeCount,
        queuedCount: waitQueue.length,
        maxConcurrent,
        maxQueueSize,
        queueTimeoutMs
    });

    return { acquire, getState };
}

const defaultPdfSemaphore = createConcurrencySemaphore();

/**
 * Robust parser for LLM responses, stripping Markdown fences and regex matching embedded JSON
 */
function parseAiJsonResponse(text, defaultFallback = null) {
    if (!text || typeof text !== 'string') return defaultFallback;
    const stripped = text.replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/g, '').trim();
    try {
        return JSON.parse(stripped);
    } catch (_) {
        const objectMatch = text.match(/\{[\s\S]*\}/);
        if (objectMatch) {
            try {
                return JSON.parse(objectMatch[0]);
            } catch (_) {}
        }
        const arrayMatch = text.match(/\[[\s\S]*\]/);
        if (arrayMatch) {
            try {
                return JSON.parse(arrayMatch[0]);
            } catch (_) {}
        }
    }
    return defaultFallback;
}

/**
 * Runs an async operation with a bounded wait timeout and AbortController signal.
 * Late promise rejections after timeout are swallowed cleanly so Node never raises
 * an unhandledRejection.
 */
async function runWithAbortTimeout(fn, timeoutMs, timeoutLabel = 'Operation') {
    const controller = new AbortController();
    const requestOptions = timeoutMs !== null && timeoutMs !== undefined
        ? { signal: controller.signal, timeout: timeoutMs }
        : { signal: controller.signal };

    let attemptPromise;
    try {
        attemptPromise = Promise.resolve().then(() => fn(requestOptions));
    } catch (syncErr) {
        return Promise.reject(syncErr);
    }

    if (timeoutMs === null || timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
        return attemptPromise;
    }

    // Prevent late rejection from abandoned promise if timeout settles first
    attemptPromise.catch(() => {});

    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const timeoutErr = new AiTimeoutError(
                `${timeoutLabel} timed out after ${timeoutMs}ms.`,
                { aborted: true }
            );
            try {
                controller.abort(timeoutErr);
            } catch (_) {
                // ignore abort handler errors
            }
            reject(timeoutErr);
        }, Math.max(0, timeoutMs));

        if (typeof timer.unref === 'function') {
            timer.unref();
        }

        attemptPromise.then(
            (res) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(res);
            },
            (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

/**
 * Retry a function with exponential backoff for transient errors (e.g. 503, 429),
 * bounded by optional per-attempt timeout and overall deadline budget.
 */
async function withRetry(fn, maxRetries = 3, baseDelayMs = 2000, options = {}) {
    const deadlineAt = Number.isFinite(options.deadlineAt)
        ? options.deadlineAt
        : (Number.isFinite(options.totalTimeoutMs) ? Date.now() + options.totalTimeoutMs : null);
    const attemptTimeoutMs = Number.isFinite(options.attemptTimeoutMs) && options.attemptTimeoutMs > 0
        ? options.attemptTimeoutMs
        : null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        let effectiveAttemptTimeout = attemptTimeoutMs;
        if (deadlineAt !== null) {
            const remainingMs = deadlineAt - Date.now();
            if (remainingMs <= 0) {
                throw new AiTimeoutError('AI request total retry budget expired.', { aborted: true });
            }
            effectiveAttemptTimeout = effectiveAttemptTimeout !== null
                ? Math.min(effectiveAttemptTimeout, remainingMs)
                : remainingMs;
        }

        try {
            if (effectiveAttemptTimeout !== null) {
                return await runWithAbortTimeout(fn, effectiveAttemptTimeout, 'Gemini API request');
            }
            return await fn({});
        } catch (error) {
            const isTimeoutOrAbort = error instanceof AiTimeoutError ||
                error?.code === 'AI_TIMEOUT' ||
                error?.isTimeout === true ||
                error?.name === 'AbortError';
            const status = error?.status || (error?.response && error.response.status);
            const isRetryable = !isTimeoutOrAbort && (
                status === 503 ||
                status === 429 ||
                error?.message?.includes('RESOURCE_EXHAUSTED') ||
                error?.message?.includes('Overloaded')
            );
            if (isRetryable && attempt < maxRetries) {
                const delay = baseDelayMs * Math.pow(2, attempt - 1);
                if (deadlineAt !== null) {
                    const remainingBeforeSleep = deadlineAt - Date.now();
                    if (remainingBeforeSleep <= 0 || delay >= remainingBeforeSleep) {
                        throw new AiTimeoutError('AI request retry budget insufficient for another attempt.', { aborted: true });
                    }
                }
                console.log(`Gemini API transient failure (${status || 'error'}), retrying in ${delay}ms (attempt ${attempt}/${maxRetries})...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                throw error;
            }
        }
    }
}

/**
 * Generates content using the primary Gemini model with automated fallback to secondary model on 404,
 * per-attempt abort/timeout bounds, and a capped overall retry budget.
 */
async function generateAiContent(prompt, config = {}, options = {}) {
    const generationConfig = {
        responseMimeType: "application/json",
        ...config
    };

    const client = options._client || ai;
    const attemptTimeoutMs = Number.isFinite(options.attemptTimeoutMs) && options.attemptTimeoutMs > 0
        ? options.attemptTimeoutMs
        : GEMINI_ATTEMPT_TIMEOUT_MS;
    const totalTimeoutMs = Number.isFinite(options.totalTimeoutMs) && options.totalTimeoutMs > 0
        ? options.totalTimeoutMs
        : GEMINI_TOTAL_RETRY_BUDGET_MS;
    const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 1
        ? options.maxRetries
        : 3;
    const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0
        ? options.baseDelayMs
        : 2000;
    const deadlineAt = Date.now() + totalTimeoutMs;

    const runCall = async (modelName) => {
        const model = client.getGenerativeModel({ model: modelName, generationConfig });
        return await withRetry(
            (requestOptions) => model.generateContent(prompt, requestOptions),
            maxRetries,
            baseDelayMs,
            { attemptTimeoutMs, deadlineAt }
        );
    };

    try {
        return await runCall(PRIMARY_MODEL);
    } catch (err) {
        const isNotFound = err && (err.status === 404 || err.message?.includes('not found') || err.message?.includes('NotFound'));
        const remainingMs = deadlineAt - Date.now();
        if (isNotFound && PRIMARY_MODEL !== FALLBACK_MODEL && remainingMs > 0) {
            console.warn(`⚠️ Primary Gemini model (${PRIMARY_MODEL}) not found. Executing fallback with ${FALLBACK_MODEL}...`);
            return await runCall(FALLBACK_MODEL);
        }
        throw err;
    }
}

async function invokeGeminiAi() {
    const response = await generateAiContent("Hello gemini ! Explain what is an Interview ?");
    console.log(response.response.text());
}


function attachAiStatusMeta(payload, isFallback) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return payload;
    }
    return {
        ...payload,
        isFallback: Boolean(isFallback),
        aiStatus: isFallback ? 'fallback' : 'ai'
    };
}

async function generateInterviewReport({ resume, selfDescription, jobDescription, _aiClient }) {

    const prompt = `Generate an interview report for a candidate with the following details:
Resume: ${resume || 'No resume provided'}
Self Description: ${selfDescription || 'No self description provided'}
Job Description: ${jobDescription || 'No job description provided'}

Provide the response as a JSON object with the following structure:
{
  "title": "Interview Preparation Report",
  "matchScore": <score 0-100>,
  "technicalQuestions": [
    {
      "question": "<question>",
      "intention": "<why this question>",
      "answer": "<suggested answer>"
    }
  ],
  "behavioralQuestions": [
    {
      "question": "<question>",
      "intention": "<why this question>",
      "answer": "<suggested answer>"
    }
  ],
  "skillGaps": [
    {
      "skill": "<skill name>",
      "severity": "low|medium|high"
    }
  ],
  "preparationPlan": [
    {
      "day": <day number>,
      "focus": "<focus area>",
      "tasks": ["<task1>", "<task2>"]
    }
  ]
}

Include at least 3 technical questions, 2 behavioral questions, 2-3 skill gaps, and a 5-day preparation plan. Make sure the response is valid JSON.`

    try {
        let result;
        try {
            console.log("📤 Sending prompt to Gemini API...");
            const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});

            if (!response || !response.response) {
                throw new Error("Invalid response from Gemini API");
            }

            const text = response.response.text();
            console.log("📄 Response text length:", text.length);

            result = parseAiJsonResponse(text);
            if (!result) {
                console.error("❌ Could not parse JSON response from AI (length:", text.length, ")");
                throw new Error("Could not parse JSON from response");
            }

            // Ensure title fallback
            if (!result.title) {
                result.title = jobDescription ? `Prep: ${jobDescription.slice(0, 40).replace(/[\r\n]+/g, ' ').trim()}` : "Interview Preparation Report";
            }

            // Validate required fields
            if (result.matchScore === undefined || !result.technicalQuestions || !result.behavioralQuestions || !result.skillGaps || !result.preparationPlan) {
                console.error("❌ Missing required fields:", {
                    title: !!result.title,
                    matchScore: result.matchScore,
                    technicalQuestions: !!result.technicalQuestions,
                    behavioralQuestions: !!result.behavioralQuestions,
                    skillGaps: !!result.skillGaps,
                    preparationPlan: !!result.preparationPlan
                });
                throw new Error("Response missing required fields");
            }
        } catch (aiErr) {
            // Don't fail the whole feature if Gemini is over quota / down / returning
            // malformed output. Fall back to a deterministic, content-based report
            // so the user always gets a useful plan.
            console.warn("⚠️ Gemini interview generation failed, using fallback report:", aiErr?.message || 'Unknown error')
            result = attachAiStatusMeta(
                buildFallbackInterviewReport({ resume, selfDescription, jobDescription }),
                true
            );
        }

        if (result && result.isFallback !== true) {
            result = attachAiStatusMeta(result, false);
        }

        console.log("✅ Successfully generated interview report")
        return result
    } catch (error) {
        console.error("❌ Error in generateInterviewReport:", error?.message || 'Unknown error')
        throw new Error(`Failed to generate interview report: ${error?.message || 'Unknown error'}`)
    }
}

/**
 * Build a deterministic, content-based interview report when Gemini is
 * unavailable. Uses heuristic keyword matching against the resume and job
 * description so the output is still useful (not garbage).
 */
function buildFallbackInterviewReport({ resume, selfDescription, jobDescription }) {
    const jd = (jobDescription || '').trim()
    const cleanRes = cleanCandidateField(resume)
    const cleanSd = cleanCandidateField(selfDescription)
    // Extract candidate's own skills ONLY from resume & selfDescription, NEVER from JD
    const candidateLower = (cleanRes + ' ' + cleanSd).toLowerCase()

    // Extract keywords for skill-gap analysis
    const techKeywords = [
        'javascript', 'typescript', 'react', 'next.js', 'node.js', 'express',
        'mongodb', 'postgresql', 'mysql', 'redis', 'graphql', 'rest', 'docker', 'kubernetes',
        'aws', 'gcp', 'azure', 'ci/cd', 'git', 'html', 'css', 'sass', 'tailwind', 'redux',
        'vue', 'angular', 'python', 'django', 'flask', 'java', 'spring', 'c++', 'c#',
        '.net', 'go', 'rust', 'ruby', 'rails', 'php', 'laravel', 'swift', 'kotlin',
        'android', 'ios', 'flutter', 'react native', 'figma', 'jest', 'cypress',
        'playwright', 'webpack', 'vite', 'linux', 'agile', 'scrum',
    ]
    const foundSkills = new Set()
    for (const kw of techKeywords) {
        const re = new RegExp('(?:^|[^a-z0-9])' + kw.replace(/[.+]/g, '\\$&') + '(?:[^a-z0-9]|$)', 'i')
        if (re.test(candidateLower)) foundSkills.add(kw.replace(/\b\w/g, c => c.toUpperCase()))
    }
    const skillsArr = Array.from(foundSkills)

    // Heuristic match score: % of JD skills genuinely evidenced in candidate's own text
    const jdKeywords = new Set()
    for (const kw of techKeywords) {
        const re = new RegExp('(?:^|[^a-z0-9])' + kw.replace(/[.+]/g, '\\$&') + '(?:[^a-z0-9]|$)', 'i')
        if (re.test(jd.toLowerCase())) jdKeywords.add(kw)
    }
    const overlap = skillsArr.filter(s => jdKeywords.has(s.toLowerCase())).length
    const matchScore = jdKeywords.size === 0
        ? (skillsArr.length > 0 ? Math.min(80, 35 + skillsArr.length * 6) : 25)
        : Math.round((overlap / jdKeywords.size) * 100)

    // Generic but useful technical questions, tailored to the most prominent skill
    const topSkill = skillsArr[0] || 'software engineering'
    const technicalQuestions = [
        {
            question: `Walk me through a complex ${topSkill} project you built from scratch. What trade-offs did you make?`,
            intention: 'Assess real-world depth and decision-making, not textbook knowledge.',
            answer: 'Use the STAR format: situation, task, action, result. Quantify the result (performance, user impact, team size).',
        },
        {
            question: `How do you debug a production issue in a system that uses ${skillsArr[1] || 'multiple services'}?`,
            intention: 'Test debugging methodology under pressure.',
            answer: 'Reproduce locally, check logs/metrics, isolate the failing component, write a regression test, then ship the fix with monitoring.',
        },
        {
            question: `Explain the difference between ${skillsArr[2] || skillsArr[0] || 'this technology'} and one of its main alternatives. When would you pick each?`,
            intention: 'Evaluate breadth of knowledge and architectural judgement.',
            answer: 'Compare on axes like performance, developer experience, ecosystem maturity, and team familiarity. Justify a default choice for your team.',
        },
    ]

    const behavioralQuestions = [
        {
            question: 'Tell me about a time you disagreed with a teammate on a technical decision. How was it resolved?',
            intention: 'Probe collaboration and communication skills.',
            answer: 'Show that you listened first, presented data, deferred to a senior when appropriate, and learned from the outcome.',
        },
        {
            question: 'Describe a project where you had to learn a new technology quickly. What was your approach?',
            intention: 'Test learning agility, a key trait for fast-moving teams.',
            answer: 'Read official docs, build a small spike, pair with someone experienced, then apply it to the real task with a deadline buffer.',
        },
    ]

    // Skill gaps = JD keywords that the candidate's resume doesn't mention
    const skillGaps = Array.from(jdKeywords)
        .filter(k => !skillsArr.some(s => s.toLowerCase() === k))
        .slice(0, 5)
        .map((skill, i) => ({
            skill: skill.replace(/\b\w/g, c => c.toUpperCase()),
            severity: i < 1 ? 'high' : i < 3 ? 'medium' : 'low',
        }))
    if (skillGaps.length === 0) {
        skillGaps.push(
            { skill: 'System design fundamentals', severity: 'medium' },
            { skill: 'Testing and CI/CD best practices', severity: 'low' },
        )
    }

    const preparationPlan = [
        { day: 1, focus: `${topSkill} fundamentals deep-dive`, tasks: ['Review core concepts and patterns', 'Build a small demo from scratch', 'List 5 follow-up questions for the interviewer'] },
        { day: 2, focus: `Hands-on coding practice`, tasks: ['Solve 2-3 LeetCode mediums in your strongest language', 'Time-box to 30 min each', 'Write a short retrospective on each'] },
        { day: 3, focus: 'System design / architecture', tasks: ['Sketch the high-level design of a system you know well', 'Practice articulating trade-offs out loud', 'Review CAP, caching, queues, observability'] },
        { day: 4, focus: 'Behavioural & STAR stories', tasks: ['Prepare 4-5 STAR stories covering impact, conflict, failure, learning', 'Practice with a friend or a mock interview', 'Tie each story to the company mission'] },
        { day: 5, focus: 'Mock interview & final review', tasks: ['Run a 60-min mock interview (technical + behavioural)', 'Review your notes and gaps from days 1-4', 'Prepare 3 thoughtful questions to ask the interviewer'] },
    ]

    return {
        title: 'Interview Preparation Report',
        matchScore,
        technicalQuestions,
        behavioralQuestions,
        skillGaps,
        preparationPlan,
    }
}

const RESUME_PDF_CSP =
    "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline';";

function isAllowedPdfRequest(reqOrUrl, resourceType = '') {
    const rawUrl = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl?.url?.();
    const type = resourceType || (typeof reqOrUrl?.resourceType === 'function' ? reqOrUrl.resourceType() : '');
    if (!rawUrl || typeof rawUrl !== 'string') return false;

    if (rawUrl === 'about:blank') {
        return true;
    }

    if (rawUrl.startsWith('data:')) {
        const prefix = rawUrl.slice(0, 64).toLowerCase();
        const isSafeEmbeddedAsset =
            /^data:image\/(?:png|jpeg|jpg|webp|gif);/.test(prefix) ||
            /^data:font\/(?:woff|woff2|ttf|otf);/.test(prefix) ||
            /^data:application\/(?:font-woff|font-woff2|x-font-ttf);/.test(prefix);
        if (!isSafeEmbeddedAsset) return false;
        if (type && type !== 'image' && type !== 'font') return false;
        return true;
    }

    return false;
}

async function configureIsolatedPdfPage(page, options = {}) {
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);

    const requestHandler = async (interceptedRequest) => {
        try {
            if (isAllowedPdfRequest(interceptedRequest)) {
                await interceptedRequest.continue();
            } else {
                const blockedUrl = typeof interceptedRequest?.url === 'function' ? interceptedRequest.url() : '';
                if (typeof options.onBlockedRequest === 'function') {
                    options.onBlockedRequest(blockedUrl);
                }
                await interceptedRequest.abort('blockedbyclient');
            }
        } catch (_) {
            // Interception may throw if request already resolved or page closed during teardown
        }
    };

    page.on('request', requestHandler);

    return () => {
        if (typeof page.off === 'function') {
            page.off('request', requestHandler);
        } else if (typeof page.removeListener === 'function') {
            page.removeListener('request', requestHandler);
        }
    };
}

function runPuppeteerStepWithTimeout(promiseFactory, timeoutMs, stepLabel, onLateResolve = null) {
    let opPromise;
    try {
        opPromise = Promise.resolve().then(() => promiseFactory());
    } catch (syncErr) {
        return Promise.reject(syncErr);
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new PuppeteerTimeoutError(`${stepLabel} timed out after ${timeoutMs}ms.`));
        }, Math.max(0, timeoutMs));

        if (typeof timer.unref === 'function') {
            timer.unref();
        }

        opPromise.then(
            (res) => {
                if (settled) {
                    if (typeof onLateResolve === 'function') {
                        Promise.resolve().then(() => onLateResolve(res)).catch(() => {});
                    }
                    return;
                }
                settled = true;
                clearTimeout(timer);
                resolve(res);
            },
            (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

async function generatePdfFromHtml(htmlContent, options = {}) {
    const semaphore = options._semaphore || defaultPdfSemaphore;
    const operationTimeoutMs = Number.isFinite(options.operationTimeoutMs) && options.operationTimeoutMs > 0
        ? options.operationTimeoutMs
        : PUPPETEER_OPERATION_TIMEOUT_MS;
    const launchTimeoutMs = Number.isFinite(options.launchTimeoutMs) && options.launchTimeoutMs > 0
        ? options.launchTimeoutMs
        : operationTimeoutMs;

    const slot = await semaphore.acquire();
    let browser = null;
    let browserDisconnected = false;
    let page = null;
    let detachListeners = null;

    try {
        const fs = require('fs');
        const isProduction = process.env.NODE_ENV === 'production';
        const puppeteerClient = options._puppeteer || puppeteer;

        // Resolve a Chrome executable that actually exists on this machine.
        // Order: explicit env var -> common Linux paths (Render/Docker) ->
        // bundled Chromium that ships with the puppeteer npm package (local dev).
        const candidatePaths = [
            process.env.PUPPETEER_EXECUTABLE_PATH,
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium',
            // Bundled Chromium from `npm install puppeteer` (local dev only)
            process.env.PUPPETEER_CACHE
                ? `${process.env.PUPPETEER_CACHE}/chrome`
                : null,
        ].filter(Boolean);

        let executablePath;
        if (!options._puppeteer) {
            for (const p of candidatePaths) {
                try {
                    if (fs.existsSync(p)) { executablePath = p; break; }
                } catch (_) { /* ignore */ }
            }
        }

        const launchOptions = {
            headless: true,
            timeout: launchTimeoutMs,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
            ],
        };
        if (executablePath) {
            launchOptions.executablePath = executablePath;
            console.log(`🧭 Using Chrome at: ${executablePath}`);
        } else if (isProduction && !options._puppeteer) {
            // No Chrome found in production — fail loud with a helpful message
            // rather than letting puppeteer try (and time out) to download one.
            throw new Error(
                'Chrome not found. Set PUPPETEER_EXECUTABLE_PATH or install Chrome ' +
                'via the Render Puppeteer buildpack ' +
                '(https://github.com/Snailedlt/puppeteer-buildpack).'
            );
        }

        browser = await runPuppeteerStepWithTimeout(
            () => puppeteerClient.launch(launchOptions),
            launchTimeoutMs,
            'Puppeteer browser launch',
            (lateBrowser) => lateBrowser && typeof lateBrowser.close === 'function' ? lateBrowser.close() : undefined
        );

        if (browser && typeof browser.on === 'function') {
            browser.on('disconnected', () => {
                browserDisconnected = true;
            });
        }

        page = await runPuppeteerStepWithTimeout(
            async () => {
                const newPage = await browser.newPage();
                if (typeof newPage.setDefaultTimeout === 'function') {
                    newPage.setDefaultTimeout(operationTimeoutMs);
                }
                if (typeof newPage.setDefaultNavigationTimeout === 'function') {
                    newPage.setDefaultNavigationTimeout(operationTimeoutMs);
                }
                detachListeners = await configureIsolatedPdfPage(newPage, options);
                return newPage;
            },
            operationTimeoutMs,
            'Puppeteer page setup',
            (latePage) => latePage && typeof latePage.close === 'function' ? latePage.close() : undefined
        );

        await runPuppeteerStepWithTimeout(
            () => page.setContent(htmlContent, { waitUntil: "networkidle0", timeout: operationTimeoutMs }),
            operationTimeoutMs,
            'Puppeteer page.setContent'
        );

        const pdfBuffer = await runPuppeteerStepWithTimeout(
            () => page.pdf({
                format: "A4",
                timeout: operationTimeoutMs,
                margin: {
                    top: "20mm",
                    bottom: "20mm",
                    left: "15mm",
                    right: "15mm",
                }
            }),
            operationTimeoutMs,
            'Puppeteer page.pdf'
        );

        return Buffer.from(pdfBuffer);
    } catch (error) {
        console.error("Error generating PDF:", error.message);
        throw new Error(`Failed to generate PDF: ${error.message}`);
    } finally {
        if (typeof detachListeners === 'function') {
            try { detachListeners(); } catch (_) { /* ignore */ }
        }
        if (page) {
            try {
                const alreadyClosed = typeof page.isClosed === 'function' ? page.isClosed() : false;
                if (!alreadyClosed) {
                    await page.close();
                }
            } catch (pageCloseErr) {
                console.warn("Puppeteer page close error (suppressed):", pageCloseErr?.message || pageCloseErr);
            }
        }
        if (browser) {
            try {
                const stillConnected = browserDisconnected ? false : (typeof browser.connected === 'boolean' ? browser.connected : true);
                if (stillConnected) {
                    await browser.close();
                }
            } catch (browserCloseErr) {
                console.warn("Puppeteer browser close error (suppressed):", browserCloseErr?.message || browserCloseErr);
            }
        }
        // Release semaphore strictly AFTER page/browser cleanup completes.
        slot.release();
    }
}

const RESUME_STOPWORDS = new Set([
    'in', 'of', 'the', 'and', 'or', 'to', 'at', 'for', 'with', 'on', 'by', 'as', 'an', 'a',
    'inc', 'llc', 'corp', 'ltd', 'co', 'company', 'organization', 'org',
    'university', 'college', 'institute', 'school', 'academy',
    'bachelor', 'master', 'degree', 'science', 'arts', 'engineering', 'technology',
    'certified', 'certificate', 'certification', 'credential', 'developer', 'engineer',
    'associate', 'professional', 'specialist', 'architect', 'fundamentals',
    'present', 'remote', 'city', 'state', 'country', 'project', 'system', 'application',
    'management', 'platform', 'service', 'services', 'using', 'built', 'created'
]);

const PLACEHOLDER_NAMES_RE = /^(your name|full name|candidate name|john doe|jane doe|applicant name|name|n\/a|none|unknown)$/i;

function escapeHtmlText(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value) {
    return escapeHtmlText(value)
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeSafeEmail(rawEmail) {
    if (typeof rawEmail !== 'string') return '';
    const trimmed = rawEmail.trim();
    if (!trimmed || trimmed.length > 254) return '';
    if (/[\s\u0000-\u001F\u007F"'`<>\\?#;,]/.test(trimmed)) return '';
    const parts = trimmed.split('@');
    if (parts.length !== 2) return '';
    const [localPart, domainPart] = parts;
    if (!localPart || localPart.length > 64 || !domainPart) return '';
    if (!/^[a-zA-Z0-9.!#$%&*+/=?^_{|}~-]+$/.test(localPart)) return '';
    if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(domainPart)) return '';
    return trimmed;
}

function sanitizeSafeProfileUrl(rawUrl, platform) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 300) return '';
    if (/[\s\u0000-\u001F\u007F"'`<>\\]/.test(trimmed)) return '';
    if (trimmed.startsWith('//')) return '';

    let candidate = trimmed;
    if (!trimmed.includes(':')) {
        if (platform === 'linkedin' && /^(www\.)?linkedin\.com\//i.test(trimmed)) {
            candidate = `https://${trimmed}`;
        } else if (platform === 'github' && /^(www\.)?github\.com\//i.test(trimmed)) {
            candidate = `https://${trimmed}`;
        } else {
            return '';
        }
    }

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        return '';
    }

    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password || parsed.port) return '';

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname || pathname === '/' || pathname.includes('..')) return '';

    if (platform === 'linkedin') {
        const isLinkedinHost = host === 'linkedin.com' || host === 'www.linkedin.com' || /^[a-z0-9-]+\.linkedin\.com$/.test(host);
        if (!isLinkedinHost) return '';
        if (!/^\/(?:in|pub)\/[a-zA-Z0-9._~%-]+$/.test(pathname)) return '';
        return `${parsed.origin}${pathname}`;
    }

    if (platform === 'github') {
        const isGithubHost = host === 'github.com' || host === 'www.github.com';
        if (!isGithubHost) return '';
        if (!/^\/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?(?:\/[a-zA-Z0-9._-]+)*$/.test(pathname)) return '';
        return `${parsed.origin}${pathname}`;
    }

    return '';
}

function extractProfileSlug(url, platform) {
    const safeUrl = sanitizeSafeProfileUrl(url, platform);
    if (!safeUrl) return '';
    try {
        const { pathname } = new URL(safeUrl);
        if (platform === 'linkedin') {
            return pathname.replace(/^\/(?:in|pub)\//i, '').replace(/\/+$/, '');
        }
        if (platform === 'github') {
            return pathname.replace(/^\//, '').replace(/\/+$/, '');
        }
    } catch {
        return '';
    }
    return '';
}

function cleanCandidateField(val) {
    const s = String(val || '').trim();
    if (!s || /^no (prior )?(resume|self description) provided\.?$/i.test(s)) return '';
    return s;
}

function extractMeaningfulTokens(text) {
    const raw = String(text || '').toLowerCase().match(/[a-z0-9+#./-]{2,}/g) || [];
    return raw
        .map(t => t.replace(/^[./-]+|[./-]+$/g, ''))
        .filter(t => t.length >= 2 && !RESUME_STOPWORDS.has(t));
}

function tokenMatchesSource(token, sourceLower) {
    if (!token || !sourceLower) return false;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match boundary for standard words, or substring for longer technical tokens (>=4 chars)
    const boundaryRe = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i');
    if (boundaryRe.test(sourceLower)) return true;
    if (token.length >= 4 && sourceLower.includes(token)) return true;
    return false;
}

function hasGroundedOverlap(text, sourceLower, minMatches = 1) {
    if (!text || !sourceLower) return false;
    const tokens = extractMeaningfulTokens(text);
    if (tokens.length === 0) return false;
    let matches = 0;
    const seen = new Set();
    for (const tok of tokens) {
        if (seen.has(tok)) continue;
        seen.add(tok);
        if (tokenMatchesSource(tok, sourceLower)) {
            matches++;
            if (matches >= minMatches) return true;
        }
    }
    return false;
}

function isSkillGrounded(skill, sourceLower) {
    if (!skill || !sourceLower) return false;
    // Strip parenthetical qualifiers like "JavaScript (ES6+)" -> "JavaScript"
    const base = String(skill).replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    if (!base) return false;
    if (tokenMatchesSource(base, sourceLower)) return true;
    // Handle ".js" variants like "React.js" vs "React" or "Node.js" vs "Node"
    const withoutJs = base.replace(/\.js$/i, '');
    if (withoutJs.length >= 2 && withoutJs !== base && tokenMatchesSource(withoutJs, sourceLower)) {
        return true;
    }
    // Check meaningful tokens inside multi-word skills (e.g. "RESTful APIs" -> "rest" / "api")
    const tokens = extractMeaningfulTokens(base);
    if (tokens.length > 0 && tokens.some(tok => {
        if (tokenMatchesSource(tok, sourceLower)) return true;
        if (tok.endsWith('ful') && tok.length > 4 && tokenMatchesSource(tok.slice(0, -3), sourceLower)) return true;
        if (tok.endsWith('s') && tok.length > 3 && tokenMatchesSource(tok.slice(0, -1), sourceLower)) return true;
        return false;
    })) {
        return true;
    }
    return false;
}

function validateAndGroundResumeData(resumeData, { resume, selfDescription, authenticatedUser } = {}) {
    const cleanResume = cleanCandidateField(resume);
    const cleanSelfDesc = cleanCandidateField(selfDescription);
    const candidateInput = [cleanResume, cleanSelfDesc].filter(Boolean).join('\n');
    const sourceLower = candidateInput.toLowerCase();
    const digitsInSource = candidateInput.replace(/\D/g, '');

    const data = resumeData && typeof resumeData === 'object' ? { ...resumeData } : {};
    const header = data.header && typeof data.header === 'object' ? { ...data.header } : {};

    const authFullName = String(authenticatedUser?.fullName || '').trim();
    const authEmail = String(authenticatedUser?.email || '').trim();

    // 1. Header identity & contact grounding
    const rawName = String(header.name || '').trim();
    if (!rawName || PLACEHOLDER_NAMES_RE.test(rawName)) {
        header.name = authFullName;
    } else if (sourceLower) {
        const nameTokens = rawName.toLowerCase().split(/\s+/).filter(w => w.length >= 2);
        const matchesSource = nameTokens.some(w => tokenMatchesSource(w, sourceLower));
        const matchesAuth = authFullName && rawName.toLowerCase() === authFullName.toLowerCase();
        if (!matchesSource && !matchesAuth) {
            header.name = authFullName;
        }
    } else {
        header.name = authFullName;
    }

    const rawEmail = String(header.email || '').trim();
    const safeCandidateEmail = sanitizeSafeEmail(rawEmail);
    const safeAuthEmail = sanitizeSafeEmail(authEmail);
    if (safeCandidateEmail) {
        const emailInSource = sourceLower && sourceLower.includes(safeCandidateEmail.toLowerCase());
        const emailIsAuth = safeAuthEmail && safeCandidateEmail.toLowerCase() === safeAuthEmail.toLowerCase();
        header.email = (emailInSource || emailIsAuth) ? safeCandidateEmail : safeAuthEmail;
    } else {
        header.email = safeAuthEmail;
    }

    const rawPhone = String(header.phone || '').trim();
    if (rawPhone) {
        const phoneDigits = rawPhone.replace(/\D/g, '');
        if (!phoneDigits || phoneDigits.length < 7 || !digitsInSource.includes(phoneDigits)) {
            header.phone = '';
        }
    }

    const rawLocation = String(header.location || '').trim();
    if (rawLocation) {
        if (/city,\s*state|remote\/hybrid|your city/i.test(rawLocation) || !hasGroundedOverlap(rawLocation, sourceLower, 1)) {
            header.location = '';
        }
    }

    const rawLinkedin = String(header.linkedin || '').trim();
    if (rawLinkedin) {
        const safeLinkedin = sanitizeSafeProfileUrl(rawLinkedin, 'linkedin');
        const slug = extractProfileSlug(safeLinkedin, 'linkedin').toLowerCase();
        if (!safeLinkedin || !slug || /your[-_ ]?(handle|profile|linkedin)|placeholder|example/i.test(slug) || !sourceLower.includes(slug)) {
            header.linkedin = '';
        } else {
            header.linkedin = safeLinkedin;
        }
    }

    const rawGithub = String(header.github || '').trim();
    if (rawGithub) {
        const safeGithub = sanitizeSafeProfileUrl(rawGithub, 'github');
        const slug = extractProfileSlug(safeGithub, 'github').toLowerCase();
        if (!safeGithub || !slug || /your[-_ ]?(handle|profile|github|username)|placeholder|example/i.test(slug) || !sourceLower.includes(slug)) {
            header.github = '';
        } else {
            header.github = safeGithub;
        }
    }

    data.header = header;

    // If there is no candidate input at all, strip all generated claims cleanly
    if (!sourceLower) {
        data.summary = '';
        data.objective = '';
        data.skills = { languages: [], frameworks: [], databases: [], cloudDevOps: [], coreConcepts: [] };
        data.technicalSkills = [];
        data.workExperience = [];
        data.projects = [];
        data.education = [];
        data.certifications = [];
        data.certificates = [];
        return data;
    }

    // 2. Skills grounding
    if (data.skills && typeof data.skills === 'object' && !Array.isArray(data.skills)) {
        const groundedSkills = {};
        for (const [cat, list] of Object.entries(data.skills)) {
            groundedSkills[cat] = Array.isArray(list)
                ? list.filter(item => item && isSkillGrounded(item, sourceLower))
                : [];
        }
        data.skills = groundedSkills;
    }
    if (Array.isArray(data.technicalSkills)) {
        data.technicalSkills = data.technicalSkills.filter(item => item && isSkillGrounded(item, sourceLower));
    }

    // 3. Work Experience grounding
    if (Array.isArray(data.workExperience)) {
        data.workExperience = data.workExperience.filter(exp => {
            if (!exp || typeof exp !== 'object') return false;
            const company = String(exp.company || '').trim();
            const role = String(exp.role || '').trim();
            if (company && !/^(self[- ]?employed|freelance|independent)$/i.test(company)) {
                return hasGroundedOverlap(company, sourceLower, 1);
            }
            const combined = [role, ...(Array.isArray(exp.bullets) ? exp.bullets : [])].join(' ');
            return hasGroundedOverlap(combined, sourceLower, 1);
        });
    } else {
        data.workExperience = [];
    }

    // 4. Projects grounding
    if (Array.isArray(data.projects)) {
        data.projects = data.projects.filter(proj => {
            if (!proj || typeof proj !== 'object') return false;
            const title = String(proj.title || '').trim();
            if (hasGroundedOverlap(title, sourceLower, 1)) return true;
            const combined = [proj.techStack || '', ...(Array.isArray(proj.bullets) ? proj.bullets : [])].join(' ');
            return hasGroundedOverlap(combined, sourceLower, 2);
        });
    } else {
        data.projects = [];
    }

    // 5. Education grounding
    const hasEduContext = /(b\.?s\.?|b\.?tech|b\.?e\.?|b\.?a\.?|m\.?s\.?|m\.?tech|m\.?a\.?|ph\.?d|bachelor|master|diploma|university|college|institute|school|cgpa|gpa|graduat|degree)/i.test(sourceLower);
    if (Array.isArray(data.education)) {
        data.education = data.education.filter(edu => {
            if (!edu || typeof edu !== 'object') return false;
            const inst = String(edu.institution || '').trim();
            const deg = String(edu.degree || '').trim();
            if (inst && hasGroundedOverlap(inst, sourceLower, 1)) return true;
            if (hasEduContext && deg && hasGroundedOverlap(deg, sourceLower, 1)) return true;
            return false;
        });
    } else {
        data.education = [];
    }

    // 6. Certifications grounding
    const hasCertContext = /(certif|credential|license|badge|coursera|udemy|edx|aws\s+certified|azure\s+certified|google\s+certified)/i.test(sourceLower);
    const filterCerts = (list) => (Array.isArray(list) ? list : []).filter(cert => {
        const cStr = String(cert || '').trim();
        if (!cStr) return false;
        if (sourceLower.includes(cStr.toLowerCase())) return true;
        const tokens = extractMeaningfulTokens(cStr);
        if (tokens.length === 0) return false;
        if (hasCertContext) {
            return hasGroundedOverlap(cStr, sourceLower, 1);
        }
        // Without explicit certification context words in source, require >= 2 specific tokens (or all tokens if single-token cert)
        const required = Math.min(2, tokens.length);
        return hasGroundedOverlap(cStr, sourceLower, required);
    });

    if (Array.isArray(data.certifications)) {
        data.certifications = filterCerts(data.certifications);
    }
    if (Array.isArray(data.certificates)) {
        data.certificates = filterCerts(data.certificates);
    }

    return data;
}

async function getStructuredResumeData({ resume, selfDescription, jobDescription, authenticatedUser }) {
    const cleanResume = cleanCandidateField(resume);
    const cleanSelfDesc = cleanCandidateField(selfDescription);
    const authFullName = String(authenticatedUser?.fullName || '').trim();
    const authEmail = String(authenticatedUser?.email || '').trim();

    const prompt = `You are a Principal Executive Resume Writer and Technical Career Editor.
Your task is to organize ONLY the candidate's genuine background into an ATS-friendly structured JSON resume tailored to the Target Job Description.

Authenticated Candidate Account:
- Confirmed Full Name: ${authFullName || 'Not provided'}
- Registered Email: ${authEmail || 'Not provided'}

Candidate Resume Data:
${cleanResume || 'No prior resume provided'}

Candidate Self-Description & Background:
${cleanSelfDesc || 'No self description provided'}

Target Job Description (For Keyword Prioritization Only — DO NOT claim skills or experience the candidate does not possess):
${jobDescription || 'No job description provided'}

STRICT FACTUAL GROUNDING & ANTI-HALLUCINATION RULES:
1. ZERO FABRICATION:
   - Use ONLY companies, job titles, employment dates, projects, degrees, universities, GPAs, certifications, URLs, phone numbers, and skills explicitly supported by Candidate Resume Data, Candidate Self-Description, or Authenticated Candidate Account.
   - NEVER invent employers, degrees, certifications, years of experience, or fake numeric metrics that are not supported by the candidate's input.
   - NEVER copy skills or tools from the Target Job Description unless the candidate explicitly mentioned them.
   - If the candidate has no work experience, return "workExperience": [].
   - If the candidate has no projects, return "projects": [].
   - If the candidate has no education entries, return "education": [].
   - If the candidate has no certifications, return "certifications": [].
2. IDENTITY & CONTACT FIELDS:
   - Use the candidate's name ONLY if explicitly present in Candidate Resume Data, Candidate Self-Description, or Confirmed Full Name ("${authFullName}"). Otherwise leave "name" as "" (empty string). Never output "Your Name", "Full Name", or "John Doe", and NEVER derive a person's name from an email address or account handle.
   - Use the candidate's email from their resume/self-description if present; otherwise use "${authEmail}".
   - Leave phone, location, linkedin, and github as "" if not explicitly present in the candidate's input.
3. STRONG PRESENTATION WITHOUT INVENTION:
   - Rewrite existing candidate accomplishments concisely with active verbs while preserving strict truthfulness.
   - Group ONLY the candidate's actual technical skills into categories.
4. ZERO ATS RED FLAGS:
   - DO NOT include Date of Birth, photos, emojis, or graphic elements.

Return ONLY a valid JSON object (no markdown formatting, no codeblock backticks, raw JSON only) matching this exact schema:
{
  "header": {
    "name": "Candidate name if explicitly provided, otherwise empty string",
    "title": "Target or current role title grounded in candidate background",
    "location": "Location from candidate input or empty string",
    "phone": "Phone number from candidate input or empty string",
    "email": "Candidate email or empty string",
    "linkedin": "LinkedIn URL/handle from candidate input or empty string",
    "github": "GitHub URL/handle from candidate input or empty string"
  },
  "summary": "Concise 2-3 sentence summary strictly reflecting only the candidate's actual background and verified skills.",
  "skills": {
    "languages": [],
    "frameworks": [],
    "databases": [],
    "cloudDevOps": [],
    "coreConcepts": []
  },
  "workExperience": [
    {
      "role": "",
      "company": "",
      "location": "",
      "startDate": "",
      "endDate": "",
      "bullets": []
    }
  ],
  "projects": [
    {
      "title": "",
      "techStack": "",
      "startDate": "",
      "endDate": "",
      "bullets": []
    }
  ],
  "education": [
    {
      "degree": "",
      "institution": "",
      "location": "",
      "startDate": "",
      "endDate": "",
      "score": ""
    }
  ],
  "certifications": []
}`

    let resumeData
    try {
        const response = await generateAiContent(prompt);
        if (!response || !response.response) {
            throw new Error("Invalid response from Gemini API");
        }
        const text = response.response.text();
        resumeData = parseAiJsonResponse(text);
        if (!resumeData || typeof resumeData !== 'object' || !resumeData.header) {
            throw new Error("Response missing required resume structure");
        }
    } catch (aiErr) {
        // Don't fail the whole feature if Gemini is over quota / down.
        // Fall back to a clean parser so the user still gets an ATS resume.
        console.warn("⚠️ Gemini resume generation failed, using fallback parser:", aiErr.message)
        resumeData = buildFallbackResumeData({ resume, selfDescription, jobDescription, authenticatedUser })
    }

    return validateAndGroundResumeData(resumeData, { resume, selfDescription, authenticatedUser })
}

async function generateResumePdf({ resume, selfDescription, jobDescription, authenticatedUser, _pdfOptions, _structuredResumeData }) {
    try {
        const resumeData = _structuredResumeData || await getStructuredResumeData({ resume, selfDescription, jobDescription, authenticatedUser })
        const html = renderResumeHtml(resumeData)
        // Try Puppeteer first (nicer layout). If Chrome is missing or an ordinary
        // rendering failure occurs, fall back to a pure-Node PDF generator — EXCEPT
        // explicit HTTP 503 concurrency/overload errors which must propagate.
        let pdfBuffer
        try {
            pdfBuffer = await generatePdfFromHtml(html, _pdfOptions)
        } catch (puppeteerErr) {
            if (isServiceUnavailablePdfError(puppeteerErr)) {
                throw puppeteerErr
            }
            console.warn("⚠️ Puppeteer PDF generation failed, using pure-Node fallback:", puppeteerErr.message)
            pdfBuffer = generateSimplePdfFromResumeData(resumeData)
        }
        return pdfBuffer
    } catch (error) {
        if (isServiceUnavailablePdfError(error)) {
            throw error
        }
        console.error("Error in generateResumePdf:", error.message)
        throw new Error(`Failed to generate resume PDF: ${error.message}`)
    }
}

/**
 * Parse raw resume text + self description + job description into the
 * structured JSON shape that renderResumeHtml expects. This is the fallback
 * used when Gemini is unavailable or returns malformed output.
 *
 * It is a best-effort parser, not a perfect one — when the inputs are sparse
 * (e.g. just a name and a sentence) it produces a minimal but valid resume.
 */

/**
 * Split a space-separated string into tokens, joining back any known
 * multi-word terms (longest-match first). E.g.
 *   "MS Word PowerPoint Matlab DWSIM ChemCAD Ansys Fluent"
 * -> ["MS Word", "PowerPoint", "Matlab", "DWSIM", "ChemCAD", "Ansys Fluent"]
 */
function splitOnKnownTerms(text, multiWordTerms) {
    const sorted = [...multiWordTerms].sort((a, b) => b.length - a.length)
    const out = []
    let i = 0
    const words = text.split(/\s+/)
    while (i < words.length) {
        let matched = null
        // Try to match a multi-word term starting at i
        for (const term of sorted) {
            const termWords = term.split(/\s+/)
            const slice = words.slice(i, i + termWords.length).join(' ')
            if (slice.toLowerCase() === term.toLowerCase()) {
                matched = term
                break
            }
        }
        if (matched) {
            out.push(matched)
            i += matched.split(/\s+/).length
        } else {
            out.push(words[i])
            i++
        }
    }
    return out
}

function buildFallbackResumeData({ resume, selfDescription, jobDescription, authenticatedUser } = {}) {
    const sd = cleanCandidateField(selfDescription)
    const resumeText = cleanCandidateField(resume)
    const jd = (jobDescription || '').trim()
    // Only extract personal facts, contacts, and skills from candidate's own input — NEVER from JD
    const candidateText = [sd, resumeText].filter(Boolean).join('\n')

    // ---------- Header ----------
    let name = ''
    // Try "My name is X" / "I am X" / "I'm X" / "Name: X"
    const nameMatch = candidateText.match(
        /(?:my name is|name\s*[:\-])\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,2})/
    )
    if (nameMatch) name = nameMatch[1]
    // Fall back: first 2-3 ALL-CAPS words at the very top of the resume (common in Indian resumes)
    if (!name && resumeText) {
        const firstLines = resumeText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 3)
        for (const line of firstLines) {
            const upper = line.match(/^([A-Z][A-Z\s.&-]{2,})$/)
            if (upper) {
                const cleaned = upper[1].trim()
                if (cleaned.length >= 4 && cleaned.length <= 60) {
                    name = cleaned.split(/\s+/).map(w =>
                        w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
                    ).join(' ')
                    break
                }
            }
        }
    }
    if (!name) name = String(authenticatedUser?.fullName || '').trim()

    const emailMatch = candidateText.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)
    const resolvedEmail = emailMatch ? emailMatch[0] : String(authenticatedUser?.email || '').trim()
    // Phone: must start with + or ( and contain at least 10 digits, no letters (from candidate text only)
    const phoneMatch = candidateText.match(/(?:\+\d{1,3}[\s-]?)?\(?\d{3,5}\)?[\s.-]?\d{3,5}[\s.-]?\d{3,5}/)
    const linkedinMatch = candidateText.match(/(?:linkedin\.com\/in\/|linkedin\s*[:\-]\s*)([\w-]+)/i)

    // ---------- Parse resume into sections ----------
    // The fallback parser works on line-delimited input. If `resume` is one big
    // paragraph (as extracted from a PDF), it tries to split on capitalised
    // headings like "Education" or "Skills".
    let lines = resumeText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (lines.length <= 1 && resumeText.length > 0) {
        // Single-line PDF text — split on section markers like "EDUCATION", "SKILLS"
        const split = resumeText.split(/\s{2,}|\n|(?=(?:EDUCATION|SKILLS|EXPERIENCE|WORK EXPERIENCE|PROJECTS|CERTIFICATES|HOBBIES|LANGUAGES|TECHNICAL SKILLS|SOFT SKILLS|EXTRA-CURRICULAR|OBJECTIVE|SUMMARY)\b)/i)
        lines = split.map(l => l.trim()).filter(Boolean)
    }

    const knownSections = [
        'Objective', 'Summary', 'Education', 'Work Experience', 'Experience',
        'Projects', 'Technical Skills', 'Soft Skills', 'Skills',
        'Certificates', 'Certifications', 'Extra-Curricular Activities',
        'Extra Curricular Activities', 'Languages', 'Hobbies', 'Achievements', 'Awards',
    ]
    const sectionHeaderRe = new RegExp(
        `^(${knownSections.map(s => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})\\s*[:\\-]?$`,
        'i'
    )

    const buckets = {}
    let current = null
    for (const line of lines) {
        if (sectionHeaderRe.test(line)) {
            // Normalize to title-case to make downstream lookups case-insensitive
            current = line.replace(/[:\-]\s*$/, '').trim()
                .toLowerCase()
                .replace(/\b\w/g, c => c.toUpperCase())
            buckets[current] = buckets[current] || []
        } else if (current) {
            buckets[current].push(line)
        }
    }

    // If no sections were detected, dump everything into a generic bucket
    if (Object.keys(buckets).length === 0) {
        buckets['Experience'] = lines
    }

    // ---------- Education ----------
    // Strategy: scan the Education bucket. A line that looks like a date range
    // (e.g. "Sep 2023 — Present | CGPA: 8.10/10") ends the *current* entry and
    // starts a new one with the next line being the degree.
    const education = []
    const eduLines = buckets['Education'] || []
    let currentEdu = null
    const isDateLine = (l) => /[a-z]{3,}\s+\d{4}|present/i.test(l) && /[-–—|]/.test(l)
    const isScoreLine = (l) => /(cgpa|gpa|percentage|%|marks|score)/i.test(l)
    for (const line of eduLines) {
        if (isDateLine(line) || isScoreLine(line)) {
            if (!currentEdu) currentEdu = { degree: '', institution: '', startDate: '', endDate: '', score: '' }
            const datePart = line.split('|')[0].trim()
            const scorePart = line.includes('|') ? line.split('|').slice(1).join('|').trim() : ''
            const [s, e] = datePart.split(/\s*[-–—]\s*/)
            if (s) currentEdu.startDate = s.trim()
            if (e) currentEdu.endDate = e.trim()
            if (scorePart) currentEdu.score = scorePart
            // date+score line ends the current entry
            education.push(currentEdu)
            currentEdu = null
        } else {
            // First non-date line: degree. Second: institution.
            if (!currentEdu) {
                currentEdu = { degree: line, institution: '', startDate: '', endDate: '', score: '' }
            } else if (!currentEdu.institution) {
                currentEdu.institution = line
            } else {
                // Extra line — append to institution (multi-line institution names)
                currentEdu.institution += ', ' + line
            }
        }
    }
    if (currentEdu) education.push(currentEdu)

    // ---------- Work experience ----------
    // Strategy: a line that contains a comma is likely "Role, Company, Location"
    // (or at least "Role, Company"). A line that contains "— date - date" is a
    // date range. Anything else is a bullet under the current entry.
    const workExperience = []
    const expLines = buckets['Work Experience'] || buckets['Experience'] || []
    for (const line of expLines) {
        if (isDateLine(line)) {
            // date line — attach to the last entry
            const last = workExperience[workExperience.length - 1]
            if (last) {
                const datePart = line.split('|')[0].trim()
                const [s, e] = datePart.split(/\s*[-–—]\s*/)
                if (s) last.startDate = s.trim()
                if (e) last.endDate = e.trim()
            }
        } else if (line.includes(',')) {
            // Treat as "Role, Company[, Location]"
            const parts = line.split(',').map(s => s.trim())
            workExperience.push({
                role: parts[0] || line,
                company: parts[1] || '',
                location: parts.slice(2).join(', '),
                startDate: '',
                endDate: '',
                bullets: [],
            })
        } else if (workExperience.length) {
            // bullet
            workExperience[workExperience.length - 1].bullets.push(line)
        } else {
            // No current entry yet, treat as a role with no company
            workExperience.push({
                role: line, company: '', location: '',
                startDate: '', endDate: '', bullets: [],
            })
        }
    }

    // ---------- Projects ----------
    // Strategy: each non-date line is a project title. A following date line
    // attaches to it. Any subsequent non-date, non-title-looking lines are
    // bullets.
    const projects = []
    const projLines = buckets['Projects'] || []
    for (const line of projLines) {
        if (isDateLine(line)) {
            const last = projects[projects.length - 1]
            if (last) {
                const datePart = line.split('|')[0].trim()
                const [s, e] = datePart.split(/\s*[-–—]\s*/)
                if (s) last.startDate = s.trim()
                if (e) last.endDate = e.trim()
            }
        } else {
            // New project title. If the previous one had no date and is very
            // short, treat this as a bullet of the previous one.
            const last = projects[projects.length - 1]
            if (last && !last.startDate && !last.endDate && last.bullets.length === 0 && line.length > 30) {
                last.bullets.push(line)
            } else {
                projects.push({ title: line, startDate: '', endDate: '', bullets: [] })
            }
        }
    }

    // ---------- Technical skills ----------
    // Read from a "Technical Skills" / "Skills" section, splitting on commas,
    // and merge in any tech keywords found anywhere in the text.
    const techKeywords = [
        'JavaScript', 'TypeScript', 'React', 'Next.js', 'Node.js', 'Express',
        'MongoDB', 'PostgreSQL', 'MySQL', 'Redis', 'GraphQL', 'REST', 'Docker', 'Kubernetes',
        'AWS', 'GCP', 'Azure', 'CI/CD', 'Git', 'HTML', 'CSS', 'Sass', 'Tailwind', 'Redux',
        'Vue', 'Angular', 'Python', 'Django', 'Flask', 'FastAPI', 'Java', 'Spring',
        'C++', 'C#', '.NET', 'Go', 'Rust', 'Ruby', 'Rails', 'PHP', 'Laravel', 'Swift',
        'Kotlin', 'Android', 'iOS', 'Flutter', 'React Native', 'Figma', 'Jest', 'Cypress',
        'Playwright', 'Webpack', 'Vite', 'Linux', 'Agile', 'Scrum', 'Jira', 'Matlab', 'DWSIM',
        'ChemCAD', 'Ansys Fluent', 'MS Word', 'PowerPoint',
    ]
    const techMultiWord = [
        'Ansys Fluent', 'React Native', 'React.js', 'Node.js', 'Next.js', 'MS Word',
        'MS Excel', 'MS PowerPoint', 'Google Cloud', 'CI/CD',
    ]
    const techAliases = {
        'reactjs': 'React', 'react.js': 'React', 'nodejs': 'Node.js', 'nextjs': 'Next.js',
        'mongodb': 'MongoDB', 'postgres': 'PostgreSQL', 'postgresql': 'PostgreSQL',
        'ts': 'TypeScript', 'js': 'JavaScript',
    }
    const techSet = new Set()
    const skillLines = (buckets['Technical Skills'] || buckets['Skills'] || [])
    for (const rawLine of skillLines) {
        // First, strip out parenthetical proficiency annotations like "(Beginner)"
        const stripped = rawLine.replace(/\s*\([^)]*\)/g, '').trim()
        if (!stripped) continue
        // If there are any separators, use them. Otherwise split on whitespace and
        // re-join known multi-word terms (e.g. "MS Word", "Ansys Fluent").
        const hasSeparators = /[,;|•·]/.test(stripped)
        let pieces
        if (hasSeparators) {
            pieces = stripped.split(/[,;|•·]+/).map(s => s.trim()).filter(Boolean)
        } else {
            pieces = splitOnKnownTerms(stripped, techMultiWord)
        }
        for (const t of pieces) {
            const lower = t.toLowerCase()
            techSet.add(techAliases[lower] || t)
        }
    }
    const haystack = candidateText.toLowerCase()
    for (const kw of techKeywords) {
        const re = new RegExp('(?:^|[^a-z0-9])' + kw.toLowerCase().replace(/[.+]/g, '\\$&') + '(?:[^a-z0-9]|$)', 'i')
        if (re.test(haystack)) techSet.add(kw)
    }

    // ---------- Soft skills ----------
    const softKeywords = ['Teamwork', 'Time Management', 'Decision Making', 'Presentation',
        'Leadership', 'Communication', 'Problem Solving', 'Adaptability', 'Critical Thinking']
    const softSet = new Set()
    const softLines = (buckets['Soft Skills'] || [])
    for (const rawLine of softLines) {
        // Split on commas / pipes / ampersand
        for (const piece of rawLine.split(/[,;|•·&]+/)) {
            const t = piece.trim()
            if (t) softSet.add(t)
        }
    }
    for (const kw of softKeywords) {
        if (haystack.includes(kw.toLowerCase())) softSet.add(kw)
    }

    // ---------- Other simple lists ----------
    // Each line in the bucket is one item (since they came from one-per-line PDF text).
    // We still split any comma/semicolon-separated lines as a safety net.
    const splitList = (section, multiWord = null) => {
        const items = []
        for (const line of (buckets[section] || [])) {
            const stripped = line.replace(/\s*\([^)]*\)/g, '')
            if (multiWord && !/[,;|•·&]/.test(stripped)) {
                // No separator — split on whitespace using known multi-word terms
                items.push(...splitOnKnownTerms(stripped, multiWord))
            } else {
                for (const piece of stripped.split(/[,;|•·&]+/)) {
                    const t = piece.trim()
                    if (t) items.push(t)
                }
            }
        }
        return items
    }

    // ---------- Objective (default) ----------
    let objective = ''
    if (buckets['Objective'] && buckets['Objective'].length) {
        objective = buckets['Objective'].join(' ')
    } else if (buckets['Summary'] && buckets['Summary'].length) {
        objective = buckets['Summary'].join(' ')
    } else if (sd) {
        objective = sd
    } else if (candidateText) {
        const jdFirst = jd.split(/\r?\n/)[0] || ''
        objective = jdFirst
            ? `Candidate targeting ${jdFirst} opportunities based on verified background.`
            : ''
    }

    return {
        header: {
            name,
            location: '',
            phone: phoneMatch ? phoneMatch[0] : '',
            dob: '',
            email: resolvedEmail,
            linkedin: linkedinMatch ? (linkedinMatch[1] ? `linkedin.com/in/${linkedinMatch[1]}` : 'LinkedIn') : '',
        },
        objective,
        education,
        workExperience,
        projects,
        technicalSkills: Array.from(techSet),
        softSkills: Array.from(softSet),
        certificates: splitList('Certificates', techMultiWord).concat(splitList('Certifications', techMultiWord)),
        extraCurricular: splitList('Extra-Curricular Activities').concat(splitList('Extra Curricular Activities')),
        languages: splitList('Languages'),
        hobbies: splitList('Hobbies'),
    }
}

/**
 * Render the structured resume data into an ATS 90+ compliant HTML document.
 * Layout adheres to Harvard / Stanford / FAANG single-column standards:
 * Clean typography, strict contact hierarchy, zero emojis/icons that break
 * ATS parsers (Workday, Taleo, Greenhouse, Lever, iCIMS), and Google XYZ formula bullets.
 */
function renderResumeHtml(d) {
    const escape = escapeHtmlText;

    const h = d.header || {};
    const contactParts = [];
    const safeEmail = sanitizeSafeEmail(h.email);
    if (safeEmail) {
        contactParts.push(`<a href="${escapeHtmlAttr(`mailto:${safeEmail}`)}" style="color: inherit; text-decoration: none;">${escape(safeEmail)}</a>`);
    }
    if (h.phone) contactParts.push(escape(h.phone));
    if (h.location) contactParts.push(escape(h.location));
    const safeLinkedinUrl = sanitizeSafeProfileUrl(h.linkedin, 'linkedin');
    if (safeLinkedinUrl) {
        const cleanLi = extractProfileSlug(safeLinkedinUrl, 'linkedin');
        contactParts.push(`<a href="${escapeHtmlAttr(safeLinkedinUrl)}" style="color: #2563eb; text-decoration: none;">linkedin.com/in/${escape(cleanLi)}</a>`);
    }
    const safeGithubUrl = sanitizeSafeProfileUrl(h.github, 'github');
    if (safeGithubUrl) {
        const cleanGh = extractProfileSlug(safeGithubUrl, 'github');
        contactParts.push(`<a href="${escapeHtmlAttr(safeGithubUrl)}" style="color: #2563eb; text-decoration: none;">github.com/${escape(cleanGh)}</a>`);
    }

    const sectionTitle = (title) => `
        <h2 style="font-size: 11pt; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 1.2px; border-bottom: 1.5px solid #0f172a; padding-bottom: 2px; margin: 12px 0 6px 0;">${title}</h2>`;

    // Professional Summary or Objective
    const summaryText = d.summary || d.objective || '';

    // Categorized Skills
    let skillsHtml = '';
    if (d.skills && typeof d.skills === 'object' && !Array.isArray(d.skills)) {
        const categories = [
            { label: 'Languages', items: d.skills.languages },
            { label: 'Frameworks & Libraries', items: d.skills.frameworks },
            { label: 'Databases & Storage', items: d.skills.databases },
            { label: 'Cloud & DevOps', items: d.skills.cloudDevOps },
            { label: 'Core Architecture', items: d.skills.coreConcepts || d.skills.coreCompetencies }
        ];
        const rows = categories
            .filter(c => c.items && c.items.length)
            .map(c => `
                <div style="margin-bottom: 2px;">
                    <strong style="color: #0f172a; font-weight: 700;">${c.label}:</strong>
                    <span style="color: #1e293b;">${c.items.map(escape).join(', ')}</span>
                </div>
            `).join('');
        if (rows) skillsHtml = `<div style="font-size: 9.5pt; line-height: 1.45;">${rows}</div>`;
    } else if (d.technicalSkills && d.technicalSkills.length) {
        skillsHtml = `
            <div style="font-size: 9.5pt; line-height: 1.45;">
                <strong style="color: #0f172a; font-weight: 700;">Technical Skills:</strong>
                <span style="color: #1e293b;">${d.technicalSkills.map(escape).join(', ')}</span>
            </div>`;
    }

    // Work Experience
    const expHtml = (d.workExperience || []).map(w => {
        const titleLine = escape(w.role || 'Software Engineer');
        const companyLine = escape(w.company || '') + (w.location ? ` | ${escape(w.location)}` : '');
        const dateLine = (escape(w.startDate || '') + (w.startDate || w.endDate ? ' – ' : '') + escape(w.endDate || '')).trim();
        const bullets = (w.bullets && w.bullets.length)
            ? `<ul style="margin: 3px 0 6px 0; padding-left: 18px; line-height: 1.42; font-size: 9.5pt; color: #1e293b;">
                ${w.bullets.map(b => `<li style="margin-bottom: 2px;">${escape(b)}</li>`).join('')}
               </ul>`
            : '';
        return `
            <div style="margin-bottom: 8px;">
                <div style="display: flex; justify-content: space-between; align-items: baseline; font-size: 10pt;">
                    <div>
                        <strong style="color: #0f172a; font-weight: 700;">${titleLine}</strong>
                        ${companyLine ? `<span style="color: #334155; font-weight: 600;"> — ${companyLine}</span>` : ''}
                    </div>
                    ${dateLine ? `<div style="font-size: 9pt; color: #475569; font-weight: 500; white-space: nowrap;">${dateLine}</div>` : ''}
                </div>
                ${bullets}
            </div>
        `;
    }).join('');

    // Projects
    const projHtml = (d.projects || []).map(p => {
        const titleLine = escape(p.title || 'Technical Project');
        const techLine = p.techStack || p.roleOrTech ? ` <span style="color: #475569; font-weight: normal; font-size: 9pt;">(${escape(p.techStack || p.roleOrTech)})</span>` : '';
        const dateLine = (escape(p.startDate || '') + (p.startDate || p.endDate ? ' – ' : '') + escape(p.endDate || '')).trim();
        const bullets = (p.bullets && p.bullets.length)
            ? `<ul style="margin: 3px 0 6px 0; padding-left: 18px; line-height: 1.42; font-size: 9.5pt; color: #1e293b;">
                ${p.bullets.map(b => `<li style="margin-bottom: 2px;">${escape(b)}</li>`).join('')}
               </ul>`
            : '';
        return `
            <div style="margin-bottom: 8px;">
                <div style="display: flex; justify-content: space-between; align-items: baseline; font-size: 10pt;">
                    <div>
                        <strong style="color: #0f172a; font-weight: 700;">${titleLine}</strong>${techLine}
                    </div>
                    ${dateLine ? `<div style="font-size: 9pt; color: #475569; font-weight: 500; white-space: nowrap;">${dateLine}</div>` : ''}
                </div>
                ${bullets}
            </div>
        `;
    }).join('');

    // Education
    const eduHtml = (d.education || []).map(e => {
        const deg = escape(e.degree || '');
        const inst = escape(e.institution || '') + (e.location ? `, ${escape(e.location)}` : '');
        const dateLine = (escape(e.startDate || '') + (e.startDate || e.endDate ? ' – ' : '') + escape(e.endDate || '')).trim();
        const score = e.score ? ` <span style="color: #475569; font-size: 9pt;">| ${escape(e.score)}</span>` : '';
        return `
            <div style="margin-bottom: 6px; font-size: 9.5pt;">
                <div style="display: flex; justify-content: space-between; align-items: baseline;">
                    <div>
                        <strong style="color: #0f172a; font-weight: 700;">${deg}</strong>
                        ${inst ? `<span style="color: #334155;"> — ${inst}</span>` : ''}
                        ${score}
                    </div>
                    ${dateLine ? `<div style="font-size: 9pt; color: #475569; font-weight: 500; white-space: nowrap;">${dateLine}</div>` : ''}
                </div>
            </div>
        `;
    }).join('');

    // Certifications
    const certList = d.certifications || d.certificates || [];
    const certHtml = certList.length
        ? `<div style="font-size: 9.5pt; line-height: 1.5; color: #1e293b;">${certList.map(c => `• ${escape(c)}`).join(' &nbsp; | &nbsp; ')}</div>`
        : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(RESUME_PDF_CSP)}" />
<title>${escape(h.name || 'Candidate Resume')}</title>
<style>
    @page {
        size: A4;
        margin: 12mm 15mm;
    }
    * {
        box-sizing: border-box;
    }
    body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        color: #111827;
        background: #ffffff;
        max-width: 800px;
        margin: 0 auto;
        padding: 4px 6px;
        line-height: 1.4;
        font-size: 10pt;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
    }
</style>
</head>
<body>

    <!-- Header (100% ATS-Compliant: Clean text, zero emojis/tables) -->
    <header style="text-align: center; margin-bottom: 8px;">
        ${h.name ? `<h1 style="margin: 0; font-size: 22pt; font-weight: 800; letter-spacing: 0.5px; color: #0f172a; text-transform: uppercase;">${escape(h.name)}</h1>` : ''}
        ${h.title ? `<div style="font-size: 11pt; font-weight: 600; color: #2563eb; margin: 2px 0 4px 0; letter-spacing: 0.3px;">${escape(h.title)}</div>` : ''}
        ${contactParts.length ? `<div style="font-size: 9.5pt; color: #475569; margin-top: 3px; line-height: 1.4;">${contactParts.join(' &nbsp;|&nbsp; ')}</div>` : ''}
    </header>

    ${summaryText ? `<section>
        ${sectionTitle('Professional Summary')}
        <p style="margin: 0; font-size: 9.5pt; line-height: 1.45; color: #1e293b; text-align: justify;">${escape(summaryText)}</p>
    </section>` : ''}

    ${skillsHtml ? `<section>
        ${sectionTitle('Technical Skills')}
        ${skillsHtml}
    </section>` : ''}

    ${expHtml ? `<section>
        ${sectionTitle('Professional Experience')}
        ${expHtml}
    </section>` : ''}

    ${projHtml ? `<section>
        ${sectionTitle('Key Projects')}
        ${projHtml}
    </section>` : ''}

    ${eduHtml ? `<section>
        ${sectionTitle('Education')}
        ${eduHtml}
    </section>` : ''}

    ${certHtml ? `<section>
        ${sectionTitle('Certifications & Credentials')}
        ${certHtml}
    </section>` : ''}

</body>
</html>`;
}

/**
 * Pure-Node PDF generator used as the LAST fallback when Puppeteer/Chrome is
 * unavailable (e.g. on Render without the Puppeteer buildpack installed).
 * Produces a valid, downloadable PDF without any browser or external service.
 *
 * Implements just enough of the PDF 1.4 spec to render text on a page:
 *   - A4 page size (595 x 842 pt)
 *   - Helvetica font
 *   - Single page (text overflows silently)
 *
 * Not as polished as the Puppeteer output, but always works.
 */
function generateSimplePdfFromResumeData(d) {
    const escapePdfString = (s) => String(s || '')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)')

    const PAGE_WIDTH = 595   // A4 in points
    const PAGE_HEIGHT = 842
    const MARGIN_LEFT = 50
    const MARGIN_TOP = 50
    const MAX_WIDTH = PAGE_WIDTH - MARGIN_LEFT * 2
    const LINE_HEIGHT = 12

    // Build the content stream. Each "Tj" instruction draws text, "T*" moves to next line.
    let y = PAGE_HEIGHT - MARGIN_TOP
    const commands = []

    const drawLine = (text, opts = {}) => {
        const fontSize = opts.fontSize || 10
        const isBold = opts.bold || false
        const align = opts.align || 'left' // 'left' | 'center'
        const font = isBold ? 'F2' : 'F1' // F1=Helvetica, F2=Helvetica-Bold

        // Wrap text to fit MAX_WIDTH (rough char count: ~5px per char at 10pt)
        const charsPerLine = Math.floor(MAX_WIDTH / (fontSize * 0.5))
        const words = String(text || '').split(/\s+/)
        let line = ''
        const lines = []
        for (const w of words) {
            if ((line + ' ' + w).trim().length > charsPerLine) {
                if (line) lines.push(line)
                line = w
            } else {
                line = (line ? line + ' ' : '') + w
            }
        }
        if (line) lines.push(line)

        for (const l of lines) {
            if (y < MARGIN_TOP + LINE_HEIGHT) {
                // Out of space — silently truncate (PDF is single-page)
                return
            }
            let x = MARGIN_LEFT
            if (align === 'center') {
                x = MARGIN_LEFT + (MAX_WIDTH - l.length * fontSize * 0.5) / 2
            }
            commands.push(`BT /${font} ${fontSize} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdfString(l)}) Tj ET`)
            y -= LINE_HEIGHT
        }
    }

    const drawSpacer = (h = 6) => { y -= h }
    const drawSectionHeader = (title) => {
        drawSpacer(6)
        drawLine(title.toUpperCase(), { fontSize: 12, bold: true })
        y -= 2
        // Underline
        commands.push(`${MARGIN_LEFT} ${(y + 4).toFixed(2)} m ${(PAGE_WIDTH - MARGIN_LEFT).toFixed(2)} ${(y + 4).toFixed(2)} l S`)
        y -= 4
    }

    // === Header ===
    const h = d.header || {}
    if (h.name) {
        drawLine(h.name, { fontSize: 20, bold: true, align: 'center' })
    }
    if (h.title) {
        drawSpacer(2)
        drawLine(h.title, { fontSize: 10, bold: true, align: 'center' })
    }
    drawSpacer(3)
    const contactParts = []
    const safeEmail = sanitizeSafeEmail(h.email)
    const safeLinkedin = sanitizeSafeProfileUrl(h.linkedin, 'linkedin')
    const safeGithub = sanitizeSafeProfileUrl(h.github, 'github')
    if (safeEmail) contactParts.push(safeEmail)
    if (h.phone) contactParts.push(h.phone)
    if (h.location) contactParts.push(h.location)
    if (safeLinkedin) contactParts.push(safeLinkedin)
    if (safeGithub) contactParts.push(safeGithub)
    if (contactParts.length) drawLine(contactParts.join('  |  '), { fontSize: 8.5, align: 'center' })
    drawSpacer(6)

    // === Professional Summary ===
    const summaryText = d.summary || d.objective
    if (summaryText) {
        drawSectionHeader('Professional Summary')
        drawLine(summaryText, { fontSize: 9.5 })
    }

    // === Technical Skills ===
    if (d.skills && typeof d.skills === 'object' && !Array.isArray(d.skills)) {
        drawSectionHeader('Technical Skills')
        if (d.skills.languages && d.skills.languages.length) {
            drawLine('Languages: ' + d.skills.languages.join(', '), { fontSize: 9.5 })
        }
        if (d.skills.frameworks && d.skills.frameworks.length) {
            drawLine('Frameworks & Libraries: ' + d.skills.frameworks.join(', '), { fontSize: 9.5 })
        }
        if (d.skills.databases && d.skills.databases.length) {
            drawLine('Databases & Storage: ' + d.skills.databases.join(', '), { fontSize: 9.5 })
        }
        if (d.skills.cloudDevOps && d.skills.cloudDevOps.length) {
            drawLine('Cloud & DevOps: ' + d.skills.cloudDevOps.join(', '), { fontSize: 9.5 })
        }
        const core = d.skills.coreConcepts || d.skills.coreCompetencies
        if (core && core.length) {
            drawLine('Architecture & Concepts: ' + core.join(', '), { fontSize: 9.5 })
        }
    } else if (d.technicalSkills && d.technicalSkills.length) {
        drawSectionHeader('Technical Skills')
        drawLine(d.technicalSkills.join(', '), { fontSize: 9.5 })
    }

    // === Work Experience ===
    if (d.workExperience && d.workExperience.length) {
        drawSectionHeader('Professional Experience')
        for (const w of d.workExperience) {
            const head = (w.role || '') + (w.company ? ' — ' + w.company : '') + (w.location ? ` | ${w.location}` : '')
            drawLine(head, { bold: true, fontSize: 10 })
            const dateLine = ((w.startDate || '') + (w.startDate || w.endDate ? ' – ' : '') + (w.endDate || ''))
            if (dateLine.trim()) drawLine(dateLine, { fontSize: 8.5 })
            for (const b of (w.bullets || [])) {
                drawLine('• ' + b, { fontSize: 9 })
            }
            drawSpacer(2)
        }
    }

    // === Projects ===
    if (d.projects && d.projects.length) {
        drawSectionHeader('Key Projects')
        for (const p of d.projects) {
            const tech = p.techStack || p.roleOrTech ? ` (${p.techStack || p.roleOrTech})` : ''
            drawLine((p.title || '') + tech, { bold: true, fontSize: 10 })
            const dateLine = ((p.startDate || '') + (p.startDate || p.endDate ? ' – ' : '') + (p.endDate || ''))
            if (dateLine.trim()) drawLine(dateLine, { fontSize: 8.5 })
            for (const b of (p.bullets || [])) {
                drawLine('• ' + b, { fontSize: 9 })
            }
            drawSpacer(2)
        }
    }

    // === Education ===
    if (d.education && d.education.length) {
        drawSectionHeader('Education')
        for (const e of d.education) {
            drawLine(e.degree || '', { bold: true, fontSize: 10 })
            const instLine = (e.institution || '') + (e.location ? ', ' + e.location : '')
            drawLine(instLine, { fontSize: 9.5 })
            const dateLine = ((e.startDate || '') + (e.startDate || e.endDate ? ' – ' : '') + (e.endDate || '')) + (e.score ? '  |  ' + e.score : '')
            if (dateLine.trim()) drawLine(dateLine, { fontSize: 8.5 })
            drawSpacer(2)
        }
    }

    // === Certifications ===
    const certs = d.certifications || d.certificates
    if (certs && certs.length) {
        drawSectionHeader('Certifications & Credentials')
        drawLine(certs.join('  |  '), { fontSize: 9 })
    }

    // === Assemble the PDF ===
    // Per PDF 1.4 spec, the Length value must be the exact byte count of the
    // stream content (NOT including the "stream\n" / "\nendstream" markers).
    // We use \n as line separator within the stream and don't add a trailing
    // newline before "endstream" so the byte count is exact.
    const contentStream = commands.join('\n')
    // Build PDF objects
    const objects = []
    // 1: Catalog
    objects.push('<< /Type /Catalog /Pages 2 0 R >>')
    // 2: Pages
    objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
    // 3: Page
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`)
    // 4: Content stream
    objects.push(`<< /Length ${Buffer.byteLength(contentStream, 'binary')} >>\nstream\n${contentStream}\nendstream`)
    // 5: Helvetica
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    // 6: Helvetica-Bold
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>')

    // Build the raw PDF as a list of Buffers so we can track exact byte offsets.
    const chunks = []
    const push = (s) => chunks.push(Buffer.from(s, 'binary'))
    const offsets = []

    // Header — 4 leading bytes ensure PDF viewers recognize the binary marker
    push('%PDF-1.4\n')
    // Binary comment hint (so the file is treated as binary by viewers)
    push(Buffer.from([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])) // "%âãÏÓ\n"
    for (let i = 0; i < objects.length; i++) {
        offsets.push(chunks.reduce((sum, c) => sum + c.length, 0))
        push(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`)
    }
    const xrefOffset = chunks.reduce((sum, c) => sum + c.length, 0)
    // PDF 1.4 spec requires each xref entry to be EXACTLY 20 bytes
    // (10-digit offset + space + 5-digit generation + space + 1-char keyword + CR + LF).
    // The first entry is special: offset 0, generation 65535, keyword 'f'.
    let xref = `xref\r\n0 ${objects.length + 1}\r\n0000000000 65535 f \r\n`
    for (const off of offsets) {
        xref += `${String(off).padStart(10, '0')} 00000 n \r\n`
    }
    push(xref)
    push(`trailer\r\n<< /Size ${objects.length + 1} /Root 1 0 R >>\r\nstartxref\r\n${xrefOffset}\r\n%%EOF\r\n`)
    return Buffer.concat(chunks)
}

/**
 * Dynamically evaluate a structured resume against ATS standards and target Job Description
 */
function calculateAtsScore({ resumeData, jobDescription = '' }) {
    if (!resumeData || typeof resumeData !== 'object') {
        return {
            totalScore: null,
            status: 'insufficient_data',
            message: 'Insufficient resume data to calculate an ATS score.',
            breakdown: {
                layout: { title: "Layout", desc: "No structured resume data available", pass: false },
                xyzFormula: { title: "Impact Metrics", desc: "No experience bullets provided", pass: false },
                parseSafety: { title: "Parse Safety", desc: "Awaiting resume content", pass: false },
                keywords: { title: "Skill Taxonomy", desc: "0 Target Skills Matched", pass: false }
            }
        };
    }

    let keywordScore = 0;
    const jdLower = (jobDescription || '').toLowerCase();

    // 1. Keyword alignment with target job
    const allCandidateSkills = [];
    if (resumeData.skills && typeof resumeData.skills === 'object' && !Array.isArray(resumeData.skills)) {
        Object.values(resumeData.skills).forEach(val => {
            if (Array.isArray(val)) allCandidateSkills.push(...val);
        });
    } else if (Array.isArray(resumeData.technicalSkills)) {
        allCandidateSkills.push(...resumeData.technicalSkills);
    }

    let matchedKeywords = 0;
    const sampleKeywords = allCandidateSkills
        .map(s => String(s || '').replace(/\s*\([^)]*\)/g, '').toLowerCase().trim())
        .filter(s => s.length >= 2);

    if (sampleKeywords.length > 0) {
        if (jdLower) {
            sampleKeywords.forEach(k => {
                const withoutJs = k.replace(/\.js$/i, '');
                if (jdLower.includes(k) || (withoutJs.length >= 2 && jdLower.includes(withoutJs))) {
                    matchedKeywords++;
                }
            });
            const matchRatio = Math.min(1, matchedKeywords / Math.max(4, sampleKeywords.length * 0.6));
            keywordScore = Math.round(matchRatio * 30);
        } else {
            keywordScore = Math.round(Math.min(1, sampleKeywords.length / 6) * 20);
        }
    } else {
        keywordScore = 0;
    }

    // 2. Google XYZ formula (quantifiable metrics in bullets)
    const allBullets = [];
    (resumeData.workExperience || []).forEach(w => {
        (w.bullets || []).forEach(b => {
            if (String(b || '').trim()) allBullets.push(String(b).trim());
        });
    });
    (resumeData.projects || []).forEach(p => {
        (p.bullets || []).forEach(b => {
            if (String(b || '').trim()) allBullets.push(String(b).trim());
        });
    });

    let quantifiedCount = 0;
    let strongVerbCount = 0;
    const strongVerbsRegex = /^(Architected|Developed|Engineered|Spearheaded|Designed|Built|Implemented|Optimized|Refactored|Reduced|Increased|Scaled|Deployed|Accelerated|Automated|Orchestrated|Led|Created|Transformed|Delivered)\b/i;
    const metricRegex = /\b(\d+[\d,.]*%?|\$[\d,.]+[kmb]?|\b\d+\b|\b(reduced|increased|improved|boosted|saved|by)\b)/i;

    allBullets.forEach(b => {
        if (metricRegex.test(b)) quantifiedCount++;
        if (strongVerbsRegex.test(b)) strongVerbCount++;
    });

    const bulletTotal = allBullets.length;
    const xyzRatio = bulletTotal > 0 ? quantifiedCount / bulletTotal : 0;
    const xyzScore = bulletTotal > 0 ? Math.min(25, Math.round(xyzRatio * 25)) : 0;

    const verbRatio = bulletTotal > 0 ? strongVerbCount / bulletTotal : 0;
    const verbScore = bulletTotal > 0 ? Math.min(15, Math.round(verbRatio * 15)) : 0;

    // 3. Section Completeness (Header, Summary, Skills, Experience/Projects, Education)
    let sectionScore = 0;
    const h = resumeData.header || {};
    const summaryText = String(resumeData.summary || resumeData.objective || '').trim();
    const hasEducation = (resumeData.education || []).some(e => e && (e.degree || e.institution));

    if (String(h.name || '').trim()) sectionScore += 3;
    if (String(h.email || '').trim() || String(h.phone || '').trim()) sectionScore += 3;
    if (summaryText.length >= 30) sectionScore += 4;
    if (allCandidateSkills.length > 0) sectionScore += 4;
    if (bulletTotal > 0) sectionScore += 3;
    if (hasEducation) sectionScore += 3;

    const hasSubstantiveContent = Boolean(
        summaryText ||
        allCandidateSkills.length > 0 ||
        (resumeData.workExperience || []).length > 0 ||
        (resumeData.projects || []).length > 0 ||
        (resumeData.education || []).length > 0
    );

    if (!hasSubstantiveContent) {
        return {
            totalScore: null,
            status: 'insufficient_data',
            message: 'Insufficient candidate resume content to compute a meaningful ATS score.',
            breakdown: {
                layout: { title: "Layout", desc: "Single Column (Harvard Standard)", pass: true },
                xyzFormula: { title: "Impact Metrics", desc: "0 measurable accomplishment bullets found", pass: false },
                parseSafety: { title: "Parse Safety", desc: "Insufficient content to score", pass: false },
                keywords: { title: "Skill Taxonomy", desc: "0 candidate skills verified", pass: false }
            }
        };
    }

    // 4. Parse Safety (awarded only when structured contact + experience/skills exist cleanly)
    const hasContactOrName = Boolean(String(h.name || '').trim() || String(h.email || '').trim() || String(h.phone || '').trim());
    const parseSafetyScore = (hasContactOrName && (bulletTotal > 0 || allCandidateSkills.length > 0)) ? 10 : 0;

    const total = Math.min(100, Math.max(0, keywordScore + xyzScore + verbScore + sectionScore + parseSafetyScore));

    return {
        totalScore: total,
        status: total >= 75 ? 'strong' : total >= 45 ? 'moderate' : 'needs_work',
        message: null,
        breakdown: {
            layout: { title: "Layout", desc: "Single Column (Harvard Standard)", pass: true },
            xyzFormula: {
                title: "Impact Metrics",
                desc: bulletTotal > 0 ? `${Math.round(xyzRatio * 100)}% quantifiable bullets (${quantifiedCount}/${bulletTotal})` : "No experience/project bullets provided",
                pass: bulletTotal > 0 && xyzRatio >= 0.4
            },
            parseSafety: {
                title: "Parse Safety",
                desc: parseSafetyScore === 10 ? "0 Tables, 0 Columns, 0 Emojis" : "Missing structured contact header or bullet/skill entries",
                pass: parseSafetyScore === 10
            },
            keywords: {
                title: "Skill Taxonomy",
                desc: jdLower
                    ? `${matchedKeywords} of ${sampleKeywords.length} skills matched JD`
                    : `${sampleKeywords.length} verified skills listed`,
                pass: jdLower ? matchedKeywords > 0 : sampleKeywords.length > 0
            }
        }
    };
}

/**
 * Evaluates a spoken/written answer during an AI Voice Mock Interview session.
 * Tailored to specific interviewer personas with dynamic follow-up questioning.
 */
async function evaluateMockAnswer({ persona = 'bar_raiser', question, answer, history = [], targetRole = '', _aiClient }) {
    const cleanRole = String(targetRole || '').trim();
    const personaDescriptions = {
        bar_raiser: "A strict FAANG Principal Bar Raiser. You demand deep technical precision, architectural trade-offs, edge-case analysis, and quantifiable business impact. You are respectful but relentless.",
        startup_founder: "A high-velocity YC Startup Founder. You look for speed, bias for action, extreme ownership, full-stack problem solving, and zero ego.",
        fintech_director: "A meticulous Wall Street / FinTech Managing Director. You prioritize system reliability, idempotency, strict data consistency, fault tolerance, and zero downtime."
    };

    const activePersonaDesc = personaDescriptions[persona] || personaDescriptions.bar_raiser;

    const prompt = `You are an AI conducting a live mock interview.
Your Persona: ${activePersonaDesc}
Candidate's Target Role: ${cleanRole || 'Not specified — evaluate strictly from the question and answer without assuming a specific role'}

Current Question Asked: "${question}"
Candidate's Spoken Answer: "${answer}"

Recent Conversation History (if any):
${history.map((h, i) => `Turn ${i+1}: Q: "${h.question}" | A: "${h.answer}"`).join('\n') || 'None - First Question'}

Evaluate the candidate's answer and produce a structured JSON evaluation.
Respond ONLY with a valid JSON object matching this schema:
{
  "score": <number between 40 and 100>,
  "verdict": "<short 3-5 word impression, e.g., 'Strong Answer / Crisp Architecture', 'Acceptable but Needs Metrics', 'Lacks Concrete Implementation'>",
  "strengths": ["<strength 1>", "<strength 2>"],
  "improvements": ["<actionable improvement 1>", "<actionable improvement 2>"],
  "deliveryInsight": "<1-2 sentences on tone, clarity, and structure>",
  "interviewerReaction": "<1 sentence describing your persona's immediate physical or vocal reaction>",
  "followUpQuestion": "<the next logical, challenging follow-up question digging deeper into what they said or moving to the next dimension>"
}`;

    try {
        const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        if (parsed) {
            return attachAiStatusMeta({
                score: typeof parsed.score === 'number' ? parsed.score : 80,
                verdict: parsed.verdict || "Solid Technical Response",
                strengths: Array.isArray(parsed.strengths) ? parsed.strengths : ["Clear high-level explanation"],
                improvements: Array.isArray(parsed.improvements) ? parsed.improvements : ["Add more quantifiable metrics"],
                deliveryInsight: parsed.deliveryInsight || "Good direct answer; maintain steady pacing.",
                interviewerReaction: parsed.interviewerReaction || "The interviewer notes down your points thoughtfully.",
                followUpQuestion: parsed.followUpQuestion || "How would your design scale if traffic suddenly increased 10x?"
            }, false);
        }
    } catch (err) {
        console.error("Gemini evaluateMockAnswer error:", err?.message || 'Unknown error');
    }

    // High-quality deterministic fallback if AI is rate-limited
    return attachAiStatusMeta({
        score: Math.min(92, Math.max(72, Math.round(75 + (answer.length > 150 ? 12 : 5)))),
        verdict: answer.length > 200 ? "Detailed Technical Overview" : "Concise Response",
        strengths: [
            "Addressed the core intent of the question",
            "Demonstrated foundational conceptual knowledge"
        ],
        improvements: [
            "Incorporate specific numbers (e.g. latency, throughput, scale)",
            "Mention architectural trade-offs between alternatives"
        ],
        deliveryInsight: "Good structured communication. Keep your tone assertive.",
        interviewerReaction: "The interviewer nods and moves to test your system resilience.",
        followUpQuestion: "Could you walk me through the edge cases and how you would monitor failure in production?"
    }, true);
}

/**
 * Grades a behavioral interview response using the STAR method framework
 * (Situation, Task, Action, Result) and Google XYZ formula rewriter.
 */
async function gradeStarAnswer({ question, answer, targetRole = '', _aiClient }) {
    const cleanRole = String(targetRole || '').trim();
    // Count "I" vs "We" occurrences locally for ownership telemetry
    const iMatches = (answer.match(/\b(I|my|mine|myself)\b/gi) || []).length;
    const weMatches = (answer.match(/\b(we|our|us|team)\b/gi) || []).length;
    const totalPronouns = iMatches + weMatches;
    const iRatio = totalPronouns > 0 ? Math.round((iMatches / totalPronouns) * 100) : 70;

    const prompt = `You are a Principal Leadership Bar Raiser evaluating a candidate's behavioral interview answer using the rigorous STAR framework (Situation, Task, Action, Result) and Google's XYZ formula.
Candidate's Target Role: ${cleanRole || 'Not specified — evaluate strictly from the question and answer without assuming a specific role'}

Question Asked: "${question}"
Candidate's Response: "${answer}"

Analyze the response into the 4 STAR components:
- Situation (Target: ~15%): Setting the background context.
- Task (Target: ~15%): Defining the specific challenge/goal.
- Action (Target: ~50%): The specific steps, tools, and technical leadership THEY took.
- Result (Target: ~20%): Quantifiable business or technical outcome achieved.

Respond ONLY with a valid JSON object matching this schema:
{
  "totalScore": <number between 40 and 100>,
  "starBreakdown": {
    "situation": {
      "percentage": <integer percentage 0-100>,
      "text": "<summary of situation part from their answer>",
      "assessment": "<1 sentence feedback>"
    },
    "task": {
      "percentage": <integer percentage 0-100>,
      "text": "<summary of task part from their answer>",
      "assessment": "<1 sentence feedback>"
    },
    "action": {
      "percentage": <integer percentage 0-100>,
      "text": "<summary of action part from their answer>",
      "assessment": "<1 sentence feedback>"
    },
    "result": {
      "percentage": <integer percentage 0-100>,
      "text": "<summary of result part from their answer>",
      "assessment": "<1 sentence feedback>"
    }
  },
  "ownershipAnalysis": {
    "ownershipRating": "<e.g., 'High Personal Ownership' or 'Too Team-Focused / Passive'>",
    "tip": "<coaching tip on personal ownership language>"
  },
  "googleXyzFormula": "<Rewritten version of their accomplishment formatted strictly as: Accomplished [X], as measured by [Y], by doing [Z]>",
  "coachingTips": [
    "<actionable coaching tip 1>",
    "<actionable coaching tip 2>"
  ]
}`;

    try {
        const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        if (parsed) {
            return attachAiStatusMeta({
                totalScore: typeof parsed.totalScore === 'number' ? parsed.totalScore : 82,
                    starBreakdown: parsed.starBreakdown || {
                        situation: { percentage: 15, text: "Context provided", assessment: "Balanced setup." },
                        task: { percentage: 15, text: "Problem outlined", assessment: "Clear responsibility." },
                        action: { percentage: 50, text: "Actions detailed", assessment: "Good technical actions." },
                        result: { percentage: 20, text: "Outcomes stated", assessment: "Quantified results." }
                    },
                    ownershipAnalysis: {
                        iCount: iMatches,
                        weCount: weMatches,
                        ownershipRatio: iRatio,
                        ownershipRating: parsed.ownershipAnalysis?.ownershipRating || (iRatio >= 60 ? "Strong Personal Ownership" : "Needs More Individual Focus"),
                        tip: parsed.ownershipAnalysis?.tip || "Emphasize your individual technical decisions over collective team actions."
                    },
                    googleXyzFormula: parsed.googleXyzFormula || "Accomplished [Impact], measured by [Metric], by executing [Technical Action].",
                    coachingTips: Array.isArray(parsed.coachingTips) ? parsed.coachingTips : [
                        "Keep Situation under 20 seconds so you spend more time on Action.",
                        "Always conclude with concrete numbers or business impact."
                    ]
                }, false);
            }
        } catch (err) {
        console.error("Gemini gradeStarAnswer error:", err?.message || 'Unknown error');
    }

    // High-quality deterministic fallback
    return attachAiStatusMeta({
        totalScore: Math.min(90, Math.max(70, Math.round(75 + (answer.length > 180 ? 10 : 0)))),
        starBreakdown: {
            situation: { percentage: 18, text: "Background scenario described", assessment: "Adequate context, avoid over-explaining the backstory." },
            task: { percentage: 17, text: "Target deliverable identified", assessment: "Clear responsibility identified." },
            action: { percentage: 45, text: "Engineering actions taken", assessment: "Good technical ownership demonstrated." },
            result: { percentage: 20, text: "Outcome achieved", assessment: "Include more exact percentage improvements." }
        },
        ownershipAnalysis: {
            iCount: iMatches,
            weCount: weMatches,
            ownershipRatio: iRatio,
            ownershipRating: iRatio >= 60 ? "High Personal Ownership" : "Team-Centric — Use More 'I'",
            tip: "Use 'I spearheaded' or 'I engineered' instead of passive team language."
        },
        googleXyzFormula: "Accomplished high system availability (X), as measured by zero Sev-1 incidents (Y), by redesigning failover mechanisms (Z).",
        coachingTips: [
            "Ensure the Action section comprises at least 50% of your total answer duration.",
            "Always state the final quantifiable metric in the Result."
        ]
    }, true);
}

function normalizeCounterOfferSubject(subject, cleanRole, signOffName) {
    const fallbackSubject = `Following up: ${cleanRole} Offer - ${signOffName}`;
    if (!subject || !String(subject).trim()) {
        return fallbackSubject;
    }

    let normalized = String(subject).trim();
    const roleLower = cleanRole.toLowerCase();

    if (!normalized.toLowerCase().includes(roleLower)) {
        if (/\bSoftware\s+Engineer\b/i.test(normalized) && roleLower !== 'software engineer') {
            normalized = normalized.replace(/\bSoftware\s+Engineer\b/gi, cleanRole);
        }
        if (!normalized.toLowerCase().includes(roleLower)) {
            return fallbackSubject;
        }
    }

    return normalized;
}

function sanitizeUnknownYoeClaims(text) {
    if (!text || typeof text !== 'string') return text;
    let cleaned = text.replace(/\b(At|With)\s+(0|zero)\s+years?\s+of\s+experience,?\s*/gi, '');
    cleaned = cleaned.replace(/\b(0|zero)\s+years?\s+of\s+experience\b/gi, 'your experience level');
    if (cleaned.length > 0 && cleaned !== text) {
        cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
    return cleaned.trim();
}

/**
 * Simulates a realistic salary negotiation round, benchmarks against market percentiles,
 * and provides counter-offer scripts and tactical advice.
 */
async function simulateSalaryNegotiation({
    role = '',
    location = '',
    yoe = null,
    currency = 'USD',
    currentOffer = {},
    userMessage = '',
    history = [],
    candidateName = '',
    _aiClient
}) {
    const activeCurrency = normalizeOfferCurrency(currency, 'USD') || 'USD';
    const currencyMeta = CURRENCY_META[activeCurrency];
    const cleanRole = String(role || '').trim();
    const hasExplicitYoe =
        yoe !== null &&
        yoe !== undefined &&
        String(yoe).trim() !== '' &&
        Number.isFinite(Number(yoe)) &&
        Number(yoe) >= 0;
    const normalizedYoe = hasExplicitYoe ? Number(yoe) : null;

    const {
        base,
        bonusPercent,
        annualBonus,
        annualizedEquity,
        joiningBonus,
        recurringAnnualComp,
        firstYearTotalComp
    } = computeOfferCompensation(currentOffer);
    const signOffName = candidateName ? String(candidateName).trim() : '[Your Name]';

    const formattedBase = formatOfferMoney(base, activeCurrency);
    const formattedAnnualBonus = formatOfferMoney(annualBonus, activeCurrency);
    const formattedEquity = formatOfferMoney(annualizedEquity, activeCurrency);
    const formattedJoining = formatOfferMoney(joiningBonus, activeCurrency);
    const formattedRecurring = formatOfferMoney(recurringAnnualComp, activeCurrency);
    const formattedFirstYear = formatOfferMoney(firstYearTotalComp, activeCurrency);
    const compactRecurring = formatCompactOfferMoney(recurringAnnualComp, activeCurrency, { annualLpa: activeCurrency === 'INR' });
    const compactFirstYear = formatCompactOfferMoney(firstYearTotalComp, activeCurrency, { annualLpa: false });

    const prompt = `You are a Principal Compensation Consultant and Expert Tech Recruiter.
The candidate has received an offer and is negotiating their compensation in ${currencyMeta.name} (${activeCurrency}, symbol ${currencyMeta.symbol}).

Context:
Candidate Name: ${candidateName || 'Not provided'}
Target Role: ${cleanRole}
Location: ${location || 'Not specified'}
Currency: ${activeCurrency} (${currencyMeta.name}, symbol ${currencyMeta.symbol}) — ALL amounts MUST stay strictly in ${activeCurrency}. NEVER convert between INR and USD and NEVER use another currency's symbol.
Years of Experience: ${hasExplicitYoe ? `${normalizedYoe} years` : 'Not provided (unknown — do NOT assume 0 years, entry-level, or new-grad, and do NOT cite any year count in the recruiter response)'}
Current Candidate Offer (${activeCurrency}):
- Fixed Base Salary (per year): ${formattedBase}
- Variable Annual Performance Bonus: ${bonusPercent}% (${formattedAnnualBonus}/year — conditional/variable, not guaranteed cash)
- Annualized Equity / RSUs: ${formattedEquity}/year (estimated vesting value; equity value fluctuates and is not guaranteed cash)
- Recurring Annual Compensation (Base + Target Bonus + Annualized Equity): ${formattedRecurring} (${compactRecurring})
- One-Time Joining Bonus (Year-1 only, non-recurring): ${formattedJoining}
- First-Year Total Compensation (Recurring + One-Time Joining Bonus): ${formattedFirstYear} (${compactFirstYear})

Candidate's Counter / Message to Recruiter:
"${userMessage || `I would love to explore if we can improve the ${currencyMeta.name} base salary or joining bonus to align with role scope.`}"

Negotiation History so far:
${history.map((h, i) => `Round ${i+1}: Candidate: "${h.candidate}" | Recruiter: "${h.recruiter}"`).join('\n') || 'First round of negotiation'}

Your Task:
1. Provide a Simulated Salary Reference Range (P25, P50, P75, P90 Recurring Annual Comp in whole numbers strictly in ${activeCurrency}) strictly as illustrative AI-generated simulation estimates for negotiation practice. NEVER present these figures as verified company salary surveys, live market statistics, or employer-specific internal pay bands.
2. Play the role of the Recruiter: Respond realistically in ${activeCurrency} (e.g., ${activeCurrency === 'INR' ? 'using ₹ / LPA / lakh conventions accurately' : 'using $ USD conventions accurately'}). Clearly distinguish fixed base cash, variable bonus, non-cash equity, and one-time joining bonus. If Years of Experience is "Not provided", never claim the candidate has 0 years of experience or is entry-level/new-grad.
3. Score the candidate's negotiation tactics:
   - firmnessScore (0-100)
   - goodwillScore (0-100)
   - recruiterWillingness ("Low" | "Medium" | "High")
4. Provide an executive-grade Counter-Offer Email Draft strictly in ${activeCurrency} matching the candidate's exact deterministic numbers (${formattedRecurring} recurring / ${formattedFirstYear} Year-1). The email subject MUST preserve the exact Target Role "${cleanRole}" (e.g., "Following up: ${cleanRole} Offer - ${signOffName}") — never replace or generalize it to "Software Engineer". Sign off using "${signOffName}".
5. Provide 2-3 practical next moves consistent with ${activeCurrency} compensation mechanics.

Respond ONLY with a valid JSON object matching this schema:
{
  "marketBenchmark": {
    "currency": "${activeCurrency}",
    "p25": <number in ${activeCurrency}>,
    "p50": <number in ${activeCurrency}>,
    "p75": <number in ${activeCurrency}>,
    "p90": <number in ${activeCurrency}>,
    "totalCompensationOffer": ${Math.round(recurringAnnualComp)},
    "firstYearTotalCompensation": ${Math.round(firstYearTotalComp)},
    "percentileRank": "<e.g., 'Simulated Reference: ~P48 (AI estimate)' or 'Simulated Reference: ~P65'>"
  },
  "recruiterResponse": "<realistic recruiter quote strictly in ${activeCurrency}>",
  "negotiationTactics": {
    "firmnessScore": <number 0-100>,
    "goodwillScore": <number 0-100>,
    "recruiterWillingness": "Low"|"Medium"|"High",
    "critique": "<2 sentences analyzing candidate's leverage and framing>"
  },
  "counterOfferEmailDraft": {
    "subject": "<Polite, specific subject referencing '${cleanRole}' (e.g. 'Following up: ${cleanRole} Offer - ${signOffName}')>",
    "body": "<Complete, polished email text in ${activeCurrency}, including [Recruiter Name] placeholder and signed off as ${signOffName}>"
  },
  "recommendedNextMoves": [
    "<strategic advice 1>",
    "<strategic advice 2>"
  ]
}`;

    try {
        const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        if (parsed) {
            if (parsed.marketBenchmark && typeof parsed.marketBenchmark === 'object') {
                parsed.marketBenchmark.currency = activeCurrency;
                parsed.marketBenchmark.totalCompensationOffer = Math.round(recurringAnnualComp);
                parsed.marketBenchmark.firstYearTotalCompensation = Math.round(firstYearTotalComp);
            }
            if (!hasExplicitYoe) {
                parsed.recruiterResponse = sanitizeUnknownYoeClaims(parsed.recruiterResponse);
                if (parsed.negotiationTactics?.critique) {
                    parsed.negotiationTactics.critique = sanitizeUnknownYoeClaims(parsed.negotiationTactics.critique);
                }
            }
            if (parsed.counterOfferEmailDraft) {
                if (candidateName) {
                    if (parsed.counterOfferEmailDraft.subject) {
                        parsed.counterOfferEmailDraft.subject = parsed.counterOfferEmailDraft.subject.replace(/\[Your Name\]/gi, signOffName);
                    }
                    if (parsed.counterOfferEmailDraft.body) {
                        parsed.counterOfferEmailDraft.body = parsed.counterOfferEmailDraft.body.replace(/\[Your Name\]/gi, signOffName);
                    }
                }
                parsed.counterOfferEmailDraft.subject = normalizeCounterOfferSubject(
                    parsed.counterOfferEmailDraft.subject,
                    cleanRole,
                    signOffName
                );
            }
            return attachAiStatusMeta(parsed, false);
        }
    } catch (err) {
        console.error("Gemini simulateSalaryNegotiation error:", err?.message || 'Unknown error');
    }

    // High-quality deterministic fallback strictly aligned to activeCurrency & deterministic calculations
    const estP50 = activeCurrency === 'INR'
        ? Math.round(recurringAnnualComp + ((hasExplicitYoe ? normalizedYoe : 0) * 100000))
        : Math.round(Math.max(recurringAnnualComp, 100000) + ((hasExplicitYoe ? normalizedYoe : 0) * 10000));
    const targetBaseSuggested = formatOfferMoney(Math.round(base * 1.1), activeCurrency);
    const displayRecurringComp = activeCurrency === 'INR'
        ? `${formattedRecurring} (${compactRecurring})`
        : `${formattedRecurring} annually`;

    return attachAiStatusMeta({
        marketBenchmark: {
            currency: activeCurrency,
            p25: Math.round(estP50 * 0.85),
            p50: estP50,
            p75: Math.round(estP50 * 1.25),
            p90: Math.round(estP50 * 1.55),
            totalCompensationOffer: Math.round(recurringAnnualComp),
            firstYearTotalCompensation: Math.round(firstYearTotalComp),
            percentileRank: recurringAnnualComp < estP50
                ? "Simulated Reference: ~P40 (AI estimate)"
                : "Simulated Reference: ~P65 (AI estimate)"
        },
        recruiterResponse: `Thank you for sharing your perspective. While our fixed base band around ${formattedBase} is structured for internal team parity, let us explore whether a higher one-time joining bonus or an equity refresh can help close the gap on your ${displayRecurringComp} recurring offer.`,
        negotiationTactics: {
            firmnessScore: 82,
            goodwillScore: 88,
            recruiterWillingness: "Medium",
            critique: "You maintained a constructive tone while separating fixed annual base, variable components, and one-time Year-1 cash."
        },
        counterOfferEmailDraft: {
            subject: `Excitement regarding ${cleanRole} Offer & Compensation Alignment - ${signOffName}`,
            body: `Dear [Recruiter Name],\n\nThank you very much for extending the offer for the ${cleanRole} position. I am genuinely excited about joining the team and contributing from day one.\n\nAfter reviewing the full compensation breakdown (${formattedBase} fixed annual base and ${displayRecurringComp} recurring annual compensation${joiningBonus > 0 ? `, plus the ${formattedJoining} one-time joining bonus` : ''}), I would be ready to move forward immediately if we could adjust the fixed base salary toward ${targetBaseSuggested} or strengthen the one-time joining bonus to bridge the difference.\n\nPlease let me know if there is flexibility to explore this together.\n\nWarm regards,\n${signOffName}`
        },
        recommendedNextMoves: [
            "Focus first on fixed annual base salary since percentage performance bonuses and future raises compound from base.",
            "Keep one-time joining bonus separate from recurring annual compensation and clarify any clawback or repayment period in writing."
        ]
    }, true);
}

/**
 * Generates an executive-level Company Insider & Culture DNA Dossier,
 * detailing the interview loop stages, architecture culture, and killer reverse-questions.
 */
async function getCompanyIntelligence({ companyName = '', role = '', _aiClient }) {
    const cleanCompany = String(companyName || '').trim();
    const cleanRole = String(role || '').trim();
    if (!cleanCompany || !cleanRole) {
        throw new Error('Both companyName and role are required.');
    }

    const prompt = `You are a Principal Tech Talent Strategist and former Staff Engineering Manager.
Compile an exhaustive, insider-level Company Intelligence Dossier for a candidate interviewing at:
Target Company: ${cleanCompany}
Target Role: ${cleanRole}

Provide:
1. Overview & engineering reputation of ${cleanCompany}.
2. Exact Interview Loop Breakdown (Stage 1 to Stage 5, durations, and specific focus areas).
3. Engineering Culture DNA: Known tech stack, architectural style, and recent public scaling/tech blog challenges.
4. Top 3-4 "Killer Reverse Questions" the candidate should ask the interviewers to wow them, with explanations of why each question is impressive.
5. 2-3 Insider Preparation Tips specific to ${cleanCompany}'s hiring bar.

Respond ONLY with a valid JSON object matching this schema:
{
  "companyName": "${cleanCompany}",
  "role": "${cleanRole}",
  "overview": "<2 sentences on company overview and engineering culture>",
  "interviewLoop": [
    {
      "round": 1,
      "title": "<e.g., Recruiter Screen>",
      "duration": "<e.g., 30 mins>",
      "focus": "<key evaluation focus>"
    },
    {
      "round": 2,
      "title": "<e.g., Technical Phone Screen>",
      "duration": "<e.g., 45-60 mins>",
      "focus": "<key evaluation focus>"
    },
    {
      "round": 3,
      "title": "<e.g., Systems Architecture & Design>",
      "duration": "<e.g., 60 mins>",
      "focus": "<key evaluation focus>"
    },
    {
      "round": 4,
      "title": "<e.g., Deep Coding & Production Edge Cases>",
      "duration": "<e.g., 60 mins>",
      "focus": "<key evaluation focus>"
    },
    {
      "round": 5,
      "title": "<e.g., Leadership, Values & Bar Raiser>",
      "duration": "<e.g., 45 mins>",
      "focus": "<key evaluation focus>"
    }
  ],
  "engineeringDna": {
    "techStack": ["<tech1>", "<tech2>", "<tech3>", "<tech4>"],
    "architecturalCulture": "<1-2 sentences on architectural philosophy, e.g., microservices, testing rigor, scale>",
    "recentChallenges": "<1-2 sentences on recent engineering challenges, migrations, or public blog topics>"
  },
  "killerReverseQuestions": [
    {
      "question": "<hyper-specific, impressive question to ask the interviewer>",
      "whyItImpresses": "<why this question marks the candidate as top 1%>"
    },
    {
      "question": "<second impressive question>",
      "whyItImpresses": "<why this question impresses>"
    },
    {
      "question": "<third impressive question>",
      "whyItImpresses": "<why this question impresses>"
    }
  ],
  "insiderTips": [
    "<insider tip 1>",
    "<insider tip 2>"
  ]
}`;

    try {
        const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        if (parsed) {
            return attachAiStatusMeta(parsed, false);
        }
    } catch (err) {
        console.error("Gemini getCompanyIntelligence error:", err?.message || 'Unknown error');
    }

    // High-quality deterministic fallback
    return attachAiStatusMeta({
        companyName: cleanCompany,
        role: cleanRole,
        overview: `${cleanCompany} is renowned for high engineering standards, distributed systems scale, and a disciplined engineering culture.`,
        interviewLoop: [
            { round: 1, title: "Recruiter Alignment Screen", duration: "30 mins", focus: "Background, technical trajectory, role alignment, and timeline." },
            { round: 2, title: "Technical Problem Solving Screen", duration: "60 mins", focus: "Data structures, algorithms, and clean, modular code implementation." },
            { round: 3, title: "Distributed Systems Architecture", duration: "60 mins", focus: "System scalability, caching strategies, bottleneck analysis, and trade-offs." },
            { round: 4, title: "Deep Domain & Code Architecture", duration: "60 mins", focus: "Production resilience, testing strategies, concurrency, and error handling." },
            { round: 5, title: "Behavioral & Cross-Functional Bar Raiser", duration: "45 mins", focus: "Collaboration, handling ambiguity, ownership, and technical leadership." }
        ],
        engineeringDna: {
            techStack: ["TypeScript", "Node.js / Go / Java", "PostgreSQL / DynamoDB", "Redis", "Kafka", "Kubernetes / AWS"],
            architecturalCulture: "Heavy emphasis on continuous integration, automated test suites, observability, and high-availability SLAs.",
            recentChallenges: "Modernizing data pipelines, minimizing distributed service latency, and scaling cloud infrastructure cost-efficiently."
        },
        killerReverseQuestions: [
            {
                question: `What is the biggest architectural trade-off the engineering team made recently that you are now actively evolving?`,
                whyItImpresses: "Reveals that you understand all architectures have trade-offs and shows genuine curiosity about their roadmap."
            },
            {
                question: `How does your team balance shipping new features with reducing critical technical debt and improving developer velocity?`,
                whyItImpresses: "Demonstrates that you care about code health and long-term sustainability, not just initial release."
            },
            {
                question: `What does the on-call experience look like for this specific team, and what is your average MTTR for Sev-1 incidents?`,
                whyItImpresses: "Shows you think about operational excellence, reliability, and real-world system maintenance."
            }
        ],
        insiderTips: [
            "Be transparent about architectural trade-offs; interviewers look for candidates who acknowledge alternative solutions.",
            "Write production-grade code with error handling rather than theoretical pseudo-code."
        ]
    }, true);
}

function hasSubstantivePortfolioText(rawText, { minLength = 15, isCode = false } = {}) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return false;

    // Strip embedded URLs and long repeated punctuation runs before measuring substance
    // so URL-only text or punctuation spam cannot satisfy evidence length checks.
    const withoutUrls = trimmed.replace(/https?:\/\/\S+/gi, ' ');
    const withoutRepeatedPunct = withoutUrls.replace(/([^\p{L}\p{N}\s])\1{3,}/gu, ' ');
    const compact = withoutRepeatedPunct.replace(/\s+/g, ' ').trim();

    if (compact.length < minLength) {
        return false;
    }

    const letters = compact.match(/\p{L}/gu) || [];
    const alnum = compact.match(/[\p{L}\p{N}]/gu) || [];
    const minLetters = isCode ? 2 : 6;
    const minAlnum = isCode ? 4 : 8;

    if (letters.length < minLetters || alnum.length < minAlnum) {
        return false;
    }

    const uniqueAlnum = new Set(alnum.map((ch) => ch.toLowerCase()));
    if (uniqueAlnum.size < 3) {
        return false;
    }

    const words = compact.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
    const uniqueWords = new Set(words);
    if (words.length >= 4 && uniqueWords.size <= 2 && uniqueWords.size / words.length < 0.4) {
        return false;
    }

    return true;
}

function validatePortfolioSubmission({ repoUrl = '', codeSnippet = '', projectDescription = '', targetRole = '' } = {}) {
    const cleanRole = String(targetRole || '').trim();
    const cleanRepoUrl = String(repoUrl || '').trim();
    const cleanCodeSnippet = String(codeSnippet || '').trim();
    const cleanProjectDescription = String(projectDescription || '').trim();

    if (!cleanRole) {
        return {
            valid: false,
            message: 'Please specify a target role for portfolio evaluation.'
        };
    }

    if (cleanRepoUrl) {
        let parsedUrl;
        try {
            if (/[\s"'<>\\]/.test(cleanRepoUrl)) {
                throw new Error('Invalid characters');
            }
            parsedUrl = new URL(cleanRepoUrl);
        } catch {
            return {
                valid: false,
                message: 'Please provide a valid HTTP/HTTPS repository or project URL.'
            };
        }
        if (!['https:', 'http:'].includes(parsedUrl.protocol) || !parsedUrl.hostname || !parsedUrl.hostname.includes('.')) {
            return {
                valid: false,
                message: 'Please provide a valid public HTTP/HTTPS repository URL.'
            };
        }
    }

    const hasValidDescription = hasSubstantivePortfolioText(cleanProjectDescription, { minLength: 15, isCode: false });
    const hasValidCode = hasSubstantivePortfolioText(cleanCodeSnippet, { minLength: 20, isCode: true });
    if (!hasValidDescription && !hasValidCode) {
        return {
            valid: false,
            message: 'Insufficient portfolio evidence. Provide a meaningful project description (at least 15 characters) or a substantive code snippet (at least 20 characters). Repository URLs and repetitive filler do not substitute for evidence.'
        };
    }

    return {
        valid: true,
        cleanRole,
        cleanRepoUrl,
        cleanCodeSnippet,
        cleanProjectDescription
    };
}

function normalizePortfolioAuditResult(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;

    const rawRepoSummary = parsed.repoSummary && typeof parsed.repoSummary === 'object' ? parsed.repoSummary : {};
    const rawScore = rawRepoSummary.overallScore;
    const overallScore =
        typeof rawScore === 'number' && Number.isFinite(rawScore)
            ? Math.max(0, Math.min(100, Math.round(rawScore)))
            : null;

    const rawStaffAudit = parsed.staffEngineerAudit && typeof parsed.staffEngineerAudit === 'object'
        ? parsed.staffEngineerAudit
        : null;

    let normalizedReadiness = null;
    if (rawStaffAudit?.productionReadiness && typeof rawStaffAudit.productionReadiness === 'object') {
        normalizedReadiness = {};
        for (const [metricKey, metricVal] of Object.entries(rawStaffAudit.productionReadiness)) {
            normalizedReadiness[metricKey] =
                typeof metricVal === 'number' && Number.isFinite(metricVal)
                    ? Math.max(0, Math.min(100, Math.round(metricVal)))
                    : null;
        }
    }

    return {
        auditStatus: overallScore !== null ? 'completed' : 'missing_score',
        message: null,
        repoSummary: {
            projectType: rawRepoSummary.projectType ? String(rawRepoSummary.projectType).trim() : null,
            seniorityImpression: rawRepoSummary.seniorityImpression ? String(rawRepoSummary.seniorityImpression).trim() : null,
            overallScore,
            summaryVerdict: rawRepoSummary.summaryVerdict ? String(rawRepoSummary.summaryVerdict).trim() : null
        },
        staffEngineerAudit: rawStaffAudit ? {
            strengths: Array.isArray(rawStaffAudit.strengths) ? rawStaffAudit.strengths : [],
            redFlags: Array.isArray(rawStaffAudit.redFlags) ? rawStaffAudit.redFlags : [],
            productionReadiness: normalizedReadiness
        } : null,
        grillingDefenseQuestions: Array.isArray(parsed.grillingDefenseQuestions) ? parsed.grillingDefenseQuestions : [],
        quickPointers: Array.isArray(parsed.quickPointers) ? parsed.quickPointers : []
    };
}

/**
 * Feature 5: GitHub & Portfolio "Interviewer Lens" Deep Auditor
 * Evaluates repository, code snippet, and architecture from the perspective of a Staff/Principal Engineer.
 */
async function auditPortfolio({ repoUrl = "", codeSnippet = "", projectDescription = "", targetRole = "" }) {
    const validation = validatePortfolioSubmission({ repoUrl, codeSnippet, projectDescription, targetRole });
    if (!validation.valid) {
        return {
            auditStatus: 'insufficient_data',
            message: validation.message,
            repoSummary: {
                projectType: null,
                seniorityImpression: null,
                overallScore: null,
                summaryVerdict: null
            },
            staffEngineerAudit: null,
            grillingDefenseQuestions: [],
            quickPointers: []
        };
    }

    const prompt = `You are a Principal / Staff Software Engineer and Tech Lead Interviewer at a Tier-1 tech company (Google, Stripe, Netflix).
Your job is to perform a rigorous "Interviewer Lens" Code & Portfolio Audit on a candidate's project.
You scrutinize code quality, architectural maturity, trade-offs, and failure modes.

Candidate Project Submission:
- Target Role: "${validation.cleanRole}"
- Supplementary GitHub / Project URL (NOT fetched or inspected — treat as unverified reference link only): "${validation.cleanRepoUrl || 'Not provided'}"
- Project Architecture & Description: "${validation.cleanProjectDescription || 'Not provided — evaluate strictly from the supplied code snippet without claiming repository inspection or inventing features.'}"
- Code Snippet / Key Implementation:
\`\`\`
${validation.cleanCodeSnippet ? validation.cleanCodeSnippet.slice(0, 3000) : '// No snippet provided — evaluate strictly from supplied architecture description without claiming source-code verification or inventing features.'}
\`\`\`

Evaluate with deep technical rigor using ONLY the candidate-supplied description and/or code snippet above. Do NOT claim to have fetched, cloned, or verified the repository URL, and do NOT invent unverified code or features. Give practical, high-value staff-level critique.

Return ONLY a JSON object with this exact structure:
{
  "repoSummary": {
    "projectType": "Microservices Backend / Full-Stack Platform / Distributed Data Pipeline",
    "seniorityImpression": "Mid-Level" or "Senior" or "Staff",
    "overallScore": number (0 to 100),
    "summaryVerdict": "Concise 2-sentence staff-level technical verdict"
  },
  "staffEngineerAudit": {
    "strengths": [
      "Specific technical strength 1",
      "Specific technical strength 2"
    ],
    "redFlags": [
      {
        "severity": "CRITICAL" or "HIGH" or "MEDIUM",
        "issue": "Short title of the architectural or code vulnerability",
        "interviewerThought": "What the Staff interviewer thinks when they spot this in your codebase",
        "recommendedFix": "Senior engineer solution to refactor or mitigate"
      }
    ],
    "productionReadiness": {
      "observability": number (0-100),
      "testCoverage": number (0-100),
      "concurrency": number (0-100),
      "scalability": number (0-100)
    }
  },
  "grillingDefenseQuestions": [
    {
      "id": 1,
      "interviewerQuestion": "The exact grilling question the interviewer will fire at you about this project's trade-offs",
      "trapBehindQuestion": "What the interviewer is testing (e.g. failure recovery, distributed state, consistency, memory leaks)",
      "idealDefense": "Word-for-word tactical script that demonstrates senior trade-off mastery",
      "proTip": "Pro tip on body language or framing"
    },
    {
      "id": 2,
      "interviewerQuestion": "Another challenging question about scale or data consistency",
      "trapBehindQuestion": "What the interviewer is testing",
      "idealDefense": "Model defense answer",
      "proTip": "Pro tip"
    },
    {
      "id": 3,
      "interviewerQuestion": "Question about edge-case failure modes or concurrency",
      "trapBehindQuestion": "What the interviewer is testing",
      "idealDefense": "Model defense answer",
      "proTip": "Pro tip"
    }
  ],
  "quickPointers": [
    "Actionable repo tweak 1 (e.g. benchmarking in README, CI pipeline badge)",
    "Actionable repo tweak 2"
  ]
}`;

    try {
        const response = await generateAiContent(prompt);
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        const normalized = normalizePortfolioAuditResult(parsed);
        if (normalized) {
            return normalized;
        }
    } catch (err) {
        console.error("Gemini auditPortfolio error:", err?.message || 'Unknown error');
    }

    return {
        auditStatus: 'ai_unavailable',
        message: 'AI portfolio evaluation is temporarily unavailable. Please try again shortly.',
        repoSummary: {
            projectType: null,
            seniorityImpression: null,
            overallScore: null,
            summaryVerdict: null
        },
        staffEngineerAudit: null,
        grillingDefenseQuestions: [],
        quickPointers: []
    };
}

/**
 * Feature 6: 1-Click High-Converting Networking & Referral Engine (3-Tier Outreach Hooks)
 * Generates tailored cold-outreach messages based on psychological triggers for Peers, Managers, and Recruiters.
 */
async function generateReferralOutreach({ candidateBackground = "", targetCompany = "", targetRole = "", recipientType = "all", hookDetails = "", _aiClient }) {
    const cleanBg = String(candidateBackground || '').trim();
    const cleanCompany = String(targetCompany || '').trim();
    const cleanRole = String(targetRole || '').trim();
    const cleanHook = String(hookDetails || '').trim();

    if (!cleanCompany || !cleanRole) {
        throw new Error('Both targetCompany and targetRole are required.');
    }

    const prompt = `You are an elite Tech Career Coach & Former FAANG Headhunter who has helped engineers craft authentic, high-reply networking outreach.
Generate a 3-tier, concise cold outreach campaign for:
- Candidate Background / Value Prop: ${cleanBg ? `"${cleanBg}"` : 'Not specified — DO NOT invent years of experience, fake company names, or fabricated metrics (e.g. latency percentages, revenue, req/sec). Use bracketed placeholders like [mention your key project/impact] where specific experience is needed.'}
- Target Company: "${cleanCompany}"
- Target Role: "${cleanRole}"
- Common Ground / Specific Hook: ${cleanHook ? `"${cleanHook}"` : 'Not specified — keep the hook adaptable with a placeholder like [specific team/product detail].'}

Rules:
1. Messages MUST be punchy and strictly under 100 words (readable on a phone screen in 10 seconds).
2. NO generic filler ("I hope this message finds you well", "I am writing to express my enthusiasm").
3. STRICT GROUNDING: Only reference experience, skills, or metrics explicitly present in Candidate Background above. Never fabricate unverified achievements.
4. Use proven psychological triggers (Curiosity, Pain Relief, Social Proof, Shared Origin).

Return ONLY a JSON object with this exact structure:
{
  "strategyOverview": {
    "targetCompany": "${cleanCompany}",
    "targetRole": "${cleanRole}",
    "recommendedCadence": "Optimal send day/time and follow-up rhythm",
    "responseRateProjection": "Estimated range based on personalization"
  },
  "tiers": [
    {
      "tierId": "peer",
      "tierName": "The Peer Engineer Hook",
      "subtitle": "Curiosity & Technical Shared Interest",
      "psychologicalTrigger": "Brief explanation of why this works with software engineers",
      "subject": "Catchy email or InMail subject line",
      "messageBody": "Word-for-word message under 100 words grounded in candidate input",
      "followUpNudge": "Polite follow-up message after 4 days",
      "wordCount": number,
      "conversionProbability": "Percentage string"
    },
    {
      "tierId": "manager",
      "tierName": "The Engineering Manager Hook",
      "subtitle": "High-Impact ROI & Pain Point Relief",
      "psychologicalTrigger": "Why this resonates with hiring managers",
      "subject": "Subject line aligned to target role",
      "messageBody": "Word-for-word message under 100 words grounded in candidate input",
      "followUpNudge": "Follow-up message after 4 days",
      "wordCount": number,
      "conversionProbability": "Percentage string"
    },
    {
      "tierId": "recruiter",
      "tierName": "The Recruiter / Fast-Track Hook",
      "subtitle": "Ready-to-Interview & High Signal Match",
      "psychologicalTrigger": "Why this helps recruiters evaluate alignment quickly",
      "subject": "Direct requisition match subject",
      "messageBody": "Word-for-word message under 100 words grounded in candidate input",
      "followUpNudge": "Follow-up message",
      "wordCount": number,
      "conversionProbability": "Percentage string"
    }
  ],
  "dosAndDonts": {
    "dos": [
      "Rule 1 for high-converting outreach",
      "Rule 2"
    ],
    "donts": [
      "Mistake 1 that ruins referral chances",
      "Mistake 2"
    ]
  }
}`;

    try {
        const response = await generateAiContent(prompt, {}, _aiClient ? { _client: _aiClient } : {});
        const text = response?.response?.text();
        const parsed = parseAiJsonResponse(text);
        if (parsed) {
            return attachAiStatusMeta(parsed, false);
        }
    } catch (err) {
        console.error("Gemini generateReferralOutreach error:", err?.message || 'Unknown error');
    }

    const bgLine = cleanBg || "[insert 1-2 sentences on your relevant projects or technical experience]";
    const hookLine = cleanHook || `your team's engineering work at ${cleanCompany}`;

    const peerMsg = `Hi [Name], I've been following ${hookLine}. ${cleanBg ? `In my own work (${cleanBg}), ` : `As someone preparing for ${cleanRole} roles (${bgLine}), `}I'm curious how your team approaches technical trade-offs at ${cleanCompany}'s scale. Not asking for anything transactional—would love to swap notes for 10 minutes if you ever have bandwidth.`;
    const mgrMsg = `Hi [Name], noticed your team at ${cleanCompany} is hiring for ${cleanRole}. ${cleanBg ? `My background: ${cleanBg}` : `Background summary: ${bgLine}`}. I'd welcome the chance to contribute directly to your team's roadmap. Happy to share my resume or project links if you have 5 minutes to connect.`;
    const recMsg = `Hi [Name], saw you support technical hiring at ${cleanCompany}. I am targeting the ${cleanRole} opening. ${cleanBg ? `Highlights from my background: ${cleanBg}.` : `Key highlights: ${bgLine}.`} I'd love to connect briefly to discuss how my background aligns with your team's immediate hiring needs.`;

    const countWords = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;

    // Grounded deterministic fallback (zero fabricated metrics)
    return attachAiStatusMeta({
        strategyOverview: {
            targetCompany: cleanCompany,
            targetRole: cleanRole,
            recommendedCadence: "Send Tuesday or Thursday between 9:00 AM - 10:30 AM recipient local time. Follow up on Day 5.",
            responseRateProjection: cleanBg ? "Grounded Personalization" : "Template (Add Background for Personalization)"
        },
        tiers: [
            {
                tierId: "peer",
                tierName: "The Peer Engineer Hook",
                subtitle: "Curiosity & Technical Shared Interest",
                psychologicalTrigger: "Engineers prefer discussing concrete technical challenges with peers rather than cold transactional asks.",
                subject: `Quick question on ${cleanCompany}'s ${cleanRole} work`,
                messageBody: peerMsg,
                followUpNudge: `Hey [Name], just looping back on this—hope you're having a good week!`,
                wordCount: countWords(peerMsg),
                conversionProbability: "N/A (Depends on personalization)"
            },
            {
                tierId: "manager",
                tierName: "The Engineering Manager Hook",
                subtitle: "Role Alignment & Ownership",
                psychologicalTrigger: "Hiring managers look for clear alignment with open team priorities and concise communication.",
                subject: `${cleanRole} interest | ${cleanCompany}`,
                messageBody: mgrMsg,
                followUpNudge: `Hi [Name], wanted to send a quick follow-up in case my previous note slipped down your inbox. Would love to connect if your team is still hiring for ${cleanRole}.`,
                wordCount: countWords(mgrMsg),
                conversionProbability: "N/A (Depends on personalization)"
            },
            {
                tierId: "recruiter",
                tierName: "The Recruiter / Fast-Track Hook",
                subtitle: "Direct Requisition Alignment",
                psychologicalTrigger: "Technical recruiters need a scannable summary mapping your verified experience to the open requisition.",
                subject: `Candidate Match: ${cleanRole} at ${cleanCompany}`,
                messageBody: recMsg,
                followUpNudge: `Hi [Name], checking in to see if you had a moment to review my note for the ${cleanRole} opening at ${cleanCompany}.`,
                wordCount: countWords(recMsg),
                conversionProbability: "N/A (Depends on personalization)"
            }
        ],
        dosAndDonts: {
            dos: [
                "Keep initial messages strictly under 100 words so they fit on a single mobile screen.",
                "Include a real, verifiable metric or project outcome from your own background before sending."
            ],
            donts: [
                "Never open with 'Dear Sir/Madam' or 'I hope this email finds you well.'",
                "Never invent unverified metrics or paste a giant resume block on message #1."
            ]
        }
    }, true);
}

module.exports = {
    RESUME_PDF_CSP,
    isAllowedPdfRequest,
    configureIsolatedPdfPage,
    generatePdfFromHtml,
    generateAiContent,
    generateInterviewReport,
    invokeGeminiAi,
    generateResumePdf,
    getStructuredResumeData,
    buildFallbackResumeData,
    validateAndGroundResumeData,
    renderResumeHtml,
    escapeHtmlText,
    escapeHtmlAttr,
    sanitizeSafeEmail,
    sanitizeSafeProfileUrl,
    validatePortfolioSubmission,
    normalizePortfolioAuditResult,
    generateSimplePdfFromResumeData,
    calculateAtsScore,
    evaluateMockAnswer,
    gradeStarAnswer,
    simulateSalaryNegotiation,
    normalizeCounterOfferSubject,
    sanitizeUnknownYoeClaims,
    getCompanyIntelligence,
    auditPortfolio,
    generateReferralOutreach,
    parseAiJsonResponse,
    withRetry,
    createConcurrencySemaphore,
    defaultPdfSemaphore,
    AiTimeoutError,
    PdfServiceBusyError,
    PuppeteerTimeoutError,
    GEMINI_ATTEMPT_TIMEOUT_MS,
    GEMINI_TOTAL_RETRY_BUDGET_MS,
    PUPPETEER_OPERATION_TIMEOUT_MS,
    PDF_SEMAPHORE_MAX_CONCURRENT,
    PDF_SEMAPHORE_QUEUE_TIMEOUT_MS,
    PDF_SEMAPHORE_MAX_QUEUE_SIZE,
    PDF_RETRY_AFTER_SECONDS,
};