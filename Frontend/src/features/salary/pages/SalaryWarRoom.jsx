import React, { useState, useId, useRef, useEffect, useCallback } from 'react';
import { simulateSalaryNegotiationApi } from '../../interview/services/interview.api';
import { useAuth } from '../../auth/hooks/useAuth';
import FallbackNotice from '../../../components/FallbackNotice';
import { buildSalaryNegotiationPayload } from '../utils/salaryPayload';
import {
    CURRENCY_CONFIG,
    DEFAULT_CURRENCY,
    SUPPORTED_CURRENCIES,
    calculateCompensationBreakdown,
    formatCompactCurrencyAmount,
    formatCurrencyAmount,
    getStoredCurrencyPreference,
    hasEnteredMonetaryValues,
    normalizeCurrency,
    saveCurrencyPreference
} from '../utils/salaryCompensation';
import '../style/SalaryWarRoom.scss';

function InfoTooltip({ title, children }) {
    const [isOpen, setIsOpen] = useState(false);
    const panelId = useId();

    return (
        <span className="field-tooltip">
            <button
                type="button"
                className="field-tooltip__trigger"
                aria-label={title}
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setIsOpen((prev) => !prev)}
                onKeyDown={(e) => {
                    if (e.key === 'Escape' && isOpen) {
                        e.stopPropagation();
                        setIsOpen(false);
                    }
                }}
            >
                <span aria-hidden="true">?</span>
            </button>
            {isOpen && (
                <div
                    id={panelId}
                    role="region"
                    aria-label={title}
                    className="field-tooltip__popover"
                >
                    <div className="field-tooltip__header">
                        <strong>{title}</strong>
                        <button
                            type="button"
                            className="field-tooltip__close"
                            aria-label={`Close ${title}`}
                            onClick={() => setIsOpen(false)}
                        >
                            &times;
                        </button>
                    </div>
                    <div className="field-tooltip__body">{children}</div>
                </div>
            )}
        </span>
    );
}

export default function SalaryWarRoom() {
    const { user } = useAuth();
    const [currency, setCurrency] = useState(() => getStoredCurrencyPreference());
    const [candidateName, setCandidateName] = useState(user?.fullName || '');
    const [role, setRole] = useState('');
    const [location, setLocation] = useState('');
    const [yoe, setYoe] = useState('');
    const [base, setBase] = useState('');
    const [bonus, setBonus] = useState('');
    const [equity, setEquity] = useState('');
    const [signon, setSignon] = useState('');

    const [userCounter, setUserCounter] = useState('');
    const [isSimulating, setIsSimulating] = useState(false);
    const [simulationData, setSimulationData] = useState(null);
    const [formError, setFormError] = useState(null);
    const [copiedEmail, setCopiedEmail] = useState(false);
    const [chatHistory, setChatHistory] = useState([]);
    const [pendingCurrencySwitch, setPendingCurrencySwitch] = useState(null);

    const currencyBtnRefs = useRef({});
    const confirmDialogRef = useRef(null);
    const confirmCancelBtnRef = useRef(null);
    const currencyDialogTitleId = useId();
    const currencyDialogDescId = useId();

    const currencyCfg = CURRENCY_CONFIG[currency] || CURRENCY_CONFIG[DEFAULT_CURRENCY];
    const breakdown = calculateCompensationBreakdown({
        base,
        bonusPercent: bonus,
        equity,
        signon
    });

    const resolvedCandidateName = (candidateName || user?.fullName || '').trim();

    const applyCurrencySwitch = useCallback((nextCurrency) => {
        const saved = saveCurrencyPreference(nextCurrency);
        setCurrency(saved);
        if (formError) setFormError(null);
    }, [formError]);

    const closeCurrencyDialog = useCallback((restoreTargetCode) => {
        const codeToFocus = restoreTargetCode || pendingCurrencySwitch || currency;
        setPendingCurrencySwitch(null);
        requestAnimationFrame(() => {
            currencyBtnRefs.current[codeToFocus]?.focus();
        });
    }, [pendingCurrencySwitch, currency]);

    const handleRequestCurrencyChange = (nextCurrency) => {
        const normalizedTarget = normalizeCurrency(nextCurrency, DEFAULT_CURRENCY);
        if (!normalizedTarget || normalizedTarget === currency) return;

        if (!hasEnteredMonetaryValues({ base, equity, signon })) {
            applyCurrencySwitch(normalizedTarget);
            return;
        }

        setPendingCurrencySwitch(normalizedTarget);
    };

    const handleConfirmCurrencySwitch = () => {
        if (!pendingCurrencySwitch) return;
        const target = pendingCurrencySwitch;
        applyCurrencySwitch(target);
        setPendingCurrencySwitch(null);
        requestAnimationFrame(() => {
            currencyBtnRefs.current[target]?.focus();
        });
    };

    useEffect(() => {
        if (!pendingCurrencySwitch) return;

        const focusTimer = requestAnimationFrame(() => {
            confirmCancelBtnRef.current?.focus();
        });

        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                closeCurrencyDialog(pendingCurrencySwitch);
                return;
            }
            if (e.key !== 'Tab' || !confirmDialogRef.current) return;

            const focusable = Array.from(
                confirmDialogRef.current.querySelectorAll(
                    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                )
            );
            if (focusable.length === 0) return;

            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && (document.activeElement === first || !confirmDialogRef.current.contains(document.activeElement))) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && (document.activeElement === last || !confirmDialogRef.current.contains(document.activeElement))) {
                e.preventDefault();
                first.focus();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => {
            cancelAnimationFrame(focusTimer);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [pendingCurrencySwitch, closeCurrencyDialog]);

    const personalizeDraftText = (text) => {
        if (!text) return '';
        return resolvedCandidateName ? text.replace(/\[Your Name\]/gi, resolvedCandidateName) : text;
    };

    const handleRunSimulation = async (customMessage) => {
        const built = buildSalaryNegotiationPayload({
            currency,
            role,
            location,
            yoe,
            base,
            bonus,
            equity,
            signon,
            userMessage: customMessage || userCounter,
            history: chatHistory,
            candidateName: resolvedCandidateName
        });

        if (!built.valid) {
            setFormError(built.error);
            return;
        }
        setFormError(null);
        setIsSimulating(true);

        try {
            const res = await simulateSalaryNegotiationApi(built.payload);

            if (res && res.data) {
                setSimulationData(res.data);
                setChatHistory((prev) => [
                    ...prev,
                    {
                        candidate: built.payload.userMessage,
                        recruiter: res.data.recruiterResponse
                    }
                ]);
            }
        } catch (err) {
            console.error('Salary simulation error:', err);
            setFormError(err.response?.data?.message || 'Could not run salary simulation. Please check your connection.');
        } finally {
            setIsSimulating(false);
        }
    };

    const handleCopyEmail = () => {
        if (!simulationData?.counterOfferEmailDraft?.body) return;
        const subject = personalizeDraftText(simulationData.counterOfferEmailDraft.subject);
        const body = personalizeDraftText(simulationData.counterOfferEmailDraft.body);
        const text = `Subject: ${subject}\n\n${body}`;
        navigator.clipboard.writeText(text);
        setCopiedEmail(true);
        setTimeout(() => setCopiedEmail(false), 2200);
    };

    const mb = simulationData?.marketBenchmark;
    const resultCurrency = normalizeCurrency(mb?.currency, currency) || currency;
    const tactics = simulationData?.negotiationTactics;

    const recurringSubLabel = breakdown.baseSalary <= 0
        ? 'Enter fixed base salary above to calculate'
        : breakdown.hasVariableOrEquity
            ? currency === 'INR'
                ? `${formatCompactCurrencyAmount(breakdown.recurringAnnualComp, 'INR', { annualSuffix: 'LPA' })} recurring annual compensation (includes variable/equity, not guaranteed cash)`
                : 'Includes variable bonus and/or equity — not guaranteed cash'
            : currency === 'INR'
                ? `${formatCompactCurrencyAmount(breakdown.recurringAnnualComp, 'INR', { annualSuffix: 'LPA' })} recurring annual compensation (fixed cash only)`
                : 'Fixed annual cash compensation';

    const firstYearSubLabel = breakdown.baseSalary <= 0
        ? 'Recurring Annual + One-Time Joining Bonus'
        : currency === 'INR'
            ? `${formatCompactCurrencyAmount(breakdown.firstYearTotalComp, 'INR')} illustrative first-year compensation`
            : 'Recurring annual plus one-time joining bonus';

    return (
        <div className="salary-war-room-page">

            {/* ── Page Hero ── */}
            <div className="war-room-hero">
                <div className="hero-tag">
                    <span className="currency-badge-icon" aria-hidden="true">{currencyCfg.symbol}</span>
                    <span>EXECUTIVE COMPENSATION STUDIO</span>
                </div>
                <h1 className="hero-title">Salary Negotiation &amp; Counter-Offer War Room</h1>
                <p className="hero-desc">
                    Model Indian ({CURRENCY_CONFIG.INR.symbol} INR) and international ({CURRENCY_CONFIG.USD.symbol} USD) offers with crystal-clear recurring vs. Year-1 totals, test recruiter pushback, and inspect a Simulated Salary Reference Range.
                </p>
            </div>

            <div className="war-room-grid">

                {/* ── Left Column: Offer Configurator ── */}
                <div className="config-card">
                    <div className="config-card-top">
                        <h3 className="card-heading">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
                            Current Offer &amp; Role Details
                        </h3>

                        <div className="currency-selector-wrap">
                            <div className="currency-selector" role="group" aria-label="Compensation currency">
                                {SUPPORTED_CURRENCIES.map((code) => {
                                    const cfg = CURRENCY_CONFIG[code];
                                    const isActive = currency === code;
                                    return (
                                        <button
                                            key={code}
                                            ref={(el) => { currencyBtnRefs.current[code] = el; }}
                                            type="button"
                                            className={`currency-pill ${isActive ? 'currency-pill--active' : ''}`}
                                            aria-pressed={isActive}
                                            onClick={() => handleRequestCurrencyChange(code)}
                                        >
                                            {cfg.label}
                                        </button>
                                    );
                                })}
                            </div>
                            <span className="currency-note">
                                Amounts stay in {currencyCfg.code} ({currencyCfg.symbol}) with no silent FX conversion.
                            </span>
                        </div>
                    </div>

                    <div className="form-group">
                        <label htmlFor="salary-role">Target Role Title</label>
                        <input
                            id="salary-role"
                            name="role"
                            type="text"
                            value={role}
                            onChange={(e) => setRole(e.target.value)}
                            placeholder={currencyCfg.rolePlaceholder}
                        />
                    </div>

                    <div className="form-group">
                        <label htmlFor="salary-candidate-name">Your Name for Counter-Offer Draft (Optional)</label>
                        <input
                            id="salary-candidate-name"
                            name="candidateName"
                            type="text"
                            value={candidateName}
                            onChange={(e) => setCandidateName(e.target.value)}
                            placeholder="Leave blank to keep [Your Name] placeholder"
                        />
                    </div>

                    <div className="form-row">
                        <div className="form-group">
                            <label htmlFor="salary-location">Location / Tier</label>
                            <input
                                id="salary-location"
                                name="location"
                                type="text"
                                value={location}
                                onChange={(e) => setLocation(e.target.value)}
                                placeholder={currencyCfg.locationPlaceholder}
                            />
                        </div>

                        <div className="form-group">
                            <label htmlFor="salary-yoe">Years of Exp (YOE)</label>
                            <input
                                id="salary-yoe"
                                name="yoe"
                                type="number"
                                value={yoe}
                                onChange={(e) => setYoe(e.target.value)}
                                placeholder="Optional"
                                min="0"
                                max="40"
                            />
                            <span className="field-hint">Leave blank if unknown (never assumed as 0).</span>
                        </div>
                    </div>

                    <div className="form-divider" />

                    <div className="comp-header-row">
                        <h4 className="sub-heading">Compensation Breakdown ({currencyCfg.label})</h4>
                    </div>

                    {/* Section 1: Fixed Salary */}
                    <div className="comp-group comp-group--fixed">
                        <div className="comp-group__title">1. Fixed Annual Compensation</div>
                        <div className="form-group">
                            <div className="label-row">
                                <label htmlFor="salary-base">Base Salary (per year)</label>
                                <span className="unit-tag">{currencyCfg.symbol} / yr</span>
                            </div>
                            <input
                                id="salary-base"
                                name="base"
                                type="number"
                                value={base}
                                onChange={(e) => setBase(e.target.value)}
                                placeholder={currencyCfg.basePlaceholder}
                                min="0"
                                step={currencyCfg.baseStep}
                            />
                            <span className="field-hint">
                                Fixed annual salary offered by the employer, excluding variable bonuses and equity ({currencyCfg.exampleSummary}).
                            </span>
                        </div>
                    </div>

                    {/* Section 2: Variable & Equity */}
                    <div className="comp-group comp-group--variable">
                        <div className="comp-group__title">2. Variable Bonus &amp; Annualized Equity</div>
                        <div className="form-row">
                            <div className="form-group">
                                <div className="label-row">
                                    <label htmlFor="salary-bonus">Annual Performance Bonus (%)</label>
                                </div>
                                <input
                                    id="salary-bonus"
                                    name="bonus"
                                    type="number"
                                    value={bonus}
                                    onChange={(e) => setBonus(e.target.value)}
                                    placeholder={currencyCfg.bonusPlaceholder}
                                    min="0"
                                    step="1"
                                />
                                <span className="field-hint">
                                    Target % of base salary{breakdown.baseSalary > 0 ? ` = ${formatCurrencyAmount(breakdown.annualBonus, currency)}/yr` : ' (e.g. 10% = Base × 10 / 100)'}.
                                </span>
                            </div>

                            <div className="form-group">
                                <div className="label-row">
                                    <label htmlFor="salary-equity">Annualized Equity / RSU Value</label>
                                    <InfoTooltip title="About Annualized Equity / RSUs">
                                        <ul>
                                            <li><strong>RSU</strong> means Restricted Stock Unit (company shares).</li>
                                            <li>Equity is <strong>not guaranteed cash salary</strong>; market value can fluctuate.</li>
                                            <li>RSUs may vest over multiple years — enter only the <strong>1-year annualized value</strong> expected to vest each year, not the full grant.</li>
                                            <li><em>Example:</em> A {currency === 'INR' ? '₹4,00,000' : '$100,000'} grant vesting evenly over 4 years has an illustrative annualized value of {currency === 'INR' ? '₹1,00,000' : '$25,000'} (vesting schedules vary by employer).</li>
                                        </ul>
                                    </InfoTooltip>
                                </div>
                                <input
                                    id="salary-equity"
                                    name="equity"
                                    type="number"
                                    value={equity}
                                    onChange={(e) => setEquity(e.target.value)}
                                    placeholder={currencyCfg.equityPlaceholder}
                                    min="0"
                                    step={currencyCfg.equityStep}
                                />
                                <span className="field-hint">
                                    Estimated annual vesting value (not full multi-year grant).
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Section 3: One-Time Joining Bonus */}
                    <div className="comp-group comp-group--onetime">
                        <div className="comp-group__title">3. One-Time Compensation (Year 1 Only)</div>
                        <div className="form-group">
                            <div className="label-row">
                                <label htmlFor="salary-signon">One-Time Joining Bonus</label>
                                <InfoTooltip title="About One-Time Joining Bonus">
                                    <ul>
                                        <li>A one-time cash bonus paid when joining the company.</li>
                                        <li><strong>Not recurring annual compensation</strong> — added only to First-Year Total Compensation.</li>
                                        <li>Repayment or <strong>clawback conditions</strong> may apply if you depart early.</li>
                                    </ul>
                                </InfoTooltip>
                            </div>
                            <input
                                id="salary-signon"
                                name="signon"
                                type="number"
                                value={signon}
                                onChange={(e) => setSignon(e.target.value)}
                                placeholder={currencyCfg.signonPlaceholder}
                                min="0"
                                step={currencyCfg.signonStep}
                            />
                            <span className="field-hint">
                                One-time payment upon joining (excluded from recurring annual total).
                            </span>
                        </div>
                    </div>

                    {/* Live Compensation Summary Card */}
                    <div className="compensation-summary-card" aria-live="polite">
                        <div className="comp-summary-header">
                            <span>COMPENSATION SUMMARY ({currencyCfg.code})</span>
                        </div>

                        <div className="comp-breakdown-rows">
                            <div className="comp-row">
                                <span>Base Salary (Fixed)</span>
                                <strong>{formatCurrencyAmount(breakdown.baseSalary, currency)}</strong>
                            </div>
                            <div className="comp-row">
                                <span>Annual Performance Bonus ({breakdown.bonusPercent || 0}%)</span>
                                <strong>{formatCurrencyAmount(breakdown.annualBonus, currency)}</strong>
                            </div>
                            <div className="comp-row">
                                <span>Annualized Equity / RSUs</span>
                                <strong>{formatCurrencyAmount(breakdown.annualizedEquity, currency)}</strong>
                            </div>
                        </div>

                        <div className="comp-total-tier comp-total-tier--recurring">
                            <div className="comp-total-tier__top">
                                <span className="tc-label">Recurring Annual Compensation</span>
                                <span className="tc-value">{formatCurrencyAmount(breakdown.recurringAnnualComp, currency)}</span>
                            </div>
                            <span className="comp-total-tier__sub">{recurringSubLabel}</span>
                        </div>

                        <div className="comp-breakdown-rows comp-breakdown-rows--onetime">
                            <div className="comp-row">
                                <span>One-Time Joining Bonus (Year 1)</span>
                                <strong>+ {formatCurrencyAmount(breakdown.joiningBonus, currency)}</strong>
                            </div>
                        </div>

                        <div className="comp-total-tier comp-total-tier--firstyear">
                            <div className="comp-total-tier__top">
                                <span className="tc-label">First-Year Total Compensation</span>
                                <span className="tc-value tc-value--accent">{formatCurrencyAmount(breakdown.firstYearTotalComp, currency)}</span>
                            </div>
                            <span className="comp-total-tier__sub">{firstYearSubLabel}</span>
                        </div>

                        <p className="comp-disclaimer">
                            Illustrative pre-tax totals only — not take-home salary, net pay, or legally defined CTC.
                        </p>
                    </div>

                    {formError && (
                        <div className="salary-form-error" role="alert">
                            ⚠️ {formError}
                        </div>
                    )}

                    {/* Pre-Baked Negotiation Levers */}
                    <div className="quick-presets-section">
                        <h4 className="presets-label">QUICK COUNTER PROPOSALS</h4>
                        <div className="presets-list">
                            {currencyCfg.presets.map((preset, idx) => (
                                <button
                                    key={idx}
                                    type="button"
                                    className="preset-btn"
                                    onClick={() => {
                                        setUserCounter(preset);
                                        handleRunSimulation(preset);
                                    }}
                                >
                                    <span aria-hidden="true">👉</span> {preset}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="custom-counter-input">
                        <label htmlFor="salary-counter-pitch">Or type your custom counter pitch to the recruiter:</label>
                        <textarea
                            id="salary-counter-pitch"
                            name="userCounter"
                            rows="3"
                            value={userCounter}
                            onChange={(e) => setUserCounter(e.target.value)}
                            placeholder={currencyCfg.counterPlaceholder}
                        />
                        <button
                            type="button"
                            className="btn-simulate"
                            onClick={() => handleRunSimulation()}
                            disabled={isSimulating}
                        >
                            {isSimulating ? (
                                <>
                                    <span className="spinner-salary" />
                                    Simulating Recruiter &amp; Bands...
                                </>
                            ) : (
                                <>
                                    Simulate Counter &amp; Reference Range
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
                                </>
                            )}
                        </button>
                    </div>
                </div>

                {/* ── Right Column: War Room Intelligence & Simulator ── */}
                <div className="results-column">
                    {simulationData ? (
                        <>
                            <FallbackNotice data={simulationData} feature="salary" />
                            {resultCurrency !== currency && (
                                <div className="currency-mismatch-banner" role="status">
                                    Active results below reflect your previous <strong>{resultCurrency}</strong> simulation. Click <strong>Simulate Counter &amp; Reference Range</strong> to regenerate in <strong>{currency}</strong>.
                                </div>
                            )}

                            {/* Simulated Salary Reference Range Card */}
                            <div className="benchmark-card">
                                <div className="benchmark-header">
                                    <div className="bench-title-group">
                                        <span className="bench-pill">AI-ESTIMATED PRACTICE SCENARIO ({resultCurrency})</span>
                                        <h3>Simulated Salary Reference Range</h3>
                                        <p className="bench-role-subtitle">
                                            Role context: <strong>{role}</strong> — Illustrative AI-generated P25–P90 estimates, not verified employer pay bands or live market survey statistics.
                                        </p>
                                    </div>
                                    <span className="rank-badge">{mb?.percentileRank}</span>
                                </div>

                                <div className="percentile-bar-container">
                                    <div className="percentile-track">
                                        <div className="p-milestone p25">
                                            <span className="p-tag">P25</span>
                                            <span className="p-val">{formatCompactCurrencyAmount(mb?.p25, resultCurrency)}</span>
                                            <span className="p-exact">{formatCurrencyAmount(mb?.p25, resultCurrency)}</span>
                                        </div>
                                        <div className="p-milestone p50">
                                            <span className="p-tag">P50 (Midpoint)</span>
                                            <span className="p-val">{formatCompactCurrencyAmount(mb?.p50, resultCurrency)}</span>
                                            <span className="p-exact">{formatCurrencyAmount(mb?.p50, resultCurrency)}</span>
                                        </div>
                                        <div className="p-milestone p75">
                                            <span className="p-tag">P75</span>
                                            <span className="p-val">{formatCompactCurrencyAmount(mb?.p75, resultCurrency)}</span>
                                            <span className="p-exact">{formatCurrencyAmount(mb?.p75, resultCurrency)}</span>
                                        </div>
                                        <div className="p-milestone p90">
                                            <span className="p-tag">P90</span>
                                            <span className="p-val">{formatCompactCurrencyAmount(mb?.p90, resultCurrency)}</span>
                                            <span className="p-exact">{formatCurrencyAmount(mb?.p90, resultCurrency)}</span>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Recruiter Response Simulation Card */}
                            <div className="recruiter-simulation-card">
                                <div className="recruiter-header">
                                    <div className="recruiter-avatar" aria-hidden="true">💼</div>
                                    <div>
                                        <h4>Head of Talent / Principal Tech Recruiter</h4>
                                        <p className="recruiter-status">Active Negotiation Round ({resultCurrency})</p>
                                    </div>
                                </div>

                                <div className="recruiter-quote-box">
                                    <p className="recruiter-quote">"{simulationData.recruiterResponse}"</p>
                                </div>

                                {/* Tactical Metrics */}
                                <div className="tactics-metric-grid">
                                    <div className="tactic-card">
                                        <span className="tactic-label">Firmness Score</span>
                                        <span className="tactic-value">{tactics?.firmnessScore}/100</span>
                                    </div>
                                    <div className="tactic-card">
                                        <span className="tactic-label">Goodwill &amp; Tone</span>
                                        <span className="tactic-value">{tactics?.goodwillScore}/100</span>
                                    </div>
                                    <div className="tactic-card">
                                        <span className="tactic-label">Willingness to Budge</span>
                                        <span className={`tactic-value willingness-${tactics?.recruiterWillingness?.toLowerCase()}`}>
                                            {tactics?.recruiterWillingness}
                                        </span>
                                    </div>
                                </div>

                                <p className="tactic-critique">
                                    <strong>Tactical Analysis: </strong> {tactics?.critique}
                                </p>
                            </div>

                            {/* Counter-Offer Email Draft Generator */}
                            {simulationData.counterOfferEmailDraft && (
                                <div className="email-draft-card">
                                    <div className="email-header">
                                        <div>
                                            <span className="email-pill">EXECUTIVE EMAIL TEMPLATE</span>
                                            <h4>High-Leverage Counter-Offer Letter</h4>
                                        </div>
                                        <button
                                            type="button"
                                            className="btn-copy-email"
                                            onClick={handleCopyEmail}
                                        >
                                            {copiedEmail ? (
                                                <span>✓ Copied to Clipboard</span>
                                            ) : (
                                                <>
                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                                                    Copy Complete Email
                                                </>
                                            )}
                                        </button>
                                    </div>

                                    <div className="email-preview-box">
                                        <div className="email-subject-line">
                                            <strong>Subject: </strong> {personalizeDraftText(simulationData.counterOfferEmailDraft.subject)}
                                        </div>
                                        <pre className="email-body-text">{personalizeDraftText(simulationData.counterOfferEmailDraft.body)}</pre>
                                    </div>
                                </div>
                            )}

                            {/* Strategic Next Moves */}
                            {simulationData.recommendedNextMoves?.length > 0 && (
                                <div className="next-moves-card">
                                    <h4>💡 Strategic Next Moves &amp; Levers</h4>
                                    <ul>
                                        {simulationData.recommendedNextMoves.map((move, i) => (
                                            <li key={i}>{move}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    ) : (
                        /* Empty State */
                        <div className="empty-war-room-state">
                            <div className="empty-icon" aria-hidden="true">📊</div>
                            <h3>Configure Your {currencyCfg.code} Offer &amp; Run the Simulator</h3>
                            <p>
                                Select your currency ({CURRENCY_CONFIG.INR.label} or {CURRENCY_CONFIG.USD.label}), enter your fixed base, bonus percentage, annualized equity, and optional one-time joining bonus to inspect recurring vs. Year-1 totals and practice your counter-offer.
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {pendingCurrencySwitch && (
                <div
                    className="currency-confirm-backdrop"
                    onClick={() => closeCurrencyDialog(pendingCurrencySwitch)}
                >
                    <div
                        ref={confirmDialogRef}
                        className="currency-confirm-dialog"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={currencyDialogTitleId}
                        aria-describedby={currencyDialogDescId}
                        tabIndex={-1}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="currency-confirm-header">
                            <span className="currency-confirm-pill">NO FX CONVERSION</span>
                            <h3 id={currencyDialogTitleId}>
                                Switch Currency to {CURRENCY_CONFIG[pendingCurrencySwitch]?.label}?
                            </h3>
                        </div>
                        <p id={currencyDialogDescId} className="currency-confirm-desc">
                            Switching from <strong>{currencyCfg.label}</strong> to{' '}
                            <strong>{CURRENCY_CONFIG[pendingCurrencySwitch]?.label}</strong> will{' '}
                            <strong>not convert</strong> your entered monetary figures using an exchange rate.
                            Your existing numbers will stay exactly as entered and be re-interpreted directly in{' '}
                            <strong>{CURRENCY_CONFIG[pendingCurrencySwitch]?.name}</strong>.
                        </p>
                        <div className="currency-confirm-actions">
                            <button
                                ref={confirmCancelBtnRef}
                                type="button"
                                className="currency-btn-cancel"
                                onClick={() => closeCurrencyDialog(pendingCurrencySwitch)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="currency-btn-confirm"
                                onClick={handleConfirmCurrencySwitch}
                            >
                                Switch to {CURRENCY_CONFIG[pendingCurrencySwitch]?.label}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
