export const SALARY_CURRENCY_STORAGE_KEY = 'careerai_salary_currency';
export const DEFAULT_CURRENCY = 'INR';
export const SUPPORTED_CURRENCIES = ['INR', 'USD'];

export const CURRENCY_CONFIG = {
    INR: {
        code: 'INR',
        symbol: '₹',
        label: 'INR (₹)',
        name: 'Indian Rupee',
        locale: 'en-IN',
        locationPlaceholder: 'e.g. Bengaluru, Mumbai, Hyderabad, Remote',
        rolePlaceholder: 'e.g. Senior Backend Engineer',
        basePlaceholder: 'e.g. 800000',
        baseStep: 50000,
        bonusPlaceholder: 'e.g. 10',
        equityPlaceholder: 'e.g. 100000',
        equityStep: 25000,
        signonPlaceholder: 'e.g. 100000',
        signonStep: 25000,
        counterPlaceholder: 'e.g. Given my distributed systems track record and active interview loops, could we revisit base salary toward ₹10,00,000 per year or add a ₹1,50,000 one-time joining bonus?',
        exampleSummary: 'e.g. ₹8,00,000',
        presets: [
            'Ask for a ₹1,50,000 higher annual base salary aligned with scope and responsibilities.',
            'Propose balancing a slightly lower base with higher annualized equity/RSU allocation.',
            'Request a one-time joining bonus to bridge the Year-1 gap without changing fixed base bands.',
            'Politely share timeline constraints from active final-round interview loops.'
        ]
    },
    USD: {
        code: 'USD',
        symbol: '$',
        label: 'USD ($)',
        name: 'US Dollar',
        locale: 'en-US',
        locationPlaceholder: 'e.g. San Francisco, NYC, Seattle, Remote',
        rolePlaceholder: 'e.g. Senior Full Stack Engineer',
        basePlaceholder: 'e.g. 140000',
        baseStep: 5000,
        bonusPlaceholder: 'e.g. 10',
        equityPlaceholder: 'e.g. 25000',
        equityStep: 5000,
        signonPlaceholder: 'e.g. 15000',
        signonStep: 2500,
        counterPlaceholder: 'e.g. Given my leadership in distributed systems and competing loops, could we discuss bringing base salary to $165,000 or adding a $20,000 joining bonus?',
        exampleSummary: 'e.g. $140,000',
        presets: [
            'Ask for a $15,000 higher annual base salary aligned with scope and responsibilities.',
            'Propose trading lower base salary flexibility for higher annualized equity/RSU allocation.',
            'Request a one-time joining bonus to bridge the Year-1 gap without changing fixed base bands.',
            'Politely share timeline constraints from active final-round interview loops.'
        ]
    }
};

export function roundMoney(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function hasEnteredMonetaryValues({ base = '', equity = '', signon = '' } = {}) {
    return [base, equity, signon].some((val) => val !== undefined && val !== null && String(val).trim() !== '');
}

export function normalizeCurrency(currency, fallback = DEFAULT_CURRENCY) {
    if (currency === undefined || currency === null || String(currency).trim() === '') {
        return SUPPORTED_CURRENCIES.includes(fallback) ? fallback : DEFAULT_CURRENCY;
    }
    const upper = String(currency).trim().toUpperCase();
    return SUPPORTED_CURRENCIES.includes(upper) ? upper : null;
}

export function getStoredCurrencyPreference(storage) {
    const targetStorage = storage ?? (typeof window !== 'undefined' ? (() => {
        try { return window.localStorage; } catch { return null; }
    })() : null);

    try {
        const raw = targetStorage?.getItem(SALARY_CURRENCY_STORAGE_KEY);
        const normalized = normalizeCurrency(raw, DEFAULT_CURRENCY);
        return normalized || DEFAULT_CURRENCY;
    } catch {
        return DEFAULT_CURRENCY;
    }
}

export function saveCurrencyPreference(currency, storage) {
    const normalized = normalizeCurrency(currency, DEFAULT_CURRENCY);
    if (!normalized) return DEFAULT_CURRENCY;
    const targetStorage = storage ?? (typeof window !== 'undefined' ? (() => {
        try { return window.localStorage; } catch { return null; }
    })() : null);

    try {
        targetStorage?.setItem(SALARY_CURRENCY_STORAGE_KEY, normalized);
    } catch {
        // Ignore unavailable or quota-limited storage
    }
    return normalized;
}

/**
 * Deterministic compensation breakdown using precise underlying numbers.
 * - Annual Bonus = Base Salary * Bonus (%) / 100
 * - Recurring Annual Compensation = Base Salary + Annual Bonus + Annualized Equity
 * - First-Year Total Compensation = Recurring Annual Compensation + One-Time Joining Bonus
 */
export function calculateCompensationBreakdown({
    base = 0,
    bonusPercent = 0,
    equity = 0,
    signon = 0
} = {}) {
    const safeBase = Number.isFinite(Number(base)) && Number(base) > 0 ? roundMoney(Number(base)) : 0;
    const safeBonusPct = Number.isFinite(Number(bonusPercent)) && Number(bonusPercent) >= 0 ? Number(bonusPercent) : 0;
    const safeEquity = Number.isFinite(Number(equity)) && Number(equity) >= 0 ? roundMoney(Number(equity)) : 0;
    const safeSignon = Number.isFinite(Number(signon)) && Number(signon) >= 0 ? roundMoney(Number(signon)) : 0;

    const annualBonus = roundMoney((safeBase * safeBonusPct) / 100);
    const recurringAnnualComp = roundMoney(safeBase + annualBonus + safeEquity);
    const firstYearTotalComp = roundMoney(recurringAnnualComp + safeSignon);
    const hasVariableOrEquity = annualBonus > 0 || safeEquity > 0;

    return {
        baseSalary: safeBase,
        bonusPercent: safeBonusPct,
        annualBonus,
        annualizedEquity: safeEquity,
        joiningBonus: safeSignon,
        recurringAnnualComp,
        firstYearTotalComp,
        hasVariableOrEquity
    };
}

function formatTrimmedDecimal(value, maxDecimals = 2) {
    const fixed = value.toFixed(maxDecimals);
    return fixed.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

export function formatCurrencyAmount(amount, currency = DEFAULT_CURRENCY) {
    const code = normalizeCurrency(currency, DEFAULT_CURRENCY) || DEFAULT_CURRENCY;
    const cfg = CURRENCY_CONFIG[code];
    const numeric = Number(amount);
    if (!Number.isFinite(numeric)) {
        return `${cfg.symbol}0`;
    }

    const rounded = roundMoney(numeric);
    const isNegative = rounded < 0;
    const absVal = Math.abs(rounded);
    const hasFraction = Math.abs(absVal - Math.round(absVal)) > 1e-6;

    const formattedNumber = new Intl.NumberFormat(cfg.locale, {
        minimumFractionDigits: hasFraction ? 2 : 0,
        maximumFractionDigits: hasFraction ? 2 : 0
    }).format(absVal);

    return `${isNegative ? '-' : ''}${cfg.symbol}${formattedNumber}`;
}

/**
 * Formats amounts using Indian Lakh / Crore conventions for INR
 * and concise K / M notation for USD.
 */
export function formatCompactCurrencyAmount(amount, currency = DEFAULT_CURRENCY, { annualSuffix = '' } = {}) {
    const code = normalizeCurrency(currency, DEFAULT_CURRENCY) || DEFAULT_CURRENCY;
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric === 0) {
        return `${formatCurrencyAmount(0, code)}${annualSuffix ? ` ${annualSuffix}` : ''}`;
    }

    const absVal = Math.abs(roundMoney(numeric));
    const sign = numeric < 0 ? '-' : '';
    const suffix = annualSuffix ? ` ${annualSuffix}` : '';

    if (code === 'INR') {
        if (absVal >= 10000000) {
            const crores = absVal / 10000000;
            return `${sign}₹${formatTrimmedDecimal(crores, 2)} Cr${suffix}`;
        }
        if (absVal >= 100000) {
            const lakhs = absVal / 100000;
            return `${sign}₹${formatTrimmedDecimal(lakhs, 2)} ${annualSuffix === 'LPA' ? 'LPA' : 'lakh'}${annualSuffix && annualSuffix !== 'LPA' ? ` ${annualSuffix}` : ''}`;
        }
        return `${formatCurrencyAmount(numeric, 'INR')}${suffix}`;
    }

    if (absVal >= 1000000) {
        const millions = absVal / 1000000;
        return `${sign}$${formatTrimmedDecimal(millions, 2)}M${suffix}`;
    }
    if (absVal >= 1000) {
        const thousands = absVal / 1000;
        return `${sign}$${formatTrimmedDecimal(thousands, 1)}k${suffix}`;
    }
    return `${formatCurrencyAmount(numeric, 'USD')}${suffix}`;
}
