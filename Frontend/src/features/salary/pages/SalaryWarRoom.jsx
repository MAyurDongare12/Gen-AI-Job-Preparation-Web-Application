import React, { useState } from 'react';
import { simulateSalaryNegotiationApi } from '../../interview/services/interview.api';
import { useAuth } from '../../auth/hooks/useAuth';
import { buildSalaryNegotiationPayload } from '../utils/salaryPayload';
import '../style/SalaryWarRoom.scss';

// Quick counter strategy prompts
const PRESETS = [
    "Ask for a $15,000 higher base salary based on local market median.",
    "Propose trading a lower base salary for higher equity allocation.",
    "Request a sign-on bonus to bridge the compensation gap without changing base band.",
    "Politely share timeline constraints from active interview loops."
];

export default function SalaryWarRoom() {
    const { user } = useAuth();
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

    const safeBase = Number(base) || 0;
    const safeBonus = Number(bonus) || 0;
    const safeEquity = Number(equity) || 0;
    const safeSignon = Number(signon) || 0;
    const currentTotalComp = safeBase + (safeBase * (safeBonus / 100)) + safeEquity + safeSignon;

    const resolvedCandidateName = (candidateName || user?.fullName || '').trim();

    const personalizeDraftText = (text) => {
        if (!text) return '';
        return resolvedCandidateName ? text.replace(/\[Your Name\]/gi, resolvedCandidateName) : text;
    };

    const handleRunSimulation = async (customMessage) => {
        const built = buildSalaryNegotiationPayload({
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
                setChatHistory(prev => [
                    ...prev,
                    {
                        candidate: built.payload.userMessage,
                        recruiter: res.data.recruiterResponse
                    }
                ]);
            }
        } catch (err) {
            console.error("Salary simulation error:", err);
            setFormError(err.response?.data?.message || "Could not run salary simulation. Please check your connection.");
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
    const tactics = simulationData?.negotiationTactics;

    return (
        <div className="salary-war-room-page">
            
            {/* ── Page Hero ── */}
            <div className="war-room-hero">
                <div className="hero-tag">
                    <span className="dollar-icon">💰</span>
                    <span>EXECUTIVE COMPENSATION STUDIO</span>
                </div>
                <h1 className="hero-title">Salary Negotiation &amp; Counter-Offer War Room</h1>
                <p className="hero-desc">
                    Simulate real-time recruiter pushback, benchmark total compensation against P25–P90 market bands, and generate airtight counter-offer scripts.
                </p>
            </div>

            <div className="war-room-grid">
                
                {/* ── Left Column: Offer Configurator ── */}
                <div className="config-card">
                    <h3 className="card-heading">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
                        Current Offer &amp; Role Details
                    </h3>

                    <div className="form-group">
                        <label htmlFor="salary-role">Target Role Title</label>
                        <input
                            id="salary-role"
                            name="role"
                            type="text"
                            value={role}
                            onChange={e => setRole(e.target.value)}
                            placeholder="e.g. Senior Full Stack Engineer"
                        />
                    </div>

                    <div className="form-group">
                        <label htmlFor="salary-candidate-name">Your Name for Counter-Offer Draft (Optional)</label>
                        <input
                            id="salary-candidate-name"
                            name="candidateName"
                            type="text"
                            value={candidateName}
                            onChange={e => setCandidateName(e.target.value)}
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
                                onChange={e => setLocation(e.target.value)}
                                placeholder="e.g. SF, NYC, Remote"
                            />
                        </div>

                        <div className="form-group">
                            <label htmlFor="salary-yoe">Years of Exp (YOE)</label>
                            <input
                                id="salary-yoe"
                                name="yoe"
                                type="number"
                                value={yoe}
                                onChange={e => setYoe(e.target.value)}
                                placeholder="e.g. 3"
                                min="0"
                                max="30"
                            />
                        </div>
                    </div>

                    <div className="form-divider" />

                    <h4 className="sub-heading">Compensation Breakdown ($ USD)</h4>

                    <div className="form-row">
                        <div className="form-group">
                            <label htmlFor="salary-base">Base Salary ($/yr)</label>
                            <input
                                id="salary-base"
                                name="base"
                                type="number"
                                value={base}
                                onChange={e => setBase(e.target.value)}
                                placeholder="e.g. 140000"
                                step="5000"
                            />
                        </div>

                        <div className="form-group">
                            <label htmlFor="salary-bonus">Annual Bonus (%)</label>
                            <input
                                id="salary-bonus"
                                name="bonus"
                                type="number"
                                value={bonus}
                                onChange={e => setBonus(e.target.value)}
                                placeholder="0"
                                step="1"
                            />
                        </div>
                    </div>

                    <div className="form-row">
                        <div className="form-group">
                            <label htmlFor="salary-equity">Equity / RSUs ($/yr)</label>
                            <input
                                id="salary-equity"
                                name="equity"
                                type="number"
                                value={equity}
                                onChange={e => setEquity(e.target.value)}
                                placeholder="0"
                                step="5000"
                            />
                        </div>

                        <div className="form-group">
                            <label htmlFor="salary-signon">Sign-on Bonus ($)</label>
                            <input
                                id="salary-signon"
                                name="signon"
                                type="number"
                                value={signon}
                                onChange={e => setSignon(e.target.value)}
                                placeholder="0"
                                step="2500"
                            />
                        </div>
                    </div>

                    {/* Live Total Comp Badge */}
                    <div className="total-comp-banner">
                        <span className="tc-label">ANNUALIZED TOTAL COMP (TC)</span>
                        <span className="tc-value">${Math.round(currentTotalComp).toLocaleString()}</span>
                    </div>

                    {formError && (
                        <div style={{ color: '#f85149', marginBottom: '0.85rem', fontSize: '0.88rem', padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(248, 81, 73, 0.1)', border: '1px solid rgba(248, 81, 73, 0.3)' }}>
                            ⚠️ {formError}
                        </div>
                    )}

                    {/* Pre-Baked Negotiation Levers */}
                    <div className="quick-presets-section">
                        <label className="presets-label">QUICK COUNTER PROPOSALS</label>
                        <div className="presets-list">
                            {PRESETS.map((preset, idx) => (
                                <button
                                    key={idx}
                                    type="button"
                                    className="preset-btn"
                                    onClick={() => {
                                        setUserCounter(preset);
                                        handleRunSimulation(preset);
                                    }}
                                >
                                    <span>👉</span> {preset}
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
                            onChange={e => setUserCounter(e.target.value)}
                            placeholder="e.g. Given my leadership in Kafka streaming and other competitive offers, could we discuss bringing base to $175k?"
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
                                    Simulating Recruiter &amp; Market...
                                </>
                            ) : (
                                <>
                                    Simulate Counter &amp; Benchmark
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 18 15 12 9 6"/></svg>
                                </>
                            )}
                        </button>
                    </div>
                </div>

                {/* ── Right Column: War Room Intelligence & Simulator ── */}
                <div className="results-column">
                    {simulationData ? (
                        <>
                            {/* Market Percentile Benchmark Card */}
                            <div className="benchmark-card">
                                <div className="benchmark-header">
                                    <div className="bench-title-group">
                                        <span className="bench-pill">MARKET BENCHMARK DATA</span>
                                        <h3>{role} Compensation Bands</h3>
                                    </div>
                                    <span className="rank-badge">{mb?.percentileRank}</span>
                                </div>

                                <div className="percentile-bar-container">
                                    <div className="percentile-track">
                                        <div className="p-milestone p25">
                                            <span className="p-tag">P25</span>
                                            <span className="p-val">${(mb?.p25 / 1000).toFixed(0)}k</span>
                                        </div>
                                        <div className="p-milestone p50">
                                            <span className="p-tag">P50 (Median)</span>
                                            <span className="p-val">${(mb?.p50 / 1000).toFixed(0)}k</span>
                                        </div>
                                        <div className="p-milestone p75">
                                            <span className="p-tag">P75</span>
                                            <span className="p-val">${(mb?.p75 / 1000).toFixed(0)}k</span>
                                        </div>
                                        <div className="p-milestone p90">
                                            <span className="p-tag">P90</span>
                                            <span className="p-val">${(mb?.p90 / 1000).toFixed(0)}k</span>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Recruiter Response Simulation Card */}
                            <div className="recruiter-simulation-card">
                                <div className="recruiter-header">
                                    <div className="recruiter-avatar">💼</div>
                                    <div>
                                        <h4>Head of Talent / Principal Tech Recruiter</h4>
                                        <p className="recruiter-status">Active Negotiation Round</p>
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
                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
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
                            <div className="empty-icon">📊</div>
                            <h3>Configure Your Offer &amp; Run the Simulator</h3>
                            <p>
                                Enter your current offer components on the left and test counter-proposals against our AI recruiter simulator to discover your exact leverage and market bands.
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
