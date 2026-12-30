import type { PrismaClient } from "@prisma/client";
import { UnauthorizedError } from "express-oauth2-jwt-bearer";
import { DEV_SUBJECT_PREFIX, devSubjectFromAuthorization, isDevAuthEnabled } from "../middleware/devAuth.js";
import { verifyLinkedFirebaseToken, type FirebaseLinks } from "../middleware/firebaseLinks.js";

/** How a person proves who they are on the pages that connect an assistant. */
export type AssistantSignIn = {
    page: { kind: "firebase"; apiKey: string } | { kind: "dev" };
    /** Verifies what the page collected and returns the YellowBook user ID. Throws UnauthorizedError. */
    resolveUserId(credential: string): Promise<string>;
    /** Checked on every assistant request, so unlinking someone also cuts off their assistants. */
    isAllowed(user: { id: string; auth0Sub: string }): boolean;
};

/** Approving an assistant needs a sign-in that just happened, not any still-valid ID token. */
const MAX_SIGN_IN_AGE_SECONDS = 10 * 60;

/** Undefined when assistants aren't configured on this server. */
export function assistantSignInFromEnv(
    env: NodeJS.ProcessEnv,
    prisma: PrismaClient,
    firebaseLinks: FirebaseLinks | undefined
): AssistantSignIn | undefined {
    if (isDevAuthEnabled(env)) return devSignIn(prisma);
    if (!firebaseLinks || !env.YB_FIREBASE_WEB_API_KEY) return undefined;
    return firebaseSignIn(prisma, firebaseLinks, env.YB_FIREBASE_WEB_API_KEY);
}

export function firebaseSignIn(prisma: PrismaClient, config: FirebaseLinks, apiKey: string): AssistantSignIn {
    const isAllowed: AssistantSignIn["isAllowed"] = (user) =>
        config.links.some((link) => link.userId === user.id && link.auth0Sub === user.auth0Sub);

    return {
        page: { kind: "firebase", apiKey },
        isAllowed,
        async resolveUserId(idToken) {
            const { link, authTime } = await verifyLinkedFirebaseToken(idToken, config);
            if (!(authTime > Date.now() / 1000 - MAX_SIGN_IN_AGE_SECONDS)) {
                throw new UnauthorizedError("Sign in again");
            }
            const user = await prisma.user.findUnique({
                where: { id: link.userId },
                select: { id: true, auth0Sub: true },
            });
            if (!user || !isAllowed(user)) throw new UnauthorizedError("No linked profile");
            return user.id;
        },
    };
}

/** Local testing only: assertDevAuthAllowed refuses DEV_AUTH in production or on a remote database. */
export function devSignIn(prisma: PrismaClient): AssistantSignIn {
    return {
        page: { kind: "dev" },
        isAllowed: (user) => user.auth0Sub.startsWith(DEV_SUBJECT_PREFIX),
        async resolveUserId(credential) {
            const auth0Sub = devSubjectFromAuthorization(`Bearer ${credential}`);
            if (!auth0Sub) throw new UnauthorizedError("Expected dev:<name>");
            const user = await prisma.user.upsert({ where: { auth0Sub }, update: {}, create: { auth0Sub } });
            return user.id;
        },
    };
}
