const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const pdfParse = require('pdf-parse');

const PDF_PARSE_TIMEOUT_MS = 10000;

class PdfParseTimeoutError extends Error {
    constructor(message = 'PDF parsing timed out.') {
        super(message);
        this.name = 'PdfParseTimeoutError';
        this.code = 'PDF_PARSE_TIMEOUT';
        this.status = 408;
        this.statusCode = 408;
    }
}

if (!isMainThread) {
    (async () => {
        try {
            if (!workerData || !workerData.pdfBytes) {
                throw new Error('Invalid PDF buffer payload received by worker.');
            }
            const pdfBuffer = Buffer.from(workerData.pdfBytes);
            const parsed = await pdfParse(pdfBuffer);
            const text = typeof parsed?.text === 'string' ? parsed.text : '';
            parentPort.postMessage({ ok: true, text });
        } catch (err) {
            parentPort.postMessage({
                ok: false,
                error: {
                    name: err?.name || 'Error',
                    message: err?.message || 'Failed to parse PDF document.',
                    status: Number.isInteger(err?.status) ? err.status : 400
                }
            });
        }
    })();
}

/**
 * Parses a PDF buffer inside an isolated Node worker thread bounded by a strict
 * execution timeout. When the deadline expires, `worker.terminate()` stops the
 * worker thread so stalled or pathological PDFs cannot continue consuming CPU.
 */
async function parsePdfBufferWithTimeout(buffer, options = {}) {
    if (!buffer || (!Buffer.isBuffer(buffer) && !ArrayBuffer.isView(buffer))) {
        const invalidErr = new Error('Invalid PDF buffer.');
        invalidErr.status = 400;
        throw invalidErr;
    }

    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : PDF_PARSE_TIMEOUT_MS;
    const workerPath = options._workerPath || __filename;

    // Copy into a dedicated owned buffer so transferList detaches only the copy
    // and never mutates or detaches the caller's Express/Multer buffer.
    const sourceView = Buffer.isBuffer(buffer)
        ? buffer
        : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const ownedCopy = new Uint8Array(sourceView.byteLength);
    ownedCopy.set(sourceView);

    const payload = {
        pdfBytes: ownedCopy,
        ...(options._workerData && typeof options._workerData === 'object' ? options._workerData : {})
    };

    return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        let worker;

        const cleanupTimer = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        };

        const resolveOnce = (value) => {
            if (settled) return;
            settled = true;
            cleanupTimer();
            resolve(value);
        };

        const rejectOnce = (err) => {
            if (settled) return;
            settled = true;
            cleanupTimer();
            reject(err);
        };

        try {
            worker = new Worker(workerPath, {
                workerData: payload,
                transferList: [ownedCopy.buffer]
            });
        } catch (spawnErr) {
            rejectOnce(spawnErr);
            return;
        }

        timer = setTimeout(async () => {
            if (settled) return;
            settled = true;
            cleanupTimer();
            try {
                await worker.terminate();
            } catch (_) {
                // Ignore worker termination cleanup errors after deadline expiry
            }
            reject(new PdfParseTimeoutError(
                `Resume PDF parsing timed out after ${Math.round(timeoutMs / 1000)}s.`
            ));
        }, timeoutMs);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }

        worker.once('message', (msg) => {
            if (msg && msg.ok === true) {
                resolveOnce({ text: typeof msg.text === 'string' ? msg.text : '' });
            } else {
                const errInfo = msg?.error || {};
                const parseErr = new Error(errInfo.message || 'Failed to parse PDF document.');
                parseErr.name = errInfo.name || 'Error';
                parseErr.status = errInfo.status || 400;
                rejectOnce(parseErr);
            }
        });

        worker.once('error', (workerErr) => {
            rejectOnce(workerErr instanceof Error ? workerErr : new Error(String(workerErr)));
        });

        worker.once('exit', (exitCode) => {
            if (!settled) {
                rejectOnce(new Error(`PDF parser worker exited unexpectedly with code ${exitCode}.`));
            }
        });
    });
}

module.exports = {
    PDF_PARSE_TIMEOUT_MS,
    PdfParseTimeoutError,
    parsePdfBufferWithTimeout
};
