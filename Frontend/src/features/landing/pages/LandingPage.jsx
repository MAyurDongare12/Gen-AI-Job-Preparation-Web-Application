import React, { useState, useEffect, lazy, Suspense } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/hooks/useAuth';
import '../style/LandingPage.scss';

const RemotionHeroPlayer = lazy(() => import('../components/RemotionHeroPlayer'));

const VERIFIED_CAPABILITIES = [
    {
        index: '01',
        title: 'Strategy Synthesis Engine',
        spec: 'Google Gemini 2.5 Flash',
        desc: 'Extracts core competencies from target job descriptions and synthesizes custom technical and behavioral question dossiers.',
        badge: 'FLAGSHIP ENGINE',
        isLead: true
    },
    {
        index: '02',
        title: 'In-Browser Speech',
        spec: 'Web Speech API',
        desc: 'Processes oral interview practice locally in-browser with live transcription, speech cadence calculation, and speech synthesis.'
    },
    {
        index: '03',
        title: 'Compensation Model',
        spec: 'P25–P90 Percentiles',
        desc: 'Calculates Total Comp distributions across base, bonus, equity, and sign-on bands with simulated recruiter counter-arguments.'
    },
    {
        index: '04',
        title: 'Ephemeral Parsing',
        spec: 'In-Memory PDF Buffer',
        desc: 'Extracts resume text in memory using strict magic-byte validation without persisting candidate files to disk.'
    }
];

const PLAYGROUND_PREVIEWS = [
    {
        id: 'voice',
        tabName: 'Voice Mock',
        title: 'Oral Simulation & Interviewer Cadence',
        desc: 'Practice answering technical questions aloud under real-time constraints. Web Speech API transcribes responses locally and Gemini provides immediate feedback on structure and clarity.',
        tag: 'Client-Side Speech Telemetry',
        actionText: 'Launch Preparation Cockpit',
        actionPath: '/dashboard',
        specs: [
            { label: 'SPEECH ENGINE', value: 'Web Speech API // Local' },
            { label: 'AUDIO RETENTION', value: 'Zero Cloud Audio Storage' },
            { label: 'CADENCE METRIC', value: '130–160 WPM Target' }
        ]
    },
    {
        id: 'star',
        tabName: 'STAR Teleprompter',
        title: 'Situation • Task • Action • Result Rubric',
        desc: 'Submit behavioral drafts to receive immediate rubric grading across Situation, Task, Action, and Quantified Result, with automatic transformation into Google XYZ accomplishment formulas.',
        tag: 'Google XYZ Framework',
        actionText: 'Open Preparation Cockpit',
        actionPath: '/dashboard',
        specs: [
            { label: 'METHODOLOGY', value: 'Google XYZ Accomplishment' },
            { label: 'GRADING AXES', value: 'S • T • A • R Quantified' },
            { label: 'RESPONSE TIME', value: '< 600ms Evaluation' }
        ]
    },
    {
        id: 'salary',
        tabName: 'Salary War Room',
        title: 'Executive Total Compensation Modeling',
        desc: 'Model base salary, target bonus, equity vesting schedules, and sign-on incentives against location percentile bands. Test negotiation strategies against realistic recruiter pushback dialogue.',
        tag: 'P25–P90 Market Bands',
        actionText: 'Open Salary War Room',
        actionPath: '/salary-war-room',
        specs: [
            { label: 'MARKET TIERS', value: 'P25 • P50 • P75 • P90' },
            { label: 'COMP COMPONENTS', value: 'Base + Bonus + Equity + Sign' },
            { label: 'COUNTER PLAYBOOK', value: '3-tier negotiation scripts' }
        ]
    },
    {
        id: 'portfolio',
        tabName: 'Code Auditor',
        title: 'Architecture & Code Scrutiny',
        desc: 'Inspect architectural trade-offs, concurrency race conditions, and pipeline consistency. Review categorized findings with tactical defense scripts for your live interview loop.',
        tag: 'Architecture Defense Scripts',
        actionText: 'Launch Code Auditor',
        actionPath: '/portfolio-auditor',
        specs: [
            { label: 'SCRUTINY FOCUS', value: 'Race Conditions & Scaling' },
            { label: 'OUTPUT ARTIFACT', value: 'Interview Defense Script' },
            { label: 'STANDARDS', value: 'Staff+ Design Guidelines' }
        ]
    },
    {
        id: 'referral',
        tabName: 'Referral Engine',
        title: 'High-Converting Outreach Drafter',
        desc: 'Generate targeted networking messages calibrated strictly under 100 words across three distinct professional angles: Peer Curiosity, Manager ROI, and Recruiter Signal.',
        tag: 'Calibrated Conversion Angles',
        actionText: 'Launch Referral Engine',
        actionPath: '/referral-engine',
        specs: [
            { label: 'LENGTH CEILING', value: 'Strict < 100 Word Budget' },
            { label: 'RECIPIENT MODES', value: 'Peer • Hiring Mgr • Recruiter' },
            { label: 'TONE CALIBRATION', value: 'High Signal / Zero Fluff' }
        ]
    }
];

const FEATURES_MATRIX = [
    {
        index: '01',
        title: 'Interview Strategy Dossier',
        desc: 'Upload a job description and resume to generate a complete interview playbook with categorized questions, interviewer intentions, model answers, and a 7-day preparation roadmap.',
        path: '/dashboard',
        tag: 'Flagship Dossier',
        variant: 'lead',
        bullets: ['Role-specific technical questions', 'Interviewer intention rubric', '7-day structured roadmap']
    },
    {
        index: '02',
        title: 'Oral Voice Mock Simulator',
        desc: 'Conduct realistic simulated interviews with selectable interviewer personas. Transcribes your speech in real time with audio playback feedback and speech pacing indicators.',
        path: '/dashboard',
        tag: 'Audio Simulation',
        variant: 'companion'
    },
    {
        index: '03',
        title: 'STAR Answer Teleprompter',
        desc: 'Structure unstructured behavioral answers into crisp, high-impact stories. Identifies missing business metrics and converts rambling drafts into quantified accomplishment statements.',
        path: '/dashboard',
        tag: 'Behavioral Grader',
        variant: 'standard'
    },
    {
        index: '04',
        title: 'Salary Negotiation War Room',
        desc: 'Explore competitive compensation distributions across major tech hubs. Configure equity and bonus components, run negotiation scenarios, and generate counter-offer email drafts.',
        path: '/salary-war-room',
        tag: 'Comp Modeler',
        variant: 'standard'
    },
    {
        index: '05',
        title: 'Company Intelligence & Culture DNA',
        desc: 'Review interview loop stages and engineering culture indicators for target employers. Access reverse-interview questions to evaluate potential hiring teams effectively.',
        path: '/company-intelligence',
        tag: 'Loop Breakdown',
        variant: 'standard'
    },
    {
        index: '06',
        title: 'Staff Code & Architecture Auditor',
        desc: 'Submit system architecture designs or code snippets to identify potential concurrency traps, scalability bottlenecks, and failure modes before your technical interview.',
        path: '/portfolio-auditor',
        tag: 'Technical Review',
        variant: 'spotlight',
        bullets: ['Distributed locking & race checks', 'Latency p99 bottleneck analysis', 'Tactical interview defense scripts']
    }
];

const LandingPage = () => {
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState(0);

    // Preload essential workspace routes during browser idle periods
    useEffect(() => {
        const scheduleIdle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1200));
        const handle = scheduleIdle(() => {
            import('../../interview/pages/Home');
            import('../../salary/pages/SalaryWarRoom');
            import('../../company/pages/CompanyIntelligence');
            import('../../portfolio/pages/PortfolioAuditor');
            import('../../networking/pages/ReferralEngine');
            import('../../auth/pages/Login');
            import('../../auth/pages/Register');
        });

        return () => {
            if (window.cancelIdleCallback && handle) {
                window.cancelIdleCallback(handle);
            }
        };
    }, []);

    const activePreview = PLAYGROUND_PREVIEWS[activeTab];

    return (
        <div className="landing-page-root">
            <div className="landing-container">
                {/* ARCHITECTURAL MASTHEAD METADATA STRIP */}
                <div className="masthead-strip" role="region" aria-label="Platform Architecture Status">
                    <div className="masthead-col">
                        <span className="mono-label">DISCIPLINE</span>
                        <span className="mono-val">CAREER INTELLIGENCE PLATFORM</span>
                    </div>
                    <div className="masthead-col">
                        <span className="mono-label">INFERENCE ENGINE</span>
                        <span className="mono-val">GOOGLE GEMINI 2.5 FLASH</span>
                    </div>
                    <div className="masthead-col">
                        <span className="mono-label">SPEECH RUNTIME</span>
                        <span className="mono-val">WEB SPEECH API // LOCAL</span>
                    </div>
                    <div className="masthead-col">
                        <span className="mono-label">DATA HANDLING</span>
                        <span className="mono-val">IN-MEMORY PROCESSING</span>
                    </div>
                </div>

                {/* ASYMMETRIC HERO SECTION */}
                <section className="hero-broadsheet" aria-labelledby="hero-heading">
                    <div className="hero-grid">
                        {/* Left Column: Editorial Display Typography & CTAs (7 Columns) */}
                        <div className="hero-editorial-col">
                            <div className="editorial-slug">
                                <span className="slug-index">SPECIFICATION</span>
                                <span className="slug-divider">/</span>
                                <span className="slug-label">HIGH-STAKES INTERVIEW PREPARATION</span>
                            </div>

                            <h1 id="hero-heading" className="display-hero">
                                Engineered for <br />
                                High-Stakes <br />
                                <span className="text-orange-hero">Technical &amp; Leadership</span> <br />
                                Interviews.
                            </h1>

                            <p className="editorial-lead">
                                The full-stack AI career preparation platform. Personalized interview strategy dossiers, real-time voice simulation, behavioral STAR teleprompter, executive compensation modeling, and code architecture scrutiny.
                            </p>

                            <div className="hero-actions-row">
                                <Link
                                    to={user ? "/dashboard" : "/register"}
                                    className="btn btn-primary btn-lg hero-cta-btn"
                                >
                                    <span>{user ? "Enter Preparation Cockpit" : "Launch Preparation Cockpit"}</span>
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <line x1="5" y1="12" x2="19" y2="12" />
                                        <polyline points="12 5 19 12 12 19" />
                                    </svg>
                                </Link>
                                <Link
                                    to="/salary-war-room"
                                    className="btn btn-secondary btn-lg"
                                >
                                    <span>Explore Salary War Room</span>
                                </Link>
                            </div>

                            <div className="hero-footnotes">
                                <div className="footnote-item">
                                    <span className="footnote-dot" />
                                    <span>Zero third-party audio transmission</span>
                                </div>
                                <div className="footnote-item">
                                    <span className="footnote-dot" />
                                    <span>ATS-compliant single-column formatting</span>
                                </div>
                            </div>
                        </div>

                        {/* Right Column: Architectural Telemetry Chassis / Remotion Canvas (5 Columns) */}
                        <div className="hero-chassis-col">
                            <div className="chassis-frame">
                                <div className="chassis-header-bar">
                                    <div className="chassis-title">LIVE SIMULATION CHASSIS</div>
                                    <div className="chassis-status">[STANDALONE RENDER]</div>
                                </div>
                                <div className="chassis-body">
                                    <Suspense fallback={
                                        <div className="chassis-fallback" style={{ minHeight: '380px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                            <div style={{ color: 'var(--color-stone)', fontFamily: 'var(--font-mono)', fontSize: '0.8125rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                <div style={{ width: '16px', height: '16px', border: '2px solid var(--color-border)', borderTopColor: 'var(--color-orange)', borderRadius: '50%', animation: 'spin 0.6s linear infinite' }} />
                                                <span>Initializing Remotion telemetry engine...</span>
                                            </div>
                                        </div>
                                    }>
                                        <RemotionHeroPlayer />
                                    </Suspense>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                {/* VERIFIED SYSTEM CAPABILITIES STRIP (EDITORIAL ASYMMETRY) */}
                <section className="capabilities-strip" aria-label="Verified Platform Architecture">
                    <div className="capabilities-grid">
                        {VERIFIED_CAPABILITIES.map((cap) => (
                            <div
                                key={cap.index}
                                className={`capability-card ${cap.isLead ? 'capability-card--lead' : ''}`}
                            >
                                <div className="cap-top">
                                    <span className="cap-index">{cap.index}</span>
                                    <span className="cap-spec">{cap.spec}</span>
                                </div>
                                {cap.badge && (
                                    <span className="cap-lead-badge">{cap.badge}</span>
                                )}
                                <h3 className="cap-title">{cap.title}</h3>
                                <p className="cap-desc">{cap.desc}</p>
                            </div>
                        ))}
                    </div>
                </section>

                {/* INTERACTIVE ENGINE DEMONSTRATION WORKSPACE */}
                <section className="engine-demo-section" aria-label="Interactive Engine Demonstration">
                    <div className="section-masthead">
                        <div className="masthead-eyebrow">
                            <span className="eyebrow-index">02</span>
                            <span>INTERACTIVE SPECIFICATION</span>
                        </div>
                        <h2 className="section-title">Live Demonstration of Core Capabilities</h2>
                        <p className="section-subtitle">Select an engine below to inspect its functional operation, evaluation rubrics, and tactical career utility.</p>
                    </div>

                    <div className="engine-tabs-bar" role="tablist" aria-label="Selectable Engine Demonstrations">
                        {PLAYGROUND_PREVIEWS.map((tab, idx) => (
                            <button
                                key={tab.id}
                                type="button"
                                role="tab"
                                aria-selected={activeTab === idx}
                                className={`engine-tab-btn ${activeTab === idx ? 'engine-tab-btn--active' : ''}`}
                                onClick={() => setActiveTab(idx)}
                            >
                                <span className="tab-idx">0{idx + 1}</span>
                                <span className="tab-label">{tab.tabName}</span>
                            </button>
                        ))}
                    </div>

                    <div className="engine-preview-stage" key={activePreview.id} role="tabpanel">
                        <div className="preview-stage-grid">
                            {/* Left: Engine Summary & Narrative */}
                            <div className="preview-stage-left">
                                <span className="stage-badge">{activePreview.tag}</span>
                                <h3 className="stage-title">{activePreview.title}</h3>
                                <p className="stage-desc">{activePreview.desc}</p>
                            </div>

                            {/* Right: Technical Telemetry Dossier & Action */}
                            <div className="preview-stage-right">
                                <div className="stage-specs-box">
                                    <div className="specs-box-title">ENGINE TELEMETRY SPEC</div>
                                    <div className="specs-list">
                                        {activePreview.specs.map((s, i) => (
                                            <div key={i} className="spec-row">
                                                <span className="spec-label">{s.label}:</span>
                                                <span className="spec-value">{s.value}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                                <Link to={activePreview.actionPath} className="btn btn-primary btn-sm stage-action-btn">
                                    <span>{activePreview.actionText}</span>
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <line x1="5" y1="12" x2="19" y2="12" />
                                        <polyline points="12 5 19 12 12 19" />
                                    </svg>
                                </Link>
                            </div>
                        </div>
                    </div>
                </section>

                {/* 6 CORE CAPABILITIES MATRIX (EDITORIAL BROADSHEET ASYMMETRY) */}
                <section className="matrix-section" aria-label="Core Capabilities Matrix">
                    <div className="section-masthead">
                        <div className="masthead-eyebrow">
                            <span className="eyebrow-index">03</span>
                            <span>FUNCTIONAL ARCHITECTURE</span>
                        </div>
                        <h2 className="section-title">Comprehensive Preparation Workspace</h2>
                        <p className="section-subtitle">Every tool is architected to address a specific phase of the technical interview and offer negotiation process.</p>
                    </div>

                    <div className="matrix-grid">
                        {FEATURES_MATRIX.map((item) => (
                            <div
                                key={item.index}
                                className={`matrix-cell matrix-cell--${item.variant}`}
                            >
                                <div className="matrix-cell-content">
                                    <div className="matrix-top">
                                        <span className="matrix-index">{item.index}</span>
                                        <span className="matrix-tag">{item.tag}</span>
                                    </div>
                                    <h3 className="matrix-title">{item.title}</h3>
                                    <p className="matrix-desc">{item.desc}</p>

                                    {item.bullets && (
                                        <ul className="matrix-bullets">
                                            {item.bullets.map((b, bi) => (
                                                <li key={bi}>
                                                    <span className="bullet-dash">—</span>
                                                    <span>{b}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>

                                <div className="matrix-cell-footer">
                                    <Link to={item.path} className="matrix-link">
                                        <span>Launch Tool</span>
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                            <line x1="5" y1="12" x2="19" y2="12" />
                                            <polyline points="12 5 19 12 12 19" />
                                        </svg>
                                    </Link>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>

                {/* ARCHITECTURAL RIGOR & DATA ETHICS (ASYMMETRIC COMPLIANCE SEAL) */}
                <section className="manifesto-section" aria-label="Data Architecture and Privacy">
                    <div className="manifesto-box">
                        <div className="manifesto-asymmetric-grid">
                            <div className="manifesto-aside">
                                <div className="manifesto-eyebrow">SECURITY ARCHITECTURE</div>
                                <h2 className="manifesto-title">Engineered for Confidential Career Mobility</h2>
                                <div className="compliance-seal">
                                    <div className="seal-tag">VERIFIED PROTOCOL</div>
                                    <div className="seal-body">
                                        <div className="seal-item">✓ Zero audio disk persistence</div>
                                        <div className="seal-item">✓ Magic byte %PDF in-memory buffer</div>
                                        <div className="seal-item">✓ Standard ATS single-column parse</div>
                                    </div>
                                </div>
                            </div>

                            <div className="manifesto-columns">
                                <div className="manifesto-col">
                                    <div className="manifesto-col-index">01 / PARSING</div>
                                    <h3 className="manifesto-col-title">In-Memory PDF Buffer</h3>
                                    <p className="manifesto-col-desc">Candidate resumes are parsed in memory using strict magic byte `%PDF` validation. Resumes are not stored to unencrypted disks or used for public training sets.</p>
                                </div>
                                <div className="manifesto-col">
                                    <div className="manifesto-col-index">02 / AUDIO</div>
                                    <h3 className="manifesto-col-title">Client-Side Audio Safety</h3>
                                    <p className="manifesto-col-desc">The Voice Mock Studio uses your browser's native Web Speech API. Audio stream transcription is processed locally without sending raw microphone recordings to proprietary audio archives.</p>
                                </div>
                                <div className="manifesto-col">
                                    <div className="manifesto-col-index">03 / PARSER COMPLIANCE</div>
                                    <h3 className="manifesto-col-title">Standard ATS Compliance</h3>
                                    <p className="manifesto-col-desc">Generated strategies evaluate single-column layout readability, action verb density, and domain-relevant keyword coverage aligned with standard enterprise applicant tracking systems.</p>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                {/* EDITORIAL COLOPHON FOOTER */}
                <footer className="editorial-footer" role="contentinfo">
                    <div className="footer-top-row">
                        <div className="footer-brand-block">
                            <div className="footer-brand-title">Gen-AI Job Preparation Platform</div>
                            <p className="footer-brand-desc">Authoritative career intelligence, voice mock simulations, behavioral answer telemetry, and compensation modeling.</p>
                        </div>
                        <div className="footer-nav-block">
                            <div className="footer-nav-col">
                                <div className="footer-col-header">PLATFORM WORKSPACES</div>
                                <Link to="/dashboard">Career Cockpit</Link>
                                <Link to="/salary-war-room">Salary War Room</Link>
                                <Link to="/company-intelligence">Company Intelligence</Link>
                            </div>
                            <div className="footer-nav-col">
                                <div className="footer-col-header">AUDIT &amp; OUTREACH</div>
                                <Link to="/portfolio-auditor">Code Auditor</Link>
                                <Link to="/referral-engine">Referral Engine</Link>
                                <Link to="/login">Account Access</Link>
                            </div>
                        </div>
                    </div>

                    <div className="footer-bottom-row">
                        <div className="footer-meta">
                            <span>BUILT WITH REACT 19 &amp; EXPRESS 5</span>
                            <span className="meta-sep">•</span>
                            <span>POWERED BY GOOGLE GEMINI AI</span>
                        </div>
                        <div className="footer-copy">
                            © {new Date().getFullYear()} Gen-AI Job Preparation Web Application. All rights reserved.
                        </div>
                    </div>
                </footer>
            </div>
        </div>
    );
};

export default LandingPage;
