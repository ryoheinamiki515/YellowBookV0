import Constants from "expo-constants";
import { Platform } from "react-native";
import { emitAuthSessionInvalidation } from "./authSessionEvents";

// Do not evaluate the native bridge in ordinary builds, Expo Go or on web.
type NativeConfig = { local: boolean; apiUrl: string; projectId: string };

function createNativeAuth(config: NativeConfig) {
    if (process.env.EXPO_PUBLIC_DEV_STACK_API_URL || (config.local && !__DEV__)) {
        throw new Error("Invalid Firebase build configuration");
    }
    const sdk: typeof import("@react-native-firebase/auth") = require("@react-native-firebase/auth");
    const auth = sdk.getAuth();
    if (auth.app.options.projectId !== config.projectId) throw new Error("Unexpected Firebase project");
    if (config.local ? config.apiUrl !== "http://127.0.0.1:3987" : !config.apiUrl.startsWith("https://")) {
        throw new Error("Unexpected API origin");
    }

    async function submit(mode: "login" | "reset", email: string, password: string) {
        if (mode === "reset") {
            try {
                await sdk.sendPasswordResetEmail(auth, email);
            } catch (error: any) {
                if (error?.code !== "auth/user-not-found") throw error;
            }
            return "If there's an account for that email, we'll send a password reset link.";
        }
        const { user } = await sdk.signInWithEmailAndPassword(auth, email, password);
        if (!user.emailVerified) return { verificationUid: user.uid };
        // AuthProvider observes the SDK session; never copy Firebase tokens to Auth0 storage.
        return "";
    }

    async function finishVerification(uid: string, send: boolean) {
        const user = auth.currentUser;
        if (!user || user.uid !== uid || user.emailVerified) {
            throw new Error("Verification session changed");
        }
        try {
            if (send) await sdk.sendEmailVerification(user);
        } finally {
            if (auth.currentUser?.uid === uid) await sdk.signOut(auth);
        }
    }

    async function token(force = false) {
        const user = auth.currentUser;
        if (!user?.emailVerified) return null;
        try {
            return await sdk.getIdToken(user, force);
        } catch (error: any) {
            if (["auth/user-disabled", "auth/user-token-expired", "auth/invalid-user-token", "auth/user-not-found"].includes(error?.code)) {
                emitAuthSessionInvalidation({ kind: "unauthorized", status: 401 });
            }
            throw error;
        }
    }

    return {
        local: config.local,
        apiUrl: config.apiUrl,
        uid: () => auth.currentUser?.uid,
        submit, finishVerification, token,
        observe: (onChange: (verified: boolean) => void) =>
            sdk.onAuthStateChanged(auth, user => onChange(user?.emailVerified === true)),
        signOut: () => sdk.signOut(auth),
    };
}

const config = Constants.expoConfig?.extra?.firebaseAuth;
export const nativeFirebase = config && Platform.OS !== "web"
    ? createNativeAuth(config)
    : null;
