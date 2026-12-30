import { initializeApp } from "firebase-admin/app";
import { getAuth, type Auth, type DecodedIdToken } from "firebase-admin/auth";
import { UnauthorizedError } from "express-oauth2-jwt-bearer";
import { z } from "zod";
import type { Authenticate } from "./requireUser.js";

// One owner can switch before the other. No writable linking endpoint, no email matching.
const manifest = z.array(z.object({
    uid: z.string().min(1).max(128).refine(value => value.trim() === value),
    auth0Sub: z.string().regex(/^auth0\|[^\s|]+$/),
    userId: z.string().uuid().transform(id => id.toLowerCase()),
}).strict()).min(1).max(2);

export function parseLinks(json: string) {
    let links: z.infer<typeof manifest>;
    try {
        links = manifest.parse(JSON.parse(json));
    } catch {
        // Never echo identifiers or the raw configuration in startup logs.
        throw new Error("Expected one or two Firebase identity links");
    }
    for (const key of ["uid", "auth0Sub", "userId"] as const) {
        if (new Set(links.map(link => link[key])).size !== links.length) {
            throw new Error(`Duplicate ${key} in Firebase links`);
        }
    }
    return links;
}

export type FirebaseLinks = {
    projectId: string;
    links: ReturnType<typeof parseLinks>;
    auth: Pick<Auth, "verifyIdToken">;
    keyless?: boolean;
};

/** Unset = original Auth0 only. Never accept unsigned Auth emulator tokens here. */
export function firebaseLinksFromEnv(env: NodeJS.ProcessEnv): FirebaseLinks | undefined {
    if (env.YB_FIREBASE_LINKS === undefined) return undefined;
    if (env.DEV_AUTH === "1" || env.FIREBASE_AUTH_EMULATOR_HOST || env.YB_FIREBASE_SPIKE === "1") {
        throw new Error("Firebase identity links cannot be combined with development auth or the emulator");
    }
    const projectId = env.YB_FIREBASE_PROJECT_ID;
    if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
        throw new Error("Set the trusted YB_FIREBASE_PROJECT_ID before enabling links");
    }
    const links = parseLinks(env.YB_FIREBASE_LINKS);
    const auth = getAuth(initializeApp({ projectId }, "yellowbook-links"));
    return { projectId, links, auth, keyless: env.YB_FIREBASE_KEYLESS === "1" };
}

/** Verifies a Firebase ID token and returns the YellowBook profile linked to it. Throws UnauthorizedError. */
export async function verifyLinkedFirebaseToken(token: string, config: FirebaseLinks) {
    const expected = `https://securetoken.google.com/${config.projectId}`;
    let claims: DecodedIdToken;
    try {
        // Keyless skips the privileged account lookup, not signature or expiry checks.
        claims = await config.auth.verifyIdToken(token, config.keyless !== true);
        if (claims.iss !== expected || claims.aud !== config.projectId || claims.sub !== claims.uid ||
            !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000 ||
            claims.email_verified !== true || claims.firebase?.sign_in_provider !== "password" || claims.firebase.tenant) {
            throw new Error("Invalid Firebase identity");
        }
    } catch {
        throw new UnauthorizedError("Invalid Firebase ID token");
    }
    const link = config.links.find(pair => pair.uid === claims.uid);
    if (!link) throw new UnauthorizedError("No linked profile");
    return { link, authTime: claims.auth_time };
}

// The untrusted issuer only selects a verifier. It never authorizes a request.
export function withFirebaseLinks(auth0: Authenticate, config: FirebaseLinks): Authenticate {
    return async (req, res, next) => {
        const token = /^Bearer (\S+)$/i.exec(req.header("Authorization") ?? "")?.[1];
        if (!token) return next(new UnauthorizedError("Missing bearer token"));
        let issuer: unknown;
        try {
            issuer = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()).iss;
        } catch {
            return next(new UnauthorizedError("Invalid bearer token"));
        }
        if (typeof issuer !== "string" || !issuer.startsWith("https://securetoken.google.com/")) {
            return auth0(req, res, next);
        }
        const expected = `https://securetoken.google.com/${config.projectId}`;
        if (issuer !== expected) return next(new UnauthorizedError("Wrong Firebase project"));
        try {
            const { link } = await verifyLinkedFirebaseToken(token, config);
            // Keep the existing API subject and require the original UUID as well.
            Object.assign(req, { auth: { payload: { sub: link.auth0Sub } } });
            res.locals.linkedUserId = link.userId;
        } catch (err) {
            return next(err);
        }
        next();
    };
}
