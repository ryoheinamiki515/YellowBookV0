import { Buffer } from "buffer";

const connection = "Username-Password-Authentication";
export const scopes = [
    "openid", "profile", "email", "offline_access", "create:socialplans", "read:socialplans",
];

export class LoginError extends Error {
    constructor(message: string, readonly needsBrowser = false) {
        super(message);
    }
}

type IdTokenPayload = {
    name?: string;
    nickname?: string;
    given_name?: string;
};

function parseJwtPayload<T>(token: string | undefined): T | null {
    if (typeof token !== "string") return null;

    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;

    try {
        const normalized = encodedPayload
            .replace(/-/g, "+")
            .replace(/_/g, "/")
            .padEnd(Math.ceil(encodedPayload.length / 4) * 4, "=");

        return JSON.parse(Buffer.from(normalized, "base64").toString("utf-8")) as T;
    } catch {
        return null;
    }
}

function getProfileNameSuggestion(idToken: string | undefined): string | null {
    const payload = parseJwtPayload<IdTokenPayload>(idToken);
    if (!payload) return null;

    for (const candidate of [payload.name, payload.nickname, payload.given_name]) {
        const trimmed = typeof candidate === "string" ? candidate.trim() : null;
        if (trimmed) {
            return trimmed;
        }
    }

    return null;
}

// Send credentials only to the Auth0 tenant, never through the app API or its 401 interceptor.
async function post(
    path: "oauth/token" | "dbconnections/signup" | "dbconnections/change_password",
    fields: Record<string, string>
) {
    const domain = process.env.EXPO_PUBLIC_AUTH0_DOMAIN;
    const clientId = process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID;
    if (!domain || !clientId || !process.env.EXPO_PUBLIC_AUTH0_AUDIENCE) {
        throw new LoginError("Sign-in isn't configured for this build.");
    }

    const response = await fetch(`https://${domain}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId, ...fields }),
    }).catch(() => {
        throw new LoginError("Check your connection and try again.");
    });
    // Password reset returns plain text on success.
    if (response.ok && path === "dbconnections/change_password") return;
    const data: Record<string, unknown> | null = await response.json().catch(() => null);
    if (response.ok && data) return data;

    const code = data?.code ?? data?.error;
    if (response.status === 429 || code === "too_many_attempts") {
        throw new LoginError("Too many attempts. Please wait a bit and try again.");
    }
    if (code === "mfa_required" || code === "requires_verification" ||
        code === "unauthorized_client" || code === "unsupported_grant_type" ||
        code === "access_denied") {
        throw new LoginError("Please finish signing in with Auth0 in your browser.", true);
    }
    if (code === "invalid_grant" && fields.password) {
        throw new LoginError("Check your email and password and try again.");
    }
    if (code === "invalid_password" || code === "password_strength_error") {
        throw new LoginError("Try a longer password with a mix of letters, numbers and symbols.");
    }
    if (path === "dbconnections/signup") {
        throw new LoginError("We couldn't create your account. Check your details or try signing in.");
    }
    throw new LoginError("We couldn't complete that request. Please try again.");
}

export async function createAccount(email: string, password: string): Promise<void> {
    await post("dbconnections/signup", { email: email.trim(), password, connection });
}

export async function sendPasswordReset(email: string): Promise<void> {
    await post("dbconnections/change_password", { email: email.trim(), connection });
}

async function requestTokens(fields: Record<string, string>) {
    const data = await post("oauth/token", fields);
    if (typeof data?.access_token !== "string" || !data.access_token) {
        throw new LoginError("We couldn't sign you in. Please try again.");
    }
    return {
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
        profileNameSuggestion: getProfileNameSuggestion(typeof data.id_token === "string" ? data.id_token : undefined),
    };
}

export function signInWithPassword(email: string, password: string) {
    return requestTokens({
        grant_type: "http://auth0.com/oauth/grant-type/password-realm",
        realm: connection,
        username: email.trim(),
        password,
        audience: process.env.EXPO_PUBLIC_AUTH0_AUDIENCE!,
        scope: scopes.join(" "),
    });
}

export function exchangeCode(code: string, verifier: string, redirectUri: string) {
    return requestTokens({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
    });
}
