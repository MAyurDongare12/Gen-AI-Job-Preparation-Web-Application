import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router';
import { useAuth } from '../features/auth/hooks/useAuth';
import { useTheme } from '../hooks/useTheme';
import './Navbar.scss';

const NAV_LINKS = [
    {
        to: '/dashboard',
        label: 'Cockpit',
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="7" height="9" x="3" y="3" rx="1" />
                <rect width="7" height="5" x="14" y="3" rx="1" />
                <rect width="7" height="9" x="14" y="12" rx="1" />
                <rect width="7" height="5" x="3" y="16" rx="1" />
            </svg>
        )
    },
    {
        to: '/salary-war-room',
        label: 'Salary War Room',
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="1" x2="12" y2="23"/>
                <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
            </svg>
        )
    },
    {
        to: '/company-intelligence',
        label: 'Company Intel',
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="16" height="20" x="4" y="2" rx="2" ry="2"/>
                <path d="M9 22v-4h6v4"/>
                <path d="M8 6h.01M16 6h.01M8 10h.01M16 10h.01M8 14h.01M16 14h.01"/>
            </svg>
        )
    },
    {
        to: '/portfolio-auditor',
        label: 'Code Auditor',
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="16 18 22 12 16 6"/>
                <polyline points="8 6 2 12 8 18"/>
            </svg>
        )
    },
    {
        to: '/referral-engine',
        label: 'Referral Engine',
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/>
                <circle cx="9" cy="7" r="4"/>
                <path d="M22 21v-2a4 4 0 0 0-3-3.87"/>
                <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
            </svg>
        )
    }
];

const Navbar = () => {
    const { user, handleLogout } = useAuth();
    const { themeMode, setThemeMode } = useTheme();
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const dropdownRef = useRef(null);
    const mobileDrawerRef = useRef(null);
    const navigate = useNavigate();
    const location = useLocation();

    // Close dropdown on outside click
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Handle ESC key to dismiss menus for full accessibility
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (dropdownOpen) setDropdownOpen(false);
                if (mobileMenuOpen) setMobileMenuOpen(false);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [dropdownOpen, mobileMenuOpen]);

    // Prevent body scroll when mobile drawer is open
    useEffect(() => {
        if (mobileMenuOpen) {
            document.body.style.overflow = 'hidden';
            document.documentElement.style.overflow = 'hidden';
        } else {
            document.body.style.overflow = '';
            document.documentElement.style.overflow = '';
        }
        return () => {
            document.body.style.overflow = '';
            document.documentElement.style.overflow = '';
        };
    }, [mobileMenuOpen]);

    const onLogout = async () => {
        setDropdownOpen(false);
        setMobileMenuOpen(false);
        await handleLogout();
        navigate('/login');
    };

    const initial = user?.username ? user.username.charAt(0).toUpperCase() : 'U';
    const isLandingPage = location.pathname === '/';

    return (
        <header className="app-navbar" role="banner">
            <div className="navbar-container">
                <Link
                    to={user ? "/dashboard" : "/"}
                    className="navbar-brand"
                    aria-label="CareerAI Platform Home"
                    onClick={() => setMobileMenuOpen(false)}
                >
                    <div className="brand-icon">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="12 2 2 7 12 12 22 7 12 2" />
                            <polyline points="2 17 12 22 22 17" />
                            <polyline points="2 12 12 17 22 12" />
                        </svg>
                    </div>
                    <div className="brand-text">
                        <span className="brand-name">Career<span className="brand-accent">AI</span></span>
                        <span className="brand-badge">EDITORIAL</span>
                    </div>
                </Link>

                {/* Desktop Navigation Links */}
                {!isLandingPage && (
                    <nav className="navbar-links" aria-label="Main Navigation">
                        {NAV_LINKS.map((link) => (
                            <Link
                                key={link.to}
                                to={link.to}
                                className={`nav-link ${location.pathname === link.to ? 'nav-link--active' : ''}`}
                            >
                                <span className="nav-link__icon">{link.icon}</span>
                                <span>{link.label}</span>
                            </Link>
                        ))}
                    </nav>
                )}

                <div className="navbar-actions">
                    {/* 3-Way Adaptive Theme Selector */}
                    <div className="theme-toggle-group" role="group" aria-label="Theme mode selector">
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'light' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('light')}
                            title="Light theme"
                            aria-label="Switch to Light Theme"
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="5"/>
                                <line x1="12" y1="1" x2="12" y2="3"/>
                                <line x1="12" y1="21" x2="12" y2="23"/>
                                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
                                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
                                <line x1="1" y1="12" x2="3" y2="12"/>
                                <line x1="21" y1="12" x2="23" y2="12"/>
                                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
                                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
                            </svg>
                        </button>
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'dark' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('dark')}
                            title="Dark theme"
                            aria-label="Switch to Dark Theme"
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
                            </svg>
                        </button>
                        <button
                            type="button"
                            className={`theme-btn ${themeMode === 'system' ? 'theme-btn--active' : ''}`}
                            onClick={() => setThemeMode('system')}
                            title="System theme"
                            aria-label="Switch to System Theme"
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="2" y="3" width="20" height="14" rx="2" ry="2"/>
                                <line x1="8" y1="21" x2="16" y2="21"/>
                                <line x1="12" y1="17" x2="12" y2="21"/>
                            </svg>
                        </button>
                    </div>

                    {user ? (
                        <div className="user-menu-container" ref={dropdownRef}>
                            <button
                                type="button"
                                className="user-avatar-btn"
                                onClick={() => setDropdownOpen(!dropdownOpen)}
                                title={user.username}
                                aria-label="User profile menu"
                                aria-expanded={dropdownOpen}
                            >
                                <span className="avatar-circle">{initial}</span>
                                <span className="avatar-username">{user.username}</span>
                                <svg
                                    className={`avatar-chevron ${dropdownOpen ? 'avatar-chevron--open' : ''}`}
                                    xmlns="http://www.w3.org/2000/svg"
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                >
                                    <polyline points="6 9 12 15 18 9" />
                                </svg>
                            </button>

                            {dropdownOpen && (
                                <div className="user-dropdown" role="menu">
                                    <div className="dropdown-header">
                                        <p className="dropdown-user-name">{user.username}</p>
                                        <p className="dropdown-user-email">{user.email}</p>
                                    </div>
                                    <div className="dropdown-divider" />
                                    <Link
                                        to="/dashboard"
                                        className="dropdown-item"
                                        role="menuitem"
                                        onClick={() => setDropdownOpen(false)}
                                    >
                                        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <rect width="7" height="9" x="3" y="3" rx="1" />
                                            <rect width="7" height="5" x="14" y="3" rx="1" />
                                            <rect width="7" height="9" x="14" y="12" rx="1" />
                                            <rect width="7" height="5" x="3" y="16" rx="1" />
                                        </svg>
                                        Career Cockpit
                                    </Link>
                                    <div className="dropdown-divider" />
                                    <button
                                        type="button"
                                        className="dropdown-item dropdown-item--danger"
                                        role="menuitem"
                                        onClick={onLogout}
                                    >
                                        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                                            <polyline points="16 17 21 12 16 7" />
                                            <line x1="21" x2="9" y1="12" y2="12" />
                                        </svg>
                                        Sign Out
                                    </button>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="auth-buttons">
                            <Link to="/login" className="btn btn-ghost btn-sm">Sign In</Link>
                            <Link to="/register" className="btn btn-primary btn-sm">Get Started</Link>
                        </div>
                    )}

                    {/* Universal Mobile Hamburger Menu Toggle */}
                    <button
                        type="button"
                        className="mobile-nav-toggle"
                        onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                        aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
                        aria-expanded={mobileMenuOpen}
                    >
                        {mobileMenuOpen ? (
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18"/>
                                <line x1="6" y1="6" x2="18" y2="18"/>
                            </svg>
                        ) : (
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="3" y1="12" x2="21" y2="12"/>
                                <line x1="3" y1="6" x2="21" y2="6"/>
                                <line x1="3" y1="18" x2="21" y2="18"/>
                            </svg>
                        )}
                    </button>
                </div>
            </div>

            {/* Accessible Mobile Navigation Drawer (Overlay + Drawer) */}
            {mobileMenuOpen && (
                <div
                    className="mobile-nav-drawer"
                    ref={mobileDrawerRef}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Mobile Navigation"
                >
                    {!user && (
                        <div className="mobile-drawer-auth">
                            <Link
                                to="/register"
                                className="btn btn-primary w-full mobile-drawer-btn"
                                onClick={() => setMobileMenuOpen(false)}
                            >
                                Launch Preparation Cockpit
                            </Link>
                            <Link
                                to="/login"
                                className="btn btn-secondary w-full mobile-drawer-btn"
                                onClick={() => setMobileMenuOpen(false)}
                            >
                                Sign In to Existing Account
                            </Link>
                        </div>
                    )}

                    <div className="mobile-drawer-section-title">
                        <span>PLATFORM CAPABILITIES</span>
                    </div>

                    <div className="mobile-drawer-links">
                        {NAV_LINKS.map((link) => (
                            <Link
                                key={link.to}
                                to={link.to}
                                className={`mobile-nav-link ${location.pathname === link.to ? 'mobile-nav-link--active' : ''}`}
                                onClick={() => setMobileMenuOpen(false)}
                            >
                                <span className="mobile-nav-link__icon">{link.icon}</span>
                                <span>{link.label}</span>
                            </Link>
                        ))}
                    </div>

                    {user && (
                        <div className="mobile-drawer-user-footer">
                            <div className="mobile-user-info">
                                <span className="avatar-circle">{initial}</span>
                                <div className="user-details">
                                    <span className="user-name">{user.username}</span>
                                    <span className="user-email">{user.email}</span>
                                </div>
                            </div>
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm w-full"
                                onClick={onLogout}
                            >
                                Sign Out
                            </button>
                        </div>
                    )}
                </div>
            )}
        </header>
    );
};

export default Navbar;
