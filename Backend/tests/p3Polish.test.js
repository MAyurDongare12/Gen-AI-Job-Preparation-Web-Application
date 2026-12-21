const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const PENDING_LOGOUT_HELPER = path.resolve(__dirname, '../../Frontend/src/features/auth/utils/pendingLogout.js');
const INLINE_CODE_HELPER = path.resolve(__dirname, '../../Frontend/src/features/interview/utils/inlineCodeText.js');
const AUTH_CONTEXT_PATH = path.resolve(__dirname, '../../Frontend/src/features/auth/auth.context.jsx');
const USE_AUTH_PATH = path.resolve(__dirname, '../../Frontend/src/features/auth/hooks/useAuth.js');
const PROTECTED_PATH = path.resolve(__dirname, '../../Frontend/src/features/auth/components/Protected.jsx');
const INTERVIEW_PAGE_PATH = path.resolve(__dirname, '../../Frontend/src/features/interview/pages/interview.jsx');

function createMemoryStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => { store.set(key, String(value)); },
        removeItem: (key) => { store.delete(key); },
        dump: () => Object.fromEntries(store.entries())
    };
}

function createThrowingStorage() {
    const err = () => { throw new Error('SecurityError: storage unavailable'); };
    return {
        getItem: err,
        setItem: err,
        removeItem: err
    };
}

describe('Phase 2.47 & 2.49 Auth & P3 Polish Regression Suite', () => {
    describe('Auth get-me probe gating & protected-route session restoration', () => {
        it('readStoredUserSafe safely rejects malformed JSON, empty objects, arrays, primitives, and unavailable storage', async () => {
            const { readStoredUserSafe, USER_STORAGE_KEY } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            for (const badValue of ['{}', '[]', 'null', 'true', '123', '"string"', 'undefined', '{bad-json', '']) {
                const storage = createMemoryStorage({ [USER_STORAGE_KEY]: badValue });
                assert.equal(readStoredUserSafe(storage), null);
            }

            assert.equal(readStoredUserSafe(null), null);
            assert.equal(readStoredUserSafe(createThrowingStorage()), null);

            const valid = createMemoryStorage({
                [USER_STORAGE_KEY]: JSON.stringify({ _id: 'u1', email: 'cand@example.com' })
            });
            assert.deepEqual(readStoredUserSafe(valid), { _id: 'u1', email: 'cand@example.com' });
        });

        it('skips getMe request when onlyWithSessionHint is true and storage has no authenticated session hint', async () => {
            const { initializeAuthSession, hasStoredSessionHint, USER_STORAGE_KEY } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            const emptyStorage = createMemoryStorage({});
            assert.equal(hasStoredSessionHint(emptyStorage), false);

            let getMeCalls = 0;
            const res = await initializeAuthSession({
                getMeFn: async () => {
                    getMeCalls += 1;
                    return { user: { id: 'should_not_run' } };
                },
                logoutFn: async () => ({}),
                storage: emptyStorage,
                onlyWithSessionHint: true
            });

            assert.equal(getMeCalls, 0);
            assert.equal(res.user, null);
            assert.equal(res.skippedProbe, true);
            assert.equal(emptyStorage.getItem(USER_STORAGE_KEY), null);
        });

        it('skips public probe when storage throws, yet restores protected session when onlyWithSessionHint is false', async () => {
            const { initializeAuthSession } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            const brokenStorage = createThrowingStorage();

            let publicCalls = 0;
            const publicRes = await initializeAuthSession({
                getMeFn: async () => {
                    publicCalls += 1;
                    return { user: { _id: 'u_valid' } };
                },
                logoutFn: async () => ({}),
                storage: brokenStorage,
                onlyWithSessionHint: true
            });
            assert.equal(publicCalls, 0);
            assert.equal(publicRes.user, null);
            assert.equal(publicRes.skippedProbe, true);

            let protectedCalls = 0;
            const protectedRes = await initializeAuthSession({
                getMeFn: async () => {
                    protectedCalls += 1;
                    return { user: { _id: 'u_valid', email: 'cand@example.com' } };
                },
                logoutFn: async () => ({}),
                storage: brokenStorage,
                onlyWithSessionHint: false
            });
            assert.equal(protectedCalls, 1);
            assert.deepEqual(protectedRes.user, { _id: 'u_valid', email: 'cand@example.com' });
        });

        it('treats corrupted or empty user objects in storage as invalid session hints on public init', async () => {
            const { initializeAuthSession, hasStoredSessionHint, USER_STORAGE_KEY } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            for (const badValue of ['{}', '[]', 'null', '"string"', 'undefined', '{bad-json']) {
                const storage = createMemoryStorage({ [USER_STORAGE_KEY]: badValue });
                assert.equal(hasStoredSessionHint(storage), false);

                let getMeCalls = 0;
                const res = await initializeAuthSession({
                    getMeFn: async () => {
                        getMeCalls += 1;
                        return { user: { id: 'u1' } };
                    },
                    logoutFn: async () => ({}),
                    storage,
                    onlyWithSessionHint: true
                });

                assert.equal(getMeCalls, 0);
                assert.equal(res.user, null);
                assert.equal(res.skippedProbe, true);
                assert.equal(storage.getItem(USER_STORAGE_KEY), null);
            }
        });

        it('validates cookie with getMe when stored session hint exists and restores server user', async () => {
            const { initializeAuthSession, hasStoredSessionHint, USER_STORAGE_KEY } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            const storage = createMemoryStorage({
                [USER_STORAGE_KEY]: JSON.stringify({ _id: 'user_1', email: 'cand@example.com' })
            });
            assert.equal(hasStoredSessionHint(storage), true);

            let getMeCalls = 0;
            const res = await initializeAuthSession({
                getMeFn: async () => {
                    getMeCalls += 1;
                    return { user: { _id: 'user_1', email: 'cand@example.com', username: 'Candidate One' } };
                },
                logoutFn: async () => ({}),
                storage,
                onlyWithSessionHint: true
            });

            assert.equal(getMeCalls, 1);
            assert.equal(res.user._id, 'user_1');
            assert.equal(res.user.username, 'Candidate One');
            assert.equal(JSON.parse(storage.getItem(USER_STORAGE_KEY)).username, 'Candidate One');
        });

        it('clears stale user storage when server rejects expired session (401)', async () => {
            const { initializeAuthSession, hasStoredSessionHint, USER_STORAGE_KEY } = await import(
                pathToFileURL(PENDING_LOGOUT_HELPER).href
            );

            const storage = createMemoryStorage({
                [USER_STORAGE_KEY]: JSON.stringify({ _id: 'user_expired', email: 'old@example.com' })
            });
            assert.equal(hasStoredSessionHint(storage), true);

            let getMeCalls = 0;
            const err401 = new Error('Unauthorized');
            err401.response = { status: 401 };

            const res = await initializeAuthSession({
                getMeFn: async () => {
                    getMeCalls += 1;
                    throw err401;
                },
                logoutFn: async () => ({}),
                storage,
                onlyWithSessionHint: true
            });

            assert.equal(getMeCalls, 1);
            assert.equal(res.user, null);
            assert.equal(storage.getItem(USER_STORAGE_KEY), null);
            assert.equal(hasStoredSessionHint(storage), false);
        });

        it('verifies AuthProvider, useAuth, and Protected wire safe initialization and deduplicated protected fallback', () => {
            const authContextSrc = fs.readFileSync(AUTH_CONTEXT_PATH, 'utf8');
            const useAuthSrc = fs.readFileSync(USE_AUTH_PATH, 'utf8');
            const protectedSrc = fs.readFileSync(PROTECTED_PATH, 'utf8');

            assert.match(authContextSrc, /readStoredUserSafe/);
            assert.equal(/JSON\.parse\(storedUser\)/.test(authContextSrc), false);
            assert.equal((authContextSrc.match(/onlyWithSessionHint:\s*true/g) || []).length, 2);
            assert.match(authContextSrc, /ensureProtectedSession/);
            assert.match(authContextSrc, /protectedVerifyPromiseRef/);
            assert.match(authContextSrc, /onlyWithSessionHint:\s*false/);

            assert.match(useAuthSrc, /ensureProtectedSession/);
            assert.match(useAuthSrc, /needsProtectedVerification/);
            assert.match(useAuthSrc, /verifyingProtected/);

            assert.match(protectedSrc, /ensureProtectedSession/);
            assert.match(protectedSrc, /hasPendingLogout/);
            assert.equal(protectedSrc.includes('setUser'), false);
        });
    });

    describe('Interview Q&A safe inline Markdown backtick tokenizer', () => {
        it('extracts inline code spans such as ioredis and node-redis cleanly', async () => {
            const { tokenizeInlineCode } = await import(pathToFileURL(INLINE_CODE_HELPER).href);

            const tokens = tokenizeInlineCode('Compare `ioredis` vs `node-redis` for clustering.');
            assert.deepEqual(tokens, [
                { type: 'text', value: 'Compare ' },
                { type: 'code', value: 'ioredis' },
                { type: 'text', value: ' vs ' },
                { type: 'code', value: 'node-redis' },
                { type: 'text', value: ' for clustering.' }
            ]);
        });

        it('preserves HTML-like strings as literal text tokens with zero HTML parsing', async () => {
            const { tokenizeInlineCode } = await import(pathToFileURL(INLINE_CODE_HELPER).href);

            const tokens = tokenizeInlineCode('Avoid `<img src=x onerror=alert(1)>` and <script>alert(1)</script> injection.');
            assert.deepEqual(tokens, [
                { type: 'text', value: 'Avoid ' },
                { type: 'code', value: '<img src=x onerror=alert(1)>' },
                { type: 'text', value: ' and <script>alert(1)</script> injection.' }
            ]);
        });

        it('preserves unpaired backticks, empty backticks, and normal prose safely', async () => {
            const { tokenizeInlineCode } = await import(pathToFileURL(INLINE_CODE_HELPER).href);

            assert.deepEqual(tokenizeInlineCode('Plain technical explanation without code.'), [
                { type: 'text', value: 'Plain technical explanation without code.' }
            ]);
            assert.deepEqual(tokenizeInlineCode('Unpaired `backtick stays literal'), [
                { type: 'text', value: 'Unpaired `backtick stays literal' }
            ]);
            assert.deepEqual(tokenizeInlineCode('Empty `` or whitespace `   ` stays plain with `redis.get()`'), [
                { type: 'text', value: 'Empty `` or whitespace `   ` stays plain with ' },
                { type: 'code', value: 'redis.get()' }
            ]);
            assert.deepEqual(tokenizeInlineCode(null), []);
            assert.deepEqual(tokenizeInlineCode(''), []);
        });

        it('verifies Interview page renders inline code declaratively without dangerouslySetInnerHTML', () => {
            const src = fs.readFileSync(INTERVIEW_PAGE_PATH, 'utf8');
            assert.equal(/dangerouslySetInnerHTML/.test(src), false);
            assert.match(src, /renderInlineCodeText\(item\.question\)/);
            assert.match(src, /renderInlineCodeText\(item\.intention\)/);
            assert.match(src, /renderInlineCodeText\(item\.answer\)/);
        });
    });
});
