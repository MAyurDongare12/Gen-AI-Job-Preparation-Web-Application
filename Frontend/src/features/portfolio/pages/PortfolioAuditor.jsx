import React, { useState } from 'react';
import { auditPortfolioApi } from '../../interview/services/interview.api';
import { resolvePortfolioDisplayState, validatePortfolioForm } from '../utils/portfolioDisplayState';
import '../style/PortfolioAuditor.scss';

const PRESETS = [
    {
        name: 'Distributed Rate Limiter (Demo)',
        role: 'Staff Distributed Systems Engineer',
        repoUrl: '',
        desc: 'Reference sliding-window token-bucket rate limiter pattern in Node.js and Redis.',
        codeSnippet: `const redis = require('ioredis');

// Sliding Window Log Rate Limiter
async function checkSlidingWindow(userId, limit, windowSec) {
    const now = Date.now();
    const clearBefore = now - (windowSec * 1000);
    const key = \`ratelimit:\${userId}\`;

    const multi = redis.multi();
    multi.zremrangebyscore(key, 0, clearBefore);
    multi.zadd(key, now, now);
    multi.zcard(key);
    multi.expire(key, windowSec);

    const results = await multi.exec();
    const count = results[2][1];
    return count <= limit;
}`
    },
    {
        name: 'Transactional Outbox Pattern (Demo)',
        role: 'Senior Backend Engineer',
        repoUrl: '',
        desc: 'Reference event-driven outbox pattern using PostgreSQL ACID transactions to guarantee message delivery.',
        codeSnippet: `async function processCheckout(orderId, amount, client) {
    await client.query('BEGIN');
    try {
        const order = await client.query(
            'UPDATE orders SET status = $1 WHERE id = $2 RETURNING *',
            ['PROCESSING', orderId]
        );
        // Write to Outbox table within same ACID transaction
        await client.query(
            'INSERT INTO outbox_events (aggregate_id, event_type, payload) VALUES ($1, $2, $3)',
            [orderId, 'ORDER_SUBMITTED', JSON.stringify({ orderId, amount })]
        );
        await client.query('COMMIT');
        return order.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
}`
    },
    {
        name: 'CRDT Collaborative Sync (Demo)',
        role: 'Senior Frontend & Systems Architect',
        repoUrl: '',
        desc: 'Reference real-time collaborative state sync pattern using CRDTs (Yjs) and batched canvas updates.',
        codeSnippet: `import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

const ydoc = new Y.Doc();
const provider = new WebsocketProvider('wss://canvas.example.com', 'room-101', ydoc);
const yShapes = ydoc.getArray('shapes');

yShapes.observe(event => {
    event.changes.added.forEach(item => {
        item.content.getContent().forEach(shape => renderToOffscreenCanvas(shape));
    });
    requestAnimationFrame(flushCanvasBuffer);
});`
    }
];

const PortfolioAuditor = () => {
    const [repoUrl, setRepoUrl] = useState('');
    const [targetRole, setTargetRole] = useState('');
    const [projectDescription, setProjectDescription] = useState('');
    const [codeSnippet, setCodeSnippet] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [auditData, setAuditData] = useState(null);
    const [copiedId, setCopiedId] = useState(null);

    const handleApplyPreset = (preset) => {
        setRepoUrl(preset.repoUrl);
        setTargetRole(preset.role);
        setProjectDescription(preset.desc);
        setCodeSnippet(preset.codeSnippet);
    };

    const handleSubmitAudit = async (e) => {
        if (e) e.preventDefault();
        const validation = validatePortfolioForm({
            repoUrl,
            codeSnippet,
            projectDescription,
            targetRole
        });
        if (!validation.valid) {
            setError(validation.error);
            setAuditData(null);
            return;
        }

        setError(null);
        setAuditData(null);
        setLoading(true);

        try {
            const res = await auditPortfolioApi({
                repoUrl: validation.cleanRepoUrl,
                codeSnippet: validation.cleanCodeSnippet,
                projectDescription: validation.cleanProjectDescription,
                targetRole: validation.cleanRole
            });
            if (res && res.data) {
                if (res.data.auditStatus === 'ai_unavailable' || res.data.auditStatus === 'insufficient_data') {
                    setError(res.data.message || 'Portfolio evaluation is currently unavailable.');
                    setAuditData(null);
                } else {
                    setAuditData(res.data);
                }
            } else {
                setError('Unexpected response from portfolio auditor. Please try again.');
            }
        } catch (err) {
            console.error('Audit failed:', err);
            setAuditData(null);
            setError(err.response?.data?.message || 'Failed to analyze portfolio. Please try again.');
        } finally {
            setLoading(false);
        }
    };

    const handleCopyDefense = (text, id) => {
        navigator.clipboard.writeText(text);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 2000);
    };

    const getScoreColor = (score) => {
        if (typeof score !== 'number' || !Number.isFinite(score)) return '#64748b';
        if (score >= 85) return '#56d364';
        if (score >= 70) return '#e3b341';
        return '#f85149';
    };

    const portfolioDisplay = resolvePortfolioDisplayState({
        isLoading: loading,
        error,
        auditData
    });

    return (
        <div className="portfolio-auditor-page">
            <div className="auditor-header">
                <div className="auditor-pill">
                    <span>🔬</span> STAFF & PRINCIPAL INTERVIEWER LENS
                </div>
                <h1>GitHub & Architecture Deep Auditor</h1>
                <p>
                    Tear down your code, repository, and design through the ruthless scrutiny of FAANG L6+ Tech Leads. Uncover hidden architectural red flags, identify race conditions, and practice tactical defense scripts for tough technical grill sessions.
                </p>
            </div>

            {/* Quick Presets */}
            <div className="preset-pills-container">
                <span className="preset-label">Reference Architecture Templates (Demo Code Only):</span>
                <div className="preset-pills">
                    {PRESETS.map((p, idx) => (
                        <button
                            key={idx}
                            type="button"
                            className="preset-btn"
                            onClick={() => handleApplyPreset(p)}
                        >
                            ⚡ {p.name}
                        </button>
                    ))}
                </div>
            </div>

            {/* Input Form Card */}
            <div className="auditor-form-card">
                <form onSubmit={handleSubmitAudit} noValidate>
                    <div className="form-row">
                        <div className="form-group">
                            <label htmlFor="portfolio-repo-url">
                                GitHub / Project URL <span className="optional-tag">(optional reference link — not fetched or verified)</span>
                            </label>
                            <input
                                id="portfolio-repo-url"
                                name="repoUrl"
                                type="url"
                                placeholder="https://github.com/username/project"
                                value={repoUrl}
                                onChange={(e) => {
                                    setRepoUrl(e.target.value);
                                    if (error) setError(null);
                                }}
                            />
                        </div>
                        <div className="form-group">
                            <label htmlFor="portfolio-target-role">
                                Target Role <span className="required">*</span>
                            </label>
                            <input
                                id="portfolio-target-role"
                                name="targetRole"
                                type="text"
                                placeholder="e.g. Senior Full Stack Engineer, Staff Backend Architect"
                                value={targetRole}
                                onChange={(e) => {
                                    setTargetRole(e.target.value);
                                    if (error) setError(null);
                                }}
                            />
                        </div>
                    </div>

                    <div className="form-group">
                        <label htmlFor="portfolio-overview">
                            System Architecture &amp; Design Overview <span className="optional-tag">(min 15 chars if no code snippet)</span>
                        </label>
                        <textarea
                            id="portfolio-overview"
                            name="projectDescription"
                            rows={3}
                            placeholder="Explain the problem your project solves, data flow, distributed components, database choices, and key technical decisions..."
                            value={projectDescription}
                            onChange={(e) => {
                                setProjectDescription(e.target.value);
                                if (error) setError(null);
                            }}
                        />
                    </div>

                    <div className="form-group">
                        <label htmlFor="portfolio-code-snippet">
                            Core Code Snippet / Module <span className="optional-tag">(min 20 chars if no overview — paste key business logic, query, or middleware)</span>
                        </label>
                        <textarea
                            id="portfolio-code-snippet"
                            name="codeSnippet"
                            className="code-snippet-input"
                            rows={6}
                            placeholder="// Paste your critical algorithm, database query, or state handler here..."
                            value={codeSnippet}
                            onChange={(e) => {
                                setCodeSnippet(e.target.value);
                                if (error) setError(null);
                            }}
                        />
                    </div>

                    {error && (
                        <div role="alert" className="portfolio-inline-error" style={{ color: '#f85149', marginBottom: '1rem', fontSize: '0.9rem' }}>
                            ⚠️ {error}
                        </div>
                    )}

                    <div className="form-actions">
                        <button
                            type="submit"
                            className="submit-audit-btn"
                            disabled={loading}
                        >
                            {loading ? (
                                <>
                                    <div className="spinner" />
                                    Scrutinizing Architecture...
                                </>
                            ) : (
                                <>
                                    <span>🔍</span> Audit Through Interviewer Lens
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </div>

            {/* Audit Results */}
            {auditData && (portfolioDisplay.state === 'evaluated' || portfolioDisplay.state === 'missing_score') && (
                <div className="audit-results-container">
                    {/* Hero Verdict Card */}
                    <div className="verdict-hero-card">
                        <div className="score-circle-wrapper">
                            <div
                                className="score-circle"
                                style={{ borderColor: getScoreColor(portfolioDisplay.numericScore) }}
                            >
                                <span className="score-num">{portfolioDisplay.scoreText}</span>
                                <span className="score-max">/ 100</span>
                            </div>
                        </div>
                        <div className="verdict-details">
                            <div className="verdict-badges">
                                {auditData.repoSummary?.projectType && (
                                    <span className="badge-role">{auditData.repoSummary.projectType}</span>
                                )}
                                {auditData.repoSummary?.seniorityImpression && (
                                    <span className="badge-seniority">Evaluated Level: {auditData.repoSummary.seniorityImpression}</span>
                                )}
                                {!portfolioDisplay.hasNumericScore && (
                                    <span className="badge-seniority">{portfolioDisplay.statusLabel}</span>
                                )}
                            </div>
                            <h2>Staff Engineer Verdict</h2>
                            <p className="verdict-text">{auditData.repoSummary?.summaryVerdict || 'No qualitative summary returned.'}</p>
                        </div>
                    </div>

                    {/* Production Readiness Metrics */}
                    {auditData.staffEngineerAudit?.productionReadiness && (
                        <div className="metrics-bar-grid">
                            {Object.entries(auditData.staffEngineerAudit.productionReadiness).map(([key, val]) => {
                                const hasMetric = typeof val === 'number' && Number.isFinite(val);
                                return (
                                    <div className="metric-bar-card" key={key}>
                                        <div className="metric-info">
                                            <span style={{ textTransform: 'capitalize' }}>{key}</span>
                                            <span>{hasMetric ? `${val}%` : '--'}</span>
                                        </div>
                                        <div className="progress-track">
                                            <div
                                                className="progress-fill"
                                                style={{
                                                    width: `${hasMetric ? val : 0}%`,
                                                    backgroundColor: getScoreColor(hasMetric ? val : null)
                                                }}
                                            />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {/* Red Flags & Architectural Vulnerabilities */}
                    {auditData.staffEngineerAudit?.redFlags && (
                        <div className="red-flags-section">
                            <div className="section-heading">
                                <span>⚠️</span>
                                <h3>Staff Scrutiny: Architectural Red Flags ({auditData.staffEngineerAudit.redFlags.length})</h3>
                            </div>
                            <div className="red-flags-list">
                                {auditData.staffEngineerAudit.redFlags.map((flag, idx) => (
                                    <div className="red-flag-card" key={idx}>
                                        <div className="flag-header">
                                            <span className={`severity-badge severity-${flag.severity || 'HIGH'}`}>
                                                {flag.severity || 'HIGH'}
                                            </span>
                                            <h4>{flag.issue}</h4>
                                        </div>
                                        <div className="flag-quote">
                                            "{flag.interviewerThought}"
                                            <span className="quote-author">— Staff Engineer Interviewer</span>
                                        </div>
                                        <div className="flag-fix">
                                            <strong>🛠️ Fix / Refactor:</strong> {flag.recommendedFix}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* High-Pressure Grilling Defense Simulator */}
                    {auditData.grillingDefenseQuestions && (
                        <div className="grilling-section">
                            <div className="section-heading">
                                <span>🎯</span>
                                <h3>Grilling Defense Simulator: High-Pressure Interview Questions</h3>
                            </div>
                            <div className="grill-cards">
                                {auditData.grillingDefenseQuestions.map((q, idx) => (
                                    <div className="grill-card" key={idx}>
                                        <div className="grill-question-bar">
                                            <span className="q-badge">Q{idx + 1}</span>
                                            <h4>{q.interviewerQuestion}</h4>
                                        </div>
                                        <div className="trap-box">
                                            <strong>🪤 The Trap:</strong> {q.trapBehindQuestion}
                                        </div>
                                        <div className="defense-box">
                                            <div className="defense-top">
                                                <span>Recommended Staff-Level Defense Script</span>
                                                <button
                                                    type="button"
                                                    className="copy-btn"
                                                    onClick={() => handleCopyDefense(q.idealDefense, idx)}
                                                >
                                                    {copiedId === idx ? '✓ Copied' : '📋 Copy Script'}
                                                </button>
                                            </div>
                                            <p>{q.idealDefense}</p>
                                        </div>
                                        {q.proTip && (
                                            <div className="pro-tip">
                                                <strong>💡 Tactical Tip:</strong> {q.proTip}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default PortfolioAuditor;
