/**
 * Shared production-safe controller error response and structured logging helpers.
 * Never exposes internal exception messages, stack traces, database details, or tokens
 * outside development mode.
 */

function isDevelopmentEnv() {
    return process.env.NODE_ENV === 'development';
}

function logControllerError(contextLabel, error) {
    const safeSummary = {
        context: contextLabel,
        name: error?.name || 'Error',
        status: error?.status || error?.statusCode || undefined,
        code: error?.code || undefined,
        message: error?.message || String(error || 'Unknown error')
    };
    console.error(`❌ [${contextLabel}]`, safeSummary.name, safeSummary.message);
    if (isDevelopmentEnv() && error?.stack) {
        console.error(error.stack);
    }
}

function buildErrorPayload(publicMessage, error, options = {}) {
    const payload = {
        message: publicMessage
    };

    if (options.extra && typeof options.extra === 'object') {
        Object.assign(payload, options.extra);
    }

    if (isDevelopmentEnv()) {
        if (error?.message) {
            payload.error = error.message;
        }
        if (options.includeStack && error?.stack) {
            payload.details = error.stack;
        }
    }

    return payload;
}

function sendControllerError(res, statusCode, publicMessage, error, logContext, options = {}) {
    if (error) {
        logControllerError(logContext || publicMessage, error);
    }
    return res.status(statusCode).json(buildErrorPayload(publicMessage, error, options));
}

module.exports = {
    isDevelopmentEnv,
    logControllerError,
    buildErrorPayload,
    sendControllerError
};
