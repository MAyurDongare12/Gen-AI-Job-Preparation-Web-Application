import React, { useState, useEffect, useRef, useCallback } from "react";
import AuthContext from "./AuthContext";
import { getMe, logout } from "./services/auth.api";
import {
    dispatchAuthResetEvent,
    handleCrossTabStorageEvent,
    handlePersistedPageShow,
    hasPendingLogout,
    initializeAuthSession,
    readStoredUserSafe
} from "./utils/pendingLogout";

export const AuthProvider = ({ children }) => {
    const [user, setUserState] = useState(() => {
        if (hasPendingLogout()) {
            return null;
        }
        return readStoredUserSafe();
    });

    const [loading, setLoading] = useState(true);
    const [needsProtectedVerification, setNeedsProtectedVerification] = useState(false);
    const [verifyingProtected, setVerifyingProtected] = useState(false);

    const authEpochRef = useRef(0);
    const latestUserRef = useRef(user);
    const isMountedRef = useRef(true);
    const protectedVerifyPromiseRef = useRef(null);

    useEffect(() => {
        latestUserRef.current = user;
    }, [user]);

    const applySessionUser = useCallback((nextUser) => {
        setUserState(nextUser);
        setNeedsProtectedVerification(false);
    }, []);

    const invalidateAuthEpoch = useCallback(() => {
        authEpochRef.current += 1;
        protectedVerifyPromiseRef.current = null;
        return authEpochRef.current;
    }, []);

    const ensureProtectedSession = useCallback(async () => {
        if (hasPendingLogout()) {
            setNeedsProtectedVerification(false);
            return null;
        }

        if (latestUserRef.current) {
            setNeedsProtectedVerification(false);
            return latestUserRef.current;
        }

        if (protectedVerifyPromiseRef.current) {
            return protectedVerifyPromiseRef.current;
        }

        const verifyEpoch = authEpochRef.current;
        setVerifyingProtected(true);

        const verifyPromise = (async () => {
            try {
                const { user: verifiedUser, pendingSync } = await initializeAuthSession({
                    getMeFn: getMe,
                    logoutFn: logout,
                    onlyWithSessionHint: false
                });

                if (pendingSync && !pendingSync.synced && pendingSync.error) {
                    console.warn(
                        'Deferred server-side logout synchronization failed (network still unreachable):',
                        pendingSync.error.message
                    );
                }

                if (isMountedRef.current && authEpochRef.current === verifyEpoch) {
                    setUserState(verifiedUser);
                    setNeedsProtectedVerification(false);
                    return verifiedUser;
                }

                return null;
            } finally {
                if (protectedVerifyPromiseRef.current === verifyPromise) {
                    protectedVerifyPromiseRef.current = null;
                }
                if (isMountedRef.current) {
                    setNeedsProtectedVerification(false);
                    setVerifyingProtected(false);
                }
            }
        })();

        protectedVerifyPromiseRef.current = verifyPromise;
        return verifyPromise;
    }, []);

    useEffect(() => {
        isMountedRef.current = true;
        const startEpoch = authEpochRef.current;

        const initializeAuth = async () => {
            const { user: verifiedUser, pendingSync, skippedProbe } = await initializeAuthSession({
                getMeFn: getMe,
                logoutFn: logout,
                onlyWithSessionHint: true
            });

            if (pendingSync && !pendingSync.synced && pendingSync.error) {
                console.warn(
                    'Deferred server-side logout synchronization failed (network still unreachable):',
                    pendingSync.error.message
                );
            }

            if (isMountedRef.current && authEpochRef.current === startEpoch) {
                setUserState(verifiedUser);
                setNeedsProtectedVerification(Boolean(skippedProbe && !hasPendingLogout()));
                setLoading(false);
            }
        };

        const handleRemoteSessionRefresh = async () => {
            const refreshEpoch = authEpochRef.current;
            const { user: verifiedUser, skippedProbe } = await initializeAuthSession({
                getMeFn: getMe,
                logoutFn: logout,
                onlyWithSessionHint: true
            });
            if (isMountedRef.current && authEpochRef.current === refreshEpoch) {
                setUserState(verifiedUser);
                setNeedsProtectedVerification(Boolean(skippedProbe && !hasPendingLogout()));
            }
        };

        const handleStorage = (event) => {
            handleCrossTabStorageEvent(event, {
                setUser: applySessionUser,
                onAuthReset: dispatchAuthResetEvent,
                onAuthInvalidate: invalidateAuthEpoch,
                onRemoteSessionRefresh: handleRemoteSessionRefresh
            });
        };

        const handlePageShow = (event) => {
            if (!event?.persisted) return;
            handlePersistedPageShow(event, {
                currentUser: latestUserRef.current,
                isAuthEpochCurrent: (epoch) => isMountedRef.current && authEpochRef.current === epoch,
                invalidateAuthEpoch,
                setUser: (nextUser) => {
                    if (isMountedRef.current) {
                        applySessionUser(nextUser);
                    }
                },
                onAuthReset: dispatchAuthResetEvent,
                getMeFn: getMe,
                logoutFn: logout
            });
        };

        window.addEventListener('storage', handleStorage);
        window.addEventListener('pageshow', handlePageShow);
        initializeAuth();

        return () => {
            isMountedRef.current = false;
            window.removeEventListener('storage', handleStorage);
            window.removeEventListener('pageshow', handlePageShow);
        };
    }, [applySessionUser, invalidateAuthEpoch]);

    return (
        <AuthContext.Provider
            value={{
                user,
                setUser: applySessionUser,
                loading,
                setLoading,
                invalidateAuthEpoch,
                needsProtectedVerification,
                verifyingProtected,
                ensureProtectedSession
            }}
        >
            {children}
        </AuthContext.Provider>
    );
};
