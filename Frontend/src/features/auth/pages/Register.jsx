import React, { useState } from 'react';
import { useNavigate, Link, Navigate } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import { useTheme } from '../../../hooks/useTheme';
import '../auth.form.scss';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const Register = () => {
    const { user, handleRegister, loading } = useAuth();
    const { themeMode, setThemeMode } = useTheme();
    const navigate = useNavigate();

    const [username, setUsername] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [apiError, setApiError] = useState('');
    const [fieldErrors, setFieldErrors] = useState({});

    // Inverted Guard: If user is already authenticated, redirect to Cockpit
    if (!loading && user) {
        return <Navigate to="/dashboard" replace />;
    }

    const validateForm = () => {
        const errors = {};
        const trimmedUsername = username.trim();
        const trimmedEmail = email.trim();

        if (!trimmedUsername) {
            errors.username = 'Name or handle is required';
        } else if (trimmedUsername.length < 3) {
            errors.username = 'Must be at least 3 characters';
        }

        if (!trimmedEmail) {
            errors.email = 'Email address is required';
        } else if (!EMAIL_REGEX.test(trimmedEmail)) {
            errors.email = 'Please enter a valid email address';
        }

        if (!password) {
            errors.password = 'Password is required';
        } else if (password.length < 6) {
            errors.password = 'Must be at least 6 characters';
        }

        if (!confirmPassword) {
            errors.confirmPassword = 'Confirmation required';
        } else if (password !== confirmPassword) {
            errors.confirmPassword = 'Passwords do not match';
        }

        setFieldErrors(errors);
        return Object.keys(errors).length === 0;
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setApiError('');

        if (!validateForm()) {
            return;
        }

        setSubmitting(true);
        try {
            await handleRegister({
                username: username.trim(),
                email: email.trim().toLowerCase(),
                password
            });
            navigate('/dashboard');
        } catch (err) {
            setApiError(err.message || 'Registration failed. Please check your credentials and try again.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="auth-viewport">
            {/* Top Architectural Micro-Masthead */}
            <header className="auth-masthead" role="banner">
                <Link to="/" className="auth-masthead__brand" aria-label="CareerAI Platform Home">
                    <div className="brand-mark">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="12 2 2 7 12 12 22 7 12 2" />
                            <polyline points="2 17 12 22 22 17" />
                            <polyline points="2 12 12 17 22 12" />
                        </svg>
                    </div>
                    <span className="brand-title">CAREERAI</span>
                    <span className="brand-slug">GATEWAY V2.5 // CANDIDATE REGISTRATION</span>
                </Link>

                <div className="auth-masthead__actions">
                    <Link to="/" className="return-link">
                        <span>Overview</span>
                        <span>&rarr;</span>
                    </Link>

                    {/* 3-Way Adaptive Theme Selector */}
                    <div className="theme-toggle-group" role="group" aria-label="Theme mode selector">
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'light' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('light')}
                            title="Light theme"
                            aria-label="Switch to Light Theme"
                        >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="5" />
                                <line x1="12" y1="1" x2="12" y2="3" />
                                <line x1="12" y1="21" x2="12" y2="23" />
                                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                                <line x1="1" y1="12" x2="3" y2="12" />
                                <line x1="21" y1="12" x2="23" y2="12" />
                                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                            </svg>
                        </button>
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'dark' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('dark')}
                            title="Dark theme"
                            aria-label="Switch to Dark Theme"
                        >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                            </svg>
                        </button>
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'system' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('system')}
                            title="System theme"
                            aria-label="Switch to System Theme"
                        >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                                <line x1="8" y1="21" x2="16" y2="21" />
                                <line x1="12" y1="17" x2="12" y2="21" />
                            </svg>
                        </button>
                    </div>
                </div>
            </header>

            {/* Main Workstation Shell */}
            <main className="auth-workspace">
                <div className="auth-split-grid">
                    {/* Left: Registration Workstation */}
                    <div className="auth-form-column">
                        <div className="auth-form-header">
                            <div className="auth-telemetry-tag">
                                <span className="tag-dot" />
                                <span>ONBOARDING // CANDIDATE REGISTRATION</span>
                            </div>
                            <h1 className="auth-heading">
                                Create <span className="text-accent">Account.</span>
                            </h1>
                            <p className="auth-subhead">
                                Initialize your candidate dossier and access AI-tailored interview strategy playbooks.
                            </p>
                        </div>

                        {/* API Error Banner */}
                        {apiError && (
                            <div className="auth-error-alert" role="alert">
                                <div className="alert-icon">
                                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <circle cx="12" cy="12" r="10" />
                                        <line x1="12" y1="8" x2="12" y2="12" />
                                        <line x1="12" y1="16" x2="12.01" y2="16" />
                                    </svg>
                                </div>
                                <span className="alert-message">{apiError}</span>
                            </div>
                        )}

                        <form onSubmit={handleSubmit} className="auth-form" noValidate>
                            {/* Candidate Name / Handle Field */}
                            <div className="input-group">
                                <div className="field-header">
                                    <label htmlFor="register-username">Candidate Name or Handle</label>
                                    {fieldErrors.username && (
                                        <span className="field-error-msg" role="alert">
                                            {fieldErrors.username}
                                        </span>
                                    )}
                                </div>
                                <div className={`input-wrapper ${fieldErrors.username ? 'input-wrapper--error' : ''}`}>
                                    <svg className="input-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                                        <circle cx="12" cy="7" r="4" />
                                    </svg>
                                    <input
                                        id="register-username"
                                        name="username"
                                        type="text"
                                        autoComplete="name"
                                        placeholder="e.g. Mayur Dongare"
                                        value={username}
                                        onChange={(e) => {
                                            setUsername(e.target.value);
                                            if (fieldErrors.username) {
                                                setFieldErrors((prev) => ({ ...prev, username: undefined }));
                                            }
                                            if (apiError) setApiError('');
                                        }}
                                        disabled={submitting}
                                        required
                                    />
                                </div>
                            </div>

                            {/* Email Address Field */}
                            <div className="input-group">
                                <div className="field-header">
                                    <label htmlFor="register-email">Email Address</label>
                                    {fieldErrors.email && (
                                        <span className="field-error-msg" role="alert">
                                            {fieldErrors.email}
                                        </span>
                                    )}
                                </div>
                                <div className={`input-wrapper ${fieldErrors.email ? 'input-wrapper--error' : ''}`}>
                                    <svg className="input-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                                        <polyline points="22,6 12,13 2,6" />
                                    </svg>
                                    <input
                                        id="register-email"
                                        name="email"
                                        type="email"
                                        inputMode="email"
                                        autoComplete="email"
                                        placeholder="candidate@company.com"
                                        value={email}
                                        onChange={(e) => {
                                            setEmail(e.target.value);
                                            if (fieldErrors.email) {
                                                setFieldErrors((prev) => ({ ...prev, email: undefined }));
                                            }
                                            if (apiError) setApiError('');
                                        }}
                                        disabled={submitting}
                                        required
                                    />
                                </div>
                            </div>

                            {/* Password Field */}
                            <div className="input-group">
                                <div className="field-header">
                                    <label htmlFor="register-password">Password (min 6 characters)</label>
                                    {fieldErrors.password && (
                                        <span className="field-error-msg" role="alert">
                                            {fieldErrors.password}
                                        </span>
                                    )}
                                </div>
                                <div className={`input-wrapper ${fieldErrors.password ? 'input-wrapper--error' : ''}`}>
                                    <svg className="input-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                                    </svg>
                                    <input
                                        id="register-password"
                                        name="password"
                                        type={showPassword ? 'text' : 'password'}
                                        autoComplete="new-password"
                                        placeholder="Create an account password"
                                        value={password}
                                        onChange={(e) => {
                                            setPassword(e.target.value);
                                            if (fieldErrors.password) {
                                                setFieldErrors((prev) => ({ ...prev, password: undefined }));
                                            }
                                            if (apiError) setApiError('');
                                        }}
                                        disabled={submitting}
                                        required
                                    />
                                    <button
                                        type="button"
                                        className="password-toggle-btn"
                                        onClick={() => setShowPassword(!showPassword)}
                                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    >
                                        {showPassword ? (
                                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                                                <line x1="1" y1="1" x2="23" y2="23" />
                                            </svg>
                                        ) : (
                                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                                <circle cx="12" cy="12" r="3" />
                                            </svg>
                                        )}
                                    </button>
                                </div>
                            </div>

                            {/* Confirm Password Field */}
                            <div className="input-group">
                                <div className="field-header">
                                    <label htmlFor="register-confirm-password">Confirm Password</label>
                                    {fieldErrors.confirmPassword && (
                                        <span className="field-error-msg" role="alert">
                                            {fieldErrors.confirmPassword}
                                        </span>
                                    )}
                                </div>
                                <div className={`input-wrapper ${fieldErrors.confirmPassword ? 'input-wrapper--error' : ''}`}>
                                    <svg className="input-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                                    </svg>
                                    <input
                                        id="register-confirm-password"
                                        name="confirmPassword"
                                        type={showConfirmPassword ? 'text' : 'password'}
                                        autoComplete="new-password"
                                        placeholder="Re-enter password to verify"
                                        value={confirmPassword}
                                        onChange={(e) => {
                                            setConfirmPassword(e.target.value);
                                            if (fieldErrors.confirmPassword) {
                                                setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                                            }
                                            if (apiError) setApiError('');
                                        }}
                                        disabled={submitting}
                                        required
                                    />
                                    <button
                                        type="button"
                                        className="password-toggle-btn"
                                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                        aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                                    >
                                        {showConfirmPassword ? (
                                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                                                <line x1="1" y1="1" x2="23" y2="23" />
                                            </svg>
                                        ) : (
                                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                                <circle cx="12" cy="12" r="3" />
                                            </svg>
                                        )}
                                    </button>
                                </div>
                            </div>

                            {/* Submit Button */}
                            <button
                                type="submit"
                                className="auth-submit-btn"
                                disabled={submitting}
                            >
                                {submitting ? (
                                    <>
                                        <span className="btn-spinner" />
                                        <span>Generating Candidate Dossier...</span>
                                    </>
                                ) : (
                                    <span>Create Candidate Account &rarr;</span>
                                )}
                            </button>
                        </form>

                        {/* Footer Switch */}
                        <div className="auth-footer-switch">
                            <span>Already registered with CareerAI?</span>
                            <Link to="/login" className="switch-link">
                                Sign In to Cockpit &rarr;
                            </Link>
                        </div>
                    </div>

                    {/* Right: Platform Telemetry & Manifest */}
                    <div className="auth-manifest-column" aria-label="Onboarding Specifications">
                        <div className="manifest-header">
                            <span className="manifest-tag">CANDIDATE ONBOARDING // V2.5</span>
                            <h2 className="manifest-title">Direct Evaluation Readiness.</h2>
                        </div>

                        {/* 2x2 Telemetry Matrix */}
                        <div className="manifest-telemetry-grid" role="region" aria-label="Candidate System Matrix">
                            <div className="matrix-cell">
                                <span className="matrix-label">ONBOARDING TIME</span>
                                <span className="matrix-value">&lt; 60 SECONDS</span>
                            </div>
                            <div className="matrix-cell">
                                <span className="matrix-label">INFERENCE ENGINE</span>
                                <span className="matrix-value">GEMINI 2.5 FLASH</span>
                            </div>
                            <div className="matrix-cell">
                                <span className="matrix-label">DATA RETENTION</span>
                                <span className="matrix-value">EPHEMERAL IN-MEMORY</span>
                            </div>
                            <div className="matrix-cell">
                                <span className="matrix-label">STRATEGY SUITE</span>
                                <span className="matrix-value">FULL PLATFORM SUITE</span>
                            </div>
                        </div>

                        {/* Factual Capability Checklist */}
                        <ul className="manifest-feature-list">
                            <li className="feature-item">
                                <span className="feature-bullet">
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                </span>
                                <div>
                                    <strong>Automated Dossier Blueprint:</strong> Instant interview playbook synthesized directly against your target role.
                                </div>
                            </li>
                            <li className="feature-item">
                                <span className="feature-bullet">
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                </span>
                                <div>
                                    <strong>STAR Response Evaluation:</strong> Real-time behavioral scenario practice with architectural scoring metrics.
                                </div>
                            </li>
                            <li className="feature-item">
                                <span className="feature-bullet">
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                </span>
                                <div>
                                    <strong>Compensation Intelligence:</strong> Data-driven negotiation curves, leveling guides, and counter-offer scripts.
                                </div>
                            </li>
                        </ul>

                        {/* Bottom Status Rule */}
                        <div className="manifest-footer-bar">
                            <div className="status-badge">
                                <span className="status-pulse" />
                                <span>ONBOARDING GATEWAY ACTIVE</span>
                            </div>
                            <span className="version-stamp">BUILD 2026.11</span>
                        </div>
                    </div>
                </div>
            </main>
        </div>
    );
};

export default Register;
