const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const upload = require('../src/middlewares/file.middleware');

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
