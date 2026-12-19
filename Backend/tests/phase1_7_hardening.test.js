const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const request = require('supertest');

const app = require('../src/app');
const { getDbStatus } = require('../src/config/database');

describe('Phase 1.7 Targeted Production Readiness Corrections Suite', () => {
    describe('F-04: Render Health-Check Alignment & Non-Sensitive Liveness Payload', () => {
        it('Backend/render.yaml configures healthCheckPath: /health matching Express route', async () => {
            const renderYaml = fs.readFileSync(path.resolve(__dirname, '../render.yaml'), 'utf8');
            assert.match(renderYaml, /^\s*healthCheckPath:\s*\/health\s*$/m);

            const rootRes = await request(app).get('/');
            assert.equal(rootRes.status, 404);

            const healthRes = await request(app).get('/health');
            assert.equal(healthRes.status, 200);
            assert.equal(healthRes.body.status, 'ok');
            assert.ok(typeof healthRes.body.time === 'string' && healthRes.body.time.length > 0);
        });

        it('GET /health is accessible without authentication, reports liveness independently of external DB outage, and omits env flags & DB hostnames', async () => {
            const dbStatus = getDbStatus();
            assert.deepEqual(Object.keys(dbStatus).sort(), ['isConnected', 'readyState']);
            assert.equal('host' in dbStatus, false, 'getDbStatus must not expose MongoDB hostnames');

            const res = await request(app).get('/health');
            assert.equal(res.status, 200);
            assert.equal(res.body.status, 'ok');
            assert.equal(res.body.env, undefined, '/health must not expose env configuration flags or nodeEnv');
            assert.equal(res.body.db.host, undefined, '/health must not expose database hostnames');
            assert.equal(typeof res.body.db.isConnected, 'boolean');
            assert.equal(typeof res.body.db.readyState, 'number');
        });
    });

    describe('F-05: Browser bfcache (pageshow) Authentication Reconciliation', () => {
        const loadPendingLogout = async () => {
            const url = pathToFileURL(
                path.resolve(__dirname, '../../Frontend/src/features/auth/utils/pendingLogout.js')
            ).href;
            return import(url);
        };

        const createStorage = (initial = {}) => {
            const map = new Map(Object.entries(initial));
            return {
                getItem: (k) => (map.has(k) ? map.get(k) : null),
                setItem: (k, v) => { map.set(k, String(v)); },
                removeItem: (k) => { map.delete(k); }
            };
        };

        it('1. Restoring a persisted page after logout clears stale user & interview state with zero network calls', async () => {
            const { handlePersistedPageShow } = await loadPendingLogout();
            const storage = createStorage({}); // user removed on logout
            let userState = { id: 'cand_a', username: 'cand_a' };
            let resetCount = 0;
            let epoch = 0;
            let getMeCalls = 0;

            // Non-persisted load does nothing
            const nonPersisted = await handlePersistedPageShow({ persisted: false }, {
                currentUser: userState,
                setUser: (u) => { userState = u; },
                onAuthReset: () => { resetCount += 1; },
                getMeFn: async () => { getMeCalls += 1; return { user: userState }; },
                storage
            });
            assert.equal(nonPersisted.reconciled, false);
            assert.equal(getMeCalls, 0);

            // Persisted bfcache restore after logout
            const persisted = await handlePersistedPageShow({ persisted: true }, {
                currentUser: userState,
                invalidateAuthEpoch: () => { epoch += 1; return epoch; },
                setUser: (u) => { userState = u; },
                onAuthReset: () => { resetCount += 1; },
                getMeFn: async () => { getMeCalls += 1; return { user: userState }; },
                storage
            });

            assert.equal(persisted.reconciled, true);
            assert.equal(persisted.action, 'cleared_logged_out');
            assert.equal(userState, null);
            assert.equal(resetCount, 1);
            assert.equal(epoch, 1);
            assert.equal(getMeCalls, 0);
        });

        it('2. Restoring a persisted page after account switching clears Candidate A and loads verified Candidate B', async () => {
            const { handlePersistedPageShow, USER_STORAGE_KEY } = await loadPendingLogout();
            const candA = { id: 'cand_a', username: 'cand_a' };
            const candB = { id: 'cand_b', username: 'cand_b' };
            const storage = createStorage({ [USER_STORAGE_KEY]: JSON.stringify(candB) });

            const events = [];
            let currentUser = candA;
            let epoch = 0;

            const res = await handlePersistedPageShow({ persisted: true }, {
                currentUser,
                isAuthEpochCurrent: (e) => e === epoch,
                invalidateAuthEpoch: () => { epoch += 1; return epoch; },
                setUser: (u) => { currentUser = u; events.push(`setUser:${u ? u.id : 'null'}`); },
                onAuthReset: () => { events.push('auth-reset'); },
                getMeFn: async () => ({ user: candB }),
                storage
            });

            assert.equal(res.reconciled, true);
            assert.equal(res.action, 'account_switched');
            assert.deepEqual(currentUser, candB);
            assert.deepEqual(events, ['setUser:null', 'auth-reset', 'setUser:cand_b']);
        });

        it('3. Restoring a persisted page while offline logout is pending clears UI and preserves careerai_pending_logout until revocation confirms', async () => {
            const { handlePersistedPageShow, PENDING_LOGOUT_KEY, USER_STORAGE_KEY } = await loadPendingLogout();
            const storage = createStorage({
                [PENDING_LOGOUT_KEY]: 'true',
                [USER_STORAGE_KEY]: JSON.stringify({ id: 'cand_a' })
            });

            let userState = { id: 'cand_a' };
            let resetCount = 0;
            let getMeCalls = 0;
            let logoutAttempts = 0;

            // While still offline, deferred logout fails -> flag MUST stay 'true'
            const offlineRes = await handlePersistedPageShow({ persisted: true }, {
                currentUser: userState,
                invalidateAuthEpoch: () => 1,
                setUser: (u) => { userState = u; },
                onAuthReset: () => { resetCount += 1; },
                getMeFn: async () => { getMeCalls += 1; return { user: { id: 'cand_a' } }; },
                logoutFn: async () => { logoutAttempts += 1; throw new Error('Network offline'); },
                storage
            });

            assert.equal(offlineRes.action, 'pending_logout');
            assert.equal(offlineRes.pendingSync.synced, false);
            assert.equal(userState, null);
            assert.equal(resetCount, 1);
            assert.equal(getMeCalls, 0);
            assert.equal(logoutAttempts, 1);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), 'true');
            assert.equal(storage.getItem(USER_STORAGE_KEY), null);

            // Once back online -> deferred logout succeeds & clears pending flag
            const onlineRes = await handlePersistedPageShow({ persisted: true }, {
                currentUser: null,
                invalidateAuthEpoch: () => 2,
                setUser: (u) => { userState = u; },
                onAuthReset: () => { resetCount += 1; },
                logoutFn: async () => { logoutAttempts += 1; return { revoked: true }; },
                storage
            });
            assert.equal(onlineRes.pendingSync.synced, true);
            assert.equal(storage.getItem(PENDING_LOGOUT_KEY), null);
        });

        it('4. Stale async getMe response during persisted restore cannot reinstate an invalidated session', async () => {
            const { handlePersistedPageShow, executeLogoutWithOfflineFallback, USER_STORAGE_KEY } = await loadPendingLogout();
            const candA = { id: 'cand_a', username: 'cand_a' };
            const storage = createStorage({ [USER_STORAGE_KEY]: JSON.stringify(candA) });

            let currentUser = candA;
            let epoch = 0;
            let resetCount = 0;
            let resolveSlowGetMe;
            const slowGetMe = new Promise((resolve) => { resolveSlowGetMe = resolve; });

            const restorePromise = handlePersistedPageShow({ persisted: true }, {
                currentUser,
                isAuthEpochCurrent: (e) => e === epoch,
                invalidateAuthEpoch: () => { epoch += 1; return epoch; },
                setUser: (u) => { currentUser = u; },
                onAuthReset: () => { resetCount += 1; },
                getMeFn: () => slowGetMe,
                storage
            });

            // Concurrent logout occurs while bfcache re-validation getMe is in flight
            epoch += 1;
            await executeLogoutWithOfflineFallback({
                logoutFn: async () => ({ revoked: true }),
                storage,
                setUser: (u) => { currentUser = u; },
                onAuthReset: () => { resetCount += 1; }
            });

            resolveSlowGetMe({ user: candA });
            const outcome = await restorePromise;

            assert.equal(outcome.action, 'stale_aborted');
            assert.equal(currentUser, null);
            assert.equal(storage.getItem(USER_STORAGE_KEY), null);
            assert.ok(resetCount >= 2);
        });

        it('5. AuthProvider registers and cleans up both storage and pageshow listeners, and Protected.jsx has no broken setUser handler', () => {
            const authCtxSource = fs.readFileSync(
                path.resolve(__dirname, '../../Frontend/src/features/auth/auth.context.jsx'),
                'utf8'
            );
            const protectedSource = fs.readFileSync(
                path.resolve(__dirname, '../../Frontend/src/features/auth/components/Protected.jsx'),
                'utf8'
            );

            assert.match(authCtxSource, /window\.addEventListener\(['"]storage['"]/);
            assert.match(authCtxSource, /window\.removeEventListener\(['"]storage['"]/);
            assert.match(authCtxSource, /window\.addEventListener\(['"]pageshow['"]/);
            assert.match(authCtxSource, /window\.removeEventListener\(['"]pageshow['"]/);
            assert.equal(protectedSource.includes('setUser'), false, 'Protected.jsx must not call undefined useAuth().setUser');
        });
    });
});
