export const PENDING_LOGOUT_KEY = 'careerai_pending_logout';
export const USER_STORAGE_KEY = 'user';
export const AUTH_SYNC_KEY = 'careerai_auth_sync';
export const AUTH_RESET_EVENT = 'careerai:auth-reset';

let syncSequence = 0;

function getDefaultStorage() {
    try {
        return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch {
        return null;
    }
}

export function dispatchAuthResetEvent() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(AUTH_RESET_EVENT));
    }
}

function parseAuthSyncPayload(rawValue) {
    if (!rawValue || typeof rawValue !== 'string') return null;
    try {
        const parsed = JSON.parse(rawValue);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function getLogoutSyncMarker(storage = getDefaultStorage()) {
    try {
        const raw = storage?.getItem(AUTH_SYNC_KEY);
        const parsed = parseAuthSyncPayload(raw);
        return parsed?.type === 'logout' ? raw : null;
    } catch {
        return null;
    }
}

/**
 * Emits a strictly non-sensitive synchronization signal via localStorage so
 * other open tabs receive a native `storage` event without storing JWTs,
 * cookies, credentials, or user data.
 */
export function broadcastAuthSyncSignal(type = 'logout', storage = getDefaultStorage()) {
    try {
        syncSequence += 1;
        storage?.setItem(
            AUTH_SYNC_KEY,
            JSON.stringify({
                type: String(type || 'logout'),
                ts: Date.now(),
                seq: syncSequence
            })
        );
    } catch {
        // ignore storage error
    }
}

export function hasPendingLogout(storage = getDefaultStorage()) {
    try {
        return storage?.getItem(PENDING_LOGOUT_KEY) === 'true';
    } catch {
        return false;
    }
}

export function markPendingLogout(storage = getDefaultStorage()) {
    try {
        storage?.setItem(PENDING_LOGOUT_KEY, 'true');
    } catch {
        // ignore storage error
    }
}

export function clearPendingLogout(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(PENDING_LOGOUT_KEY);
    } catch {
        // ignore storage error
    }
}

export function removeStoredUser(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(USER_STORAGE_KEY);
    } catch {
        // ignore storage error
    }
}

export function setStoredUser(user, storage = getDefaultStorage()) {
    try {
        storage?.setItem(USER_STORAGE_KEY, JSON.stringify(user));
    } catch {
        // ignore storage error
    }
}

/**
 * Attempts a single server-side logout if a pending offline logout flag exists.
 * Clears the flag only when the server confirms revocation succeeded.
 */
export async function syncPendingLogout({ logoutFn, storage = getDefaultStorage() }) {
    if (!hasPendingLogout(storage)) {
        return { synced: true, hadPending: false, error: null };
    }

    try {
        await logoutFn();
        clearPendingLogout(storage);
        return { synced: true, hadPending: true, error: null };
    } catch (err) {
        // Preserve pending flag so unrevoked prior session is not forgotten
        markPendingLogout(storage);
        return { synced: false, hadPending: true, error: err };
    }
}

/**
 * Executes startup session initialization while suppressing session restoration
 * whenever an offline logout remains pending server confirmation.
 */
export function hasStoredSessionHint(storage = getDefaultStorage()) {
    return readStoredUserSafe(storage) !== null;
}

export async function initializeAuthSession({
    getMeFn,
    logoutFn,
    storage = getDefaultStorage(),
    onlyWithSessionHint = false
}) {
    if (hasPendingLogout(storage)) {
        const pendingSync = await syncPendingLogout({ logoutFn, storage });
        removeStoredUser(storage);
        return { user: null, pendingSync };
    }

    if (onlyWithSessionHint && !hasStoredSessionHint(storage)) {
        removeStoredUser(storage);
        return { user: null, pendingSync: null, skippedProbe: true };
    }

    const logoutMarkerBefore = getLogoutSyncMarker(storage);

    try {
        const data = await getMeFn();
        // If another tab initiated logout or marked pending offline logout while getMe() was in flight,
        // refuse to restore the stale session.
        if (hasPendingLogout(storage) || getLogoutSyncMarker(storage) !== logoutMarkerBefore) {
            removeStoredUser(storage);
            return { user: null, pendingSync: null };
        }
        if (data?.user) {
            setStoredUser(data.user, storage);
            return { user: data.user, pendingSync: null };
        }
        removeStoredUser(storage);
        return { user: null, pendingSync: null };
    } catch {
        removeStoredUser(storage);
        return { user: null, pendingSync: null };
    }
}

/**
 * Executes user logout, persisting the pending revocation flag on network or 5xx failures
 * while always purging local session state and notifying other open tabs.
 */
export async function executeLogoutWithOfflineFallback({
    logoutFn,
    storage = getDefaultStorage(),
    setUser,
    onAuthReset
}) {
    let serverInvalidated = false;
    let logoutError = null;

    try {
        await logoutFn();
        serverInvalidated = true;
        clearPendingLogout(storage);
    } catch (err) {
        logoutError = err;
        markPendingLogout(storage);
    } finally {
        setUser?.(null);
        onAuthReset?.();
        removeStoredUser(storage);
        broadcastAuthSyncSignal('logout', storage);
    }

    return {
        success: true,
        serverInvalidated,
        error: logoutError ? logoutError.message : null
    };
}

/**
 * Completes any pending previous-session revocation before authenticating a new session.
 * Refuses to replace the active browser cookie if prior-session revocation fails.
 */
export async function authenticateWithPendingRevocation({
    authFn,
    logoutFn,
    storage = getDefaultStorage(),
    setUser,
    onAuthReset
}) {
    if (hasPendingLogout(storage)) {
        const syncResult = await syncPendingLogout({ logoutFn, storage });
        if (!syncResult.synced) {
            setUser?.(null);
            removeStoredUser(storage);
            const reason = syncResult.error?.message ? ` (${syncResult.error.message})` : '';
            throw new Error(
                `Previous session could not be revoked on the server yet${reason}. Please check your connection and try again.`
            );
        }
    }

    try {
        const data = await authFn();
        if (data?.user) {
            onAuthReset?.();
            setUser?.(data.user);
            setStoredUser(data.user, storage);
            broadcastAuthSyncSignal('session_reset', storage);
        }
        return data;
    } catch (err) {
        setUser?.(null);
        removeStoredUser(storage);
        throw err;
    }
}

/**
 * Handles browser `storage` events emitted by another tab.
 * Never triggers network logout calls, never writes back to storage (avoiding loops),
 * and never clears `careerai_pending_logout`.
 */
export function handleCrossTabStorageEvent(
    event,
    { setUser, onAuthReset, onAuthInvalidate, onRemoteSessionRefresh, storage = getDefaultStorage() } = {}
) {
    if (!event) {
        return { invalidated: false, action: 'ignored' };
    }
    if (event.storageArea && storage && event.storageArea !== storage) {
        return { invalidated: false, action: 'ignored' };
    }

    if (event.key === AUTH_SYNC_KEY) {
        const payload = parseAuthSyncPayload(event.newValue);
        if (!payload) {
            return { invalidated: false, action: 'ignored' };
        }

        if (payload.type === 'logout') {
            onAuthInvalidate?.();
            setUser?.(null);
            onAuthReset?.();
            return { invalidated: true, action: 'logout_sync' };
        }

        if (payload.type === 'session_reset') {
            onAuthInvalidate?.();
            onAuthReset?.();
            if (hasPendingLogout(storage)) {
                setUser?.(null);
            } else {
                onRemoteSessionRefresh?.();
            }
            return { invalidated: true, action: 'session_reset' };
        }

        return { invalidated: false, action: 'ignored' };
    }

    const isPendingMarked = event.key === PENDING_LOGOUT_KEY && event.newValue === 'true';
    const isUserRemoved = event.key === USER_STORAGE_KEY && event.newValue === null;
    const isStorageCleared = event.key === null;

    if (isPendingMarked || isUserRemoved || isStorageCleared) {
        onAuthInvalidate?.();
        setUser?.(null);
        onAuthReset?.();
        return { invalidated: true, action: event.key || 'storage_clear' };
    }

    return { invalidated: false, action: 'ignored' };
}

export function readStoredUserSafe(storage = getDefaultStorage()) {
    try {
        const raw = storage?.getItem(USER_STORAGE_KEY);
        if (!raw || raw === 'undefined') return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        if (!parsed._id && !parsed.id && !parsed.email && !parsed.username) return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * Reconciles authentication & interview state when the browser restores a page
 * from back-forward cache (`pageshow` with `event.persisted === true`).
 * Covers logout, account switching, pending offline logout, and stale async responses
 * without triggering full-page reloads or duplicate loops.
 */
export async function handlePersistedPageShow(
    event,
    {
        currentUser = null,
        isAuthEpochCurrent,
        invalidateAuthEpoch,
        setUser,
        onAuthReset,
        getMeFn,
        logoutFn,
        storage = getDefaultStorage()
    } = {}
) {
    if (!event || !event.persisted) {
        return { reconciled: false, action: 'not_persisted' };
    }

    if (hasPendingLogout(storage)) {
        invalidateAuthEpoch?.();
        setUser?.(null);
        onAuthReset?.();
        removeStoredUser(storage);
        const pendingSync = logoutFn ? await syncPendingLogout({ logoutFn, storage }) : null;
        return { reconciled: true, action: 'pending_logout', pendingSync };
    }

    const storedUser = readStoredUserSafe(storage);
    const currentId = currentUser?._id || currentUser?.id || null;
    const storedId = storedUser?._id || storedUser?.id || null;

    if (!storedUser || !storedId) {
        invalidateAuthEpoch?.();
        setUser?.(null);
        onAuthReset?.();
        removeStoredUser(storage);
        return { reconciled: true, action: 'cleared_logged_out' };
    }

    const epochAtStart = invalidateAuthEpoch ? invalidateAuthEpoch() : null;
    const logoutMarkerBefore = getLogoutSyncMarker(storage);
    const accountSwitchedLocally = !currentId || storedId !== currentId;

    if (accountSwitchedLocally) {
        setUser?.(null);
        onAuthReset?.();
    }

    if (typeof getMeFn !== 'function') {
        return { reconciled: true, action: accountSwitchedLocally ? 'switched_no_fetch' : 'verified_local' };
    }

    try {
        const data = await getMeFn();
        const epochStillCurrent = !isAuthEpochCurrent || epochAtStart === null || isAuthEpochCurrent(epochAtStart);
        if (!epochStillCurrent || hasPendingLogout(storage) || getLogoutSyncMarker(storage) !== logoutMarkerBefore) {
            setUser?.(null);
            onAuthReset?.();
            removeStoredUser(storage);
            return { reconciled: true, action: 'stale_aborted' };
        }

        const verifiedUser = data?.user || null;
        const verifiedId = verifiedUser?._id || verifiedUser?.id || null;
        if (!verifiedUser || !verifiedId) {
            setUser?.(null);
            onAuthReset?.();
            removeStoredUser(storage);
            return { reconciled: true, action: 'unauthenticated_server' };
        }

        if (!accountSwitchedLocally && currentId && verifiedId !== currentId) {
            onAuthReset?.();
        }
        setStoredUser(verifiedUser, storage);
        setUser?.(verifiedUser);
        return { reconciled: true, action: currentId && verifiedId !== currentId ? 'account_switched' : 'verified_server', user: verifiedUser };
    } catch {
        const epochStillCurrent = !isAuthEpochCurrent || epochAtStart === null || isAuthEpochCurrent(epochAtStart);
        if (!epochStillCurrent) {
            return { reconciled: true, action: 'stale_aborted' };
        }
        setUser?.(null);
        onAuthReset?.();
        removeStoredUser(storage);
        return { reconciled: true, action: 'reauth_failed' };
    }
}
