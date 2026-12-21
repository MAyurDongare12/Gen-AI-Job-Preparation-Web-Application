import { useContext } from "react";
import { AuthContext } from "../AuthContext";
import { login, register, logout } from "../services/auth.api";
import {
    authenticateWithPendingRevocation,
    dispatchAuthResetEvent,
    executeLogoutWithOfflineFallback
} from "../utils/pendingLogout";

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error("useAuth must be used within an AuthProvider");
    }
    const {
        user,
        setUser,
        loading,
        setLoading,
        invalidateAuthEpoch,
        needsProtectedVerification = false,
        verifyingProtected = false,
        ensureProtectedSession
    } = context;

    const handleLogin = async ({ email, password }) => {
        invalidateAuthEpoch?.();
        setLoading(true);
        try {
            return await authenticateWithPendingRevocation({
                authFn: () => login({ email, password }),
                logoutFn: logout,
                setUser,
                onAuthReset: dispatchAuthResetEvent
            });
        } finally {
            setLoading(false);
        }
    };

    const handleRegister = async ({ username, email, password }) => {
        invalidateAuthEpoch?.();
        setLoading(true);
        try {
            return await authenticateWithPendingRevocation({
                authFn: () => register({ username, email, password }),
                logoutFn: logout,
                setUser,
                onAuthReset: dispatchAuthResetEvent
            });
        } finally {
            setLoading(false);
        }
    };

    const handleLogout = async () => {
        invalidateAuthEpoch?.();
        setLoading(true);
        try {
            const result = await executeLogoutWithOfflineFallback({
                logoutFn: logout,
                setUser,
                onAuthReset: dispatchAuthResetEvent
            });
            if (!result.serverInvalidated && result.error) {
                console.warn('Server-side token invalidation failed (e.g. offline/network issue):', result.error);
            }
            return result;
        } finally {
            setLoading(false);
        }
    };

    return {
        user,
        loading,
        handleLogin,
        handleRegister,
        handleLogout,
        needsProtectedVerification,
        verifyingProtected,
        ensureProtectedSession
    };
};
