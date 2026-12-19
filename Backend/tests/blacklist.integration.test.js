const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoClient } = require('mongodb');
const request = require('supertest');

const app = require('../src/app');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const {
    migrateBlacklistUniqueIndex,
    assertSafeTargetConfig,
    COLLECTION_NAME,
    EXPECTED_TTL_SECONDS
} = require('../scripts/migrateBlacklistUniqueIndex');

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
        if (fs.existsSync(candidate)) {
            return candidate;
        }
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

describe('JWT Blacklist Schema, Migration Safety & Disposable MongoDB Integration Suite', () => {
    describe('Mongoose Schema Index Declarations (Phase 1.2 Gate B)', () => {
        it('declares unique: true on token without redundant separate index declaration', () => {
            const tokenPath = tokenBlacklistModel.schema.path('token');
            assert.ok(tokenPath);
            assert.equal(tokenPath.instance, 'String');
            assert.equal(tokenPath.options.unique, true);
            assert.equal(tokenPath.options.index, undefined);

            const schemaIndexes = tokenBlacklistModel.schema.indexes();
            const tokenIdx = schemaIndexes.find(([fields]) => fields.token === 1);
            assert.ok(tokenIdx, 'Expected schema-registered token index');
            assert.equal(tokenIdx[1].unique, true);
        });

        it('preserves createdAt TTL index configured for 86,400 seconds', () => {
            const createdAtPath = tokenBlacklistModel.schema.path('createdAt');
            assert.ok(createdAtPath);
            assert.equal(createdAtPath.instance, 'Date');
            assert.equal(createdAtPath.options.expires, EXPECTED_TTL_SECONDS);

            const schemaIndexes = tokenBlacklistModel.schema.indexes();
            const ttlIdx = schemaIndexes.find(([fields]) => fields.createdAt === 1);
            assert.ok(ttlIdx, 'Expected schema-registered createdAt TTL index');
            assert.equal(ttlIdx[1].expireAfterSeconds, EXPECTED_TTL_SECONDS);
        });
    });

    describe('Migration Target Protection Guards (Phase 1.2 Gate C)', () => {
        it('rejects unapproved, shared, production, remote, or ambiguous database targets', () => {
            const prevNodeEnv = process.env.NODE_ENV;
            const prevAppUri = process.env.MONGO_URI;

            try {
                process.env.NODE_ENV = 'development';
                process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/app_shared_db';

                assert.throws(
                    () => assertSafeTargetConfig({ uri: '', expectedDbName: 'isolated_mig_db' }),
                    /MIGRATION_MONGO_URI/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://127.0.0.1:27017/app_shared_db',
                        expectedDbName: 'app_shared_db'
                    }),
                    /matches shared application MONGO_URI/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb+srv://user:pass@cluster0.example.mongodb.net/isolated_mig_db',
                        expectedDbName: 'isolated_mig_db'
                    }),
                    /shared\/cloud Atlas targets are prohibited/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://10.0.0.5:27017/isolated_mig_db',
                        expectedDbName: 'isolated_mig_db'
                    }),
                    /non-local database host target rejected/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://127.0.0.1:27017/isolated_mig_db',
                        expectedDbName: ''
                    }),
                    /expectedDbName.*required/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://127.0.0.1:27017/isolated_mig_db',
                        expectedDbName: 'different_db'
                    }),
                    /does not match expected target/
                );

                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://127.0.0.1:27017/genai_pro',
                        expectedDbName: 'genai_pro'
                    }),
                    /protected system or shared environment name/
                );

                process.env.NODE_ENV = 'production';
                assert.throws(
                    () => assertSafeTargetConfig({
                        uri: 'mongodb://127.0.0.1:27017/isolated_mig_db',
                        expectedDbName: 'isolated_mig_db'
                    }),
                    /prohibited when NODE_ENV=production/
                );
            } finally {
                process.env.NODE_ENV = prevNodeEnv;
                if (prevAppUri === undefined) {
                    delete process.env.MONGO_URI;
                } else {
                    process.env.MONGO_URI = prevAppUri;
                }
            }
        });
    });

    describe('Disposable Real MongoDB Migration & Concurrent Logout Verification', () => {
        const mongodPath = findLocalMongodBinary();
        let mongodProcess = null;
        let tempDbDir = null;
        let baseServerUri = null;

        before(async () => {
            if (!mongodPath) {
                return;
            }
            const port = await getFreePort();
            tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'careerai-disposable-mongo-'));
            baseServerUri = `mongodb://127.0.0.1:${port}`;

            mongodProcess = spawn(mongodPath, [
                '--dbpath', tempDbDir,
                '--port', String(port),
                '--bind_ip', '127.0.0.1',
                '--quiet'
            ], {
                stdio: 'ignore'
            });

            await waitForMongoReady(`${baseServerUri}/admin`);
        });

        after(async () => {
            try {
                if (mongoose.connection.readyState !== 0) {
                    await mongoose.disconnect();
                }
            } catch {
                // ignore
            }

            if (mongodProcess && !mongodProcess.killed) {
                mongodProcess.kill();
                await new Promise(resolve => mongodProcess.once('exit', resolve));
            }

            if (tempDbDir && fs.existsSync(tempDbDir)) {
                fs.rmSync(tempDbDir, { recursive: true, force: true });
            }
        });

        it('migration dry-run preserves records/indexes, and --apply deduplicates preserving latest createdAt & enforces unique token_1 + 86400s TTL', async (t) => {
            if (!mongodPath) {
                t.skip('Local mongod binary unavailable; skipping disposable MongoDB integration test.');
                return;
            }

            const prevEnv = process.env.NODE_ENV;
            process.env.NODE_ENV = 'test';
            const migDbName = 'careerai_disposable_mig';
            const migUri = `${baseServerUri}/${migDbName}`;
            const client = new MongoClient(migUri);

            try {
                await client.connect();
                const db = client.db();
                const col = db.collection(COLLECTION_NAME);

                // Seed pre-migration Atlas index state: non-unique token_1 + 86400s createdAt_1
                await col.createIndex({ token: 1 }, { name: 'token_1' });
                await col.createIndex({ createdAt: 1 }, { expireAfterSeconds: EXPECTED_TTL_SECONDS, name: 'createdAt_1' });

                const now = Date.now();
                const oldestA = new Date(now - 60000);
                const middleA = new Date(now - 30000);
                const latestA = new Date(now - 5000);
                const olderB = new Date(now - 40000);
                const latestB = new Date(now - 2000);
                const onlyC = new Date(now - 10000);

                await col.insertMany([
                    { token: 'dup.token.a', createdAt: oldestA },
                    { token: 'dup.token.a', createdAt: latestA },
                    { token: 'dup.token.a', createdAt: middleA },
                    { token: 'dup.token.b', createdAt: olderB },
                    { token: 'dup.token.b', createdAt: latestB },
                    { token: 'unique.token.c', createdAt: onlyC }
                ]);

                // 1. Dry-run must make zero changes
                const dryResult = await migrateBlacklistUniqueIndex({
                    uri: migUri,
                    expectedDbName: migDbName,
                    apply: false,
                    logger: { log() {} }
                });
                assert.equal(dryResult.mode, 'dry-run');
                assert.equal(dryResult.duplicateGroupCount, 2);
                assert.equal(dryResult.duplicateDocumentsToRemove, 3);
                assert.equal(dryResult.deletedCount, 0);
                assert.equal(dryResult.tokenIndexReplaced, false);
                assert.equal(dryResult.verifiedUniqueTokenIndex, false);
                assert.equal(dryResult.ttlIndexPreserved, true);
                assert.equal(await col.countDocuments({}), 6);

                // 2. Apply deduplicates preserving latest createdAt, replaces token_1 with unique, preserves TTL
                const applyResult = await migrateBlacklistUniqueIndex({
                    uri: migUri,
                    expectedDbName: migDbName,
                    apply: true,
                    logger: { log() {} }
                });
                assert.equal(applyResult.mode, 'apply');
                assert.equal(applyResult.deletedCount, 3);
                assert.equal(applyResult.tokenIndexReplaced, true);
                assert.equal(applyResult.verifiedUniqueTokenIndex, true);
                assert.equal(applyResult.ttlIndexPreserved, true);

                assert.equal(await col.countDocuments({}), 3);
                const docA = await col.findOne({ token: 'dup.token.a' });
                const docB = await col.findOne({ token: 'dup.token.b' });
                const docC = await col.findOne({ token: 'unique.token.c' });
                assert.equal(docA.createdAt.getTime(), latestA.getTime());
                assert.equal(docB.createdAt.getTime(), latestB.getTime());
                assert.equal(docC.createdAt.getTime(), onlyC.getTime());

                const indexesAfter = await col.indexes();
                const tokenIdx = indexesAfter.find(i => i.name === 'token_1');
                const ttlIdx = indexesAfter.find(i => i.name === 'createdAt_1');
                assert.equal(tokenIdx.unique, true);
                assert.equal(ttlIdx.expireAfterSeconds, EXPECTED_TTL_SECONDS);

                // Verify MongoDB actually rejects duplicate insertion at DB level now
                await assert.rejects(
                    async () => { await col.insertOne({ token: 'dup.token.a', createdAt: new Date() }); },
                    (err) => err.code === 11000
                );

                // 3. Repeated --apply run is safe & idempotent
                const repeatResult = await migrateBlacklistUniqueIndex({
                    uri: migUri,
                    expectedDbName: migDbName,
                    apply: true,
                    logger: { log() {} }
                });
                assert.equal(repeatResult.duplicateGroupCount, 0);
                assert.equal(repeatResult.deletedCount, 0);
                assert.equal(repeatResult.tokenIndexReplaced, false);
                assert.equal(repeatResult.verifiedUniqueTokenIndex, true);
                assert.equal(repeatResult.ttlIndexPreserved, true);

                // 4. Unexpected index causes migration to stop cleanly
                await col.createIndex({ token: 1, createdAt: 1 }, { name: 'unexpected_compound_idx' });
                await assert.rejects(
                    async () => migrateBlacklistUniqueIndex({
                        uri: migUri,
                        expectedDbName: migDbName,
                        apply: false,
                        logger: { log() {} }
                    }),
                    /unexpected index definition/
                );
            } finally {
                process.env.NODE_ENV = prevEnv;
                await client.close().catch(() => {});
            }
        });

        it('enforces unique index on concurrent POST /api/auth/logout requests in real MongoDB without duplicate documents', async (t) => {
            if (!mongodPath) {
                t.skip('Local mongod binary unavailable; skipping disposable MongoDB integration test.');
                return;
            }

            const prevSecret = process.env.JWT_SECRET;
            const runtimeSecret = prevSecret || 'careerai_disposable_integration_secret_32!';
            process.env.JWT_SECRET = runtimeSecret;

            const runtimeDbName = 'careerai_disposable_runtime';
            const runtimeUri = `${baseServerUri}/${runtimeDbName}`;

            try {
                await mongoose.connect(runtimeUri);
                await tokenBlacklistModel.init();

                // Verify Mongoose actually built unique token_1 + 86400s createdAt_1 in fresh DB
                const liveIndexes = await tokenBlacklistModel.collection.indexes();
                const liveTokenIdx = liveIndexes.find(i => i.name === 'token_1');
                const liveTtlIdx = liveIndexes.find(i => i.name === 'createdAt_1');
                assert.equal(liveTokenIdx?.unique, true);
                assert.equal(liveTtlIdx?.expireAfterSeconds, EXPECTED_TTL_SECONDS);

                const token = jwt.sign({ id: 'concurrent_user_1', username: 'conc_user' }, runtimeSecret, {
                    expiresIn: '1h',
                    algorithm: 'HS256'
                });

                // Fire 8 concurrent logout requests with the exact same JWT cookie
                const responses = await Promise.all(
                    Array.from({ length: 8 }, () =>
                        request(app)
                            .post('/api/auth/logout')
                            .set('X-Forwarded-For', '198.51.100.91')
                            .set('Origin', 'http://localhost:5173')
                            .set('X-Requested-With', 'XMLHttpRequest')
                            .set('Cookie', `token=${token}`)
                    )
                );

                for (const res of responses) {
                    assert.equal(res.status, 200);
                    assert.equal(res.body.revoked, true);
                }

                // Real MongoDB must contain strictly 1 document for this token
                const docCount = await tokenBlacklistModel.countDocuments({ token });
                assert.equal(docCount, 1);

                // Sequential repeated logout remains idempotent with count still 1
                const seqRes = await request(app)
                    .post('/api/auth/logout')
                    .set('X-Forwarded-For', '198.51.100.91')
                    .set('Origin', 'http://localhost:5173')
                    .set('X-Requested-With', 'XMLHttpRequest')
                    .set('Cookie', `token=${token}`);
                assert.equal(seqRes.status, 200);
                assert.equal(seqRes.body.revoked, true);
                assert.equal(await tokenBlacklistModel.countDocuments({ token }), 1);

                // Protected route rejects the revoked token against real MongoDB
                const meRes = await request(app)
                    .get('/api/auth/get-me')
                    .set('X-Forwarded-For', '198.51.100.91')
                    .set('Cookie', `token=${token}`);
                assert.equal(meRes.status, 401);
                assert.match(meRes.body.message, /Session expired or invalid/);
            } finally {
                if (prevSecret === undefined) {
                    delete process.env.JWT_SECRET;
                } else {
                    process.env.JWT_SECRET = prevSecret;
                }
                await mongoose.disconnect().catch(() => {});
            }
        });
    });
});
