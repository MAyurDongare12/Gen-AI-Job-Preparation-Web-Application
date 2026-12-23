const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { isAllowedOrigin } = require('./config/origins');
const { csrfProtection } = require('./middlewares/csrf.middleware');

const app = express();

// Trust reverse proxy (e.g. Render, Cloudflare) for accurate IP resolution in rate limiters
app.set('trust proxy', 1);

// HTTP Security Headers via Helmet
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: false // API serves JSON & streamed PDF binary; avoid header conflicts
}));

// API Cache-Control Defense: Ensure all API responses (including early rejections: CORS, CSRF, rate-limit, 404, errors) are never cached
app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
});

// Global request logging
app.use((req, res, next) => {
    console.log(`${req.method} ${req.url}`);
    next();
});

// Request body parsers with bounded payload sizes
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// Centralized CORS origin allowlist and credential support
app.use(cors({
    origin: (origin, callback) => {
        if (!origin || isAllowedOrigin(origin)) {
            callback(null, true);
        } else {
            callback(new Error(`CORS error: Origin ${origin} is not allowed.`));
        }
    },
    credentials: true,
    exposedHeaders: ['Content-Disposition']
}));

// State-changing request CSRF defense-in-depth
app.use(csrfProtection);

// Rate limiting configurations
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: "Too many requests from this IP, please try again in 15 minutes." }
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 25,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: "Too many authentication attempts. Please try again after 15 minutes." }
});

const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 40,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: "AI generation request limit reached for this window. Please wait a few moments." }
});

app.use(globalLimiter);

/* require all routes */
const authRouter = require('./routes/auth.routes');
const interviewRouter = require("./routes/interview.routes");

/* route mounts with specific limiters */
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/interview', aiLimiter, interviewRouter);

// Health check endpoint (liveness check — no secrets, env flags, or DB hostnames exposed)
app.get('/health', (req, res) => {
    const { getDbStatus } = require('./config/database');
    res.status(200).json({
        status: 'ok',
        time: new Date().toISOString(),
        db: getDbStatus(),
    });
});

// Global error handler middleware
app.use((err, req, res, next) => {
    console.error('❌ [Error]', err && err.message);
    if (req.originalUrl && req.originalUrl.startsWith('/api')) {
        res.setHeader('Cache-Control', 'private, no-store');
    }
    if (err && err.message && err.message.startsWith('CORS error')) {
        return res.status(403).json({
            message: err.message,
            error: "Forbidden by CORS policy"
        });
    }
    if (err instanceof multer.MulterError) {
        const isTooLarge = err.code === 'LIMIT_FILE_SIZE';
        const uploadStatus = isTooLarge ? 413 : 400;
        const uploadMessage = isTooLarge
            ? 'Uploaded resume PDF exceeds the 5MB maximum file size limit.'
            : (err.message || 'Invalid file upload request.');
        return res.status(uploadStatus).json({
            message: uploadMessage,
            code: err.code,
            error: isTooLarge ? 'Payload Too Large' : 'Bad Request'
        });
    }
    const statusCode = (err && (err.status || err.statusCode)) || 500;
    const isDev = process.env.NODE_ENV === 'development';
    const isClientError = statusCode >= 400 && statusCode < 500;
    res.status(statusCode).json({
        message: (isClientError || isDev) ? ((err && err.message) || 'Internal Server Error') : 'Internal Server Error',
        error: isDev ? ((err && err.message) || String(err)) : 'See server logs for details',
    });
});

module.exports = app;
