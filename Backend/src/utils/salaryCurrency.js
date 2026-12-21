const SUPPORTED_CURRENCIES = ['INR', 'USD'];

const CURRENCY_META = {
    INR: {
        code: 'INR',
        symbol: '₹',
        name: 'Indian Rupee',
        locale: 'en-IN'
    },
    USD: {
        code: 'USD',
        symbol: '$',
        name: 'US Dollar',
        locale: 'en-US'
    }
};

function roundMoney(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Normalizes and validates currency codes.
 * When omitted/blank by a legacy API client, returns defaultCurrency ('USD' for legacy backward compat).
 * Returns null if an explicit unsupported currency is provided.
 */
function normalizeOfferCurrency(currency, defaultCurrency = 'USD') {
    if (currency === undefined || currency === null || String(currency).trim() === '') {
        return SUPPORTED_CURRENCIES.includes(defaultCurrency) ? defaultCurrency : 'USD';
    }
    const upper = String(currency).trim().toUpperCase();
    return SUPPORTED_CURRENCIES.includes(upper) ? upper : null;
}

function validateNonNegativeNumber(rawValue, label, { requiredPositive = false, max = Infinity } = {}) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
        if (requiredPositive) {
            return { valid: false, error: `${label} is required and must be greater than 0.` };
        }
        return { valid: true, value: 0 };
    }

    const parsed = Number(String(rawValue).trim());
    if (!Number.isFinite(parsed) || parsed < 0 || (requiredPositive && parsed <= 0) || parsed > max) {
        return {
            valid: false,
            error: requiredPositive
                ? `${label} must be a valid positive number.`
                : `${label} must be a valid non-negative number.`
        };
    }

    return { valid: true, value: roundMoney(parsed) };
}

function computeOfferCompensation(currentOffer = {}) {
    const base = roundMoney(Math.max(0, Number(currentOffer.base) || 0));
    const bonusPercent = Math.max(0, Number(currentOffer.bonus) || 0);
    const annualizedEquity = roundMoney(Math.max(0, Number(currentOffer.equity) || 0));
    const joiningBonus = roundMoney(Math.max(0, Number(currentOffer.signon) || 0));

    const annualBonus = roundMoney((base * bonusPercent) / 100);
    const recurringAnnualComp = roundMoney(base + annualBonus + annualizedEquity);
    const firstYearTotalComp = roundMoney(recurringAnnualComp + joiningBonus);

    return {
        base,
        bonusPercent,
        annualBonus,
        annualizedEquity,
        joiningBonus,
        recurringAnnualComp,
        firstYearTotalComp
    };
}

function formatOfferMoney(amount, currency = 'USD') {
    const code = normalizeOfferCurrency(currency, 'USD') || 'USD';
    const meta = CURRENCY_META[code];
    const numeric = Number(amount);
    if (!Number.isFinite(numeric)) return `${meta.symbol}0`;

    const rounded = roundMoney(numeric);
    const isNegative = rounded < 0;
    const absVal = Math.abs(rounded);
    const hasFraction = Math.abs(absVal - Math.round(absVal)) > 1e-6;
    const formatted = new Intl.NumberFormat(meta.locale, {
        minimumFractionDigits: hasFraction ? 2 : 0,
        maximumFractionDigits: hasFraction ? 2 : 0
    }).format(absVal);

    return `${isNegative ? '-' : ''}${meta.symbol}${formatted}`;
}

function formatTrimmed(val) {
    return val.toFixed(2).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

function formatCompactOfferMoney(amount, currency = 'USD', { annualLpa = false } = {}) {
    const code = normalizeOfferCurrency(currency, 'USD') || 'USD';
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric === 0) return formatOfferMoney(0, code);

    const absVal = Math.abs(roundMoney(numeric));
    const sign = numeric < 0 ? '-' : '';
    if (code === 'INR') {
        if (absVal >= 10000000) {
            return `${sign}₹${formatTrimmed(absVal / 10000000)} Cr`;
        }
        if (absVal >= 100000) {
            return `${sign}₹${formatTrimmed(absVal / 100000)} ${annualLpa ? 'LPA' : 'lakh'}`;
        }
        return formatOfferMoney(numeric, 'INR');
    }

    if (absVal >= 1000000) {
        return `${sign}$${formatTrimmed(absVal / 1000000)}M`;
    }
    if (absVal >= 1000) {
        return `${sign}$${formatTrimmed(absVal / 1000)}k`;
    }
    return formatOfferMoney(numeric, 'USD');
}

module.exports = {
    SUPPORTED_CURRENCIES,
    CURRENCY_META,
    roundMoney,
    normalizeOfferCurrency,
    validateNonNegativeNumber,
    computeOfferCompensation,
    formatOfferMoney,
    formatCompactOfferMoney
};
