const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { MongoClient } = require('mongodb');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const request = require('supertest');

const app = require('../src/app');
const userModel = require('../src/models/user.model');
const {
    registerUserController,
    loginUserController,
    getMeController,
    validateOptionalFullName,
    buildSafeUserResponse,
    buildProfileUpdateFields,
    MAX_FULL_NAME_LENGTH
} = require('../src/controllers/auth.controller');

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
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 500 });
        try {
            await client.connect();
            await client.db().command({ ping: 1 });
            await client.close();
            return;
        } catch {
            try { await client.close(); } catch { /* ignore */ }
            await new Promise((r) => setTimeout(r, 150));
        }
    }
    throw new Error('Timed out waiting for disposable local mongod');
}

describe('Phase 2.65 Step 4: User Identity Foundation & Password Protection', () => {
    describe('User Schema & Helper Unit Checks', () => {
        it('defines optional trimmed fullName (max 120 chars) and select: false on password without deriving fallback names', () => {
            const fullNamePath = userModel.schema.path('fullName');
            assert.ok(fullNamePath, 'Expected fullName path on userSchema');
            assert.equal(fullNamePath.instance, 'String');
            assert.equal(Boolean(fullNamePath.isRequired), false);
            assert.equal(fullNamePath.options.trim, true);
            assert.equal(fullNamePath.options.maxlength[0], 120);

            const passwordPath = userModel.schema.path('password');
            assert.ok(passwordPath, 'Expected password path on userSchema');
            assert.equal(passwordPath.isRequired, true);
            assert.equal(passwordPath.options.select, false);

            // Trimming + valid 120-char boundary passes
            const maxLenName = 'A'.repeat(120);
            const okDoc = new userModel({
                username: 'handle_ok',
                email: 'ok@example.com',
                password: 'hashed_password_placeholder',
                fullName: `   ${maxLenName}   `
            });
            assert.equal(okDoc.validateSync(), undefined);
            assert.equal(okDoc.fullName, maxLenName);

            // Missing fullName remains undefined and is never derived from username or email
            const legacyDoc = new userModel({
                username: 'legacy_handle',
                email: 'legacy.person@example.com',
                password: 'hashed_password_placeholder'
            });
            assert.equal(legacyDoc.validateSync(), undefined);
            assert.equal(legacyDoc.fullName, undefined);

            // Serialization via toJSON / toObject strips password even if loaded in memory
            assert.equal(okDoc.toJSON().password, undefined);
            assert.equal(okDoc.toObject().password, undefined);

            // 121 characters fails validation
            const tooLongDoc = new userModel({
                username: 'handle_long',
                email: 'long@example.com',
                password: 'hashed_password_placeholder',
                fullName: 'B'.repeat(121)
            });
            const err = tooLongDoc.validateSync();
            assert.ok(err?.errors?.fullName, 'Expected validation error for fullName exceeding 120 characters');
        });

        it('validates optional fullName cleanly and preserves existing fullName during profile updates when omitted or empty', () => {
            assert.equal(MAX_FULL_NAME_LENGTH, 120);
            assert.deepEqual(validateOptionalFullName(undefined), { provided: false, value: undefined });
            assert.deepEqual(validateOptionalFullName(null), { provided: false, value: undefined });
            assert.deepEqual(validateOptionalFullName('   '), { provided: false, value: undefined });
            assert.deepEqual(validateOptionalFullName('  Priya Sharma  '), { provided: true, value: 'Priya Sharma' });

            assert.ok(validateOptionalFullName(123).error);
            assert.ok(validateOptionalFullName({ $ne: '' }).error);
            assert.ok(validateOptionalFullName(['Priya']).error);
            assert.ok(validateOptionalFullName('C'.repeat(121)).error);
            assert.ok(validateOptionalFullName('Bad\nName').error);

            // Safe profile update fields omit empty/absent fullName so DB $set does not erase it
            assert.deepEqual(buildProfileUpdateFields({}), {});
            assert.deepEqual(buildProfileUpdateFields({ fullName: '' }), {});
            assert.deepEqual(buildProfileUpdateFields({ fullName: '   ' }), {});
            assert.deepEqual(buildProfileUpdateFields({ fullName: null }), {});
            assert.deepEqual(buildProfileUpdateFields({ fullName: '  Priya Sharma  ' }), { fullName: 'Priya Sharma' });

            assert.throws(() => buildProfileUpdateFields({ fullName: 'X'.repeat(121) }), /120 characters/);

            // Response formatter omits password and never falls back to username/email
            const safeWithoutName = buildSafeUserResponse({
                _id: 'u1',
                username: 'dev_handle',
                email: 'dev@example.com',
                password: '$2a$10$secret_hash_value'
            });
            assert.deepEqual(safeWithoutName, {
                id: 'u1',
                username: 'dev_handle',
                email: 'dev@example.com',
                fullName: null
            });
            assert.equal('password' in safeWithoutName, false);
        });

        it('rejects invalid fullName inputs on registration and explicitly selects +password during login', async (t) => {
            const createMockRes = () => ({
                statusCode: 200,
                body: null,
                cookies: {},
                cookie(name, val) { this.cookies[name] = val; return this; },
                status(code) { this.statusCode = code; return this; },
                json(payload) { this.body = payload; return this; }
            });

            for (const badFullName of [12345, { name: 'obj' }, ['arr'], 'Z'.repeat(121), 'Bad\0Null']) {
                const res = createMockRes();
                await registerUserController({
                    body: {
                        username: 'valid_handle',
                        email: 'valid@example.com',
                        password: 'Password@123',
                        fullName: badFullName
                    }
                }, res);
                assert.equal(res.statusCode, 400);
            }

            // Mock login path to verify .select('+password') is explicitly requested
            const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
            Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
            const prevSecret = process.env.JWT_SECRET;
            process.env.JWT_SECRET = 'step4_auth_unit_test_secret_at_least_32_characters';

            let requestedProjection = null;
            const fakeHash = await bcrypt.hash('Password@123', 4);
            t.mock.method(userModel, 'findOne', () => ({
                select(proj) {
                    requestedProjection = proj;
                    return Promise.resolve({
                        _id: new mongoose.Types.ObjectId(),
                        username: 'dev_user',
                        email: 'dev@example.com',
                        fullName: 'Dev Confirmed',
                        password: fakeHash
                    });
                }
            }));

            try {
                const res = createMockRes();
                await loginUserController({
                    body: { email: 'dev@example.com', password: 'Password@123' }
                }, res);
                assert.equal(res.statusCode, 200);
                assert.equal(requestedProjection, '+password');
                assert.equal(res.body.user.fullName, 'Dev Confirmed');
                assert.equal(res.body.user.password, undefined);

                // getMeController never leaks password
                t.mock.method(userModel, 'findById', async () => ({
                    _id: new mongoose.Types.ObjectId(),
                    username: 'dev_user',
                    email: 'dev@example.com',
                    fullName: 'Dev Confirmed',
                    password: fakeHash
                }));
                const meRes = createMockRes();
                await getMeController({ user: { id: new mongoose.Types.ObjectId().toString() } }, meRes);
                assert.equal(meRes.statusCode, 200);
                assert.equal(meRes.body.user.fullName, 'Dev Confirmed');
                assert.equal(meRes.body.user.password, undefined);
            } finally {
                if (prevSecret === undefined) delete process.env.JWT_SECRET;
                else process.env.JWT_SECRET = prevSecret;
                if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
                else delete mongoose.connection.readyState;
            }
        });
    });

    describe('Disposable Local MongoDB Integration (Register, Login, Get-Me, Query Projection & Profile Update)', () => {
        const mongodPath = findLocalMongodBinary();
        let mongodProcess = null;
        let tempDbDir = null;
        let prevJwtSecret;
        let prevNodeEnv;

        before(async () => {
            if (!mongodPath) return;
            prevJwtSecret = process.env.JWT_SECRET;
            prevNodeEnv = process.env.NODE_ENV;
            process.env.JWT_SECRET = 'step4_disposable_mongodb_secret_32_characters_long';
            process.env.NODE_ENV = 'test';

            tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'careerai-step4-mongo-'));
            const port = await getFreePort();
            const uri = `mongodb://127.0.0.1:${port}/careerai_step4_test`;

            mongodProcess = spawn(mongodPath, [
                '--dbpath', tempDbDir,
                '--port', String(port),
                '--bind_ip', '127.0.0.1',
                '--quiet'
            ], { stdio: 'ignore' });

            await waitForMongoReady(`mongodb://127.0.0.1:${port}/admin`);
            await mongoose.connect(uri);
            await userModel.syncIndexes();
        });

        after(async () => {
            if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
            else process.env.JWT_SECRET = prevJwtSecret;
            if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevNodeEnv;

            try {
                if (mongoose.connection.readyState !== 0) {
                    await mongoose.disconnect();
                }
            } catch { /* ignore */ }

            if (mongodProcess && !mongodProcess.killed) {
                mongodProcess.kill();
                await new Promise((resolve) => mongodProcess.once('exit', resolve));
            }

            if (tempDbDir && fs.existsSync(tempDbDir)) {
                fs.rmSync(tempDbDir, { recursive: true, force: true });
            }
        });

        it('registers with and without fullName, excludes password from ordinary queries, logs in via +password, and preserves fullName on empty profile updates', async (t) => {
            if (!mongodPath) {
                t.skip('Local mongod binary unavailable; skipping disposable MongoDB integration test.');
                return;
            }

            // 1. Register user WITH confirmed fullName (leading/trailing spaces trimmed)
            const regWithName = await request(app)
                .post('/api/auth/register')
                .set('Origin', 'https://careerrai.vercel.app')
                .send({
                    username: 'aarav_dev',
                    email: 'aarav@example.com',
                    password: 'StrongPassword@123',
                    fullName: '   Aarav Patel   '
                });
            assert.equal(regWithName.status, 201);
            assert.equal(regWithName.body.user.fullName, 'Aarav Patel');
            assert.equal(regWithName.body.user.password, undefined);
            const aaravCookie = regWithName.headers['set-cookie'][0].split(';')[0];

            // 2. Ordinary Mongoose queries exclude password hash (select: false)
            const ordinaryFindOne = await userModel.findOne({ email: 'aarav@example.com' });
            assert.ok(ordinaryFindOne);
            assert.equal(ordinaryFindOne.password, undefined, 'Ordinary findOne must omit password');
            assert.equal(ordinaryFindOne.fullName, 'Aarav Patel');

            const ordinaryFindById = await userModel.findById(ordinaryFindOne._id);
            assert.equal(ordinaryFindById.password, undefined, 'Ordinary findById must omit password');

            // 3. Explicit +password retrieves hash
            const withPassword = await userModel.findOne({ email: 'aarav@example.com' }).select('+password');
            assert.equal(typeof withPassword.password, 'string');
            assert.ok(withPassword.password.startsWith('$2'));

            // 4. Login works with +password and response returns fullName without password
            const loginRes = await request(app)
                .post('/api/auth/login')
                .set('Origin', 'https://careerrai.vercel.app')
                .send({
                    email: 'aarav@example.com',
                    password: 'StrongPassword@123'
                });
            assert.equal(loginRes.status, 200);
            assert.equal(loginRes.body.user.fullName, 'Aarav Patel');
            assert.equal(loginRes.body.user.password, undefined);

            // 5. Wrong password still fails cleanly with generic message
            const badLoginRes = await request(app)
                .post('/api/auth/login')
                .set('Origin', 'https://careerrai.vercel.app')
                .send({
                    email: 'aarav@example.com',
                    password: 'WrongPassword@999'
                });
            assert.equal(badLoginRes.status, 400);
            assert.equal(badLoginRes.body.message, 'Invalid email or password');

            // 6. get-me returns fullName and omits password
            const meRes = await request(app)
                .get('/api/auth/get-me')
                .set('Origin', 'https://careerrai.vercel.app')
                .set('Cookie', aaravCookie);
            assert.equal(meRes.status, 200);
            assert.equal(meRes.body.user.fullName, 'Aarav Patel');
            assert.equal(meRes.body.user.password, undefined);

            // 7. Profile update with omitted/empty fullName does NOT overwrite existing fullName
            const afterEmptyUpdate = await userModel.findByIdAndUpdate(
                ordinaryFindOne._id,
                { $set: buildProfileUpdateFields({ fullName: '   ' }) },
                { returnDocument: 'after' }
            );
            assert.equal(afterEmptyUpdate.fullName, 'Aarav Patel');
            assert.equal(afterEmptyUpdate.password, undefined);

            // 8. Register / authenticate legacy user WITHOUT fullName (missing in DB, never fabricated)
            const regNoName = await request(app)
                .post('/api/auth/register')
                .set('Origin', 'https://careerrai.vercel.app')
                .send({
                    username: 'handle_only',
                    email: 'handle.only@example.com',
                    password: 'LegacyPassword@123'
                });
            assert.equal(regNoName.status, 201);
            assert.equal(regNoName.body.user.fullName, null);
            assert.equal(regNoName.body.user.password, undefined);

            const legacyDbUser = await userModel.findOne({ email: 'handle.only@example.com' });
            assert.equal(legacyDbUser.fullName, undefined);
            assert.equal(legacyDbUser.password, undefined);

            const legacyLogin = await request(app)
                .post('/api/auth/login')
                .set('Origin', 'https://careerrai.vercel.app')
                .send({
                    email: 'handle.only@example.com',
                    password: 'LegacyPassword@123'
                });
            assert.equal(legacyLogin.status, 200);
            assert.equal(legacyLogin.body.user.fullName, null);
            assert.equal(legacyLogin.body.user.password, undefined);
        });
    });
});
