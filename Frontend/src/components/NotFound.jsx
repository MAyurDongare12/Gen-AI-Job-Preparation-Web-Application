import React from 'react';
import { Link } from 'react-router';

const NotFound = () => {
    return (
        <div style={{
            minHeight: '80vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '2rem',
            backgroundColor: 'var(--bg-base)',
            color: 'var(--text-primary)'
        }}>
            <span className="eyebrow" style={{ marginBottom: '1rem' }}>ERROR 404</span>
            <h1 style={{ fontSize: '3.5rem', fontWeight: '800', margin: '0 0 0.5rem', color: 'var(--accent-primary)' }}>
                404
            </h1>
            <h2 style={{ fontSize: '1.5rem', margin: '0 0 1rem', color: 'var(--text-primary)' }}>
                Coordinate Not Found
            </h2>
            <p style={{ color: 'var(--text-muted)', maxWidth: '440px', marginBottom: '2rem', fontSize: '0.9375rem', lineHeight: '1.6' }}>
                The requested URL does not match any route in the career intelligence matrix. It may have been relocated or archived.
            </p>
            <Link to="/dashboard" className="btn btn-primary btn-md">
                Return to Career Cockpit
            </Link>
        </div>
    );
};

export default NotFound;
