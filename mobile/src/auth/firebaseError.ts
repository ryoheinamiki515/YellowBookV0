// Don't render SDK error descriptions, email existence or MFA resolver objects.
export function firebaseError(error: unknown): string {
    const code = (error as { code?: string } | null)?.code;
    switch (code) {
        case "auth/multi-factor-auth-required":
            return "This account needs a second factor. Contact support to finish signing in.";
        case "auth/too-many-requests":
            return "Too many attempts. Please wait a bit and try again.";
        case "auth/weak-password":
        case "auth/password-does-not-meet-requirements":
            return "Try a longer password with a mix of letters, numbers and symbols.";
        case "auth/network-request-failed":
            return "Check your connection and try again.";
        case "auth/wrong-password":
        case "auth/user-not-found":
        case "auth/invalid-credential":
        case "auth/invalid-login-credentials":
            return "Check your email and password and try again.";
        default:
            return "We couldn't complete that request. Please try again.";
    }
}
