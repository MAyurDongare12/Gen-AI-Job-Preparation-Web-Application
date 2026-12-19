const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parseAiJsonResponse, withRetry } = require('../src/services/ai.service');

describe('AI Resilience & Schema Parsing Suite', () => {
    describe('parseAiJsonResponse', () => {
        it('parses pure JSON string correctly', () => {
            const raw = '{"title": "Senior Frontend Engineer", "matchScore": 88}';
            const parsed = parseAiJsonResponse(raw);
            assert.deepEqual(parsed, { title: "Senior Frontend Engineer", matchScore: 88 });
        });

        it('strips Markdown code fences ```json ... ``` and parses correctly', () => {
            const raw = '```json\n{\n  "title": "Backend Architect",\n  "skills": ["Node.js", "MongoDB"]\n}\n```';
            const parsed = parseAiJsonResponse(raw);
            assert.equal(parsed.title, "Backend Architect");
            assert.deepEqual(parsed.skills, ["Node.js", "MongoDB"]);
        });

        it('extracts embedded JSON when wrapped in conversational preamble', () => {
            const raw = 'Certainly! Here is the requested structured assessment:\n\n{"score": 95, "status": "approved"}\n\nHope this helps!';
            const parsed = parseAiJsonResponse(raw);
            assert.equal(parsed.score, 95);
            assert.equal(parsed.status, "approved");
        });

        it('returns fallback value on unparseable garbage input without throwing', () => {
            const raw = 'This is pure text with no JSON brackets whatsoever.';
            const fallback = { fallback: true };
            const parsed = parseAiJsonResponse(raw, fallback);
            assert.deepEqual(parsed, fallback);
        });

        it('handles null, undefined, or empty inputs gracefully', () => {
            assert.equal(parseAiJsonResponse(null), null);
            assert.equal(parseAiJsonResponse(''), null);
            assert.equal(parseAiJsonResponse(undefined, 'default'), 'default');
        });
    });

    describe('withRetry Transient Error Backoff', () => {
        it('executes successfully on first attempt without retrying', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                return 'success';
            }, 3, 10);

            assert.equal(result, 'success');
            assert.equal(calls, 1);
        });

        it('retries on 503 Service Unavailable and succeeds on subsequent attempt', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                if (calls < 2) {
                    const err = new Error('Service Unavailable');
                    err.status = 503;
                    throw err;
                }
                return 'recovered';
            }, 3, 10);

            assert.equal(result, 'recovered');
            assert.equal(calls, 2);
        });

        it('retries on 429 / RESOURCE_EXHAUSTED errors', async () => {
            let calls = 0;
            const result = await withRetry(async () => {
                calls++;
                if (calls < 3) {
                    const err = new Error('RESOURCE_EXHAUSTED: Rate limit exceeded');
                    throw err;
                }
                return 'rate_limit_recovered';
            }, 3, 10);

            assert.equal(result, 'rate_limit_recovered');
            assert.equal(calls, 3);
        });

        it('fails fast on 400 Bad Request without retrying', async () => {
            let calls = 0;
            await assert.rejects(
                async () => {
                    await withRetry(async () => {
                        calls++;
                        const err = new Error('Bad Request: Invalid prompt payload');
                        err.status = 400;
                        throw err;
                    }, 3, 10);
                },
                (err) => {
                    assert.equal(err.status, 400);
                    return true;
                }
            );

            // Exactly 1 attempt should have been made for 400 error
            assert.equal(calls, 1);
        });
    });
});
