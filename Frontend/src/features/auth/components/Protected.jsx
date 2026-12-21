import { useAuth } from "../hooks/useAuth";
import { Navigate, useLocation } from "react-router";
import React, { useEffect } from "react";
import { hasPendingLogout } from "../utils/pendingLogout";

const Protected = ({ children }) => {
    const {
        loading,
        user,
        needsProtectedVerification,
        verifyingProtected,
        ensureProtectedSession
    } = useAuth();
    const location = useLocation();

    const shouldVerifySession =
        !loading &&
        !user &&
        Boolean(needsProtectedVerification) &&
        !hasPendingLogout();

    useEffect(() => {
        if (shouldVerifySession && typeof ensureProtectedSession === 'function') {
            void ensureProtectedSession();
        }
    }, [shouldVerifySession, ensureProtectedSession]);

    if (loading || verifyingProtected || shouldVerifySession) {
        return (
            <div style={{
                minHeight: '100vh',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'var(--color-paper, #F3F0E8)',
                color: 'var(--color-ink, #171717)',
                gap: '1rem',
                fontFamily: 'var(--font-mono, monospace)'
            }}>
                <div style={{
                    width: '36px',
                    height: '36px',
                    border: '2px solid var(--color-border, #D8D4CA)',
                    borderTopColor: 'var(--color-orange, #E85D36)',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite'
                }} />
                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                <p style={{ color: 'var(--color-stone, #5C5B54)', fontSize: '0.8125rem', letterSpacing: '0.04em' }}>AUTHENTICATING SESSION...</p>
            </div>
        );
    }

    if (!user) {
        return <Navigate to={'/login'} replace state={{ from: location }} />;
    }

    return children;
};

export default Protected;
