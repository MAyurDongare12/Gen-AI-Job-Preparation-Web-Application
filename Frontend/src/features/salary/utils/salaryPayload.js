import {
    calculateCompensationBreakdown,
    CURRENCY_CONFIG,
    DEFAULT_CURRENCY,
    normalizeCurrency
} from './salaryCompensation.js';

function parseOptionalNonNegativeField(rawValue, label) {
    if (rawValue === undefined || rawValue === null) {
        return { valid: true, value: 0 };
    }
    const trimmed = String(rawValue).trim();
    if (trimmed === '') {
        return { valid: true, value: 0 };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return {
            valid: false,
            error: `${label} must be 0 or greater when provided.`
        };
    }
    return { valid: true, value: parsed };
}

/**
 * Validates and builds the Salary War Room API payload without coercing
 * a blank Years of Experience (YOE) input to numeric 0 or mixing currencies.
 */
export function buildSalaryNegotiationPayload({
    currency = DEFAULT_CURRENCY,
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
    const normalizedCurrency = normalizeCurrency(currency, null);
    if (!normalizedCurrency) {
        return {
            valid: false,
            error: 'Please select a supported compensation currency (INR or USD).',
            payload: null
        };
    }

    const cleanRole = String(role || '').trim();
    const trimmedBase = base === undefined || base === null ? '' : String(base).trim();
    const numericBase = trimmedBase === '' ? NaN : Number(trimmedBase);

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

    const bonusResult = parseOptionalNonNegativeField(bonus, 'Annual Performance Bonus (%)');
    if (!bonusResult.valid) {
        return { valid: false, error: bonusResult.error, payload: null };
    }
    if (bonusResult.value > 500) {
        return {
            valid: false,
            error: 'Annual Performance Bonus (%) looks too high. Enter a percentage between 0 and 500.',
            payload: null
        };
    }

    const equityResult = parseOptionalNonNegativeField(equity, 'Annualized Equity / RSU Value');
    if (!equityResult.valid) {
        return { valid: false, error: equityResult.error, payload: null };
    }

    const signonResult = parseOptionalNonNegativeField(signon, 'One-Time Joining Bonus');
    if (!signonResult.valid) {
        return { valid: false, error: signonResult.error, payload: null };
    }

    const breakdown = calculateCompensationBreakdown({
        base: numericBase,
        bonusPercent: bonusResult.value,
        equity: equityResult.value,
        signon: signonResult.value
    });

    const currencyName = CURRENCY_CONFIG[normalizedCurrency].name;
    const cleanMessage = String(userMessage || '').trim() ||
        `I would love to explore if we can improve the ${currencyName} base salary or one-time joining bonus to better align with the role scope.`;

    return {
        valid: true,
        error: null,
        breakdown,
        payload: {
            currency: normalizedCurrency,
            role: cleanRole,
            location: String(location || '').trim(),
            yoe: parsedYoe,
            currentOffer: {
                base: breakdown.baseSalary,
                bonus: breakdown.bonusPercent,
                equity: breakdown.annualizedEquity,
                signon: breakdown.joiningBonus
            },
            userMessage: cleanMessage,
            history: Array.isArray(history) ? history : [],
            candidateName: String(candidateName || '').trim()
        }
    };
}
