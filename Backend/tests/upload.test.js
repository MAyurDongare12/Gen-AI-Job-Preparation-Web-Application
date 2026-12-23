const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../src/app');
const upload = require('../src/middlewares/file.middleware');
const tokenBlacklistModel = require('../src/models/blacklist.model');
const { getJwtSecret, validateJwtSecret } = require('../src/config/jwtSecret');

describe('File Upload Security & Validation Suite', () => {
    const testApp = express();
    testApp.post('/test-upload', upload.single('resume'), (req, res) => {
        if (!req.file) {
            return res.status(400).json({ message: "No file uploaded" });
        }
        // Controller-level magic bytes check (%PDF)
        const buffer = req.file.buffer;
        if (!buffer || buffer.length < 5 || buffer.toString('utf8', 0, 4) !== '%PDF') {
            return res.status(400).json({
                message: "Invalid file format. The uploaded file is not a valid PDF document."
            });
        }
        res.status(200).json({
            filename: req.file.originalname,
            size: req.file.size,
            mimetype: req.file.mimetype
        });
    });

    // Multer error handling middleware
    testApp.use((err, req, res, next) => {
        res.status(err.status || 400).json({
            message: err.message || "File upload error",
            code: err.code
        });
    });

    it('accepts valid PDF with %PDF magic bytes and application/pdf MIME', async () => {
        const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<\n>>\nendobj\ntrailer\n<<\n>>\n%%EOF');
        const res = await request(testApp)
            .post('/test-upload')
            .attach('resume', validPdfBuffer, {
                filename: 'resume.pdf',
                contentType: 'application/pdf'
            });

        assert.equal(res.status, 200);
        assert.equal(res.body.filename, 'resume.pdf');
    });

    it('rejects DOCX file upload with clear error message', async () => {
        const dummyDocxBuffer = Buffer.from('PK\x03\x04MockDocxContent');
        const res = await request(testApp)
            .post('/test-upload')
            .attach('resume', dummyDocxBuffer, {
                filename: 'my_resume.docx',
                contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            });

        assert.equal(res.status, 400);
        assert.match(res.body.message, /Only text-based PDF documents \(\.pdf\) up to 5MB are supported/);
    });

    it('rejects text file renamed to .pdf by catching missing %PDF magic bytes', async () => {
        const fakePdfBuffer = Buffer.from('This is pure plain text pretending to be a PDF.');
        const res = await request(testApp)
            .post('/test-upload')
            .attach('resume', fakePdfBuffer, {
                filename: 'hacker.pdf',
                contentType: 'application/pdf'
            });

        assert.equal(res.status, 400);
        assert.equal(res.body.message, 'Invalid file format. The uploaded file is not a valid PDF document.');
    });

    it('rejects image files (.png, .jpg)', async () => {
        const pngBuffer = Buffer.from('\x89PNG\r\n\x1a\n');
        const res = await request(testApp)
            .post('/test-upload')
            .attach('resume', pngBuffer, {
                filename: 'photo.png',
                contentType: 'image/png'
            });

        assert.equal(res.status, 400);
        assert.match(res.body.message, /Only text-based PDF documents/);
    });

    it('enforces 5MB file size limit', async () => {
        // Create buffer exceeding 5MB (5MB + 10KB)
        const oversizedBuffer = Buffer.alloc(5 * 1024 * 1024 + 10240, '%PDF');
        const res = await request(testApp)
            .post('/test-upload')
            .attach('resume', oversizedBuffer, {
                filename: 'giant.pdf',
                contentType: 'application/pdf'
            });

        assert.equal(res.status, 400);
        assert.equal(res.body.code, 'LIMIT_FILE_SIZE');
    });
});

describe('Real Express App (/api/interview) Upload Error Mapping (Phase 2.65 Step 1)', () => {
    const createAuthCookie = (t) => {
        validateJwtSecret();
        t.mock.method(tokenBlacklistModel, 'findOne', async () => null);
        const token = jwt.sign(
            { id: new mongoose.Types.ObjectId().toString(), username: 'upload_qa' },
            getJwtSecret(),
            { expiresIn: '1h', algorithm: 'HS256' }
        );
        return `token=${token}`;
    };

    it('returns HTTP 413 JSON (not 500) on oversized PDF upload via real Backend/src/app.js', async (t) => {
        const cookie = createAuthCookie(t);
        const oversizedBuffer = Buffer.alloc(5 * 1024 * 1024 + 10240, '%PDF');

        const res = await request(app)
            .post('/api/interview')
            .set('Origin', 'https://careerrai.vercel.app')
            .set('X-Requested-With', 'XMLHttpRequest')
            .set('Cookie', cookie)
            .attach('resume', oversizedBuffer, {
                filename: 'oversized.pdf',
                contentType: 'application/pdf'
            });

        assert.equal(res.status, 413);
        assert.equal(res.headers['cache-control'], 'private, no-store');
        assert.equal(res.body.code, 'LIMIT_FILE_SIZE');
        assert.equal(res.body.error, 'Payload Too Large');
        assert.match(res.body.message, /5MB/i);
    });

    it('returns HTTP 400 JSON on unsupported file type via real Backend/src/app.js', async (t) => {
        const cookie = createAuthCookie(t);
        const docxBuffer = Buffer.from('PK\x03\x04MockDocxContent');

        const res = await request(app)
            .post('/api/interview')
            .set('Origin', 'https://careerrai.vercel.app')
            .set('X-Requested-With', 'XMLHttpRequest')
            .set('Cookie', cookie)
            .attach('resume', docxBuffer, {
                filename: 'resume.docx',
                contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            });

        assert.equal(res.status, 400);
        assert.equal(res.headers['cache-control'], 'private, no-store');
        assert.match(res.body.message, /Only text-based PDF documents/i);
    });

    it('returns HTTP 400 JSON on unexpected Multer upload field via real Backend/src/app.js', async (t) => {
        const cookie = createAuthCookie(t);
        const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

        const res = await request(app)
            .post('/api/interview')
            .set('Origin', 'https://careerrai.vercel.app')
            .set('X-Requested-With', 'XMLHttpRequest')
            .set('Cookie', cookie)
            .attach('wrongFieldName', validPdfBuffer, {
                filename: 'resume.pdf',
                contentType: 'application/pdf'
            });

        assert.equal(res.status, 400);
        assert.equal(res.headers['cache-control'], 'private, no-store');
        assert.equal(res.body.code, 'LIMIT_UNEXPECTED_FILE');
        assert.equal(res.body.error, 'Bad Request');
    });

    it('preserves generic HTTP 500 response for unexpected non-Multer errors in global error handler without leaking details', async () => {
        const layers = app.router?.stack || app._router?.stack || [];
        const errorLayer = layers.find((layer) => typeof layer.handle === 'function' && layer.handle.length === 4);
        assert.ok(errorLayer, 'Expected global 4-arg error handler on exported app');

        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            let statusCode = null;
            let jsonBody = null;
            const headers = {};
            errorLayer.handle(
                new Error('Simulated unexpected failure secret_internal_detail'),
                { originalUrl: '/api/interview' },
                {
                    setHeader(k, v) { headers[k.toLowerCase()] = v; },
                    status(c) { statusCode = c; return this; },
                    json(p) { jsonBody = p; return this; }
                },
                () => {}
            );
            assert.equal(statusCode, 500);
            assert.equal(headers['cache-control'], 'private, no-store');
            assert.equal(jsonBody.message, 'Internal Server Error');
            assert.equal(jsonBody.error, 'See server logs for details');
        } finally {
            process.env.NODE_ENV = prevEnv;
        }
    });
});
