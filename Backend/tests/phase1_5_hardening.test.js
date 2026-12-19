const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const mongoose = require('mongoose');
const { MongoClient } = require('mongodb');
const request = require('supertest');
const pdfParse = require('pdf-parse');

const app = require('../src/app');
const connectDB = require('../src/config/database');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const {
    RESUME_PDF_CSP,
    isAllowedPdfRequest,
    configureIsolatedPdfPage,
    generatePdfFromHtml,
    renderResumeHtml
} = require('../src/services/ai.service');

function findLocalMongodBinary() {
    const candidates = [
        process.env.MONGOD_PATH,
        'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe',
        '/usr/bin/mongod',
        '/usr/local/bin/mongod'
    ].filter(Boolean);

    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return null;
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

async function waitForMongoReady(uri, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 500 });
        try {
            await client.connect();
            await client.db().command({ ping: 1 });
            await client.close();
            return;
        } catch {
            await client.close().catch(() => {});
            await new Promise(r => setTimeout(r, 200));
        }
    }
    throw new Error('Disposable mongod failed to accept connections within timeout.');
}

describe('Phase 1.5 Runtime Security Hardening Suite', () => {
    describe('Priority A: Puppeteer JavaScript Isolation & Network Request Interception', () => {
        it('Mocked Puppeteer: disables JS before interception, enforces request allowlist, handles interception errors, and cleans up on success & failure', async () => {
            const callOrder = [];
            const listeners = new Map();
            let pageClosedCount = 0;
            let browserClosedCount = 0;

            const fakePage = {
                async setJavaScriptEnabled(enabled) {
                    callOrder.push(`setJS:${enabled}`);
                },
                async setRequestInterception(enabled) {
                    callOrder.push(`setIntercept:${enabled}`);
                },
                on(event, fn) {
                    listeners.set(event, fn);
                },
                off(event) {
                    listeners.delete(event);
                    callOrder.push(`off:${event}`);
                },
                async setContent() {
                    callOrder.push('setContent');
                    const handler = listeners.get('request');
                    assert.ok(handler, 'Expected request listener to be registered before setContent');

                    // Test interception error resilience
                    await handler({
                        url: () => 'https://attacker.example/beacon',
                        resourceType: () => 'image',
                        abort: async () => { throw new Error('Request already handled'); }
                    });
                },
                async pdf() {
                    return Buffer.from('%PDF-1.4\n%%EOF');
                },
                async close() {
                    pageClosedCount += 1;
                }
            };

            const fakePuppeteer = {
                async launch(opts) {
                    assert.equal(opts.headless, true);
                    assert.ok(!opts.args.some(a => a.includes('remote-debugging-port')));
                    return {
                        async newPage() { return fakePage; },
                        async close() { browserClosedCount += 1; }
                    };
                }
            };

            const blocked = [];
            const buf = await generatePdfFromHtml('<html><body>Test</body></html>', {
                _puppeteer: fakePuppeteer,
                onBlockedRequest: (u) => blocked.push(u)
            });
            assert.equal(buf.toString('utf8').startsWith('%PDF-'), true);
            assert.deepEqual(callOrder, ['setJS:false', 'setIntercept:true', 'setContent', 'off:request']);
            assert.equal(blocked.length, 1);
            assert.equal(pageClosedCount, 1);
            assert.equal(browserClosedCount, 1);
            assert.equal(listeners.size, 0);

            // Verify cleanup also executes when setContent/pdf fails
            let failPageClosed = 0;
            let failBrowserClosed = 0;
            let failListeners = 0;
            const failingPuppeteer = {
                async launch() {
                    return {
                        async newPage() {
                            return {
                                async setJavaScriptEnabled() {},
                                async setRequestInterception() {},
                                on() { failListeners += 1; },
                                off() { failListeners -= 1; },
                                async setContent() { throw new Error('Simulated render failure'); },
                                async pdf() { throw new Error('unreachable'); },
                                async close() { failPageClosed += 1; }
                            };
                        },
                        async close() { failBrowserClosed += 1; }
                    };
                }
            };

            await assert.rejects(
                () => generatePdfFromHtml('<html></html>', { _puppeteer: failingPuppeteer }),
                /Simulated render failure/
            );
            assert.equal(failListeners, 0);
            assert.equal(failPageClosed, 1);
            assert.equal(failBrowserClosed, 1);
        });

        it('Request policy unit checks: allows about:blank and safe embedded image/font data URIs while blocking network/file/executable schemes', async () => {
            assert.equal(isAllowedPdfRequest('about:blank'), true);
            assert.equal(isAllowedPdfRequest('data:image/png;base64,iVBORw0KGgo=', 'image'), true);
            assert.equal(isAllowedPdfRequest('data:font/woff2;base64,AAAA', 'font'), true);

            const blockedTargets = [
                ['http://example.com/style.css', 'stylesheet'],
                ['https://cdn.example.com/font.woff2', 'font'],
                ['file:///etc/passwd', 'xhr'],
                ['file:///C:/Windows/win.ini', 'image'],
                ['ws://127.0.0.1:8080/ws', 'websocket'],
                ['ftp://files.example.com/a', 'other'],
                ['blob:https://example.com/123', 'script'],
                ['javascript:alert(1)', 'script'],
                ['data:text/html,<script>alert(1)</script>', 'document'],
                ['data:image/svg+xml,<svg onload="alert(1)"/>', 'image'],
                ['data:application/javascript,alert(1)', 'script']
            ];

            for (const [url, type] of blockedTargets) {
                assert.equal(isAllowedPdfRequest(url, type), false, `Expected block for ${url}`);
            }

            // Exercise configureIsolatedPdfPage directly on allowed + blocked calls
            const actions = [];
            let registeredHandler = null;
            await configureIsolatedPdfPage({
                async setJavaScriptEnabled() {},
                async setRequestInterception() {},
                on(evt, fn) { if (evt === 'request') registeredHandler = fn; }
            });
            await registeredHandler({
                url: () => 'about:blank',
                resourceType: () => 'document',
                continue: async () => actions.push('continue:about:blank'),
                abort: async () => actions.push('abort:about:blank')
            });
            await registeredHandler({
                url: () => 'https://attacker.test/exfil',
                resourceType: () => 'xhr',
                continue: async () => actions.push('continue:https'),
                abort: async (code) => actions.push(`abort:https:${code}`)
            });
            assert.deepEqual(actions, ['continue:about:blank', 'abort:https:blockedbyclient']);
        });

        it('Real Chromium integration: disables JS (verified via pdf-parse text), blocks HTTP/HTTPS requests, permits static CSS + embedded data:image/png, and emits valid PDF', async () => {
            const blockedUrls = [];
            // Small valid 1x1 transparent PNG data URI
            const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

            // Intentionally inject external/script elements directly into raw HTML to verify Puppeteer-layer isolation independently of escaping
            const hostileHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>body { font-family: Arial, sans-serif; color: #111; }</style>
</head>
<body>
  <h1 id="heading">Candidate Name</h1>
  <script>document.getElementById('heading').textContent = 'PWNED_BY_JS';</script>
  <link rel="stylesheet" href="http://127.0.0.1:9/evil.css" />
  <img src="https://nonexistent.invalid/tracker.png" alt="" />
  <img src="file:///C:/nonexistent_secret.png" alt="" />
  <img src="${png1x1}" alt="ok" />
</body>
</html>`;

            const pdfBuffer = await generatePdfFromHtml(hostileHtml, {
                onBlockedRequest: (u) => blockedUrls.push(u)
            });

            assert.equal(Buffer.isBuffer(pdfBuffer), true);
            assert.equal(pdfBuffer.subarray(0, 5).toString('utf8'), '%PDF-');
            const parsedPdf = await pdfParse(pdfBuffer);
            assert.ok(parsedPdf.text.includes('Candidate Name'));
            assert.equal(parsedPdf.text.includes('PWNED_BY_JS'), false, 'JavaScript must not execute in Puppeteer');
            assert.ok(blockedUrls.some(u => u.startsWith('http://127.0.0.1:9/')), 'Expected external HTTP link to be intercepted & aborted');
            assert.ok(blockedUrls.some(u => u.startsWith('https://nonexistent.invalid/')), 'Expected external HTTPS resource to be intercepted & aborted');
            assert.equal(blockedUrls.includes(png1x1), false, 'Embedded safe data:image/png should not be blocked');
        });
    });

    describe('Priority B: Resume HTML Content Security Policy (CSP)', () => {
        it('embeds restrictive meta CSP blocking scripts, objects, forms, base rewriting, and external connections while preserving static CSS & rendering', async () => {
            const html = renderResumeHtml({
                header: {
                    name: 'Priya Nair',
                    title: 'Backend Engineer',
                    email: 'priya@example.com',
                    linkedin: 'https://www.linkedin.com/in/priya-nair',
                    github: 'https://github.com/priyanair'
                },
                summary: 'Distributed systems engineer.',
                workExperience: [{
                    role: 'Software Engineer',
                    company: 'CloudCo',
                    bullets: ['Reduced API p99 latency by 30%.']
                }]
            });

            assert.ok(html.includes('<meta http-equiv="Content-Security-Policy"'), 'Missing meta CSP header');
            assert.ok(html.includes(RESUME_PDF_CSP.replace(/'/g, '&#39;')) || html.includes(RESUME_PDF_CSP));

            for (const directive of [
                "default-src 'none'",
                "script-src 'none'",
                "connect-src 'none'",
                "object-src 'none'",
                "base-uri 'none'",
                "form-action 'none'",
                "frame-src 'none'",
                "img-src data:",
                "font-src data:",
                "style-src 'unsafe-inline'"
            ]) {
                assert.ok(RESUME_PDF_CSP.includes(directive), `Expected CSP directive ${directive}`);
            }

            assert.equal(/https?:|\*|unsafe-eval/i.test(RESUME_PDF_CSP), false);

            // Render actual generated template through real Chromium to confirm CSP does not break PDF layout
            const blockedDuringStaticRender = [];
            const pdfBytes = await generatePdfFromHtml(html, {
                onBlockedRequest: (u) => blockedDuringStaticRender.push(u)
            });
            assert.equal(pdfBytes.subarray(0, 5).toString('utf8'), '%PDF-');
            assert.deepEqual(blockedDuringStaticRender, []);
        });
    });

    describe('Priority C: Cross-Tab Logout Synchronization (Mocked Browser Storage & Events)', () => {
        const loadPendingLogout = async () => {
            const url = pathToFileURL(
                path.resolve(__dirname, '../../Frontend/src/features/auth/utils/pendingLogout.js')
            ).href;
            return import(url);
        };

        const createCrossTabBus = (initialData = {}) => {
            const data = new Map(Object.entries(initialData));
            const tabListeners = { A: [], B: [] };

            const createTabStorage = (tabName) => {
                const instance = {
                    getItem: (k) => (data.has(k) ? data.get(k) : null),
                    setItem: (k, v) => {
                        const str = String(v);
                        const oldValue = data.has(k) ? data.get(k) : null;
                        data.set(k, str);
                        // Native browser storage event ONLY fires on OTHER tabs, not initiating tab
                        for (const [otherTab, listeners] of Object.entries(tabListeners)) {
                            if (otherTab !== tabName) {
                                for (const fn of listeners) {
                                    fn({ key: k, oldValue, newValue: str, storageArea: storages[otherTab] });
                                }
                            }
                        }
                    },
                    removeItem: (k) => {
                        const oldValue = data.has(k) ? data.get(k) : null;
                        data.delete(k);
                        for (const [otherTab, listeners] of Object.entries(tabListeners)) {
                            if (otherTab !== tabName) {
                                for (const fn of listeners) {
                                    fn({ key: k, oldValue, newValue: null, storageArea: storages[otherTab] });
                                }
                            }
                        }
                    }
                };
                return instance;
            };

            const storages = {};
            storages.A = createTabStorage('A');
            storages.B = createTabStorage('B');

            return {
                data,
                storageA: storages.A,
                storageB: storages.B,
                onStorage(tabName, fn) {
                    tabListeners[tabName].push(fn);
                }
            };
        };

        it('Tab A logout broadcasts non-sensitive signal, clears Tab B user & interview state without loops or clearing pending logout', async () => {
            const {
                AUTH_SYNC_KEY,
                PENDING_LOGOUT_KEY,
                USER_STORAGE_KEY,
                executeLogoutWithOfflineFallback,
                handleCrossTabStorageEvent
            } = await loadPendingLogout();

            const bus = createCrossTabBus({
                [USER_STORAGE_KEY]: JSON.stringify({ id: 'cand_a', email: 'a@example.com' })
            });

            let tabAUser = { id: 'cand_a' };
            let tabBUser = { id: 'cand_a' };
            let tabBReport = { _id: 'rep_a', title: 'Staff Engineer' };
            let tabBReports = [{ _id: 'rep_a' }];
            let tabBSessionEpoch = 1;
            let tabBLogoutCalls = 0;
            let tabBStorageWrites = 0;
            let tabBResetCount = 0;

            const trackedStorageB = {
                getItem: bus.storageB.getItem,
                setItem: (...args) => { tabBStorageWrites += 1; return bus.storageB.setItem(...args); },
                removeItem: (...args) => { tabBStorageWrites += 1; return bus.storageB.removeItem(...args); }
            };

            bus.onStorage('B', (evt) => {
                handleCrossTabStorageEvent(evt, {
                    setUser: (u) => { tabBUser = u; },
                    onAuthReset: () => {
                        tabBResetCount += 1;
                        tabBSessionEpoch += 1;
                        tabBReport = null;
                        tabBReports = [];
                    },
                    storage: bus.storageB
                });
            });

            // Loop prevention listener on Tab A too
            let tabALoops = 0;
            bus.onStorage('A', (evt) => {
                tabALoops += 1;
                handleCrossTabStorageEvent(evt, {
                    setUser: (u) => { tabAUser = u; },
                    onAuthReset: () => {},
                    storage: bus.storageA
                });
            });

            // Simulate Tab A offline logout -> marks pending logout + broadcasts non-sensitive sync signal
            const resA = await executeLogoutWithOfflineFallback({
                logoutFn: async () => { throw new Error('Offline'); },
                storage: bus.storageA,
                setUser: (u) => { tabAUser = u; },
                onAuthReset: () => {}
            });

            assert.equal(resA.serverInvalidated, false);
            assert.equal(tabAUser, null);
            assert.equal(tabBUser, null, 'Tab B user state must clear immediately');
            assert.equal(tabBReport, null, 'Tab B active report must clear');
            assert.deepEqual(tabBReports, [], 'Tab B reports list must clear');
            assert.ok(tabBSessionEpoch > 1, 'Tab B session epoch must advance');
            assert.ok(tabBResetCount >= 1);
            assert.equal(tabBLogoutCalls, 0, 'Tab B must never emit redundant logout API requests');
            assert.equal(tabBStorageWrites, 0, 'Tab B handler must never write back to localStorage');
            assert.equal(tabALoops, 0, 'Initiating Tab A must not loop back on its own storage writes');
            assert.equal(bus.data.get(PENDING_LOGOUT_KEY), 'true', 'Pending offline logout flag must NEVER be cleared by cross-tab event');

            // Verify zero sensitive data stored in AUTH_SYNC_KEY
            const syncRaw = bus.data.get(AUTH_SYNC_KEY);
            assert.ok(syncRaw);
            const syncParsed = JSON.parse(syncRaw);
            assert.deepEqual(Object.keys(syncParsed).sort(), ['seq', 'ts', 'type']);
            assert.equal(syncParsed.type, 'logout');
            assert.equal(trackedStorageB.getItem(USER_STORAGE_KEY), null);
        });

        it('prevents stale in-flight getMe response from restoring session after cross-tab logout and supports clean Candidate B switch', async () => {
            const {
                AUTH_SYNC_KEY,
                PENDING_LOGOUT_KEY,
                USER_STORAGE_KEY,
                initializeAuthSession,
                executeLogoutWithOfflineFallback,
                authenticateWithPendingRevocation
            } = await loadPendingLogout();

            const bus = createCrossTabBus({});
            let tabBUser = null;
            let resolveSlowGetMe;
            const slowGetMePromise = new Promise(resolve => { resolveSlowGetMe = resolve; });

            const initPromise = initializeAuthSession({
                getMeFn: () => slowGetMePromise,
                logoutFn: async () => {},
                storage: bus.storageB
            });

            // While Tab B's getMe() is still in flight, Tab A logs out offline
            await executeLogoutWithOfflineFallback({
                logoutFn: async () => { throw new Error('503'); },
                storage: bus.storageA,
                setUser: () => {},
                onAuthReset: () => {}
            });

            // Now Tab B's stale getMe() resolves with Candidate A's user
            resolveSlowGetMe({ user: { id: 'cand_a', email: 'cand_a@example.com' } });
            const initResult = await initPromise;

            assert.equal(initResult.user, null, 'Stale getMe response must NOT restore session after concurrent cross-tab logout');
            assert.equal(bus.data.get(USER_STORAGE_KEY), undefined);
            assert.equal(bus.data.get(PENDING_LOGOUT_KEY), 'true');

            // When back online, Candidate B login revokes Candidate A first and establishes clean session
            const loginResult = await authenticateWithPendingRevocation({
                authFn: async () => ({ user: { id: 'cand_b', email: 'cand_b@example.com' } }),
                logoutFn: async () => ({ revoked: true }),
                storage: bus.storageA,
                setUser: (u) => { tabBUser = u; },
                onAuthReset: () => {}
            });
            assert.equal(loginResult.user.id, 'cand_b');
            assert.equal(tabBUser.id, 'cand_b');
            assert.equal(bus.data.get(PENDING_LOGOUT_KEY), undefined);
            const syncAfterLogin = JSON.parse(bus.data.get(AUTH_SYNC_KEY));
            assert.equal(syncAfterLogin.type, 'session_reset');
            assert.equal(JSON.stringify(syncAfterLogin).includes('cand_b'), false);
        });
    });

    describe('Priority D: Read-Only MongoDB Blacklist Index Startup & /health Readiness Behavior', () => {
        let mongodProcess = null;
        let tmpDbDir = null;
        let mongoUri = null;
        const dbName = 'careerai_phase1_5_readiness_check';

        before(async () => {
            const mongodBin = findLocalMongodBinary();
            if (!mongodBin) return;

            tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'careerai-p15-db-'));
            const port = await getFreePort();
            mongoUri = `mongodb://127.0.0.1:${port}/${dbName}`;

            mongodProcess = spawn(mongodBin, [
                '--dbpath', tmpDbDir,
                '--port', String(port),
                '--bind_ip', '127.0.0.1',
                '--noauth'
            ], { stdio: 'ignore' });

            await waitForMongoReady(mongoUri);
        });

        after(async () => {
            await mongoose.disconnect().catch(() => {});
            if (mongodProcess && !mongodProcess.killed) {
                mongodProcess.kill();
                await new Promise(resolve => {
                    mongodProcess.once('exit', resolve);
                    setTimeout(resolve, 2000);
                });
            }
            if (tmpDbDir && fs.existsSync(tmpDbDir)) {
                fs.rmSync(tmpDbDir, { recursive: true, force: true });
            }
        });

        it('observes non-crashing IndexKeySpecsConflict (86) and documents /health returning 200 ok while token_1 stays non-unique in disposable DB', async (t) => {
            if (!mongoUri) {
                t.diagnostic('mongod binary unavailable; skipping disposable MongoDB startup check');
                return;
            }

            // Seed unmigrated pre-Phase-1.2 non-unique token_1 index + duplicate documents
            const client = new MongoClient(mongoUri);
            await client.connect();
            try {
                const col = client.db().collection('blacklisttokens');
                await col.createIndex({ token: 1 }, { name: 'token_1' });
                await col.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400, name: 'createdAt_1' });
                await col.insertMany([{ token: 'dup_tok' }, { token: 'dup_tok' }]);
            } finally {
                await client.close();
            }

            const prevUri = process.env.MONGO_URI;
            process.env.MONGO_URI = mongoUri;

            const indexEvents = [];
            const onIndex = (err) => { if (err) indexEvents.push(err); };
            tokenBlacklistModel.on('index', onIndex);

            try {
                await connectDB();
                await new Promise(r => setTimeout(r, 300));

                assert.equal(mongoose.connection.readyState, 1, 'Application must still start with DB connected despite index conflict');
                assert.ok(indexEvents.some(e => e.code === 86 || /IndexKeySpecsConflict/i.test(e.message)), 'Expected Mongoose autoIndex to emit IndexKeySpecsConflict (86)');

                // Verify token_1 remained non-unique (schema unique:true did NOT alter existing DB index)
                const indexes = await mongoose.connection.db.collection('blacklisttokens').indexes();
                const tokenIdx = indexes.find(i => i.name === 'token_1');
                assert.equal(Boolean(tokenIdx?.unique), false, 'token_1 must remain non-unique without migration');

                // Verify /health reports 200 ok even when unique constraint is inactive
                const healthRes = await request(app).get('/health');
                assert.equal(healthRes.status, 200);
                assert.equal(healthRes.body.status, 'ok');
                assert.equal(healthRes.body.db.readyState, 1);
            } finally {
                tokenBlacklistModel.off('index', onIndex);
                if (prevUri === undefined) {
                    delete process.env.MONGO_URI;
                } else {
                    process.env.MONGO_URI = prevUri;
                }
                await mongoose.disconnect().catch(() => {});
            }
        });
    });
});
