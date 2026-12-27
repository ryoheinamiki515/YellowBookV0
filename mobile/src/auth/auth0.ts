import { Buffer } from "buffer";

export const scopes = [
    "openid", "profile", "email", "offline_access", "create:socialplans", "read:socialplans",
];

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

export function getProfileNameSuggestion(idToken: string | undefined): string | null {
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
