import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, Link } from 'react-router';
import { useInterview } from '../hooks/useInterview.js';
import { useAuth } from '../../auth/hooks/useAuth';
import '../style/home.scss';

const GENERATION_STEPS = [
    { title: "Analyzing Profile & Resume", detail: "Extracting skills, experience, and domain strengths..." },
    { title: "Deconstructing Job Description", detail: "Identifying required competencies and expectations..." },
    { title: "Synthesizing AI Interview Questions", detail: "Formulating technical & behavioral questions with model answers..." },
    { title: "Formulating Strategy & Roadmap", detail: "Building day-by-day roadmap and calculating match score..." }
];

const INTELLIGENCE_TOOLS = [
    {
        title: "Salary War Room",
        path: "/salary-war-room",
        badge: "COMPENSATION",
        desc: "P25–P90 percentile distributions, counter-offer modeling & negotiation scripts.",
        tag: "MARKET BENCHMARK"
    },
    {
        title: "Company Intelligence",
        path: "/company-intelligence",
        badge: "INSIDER LOOP",
        desc: "Engineering loop breakdown, culture DNA vectors, and interviewer questions.",
        tag: "HIRING BAR"
    },
    {
        title: "Staff Code Auditor",
        path: "/portfolio-auditor",
        badge: "ARCHITECTURE",
        desc: "Distributed race condition scrutiny, scaling bottlenecks, and live defense scripts.",
        tag: "SYSTEM DESIGN"
    },
    {
        title: "Referral Engine",
        path: "/referral-engine",
        badge: "OUTREACH",
        desc: "High-converting 3-tier networking pitches calibrated strictly under 100 words.",
        tag: "NETWORKING"
    }
];

const Home = () => {
    const {
        isGenerating,
        isFetchingReports,
        generateReport,
        reports,
        getReports,
        deleteReport,
        error,
        setError
    } = useInterview();

    const { user } = useAuth();
    const [jobDescription, setJobDescription] = useState("");
    const [selfDescription, setSelfDescription] = useState("");
    const [selectedFile, setSelectedFile] = useState(null);
    const [isDragging, setIsDragging] = useState(false);
    const [deletingId, setDeletingId] = useState(null);
    const [progressStep, setProgressStep] = useState(0);

    const resumeInputRef = useRef(null);
    const navigate = useNavigate();

    // Fetch reports on mount
    useEffect(() => {
        getReports();
    }, [getReports]);

    // Animate progress steps during generation
    useEffect(() => {
        let timer;
        if (isGenerating) {
            setProgressStep(0);
            timer = setInterval(() => {
                setProgressStep(prev => (prev < GENERATION_STEPS.length - 1 ? prev + 1 : prev));
            }, 5500);
        } else {
            setProgressStep(0);
        }
        return () => clearInterval(timer);
    }, [isGenerating]);

    const handleFileChange = (file) => {
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            setError("Resume file size exceeds 5MB limit. Please upload a smaller PDF resume.");
            if (resumeInputRef.current) resumeInputRef.current.value = "";
            return;
        }
        const validTypes = ['application/pdf', 'application/x-pdf'];
        const hasValidMime = validTypes.includes(file.type);
        const hasPdfExtension = typeof file.name === 'string' && file.name.toLowerCase().endsWith('.pdf');
        if (!hasValidMime || !hasPdfExtension) {
            setError("Invalid file format. Only text-based PDF resumes (.pdf) up to 5MB are supported.");
            if (resumeInputRef.current) resumeInputRef.current.value = "";
            return;
        }
        setError(null);
        setSelectedFile(file);
    };

    const handleRemoveFile = (e) => {
        e.stopPropagation();
        e.preventDefault();
        setSelectedFile(null);
        if (resumeInputRef.current) {
            resumeInputRef.current.value = "";
        }
    };

    const handleDrop = (e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            handleFileChange(e.dataTransfer.files[0]);
        }
    };

    const handleDragOver = (e) => {
        e.preventDefault();
        setIsDragging(true);
    };

    const handleDragLeave = (e) => {
        e.preventDefault();
        setIsDragging(false);
    };

    const handleGenerateReport = async () => {
        setError(null);

        const jd = jobDescription.trim();
        const sd = selfDescription.trim();

        if (!jd) {
            setError("Please paste the target job description. It is required to tailor the interview plan.");
            return;
        }

        if (!selectedFile && !sd) {
            setError("Please upload your resume or write a quick self-description so the AI can evaluate your fit.");
            return;
        }

        try {
            const data = await generateReport({
                jobDescription: jd,
                selfDescription: sd,
                resumeFile: selectedFile
            });

            if (data && data._id) {
                navigate(`/interview/${data._id}`);
            }
        } catch (err) {
            const msg = err?.message || '';
            if (/\b413\b|payload too large|entity too large|5mb|exceeds/i.test(msg)) {
                setError("Uploaded resume PDF exceeds the 5MB maximum file size limit. Please upload a smaller PDF.");
            }
        }
    };

    const handleDeleteReport = async (e, id) => {
        e.stopPropagation();
        if (!window.confirm("Are you sure you want to permanently delete this interview dossier?")) {
            return;
        }
        try {
            setDeletingId(id);
            await deleteReport(id);
        } catch {
            // Error handled in context
        } finally {
            setDeletingId(null);
        }
    };

    const formatFileSize = (bytes) => {
        if (!bytes) return '';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    };

    const charCount = jobDescription.length;

    return (
        <div className="cockpit-root">
            <div className="cockpit-container">

                {/* 1. WORKSTATION MASTHEAD & TELEMETRY STRIP */}
                <div className="cockpit-masthead">
                    <div className="cockpit-masthead__slug">
                        <span className="slug-tag">WORKSPACE</span>
                        <span className="slug-sep">/</span>
                        <span className="slug-label">PREPARATION COCKPIT</span>
                        <span className="slug-sep">/</span>
                        <span className="slug-status">SESSION ACTIVE</span>
                    </div>

                    <div className="cockpit-masthead__grid">
                        <div className="cockpit-masthead__title-area">
                            <h1 className="cockpit-display-title">
                                Career Intelligence <span className="text-accent">Console.</span>
                            </h1>
                            <p className="cockpit-display-desc">
                                Synthesize tailored interview dossiers, practice real-time oral simulations, analyze compensation curves, and audit architecture defense scripts.
                            </p>
                        </div>

                        {/* Real Workstation Telemetry Block */}
                        <div className="cockpit-telemetry-block" role="region" aria-label="Candidate Session Telemetry">
                            <div className="telemetry-cell">
                                <span className="cell-label">CANDIDATE</span>
                                <span className="cell-value">{user?.username || user?.email || "Authenticated Candidate"}</span>
                            </div>
                            <div className="telemetry-cell">
                                <span className="cell-label">INFERENCE ENGINE</span>
                                <span className="cell-value">GOOGLE GEMINI 2.5 FLASH</span>
                            </div>
                            <div className="telemetry-cell">
                                <span className="cell-label">ACTIVE DOSSIERS</span>
                                <span className="cell-value">{reports ? `${reports.length} ARCHIVED` : "LOADING..."}</span>
                            </div>
                            <div className="telemetry-cell">
                                <span className="cell-label">DATA HANDLING</span>
                                <span className="cell-value">IN-MEMORY EPHEMERAL</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* ERROR ALERT BANNER */}
                {error && (
                    <div className="cockpit-error-alert" role="alert">
                        <div className="alert-icon">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="10" />
                                <line x1="12" y1="8" x2="12" y2="12" />
                                <line x1="12" y1="16" x2="12.01" y2="16" />
                            </svg>
                        </div>
                        <span className="alert-message">{error}</span>
                        <button
                            type="button"
                            className="alert-close-btn"
                            onClick={() => setError(null)}
                            aria-label="Dismiss error"
                        >
                            &times;
                        </button>
                    </div>
                )}

                {/* 2. AI DOSSIER SYNTHESIZER STUDIO */}
                <section className="synthesizer-studio" aria-labelledby="synthesizer-heading">
                    <div className="studio-card">
                        <div className="studio-card__header">
                            <div className="studio-card__title">
                                <span className="mono-idx">01</span>
                                <h2 id="synthesizer-heading">AI Interview Dossier Synthesizer</h2>
                            </div>
                            <div className="studio-card__badges">
                                <span className="status-pill status-pill--live">
                                    <span className="pulse-dot" />
                                    ENGINE READY
                                </span>
                                <span className="status-pill">GEMINI 2.5 FLASH</span>
                            </div>
                        </div>

                        <div className="studio-card__body">
                            {/* Left Wing: Target Job Specification */}
                            <div className="studio-wing studio-wing--left">
                                <div className="wing-header">
                                    <div className="wing-title">
                                        <span className="wing-bullet">A</span>
                                        <h3>Target Job Specification</h3>
                                    </div>
                                    <span className="requirement-tag requirement-tag--required">REQUIRED</span>
                                </div>

                                <p className="wing-instructions">
                                    Paste the complete job description, responsibilities, and technical requirements.
                                </p>

                                <div className="textarea-wrapper">
                                    <textarea
                                        id="jobDescription"
                                        name="jobDescription"
                                        value={jobDescription}
                                        onChange={(e) => setJobDescription(e.target.value)}
                                        className="studio-textarea"
                                        aria-label="Target Job Specification"
                                        placeholder="Paste target job specification here...&#10;&#10;e.g. 'Senior Backend Engineer: 5+ years experience with distributed systems, high-concurrency Node.js/Go services, PostgreSQL performance tuning, and Redis caching architectures...'"
                                        maxLength={5000}
                                    />
                                    <div className={`char-status ${charCount > 4500 ? 'char-status--warn' : ''}`}>
                                        <span className="char-count">{charCount}</span>
                                        <span className="char-limit">/ 5000 CHARS</span>
                                    </div>
                                </div>
                            </div>

                            {/* Center Hairline Divider */}
                            <div className="studio-divider" />

                            {/* Right Wing: Candidate Background & Resume */}
                            <div className="studio-wing studio-wing--right">
                                <div className="wing-header">
                                    <div className="wing-title">
                                        <span className="wing-bullet">B</span>
                                        <h3>Candidate Profile &amp; Resume</h3>
                                    </div>
                                    <span className="requirement-tag requirement-tag--recommended">RECOMMENDED</span>
                                </div>

                                <p className="wing-instructions">
                                    Provide a PDF resume or self-description for tailored competency and gap modeling.
                                </p>

                                {/* File Upload Area */}
                                <div className="resume-upload-zone">
                                    {selectedFile ? (
                                        <div className="file-attached-card">
                                            <div className="file-icon-box">
                                                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                                    <polyline points="14 2 14 8 20 8" />
                                                    <line x1="16" y1="13" x2="8" y2="13" />
                                                    <line x1="16" y1="17" x2="8" y2="17" />
                                                </svg>
                                            </div>
                                            <div className="file-info-col">
                                                <span className="file-name-text">{selectedFile.name}</span>
                                                <span className="file-meta-text">{formatFileSize(selectedFile.size)} • PDF ATTACHED</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={handleRemoveFile}
                                                className="file-detach-btn"
                                                title="Remove attached resume"
                                                aria-label="Remove attached resume"
                                            >
                                                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <line x1="18" y1="6" x2="6" y2="18" />
                                                    <line x1="6" y1="6" x2="18" y2="18" />
                                                </svg>
                                            </button>
                                        </div>
                                    ) : (
                                        <label
                                            className={`dropzone-surface ${isDragging ? 'dropzone-surface--active' : ''}`}
                                            htmlFor="resume"
                                            onDragOver={handleDragOver}
                                            onDragLeave={handleDragLeave}
                                            onDrop={handleDrop}
                                        >
                                            <div className="dropzone-icon">
                                                <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                                    <polyline points="17 8 12 3 7 8" />
                                                    <line x1="12" y1="3" x2="12" y2="15" />
                                                </svg>
                                            </div>
                                            <span className="dropzone-label">Click to browse or drop resume PDF</span>
                                            <span className="dropzone-hint">Text-based PDF format (Up to 5MB max)</span>
                                            <input
                                                ref={resumeInputRef}
                                                hidden
                                                type="file"
                                                id="resume"
                                                name="resume"
                                                accept=".pdf,application/pdf"
                                                onChange={(e) => {
                                                    if (e.target.files && e.target.files[0]) {
                                                        handleFileChange(e.target.files[0]);
                                                    }
                                                }}
                                            />
                                        </label>
                                    )}
                                </div>

                                <div className="or-hairline-separator">
                                    <span>OR ENTER BRIEF SUMMARY</span>
                                </div>

                                <div className="self-desc-group">
                                    <label htmlFor="selfDescription" className="self-desc-label">Quick Self-Description</label>
                                    <textarea
                                        value={selfDescription}
                                        onChange={(e) => setSelfDescription(e.target.value)}
                                        id="selfDescription"
                                        name="selfDescription"
                                        className="studio-textarea studio-textarea--compact"
                                        placeholder="Outline your core tech stack, years of experience, signature architecture wins..."
                                    />
                                </div>

                                <div className="privacy-memo">
                                    <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                                    </svg>
                                    <span>In-memory PDF parsing with strict magic-byte validation. Resumes are never stored on disk.</span>
                                </div>
                            </div>
                        </div>

                        {/* Studio Card Footer */}
                        <div className="studio-card__footer">
                            <div className="footer-telemetry">
                                <span className="telemetry-badge">EST. LATENCY: 10–15s</span>
                                <span className="telemetry-badge">E2E INFERENCE PIPELINE</span>
                            </div>

                            <button
                                type="button"
                                onClick={handleGenerateReport}
                                disabled={isGenerating}
                                className={`btn btn-primary btn-cockpit-action ${isGenerating ? 'btn-loading' : ''}`}
                            >
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                                </svg>
                                <span>{isGenerating ? "Synthesizing Dossier..." : "Synthesize Interview Dossier"}</span>
                            </button>
                        </div>
                    </div>
                </section>

                {/* 3. CAREER INTELLIGENCE TOOL SUITES */}
                <section className="intelligence-suites-deck" aria-label="Career Intelligence Tools">
                    <div className="deck-header">
                        <div className="deck-title-area">
                            <span className="deck-slug">SUITE / SPECIALIZED WORKSPACES</span>
                            <h2>Active Intelligence Engines</h2>
                        </div>
                        <span className="deck-note">DIRECT ACCESS WORKSTATIONS</span>
                    </div>

                    <div className="tools-grid">
                        {INTELLIGENCE_TOOLS.map((tool, idx) => (
                            <Link
                                key={idx}
                                to={tool.path}
                                className="tool-tile"
                            >
                                <div className="tool-tile__top">
                                    <span className="tool-badge">{tool.badge}</span>
                                    <span className="tool-arrow">→</span>
                                </div>
                                <h3 className="tool-name">{tool.title}</h3>
                                <p className="tool-desc">{tool.desc}</p>
                                <div className="tool-tile__bottom">
                                    <span className="tool-tag">{tool.tag}</span>
                                    <span className="launch-text">OPEN WORKSPACE</span>
                                </div>
                            </Link>
                        ))}
                    </div>
                </section>

                {/* 4. ACTIVE STRATEGY DOSSIERS INVENTORY */}
                <section className="dossier-inventory-section" aria-label="Saved Strategy Dossiers">
                    <div className="inventory-header">
                        <div className="inventory-title-col">
                            <span className="inventory-slug">ARCHIVE // SAVED PLAYBOOKS</span>
                            <h2>Active Interview Dossiers</h2>
                        </div>
                        <div className="inventory-meta">
                            <span className="inventory-count-pill">
                                {reports.length} {reports.length === 1 ? 'DOSSIER' : 'DOSSIERS'} ON RECORD
                            </span>
                        </div>
                    </div>

                    {isFetchingReports ? (
                        <div className="inventory-skeleton-grid">
                            <div className="skeleton-dossier-card" />
                            <div className="skeleton-dossier-card" />
                            <div className="skeleton-dossier-card" />
                        </div>
                    ) : reports.length > 0 ? (
                        <div className="dossiers-grid">
                            {reports.map((item) => (
                                <article
                                    key={item._id}
                                    className="dossier-card"
                                    onClick={() => navigate(`/interview/${item._id}`)}
                                    tabIndex={0}
                                    role="button"
                                    aria-label={`Open interview strategy for ${item.title || 'Target Job Position'}`}
                                    onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/interview/${item._id}`); }}
                                >
                                    <div className="dossier-card__top">
                                        <span className={`score-badge ${item.matchScore >= 80 ? 'score-badge--high' : item.matchScore >= 60 ? 'score-badge--mid' : 'score-badge--low'}`}>
                                            {item.matchScore}% MATCH
                                        </span>
                                        <button
                                            type="button"
                                            className="dossier-delete-btn"
                                            onClick={(e) => handleDeleteReport(e, item._id)}
                                            title="Delete dossier"
                                            aria-label="Delete dossier"
                                            disabled={deletingId === item._id}
                                        >
                                            {deletingId === item._id ? (
                                                <span className="cockpit-spinner-tiny" />
                                            ) : (
                                                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                    <polyline points="3 6 5 6 21 6" />
                                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                                </svg>
                                            )}
                                        </button>
                                    </div>

                                    <h3 className="dossier-card__title">{item.title || 'Target Job Position'}</h3>

                                    <div className="dossier-card__specs">
                                        <div className="spec-item">
                                            <span className="spec-label">SYNTHESIZED:</span>
                                            <span className="spec-val">
                                                {new Date(item.createdAt).toLocaleDateString(undefined, {
                                                    year: 'numeric',
                                                    month: 'short',
                                                    day: 'numeric'
                                                })}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="dossier-card__action-row">
                                        <span className="action-link-text">Open Full Playbook</span>
                                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <line x1="5" y1="12" x2="19" y2="12" />
                                            <polyline points="12 5 19 12 12 19" />
                                        </svg>
                                    </div>
                                </article>
                            ))}
                        </div>
                    ) : (
                        <div className="dossier-empty-state">
                            <div className="empty-symbol">[00]</div>
                            <h3>No Active Interview Dossiers</h3>
                            <p>
                                Paste a target job description in the Synthesizer Studio above to generate your first custom interview preparation playbook, complete with oral voice simulations, behavioral rubrics, and day-by-day roadmap.
                            </p>
                        </div>
                    )}
                </section>

                {/* AI GENERATION MODAL OVERLAY */}
                {isGenerating && (
                    <div className="cockpit-generation-overlay" role="dialog" aria-modal="true" aria-label="Synthesizing interview plan">
                        <div className="generation-cockpit-modal">
                            <div className="modal-topline">
                                <span className="modal-status-pill">INFERENCE RUNNING</span>
                                <span className="modal-engine-tag">GOOGLE GEMINI 2.5 FLASH</span>
                            </div>

                            <h2>Synthesizing Interview Strategy Dossier</h2>
                            <p className="modal-subtext">Constructing role-tailored technical questions, behavioral STAR rubrics, and competency vectors...</p>

                            <div className="generation-steps-list">
                                {GENERATION_STEPS.map((step, idx) => (
                                    <div
                                        key={idx}
                                        className={`generation-stage-row ${idx === progressStep ? 'generation-stage-row--active' : idx < progressStep ? 'generation-stage-row--complete' : ''}`}
                                    >
                                        <div className="stage-marker">
                                            {idx < progressStep ? (
                                                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                                            ) : (
                                                <span>0{idx + 1}</span>
                                            )}
                                        </div>
                                        <div className="stage-copy">
                                            <h4>{step.title}</h4>
                                            <p>{step.detail}</p>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="modal-progress-bar-container" role="progressbar" aria-valuenow={((progressStep + 1) / GENERATION_STEPS.length) * 100} aria-valuemin={0} aria-valuemax={100}>
                                <div
                                    className="modal-progress-bar-fill"
                                    style={{ width: `${((progressStep + 1) / GENERATION_STEPS.length) * 100}%` }}
                                />
                            </div>
                        </div>
                    </div>
                )}

            </div>
        </div>
    );
};

export default Home;
