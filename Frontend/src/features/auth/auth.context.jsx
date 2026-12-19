import React, { useState, useEffect, useRef, useCallback } from "react";
import AuthContext from "./AuthContext";
import { getMe, logout } from "./services/auth.api";
import {
    dispatchAuthResetEvent,
    handleCrossTabStorageEvent,
    handlePersistedPageShow,
    hasPendingLogout,
    initializeAuthSession,
    USER_STORAGE_KEY
} from "./utils/pendingLogout";

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(() => {
        if (hasPendingLogout()) {
            return null;
        }
        try {
            const storedUser = localStorage.getItem(USER_STORAGE_KEY);
            if (storedUser && storedUser !== "undefined") {
                return JSON.parse(storedUser);
            }
        } catch {
            // ignore JSON parse error
        }
        return null;
    });

    const [loading, setLoading] = useState(true);
    const authEpochRef = useRef(0);
    const latestUserRef = useRef(user);

    useEffect(() => {
        latestUserRef.current = user;
    }, [user]);

    const invalidateAuthEpoch = useCallback(() => {
        authEpochRef.current += 1;
        return authEpochRef.current;
    }, []);

    useEffect(() => {
        let isMounted = true;
        const startEpoch = authEpochRef.current;

        const initializeAuth = async () => {
            const { user: verifiedUser, pendingSync } = await initializeAuthSession({
                getMeFn: getMe,
                logoutFn: logout
            });

            if (pendingSync && !pendingSync.synced && pendingSync.error) {
                console.warn(
                    'Deferred server-side logout synchronization failed (network still unreachable):',
                    pendingSync.error.message
                );
            }

            if (isMounted && authEpochRef.current === startEpoch) {
                setUser(verifiedUser);
                setLoading(false);
            }
        };

        const handleRemoteSessionRefresh = async () => {
            const refreshEpoch = authEpochRef.current;
            const { user: verifiedUser } = await initializeAuthSession({
                getMeFn: getMe,
                logoutFn: logout
            });
            if (isMounted && authEpochRef.current === refreshEpoch) {
                setUser(verifiedUser);
            }
        };

        const handleStorage = (event) => {
            handleCrossTabStorageEvent(event, {
                setUser,
                onAuthReset: dispatchAuthResetEvent,
                onAuthInvalidate: invalidateAuthEpoch,
                onRemoteSessionRefresh: handleRemoteSessionRefresh
            });
        };

        const handlePageShow = (event) => {
            if (!event?.persisted) return;
            handlePersistedPageShow(event, {
                currentUser: latestUserRef.current,
                isAuthEpochCurrent: (epoch) => isMounted && authEpochRef.current === epoch,
                invalidateAuthEpoch,
                setUser: (nextUser) => { if (isMounted) setUser(nextUser); },
                onAuthReset: dispatchAuthResetEvent,
                getMeFn: getMe,
                logoutFn: logout
            });
        };

        window.addEventListener('storage', handleStorage);
        window.addEventListener('pageshow', handlePageShow);
        initializeAuth();

        return () => {
            isMounted = false;
            window.removeEventListener('storage', handleStorage);
            window.removeEventListener('pageshow', handlePageShow);
        };
    }, [invalidateAuthEpoch]);

    return (
        <AuthContext.Provider value={{ user, setUser, loading, setLoading, invalidateAuthEpoch }}>
            {children}
        </AuthContext.Provider>
    );
};
