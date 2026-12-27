import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";

import { nativeFirebase } from "../auth/nativeFirebase";
import { subscribeAuthSessionInvalidation } from "../auth/authSessionEvents";
import {
    clearPendingPath as clearPendingPathStorage,
    clearProfileNameSuggestion as clearProfileNameSuggestionStorage,
    getPendingPath,
    getProfileNameSuggestion,
    savePendingPath,
    saveProfileNameSuggestion,
    sanitizeInternalPath,
} from "../lib/authFlowStorage";
import {
    getToken,
    removeRefreshToken,
    removeToken,
    saveRefreshToken,
    saveToken,
} from "../lib/tokenStorage";
import { unregisterPushTokenForSignOut } from "../lib/pushTokenStorage";

type AuthSessionStatus = "checking" | "authenticated" | "unauthenticated";

type SignInInput = {
    accessToken: string;
    refreshToken?: string | null;
    profileNameSuggestion?: string | null;
};

interface AuthContextData {
    hasToken: boolean;
    authToken: string | null;
    isLoading: boolean;
    pendingPath: string | null;
    profileNameSuggestion: string | null;
    sessionStatus: AuthSessionStatus;
    profileAccessDenied: boolean;
    signIn: (input: SignInInput) => Promise<void>;
    signOut: () => Promise<void>;
    rememberPendingPath: (path: string | null | undefined) => Promise<void>;
    clearPendingPath: () => Promise<void>;
    clearProfileNameSuggestion: () => Promise<void>;
}

const AuthContext = createContext<AuthContextData>({
    hasToken: false,
    authToken: null,
    isLoading: true,
    pendingPath: null,
    profileNameSuggestion: null,
    sessionStatus: "checking",
    profileAccessDenied: false,
    signIn: async () => {},
    signOut: async () => {},
    rememberPendingPath: async () => {},
    clearPendingPath: async () => {},
    clearProfileNameSuggestion: async () => {},
});

function normalizeProfileNameSuggestion(value: string | null | undefined) {
    if (!value) return null;

    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [authToken, setAuthToken] = useState<string | null>(null);
    const [pendingPath, setPendingPath] = useState<string | null>(null);
    const [profileNameSuggestion, setProfileNameSuggestion] = useState<string | null>(null);
    const [sessionStatus, setSessionStatus] =
        useState<AuthSessionStatus>("checking");
    const [profileAccessDenied, setProfileAccessDenied] = useState(false);
    const signOutInFlightRef = useRef<Promise<void> | null>(null);

    const clearPendingPath = useCallback(async () => {
        await clearPendingPathStorage();
        setPendingPath(null);
    }, []);

    const clearProfileNameSuggestion = useCallback(async () => {
        await clearProfileNameSuggestionStorage();
        setProfileNameSuggestion(null);
    }, []);

    const rememberPendingPath = useCallback(async (path: string | null | undefined) => {
        const nextPendingPath = sanitizeInternalPath(path);
        await savePendingPath(path);
        setPendingPath(nextPendingPath);
    }, []);

    const signIn = useCallback(async ({ accessToken, refreshToken, profileNameSuggestion }: SignInInput) => {
        if (nativeFirebase) throw new Error("Native sessions are managed by Firebase");
        const nextSuggestion = normalizeProfileNameSuggestion(profileNameSuggestion);

        await Promise.all([
            saveToken(accessToken),
            refreshToken ? saveRefreshToken(refreshToken) : removeRefreshToken(),
            saveProfileNameSuggestion(nextSuggestion),
        ]);

        setAuthToken(accessToken);
        setProfileNameSuggestion(nextSuggestion);
        setSessionStatus("authenticated");
    }, []);

    const signOut = useCallback(async () => {
        if (signOutInFlightRef.current) {
            return await signOutInFlightRef.current;
        }

        const signOutPromise = (async () => {
            setAuthToken(null);
            setPendingPath(null);
            setProfileNameSuggestion(null);
            setSessionStatus("unauthenticated");

            try {
                if (nativeFirebase) {
                    // Invalidating a Firebase session must not leave an old Auth0 login on disk.
                    if (!nativeFirebase.local) await unregisterPushTokenForSignOut().catch(() => {});
                    await nativeFirebase.signOut();
                    await Promise.all([clearPendingPathStorage(), removeToken(), removeRefreshToken(), clearProfileNameSuggestionStorage()]);
                    return;
                }
                // Before clearing the session token so this request is still
                // authenticated; failures are swallowed internally.
                await unregisterPushTokenForSignOut();

                await Promise.all([
                    removeToken(),
                    removeRefreshToken(),
                    clearPendingPathStorage(),
                    clearProfileNameSuggestionStorage(),
                ]);
            } catch (error) {
                console.error("Failed to clear auth session", error);
            }
        })();

        signOutInFlightRef.current = signOutPromise;
        try {
            await signOutPromise;
        } finally {
            signOutInFlightRef.current = null;
        }
    }, []);

    useEffect(() => {
        let mounted = true;

        if (nativeFirebase) {
            let firstEvent = true;
            const pending = getPendingPath().catch(() => null);
            const unsubscribe = nativeFirebase.observe(async (verified) => {
                const initialPath = await pending;
                if (!mounted) return;
                if (firstEvent) setPendingPath(initialPath);
                firstEvent = false;
                if (verified) setProfileAccessDenied(false);
                setSessionStatus(verified ? "authenticated" : "unauthenticated");
            });
            return () => { mounted = false; unsubscribe(); };
        }

        async function load() {
            try {
                const [savedToken, savedPendingPath, savedSuggestion] = await Promise.all([
                    getToken(),
                    getPendingPath(),
                    getProfileNameSuggestion(),
                ]);
                if (!mounted) return;

                setAuthToken(savedToken);
                setPendingPath(savedPendingPath);
                setProfileNameSuggestion(savedSuggestion);
                setSessionStatus(savedToken ? "authenticated" : "unauthenticated");
            } catch (e) {
                console.error("Failed to load auth state", e);
                if (mounted) {
                    setAuthToken(null);
                    setPendingPath(null);
                    setProfileNameSuggestion(null);
                    setSessionStatus("unauthenticated");
                }
            }
        }

        void load();

        return () => {
            mounted = false;
        };
    }, []);

    useEffect(() => {
        return subscribeAuthSessionInvalidation(() => {
            if (nativeFirebase) setProfileAccessDenied(true);
            void signOut();
        });
    }, [signOut]);

    return (
        <AuthContext.Provider
            value={{
                hasToken: sessionStatus === "authenticated" && (!!nativeFirebase || !!authToken),
                authToken,
                isLoading: sessionStatus === "checking",
                pendingPath,
                profileNameSuggestion,
                sessionStatus,
                profileAccessDenied,
                signIn,
                signOut,
                rememberPendingPath,
                clearPendingPath,
                clearProfileNameSuggestion,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    return useContext(AuthContext);
}
