/**
 * Validates and builds the Salary War Room API payload without coercing
 * a blank Years of Experience (YOE) input to numeric 0.
 */
export function buildSalaryNegotiationPayload({
    role = '',
    location = '',
    yoe = '',
    base = '',
    bonus = '',
    equity = '',
    signon = '',
    userMessage = '',
    history = [],
    candidateName = ''
}) {
    const cleanRole = String(role || '').trim();
    const numericBase = Number(base);

    if (!cleanRole || !Number.isFinite(numericBase) || numericBase <= 0) {
        return {
            valid: false,
            error: 'Please enter your Target Role Title and Base Salary before running the simulation.',
            payload: null
        };
    }

    const trimmedYoe = yoe === undefined || yoe === null ? '' : String(yoe).trim();
    let parsedYoe = null;
    if (trimmedYoe !== '') {
        const numericYoe = Number(trimmedYoe);
        if (!Number.isFinite(numericYoe) || numericYoe < 0) {
            return {
                valid: false,
                error: 'Years of Experience (YOE) must be 0 or greater when provided.',
                payload: null
            };
        }
        parsedYoe = numericYoe;
    }

    const cleanMessage = String(userMessage || '').trim() ||
        'I would love to explore if we can bridge the gap on base salary and sign-on bonus to reflect current market rates.';

    return {
        valid: true,
        error: null,
        payload: {
            role: cleanRole,
            location: String(location || '').trim(),
            yoe: parsedYoe,
            currentOffer: {
                base: numericBase,
                bonus: Number(bonus) || 0,
                equity: Number(equity) || 0,
                signon: Number(signon) || 0
            },
            userMessage: cleanMessage,
            history: Array.isArray(history) ? history : [],
            candidateName: String(candidateName || '').trim()
        }
    };
}
