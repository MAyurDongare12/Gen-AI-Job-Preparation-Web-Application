const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwtSecret');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const { generatePdfFromHtml } = require('../src/services/ai.service');
const pdfWorker = require('../src/workers/pdfParse.worker');
const {
    PDF_PARSE_TIMEOUT_MS,
    PdfParseTimeoutError,
    parsePdfBufferWithTimeout
} = pdfWorker;

describe('Phase 2.65 Step 3B: Worker-Isolated PDF Parsing Timeout Suite', () => {
    it('parses valid PDF inside worker thread without mutating caller buffer', async () => {
        assert.equal(PDF_PARSE_TIMEOUT_MS, 10000);

        const validPdfBuffer = await generatePdfFromHtml(
            '<!DOCTYPE html><html><body><h1>Alice Candidate</h1><p>Backend Engineer - Node.js and PostgreSQL</p></body></html>'
        );
        const originalSnapshot = Buffer.from(validPdfBuffer);

        const parsed = await parsePdfBufferWithTimeout(validPdfBuffer);
        assert.equal(typeof parsed.text, 'string');
        assert.match(parsed.text, /Alice Candidate/);
        assert.match(parsed.text, /Backend Engineer/);
        assert.equal(validPdfBuffer.equals(originalSnapshot), true, 'Caller buffer must remain intact after worker transfer');
    });

    it('rejects malformed or corrupted PDF buffers with a controlled parse error', async () => {
        const corruptPdf = Buffer.from('%PDF-1.4\n%%%CORRUPTED_BINARY_STREAM_NO_XREF%%%\n%%EOF');
        await assert.rejects(
            () => parsePdfBufferWithTimeout(corruptPdf),
            (err) => {
                assert.ok(err instanceof Error);
                assert.notEqual(err.code, 'PDF_PARSE_TIMEOUT');
                return true;
            }
        );

        await assert.rejects(
            () => parsePdfBufferWithTimeout(null),
            /Invalid PDF buffer/
        );
    });

    it('terminates a CPU-stalled worker cleanly on timeout without blocking the main event loop', async () => {
        const tmpWorkerPath = path.join(os.tmpdir(), `careerai_stalled_pdf_${Date.now()}_${process.pid}.cjs`);
        fs.writeFileSync(tmpWorkerPath, 'while (true) {}\n', 'utf8');

        let eventLoopTicks = 0;
        const tickInterval = setInterval(() => {
            eventLoopTicks += 1;
        }, 10);

        const startedAt = Date.now();
        try {
            await assert.rejects(
                () => parsePdfBufferWithTimeout(Buffer.from('%PDF-1.4\n%%EOF'), {
                    timeoutMs: 80,
                    _workerPath: tmpWorkerPath
                }),
                (err) => {
                    assert.equal(err instanceof PdfParseTimeoutError, true);
                    assert.equal(err.code, 'PDF_PARSE_TIMEOUT');
                    assert.equal(err.status, 408);
                    return true;
                }
            );
            const elapsed = Date.now() - startedAt;
            assert.ok(elapsed < 1000, `Expected worker termination within timeout window, took ${elapsed}ms`);
            assert.ok(eventLoopTicks >= 2, `Expected main event loop to stay responsive during worker CPU loop (ticks=${eventLoopTicks})`);
        } finally {
            clearInterval(tickInterval);
            try { fs.unlinkSync(tmpWorkerPath); } catch (_) { /* ignore */ }
        }
    });

    it('handles unexpected worker crash or premature exit cleanly without hanging', async () => {
        const tmpCrashWorkerPath = path.join(os.tmpdir(), `careerai_crash_pdf_${Date.now()}_${process.pid}.cjs`);
        fs.writeFileSync(tmpCrashWorkerPath, 'process.exit(2);\n', 'utf8');

        try {
            await assert.rejects(
                () => parsePdfBufferWithTimeout(Buffer.from('%PDF-1.4\n%%EOF'), {
                    timeoutMs: 2000,
                    _workerPath: tmpCrashWorkerPath
                }),
                /exited unexpectedly with code 2/
            );
        } finally {
            try { fs.unlinkSync(tmpCrashWorkerPath); } catch (_) { /* ignore */ }
        }
    });

    it('rejects malformed uploaded PDF on POST /api/interview with HTTP 400 and never uses partial text', async (t) => {
        const prevSecret = process.env.JWT_SECRET;
        process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_step3_worker_jwt_secret_at_least_32_chars';
        const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
        Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
        t.mock.method(tokenBlacklistModel, 'findOne', async () => null);

        const token = jwt.sign({ id: new mongoose.Types.ObjectId().toString() }, getJwtSecret(), {
            expiresIn: '1h',
            algorithm: 'HS256'
        });

        try {
            const corruptPdf = Buffer.from('%PDF-1.4\n0 0 obj\n<< /Broken true >>\n%%EOF');
            const res = await request(app)
                .post('/api/interview')
                .set('Origin', 'https://careerrai.vercel.app')
                .set('X-Requested-With', 'XMLHttpRequest')
                .set('Cookie', `token=${token}`)
                .attach('resume', corruptPdf, { filename: 'corrupt.pdf', contentType: 'application/pdf' })
                .field('jobDescription', 'Senior Backend Engineer');

            assert.equal(res.status, 400);
            assert.match(res.body.message, /Failed to parse the uploaded resume PDF/i);

            // Timed-out worker parse returns controlled HTTP 408 without partial/fabricated text
            t.mock.method(pdfWorker, 'parsePdfBufferWithTimeout', async () => {
                throw new PdfParseTimeoutError('Resume PDF parsing timed out after 10s.');
            });
            const validHeaderPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
            const timeoutRes = await request(app)
                .post('/api/interview')
                .set('Origin', 'https://careerrai.vercel.app')
                .set('X-Requested-With', 'XMLHttpRequest')
                .set('Cookie', `token=${token}`)
                .attach('resume', validHeaderPdf, { filename: 'slow.pdf', contentType: 'application/pdf' })
                .field('jobDescription', 'Senior Backend Engineer');

            assert.equal(timeoutRes.status, 408);
            assert.match(timeoutRes.body.message, /timed out/i);
        } finally {
            if (prevSecret === undefined) delete process.env.JWT_SECRET;
            else process.env.JWT_SECRET = prevSecret;
            if (origReadyDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
            else delete mongoose.connection.readyState;
        }
    });
});
