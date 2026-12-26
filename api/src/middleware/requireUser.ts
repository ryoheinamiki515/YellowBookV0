import type { Request, Response, NextFunction } from "express";
import { withFirebaseLinks, type FirebaseLinks } from "./firebaseLinks.js";
import type { PrismaClient } from "@prisma/client";

/** Verifies the request's credentials and sets `req.auth.payload.sub`, or calls next with an error. */
export type Authenticate = (req: Request, res: Response, next: (err?: unknown) => void) => void;

export function makeRequireUser(opts: {
    prisma: PrismaClient;
    authenticate: Authenticate;
    firebaseLinks?: FirebaseLinks | undefined;
}) {
    const authenticate = opts.firebaseLinks
        ? withFirebaseLinks(opts.authenticate, opts.firebaseLinks)
        : opts.authenticate;

    async function resolveUser(sub: string, linkedUserId?: string): Promise<string> {
        if (opts.firebaseLinks) {
            // No provisioning during the transition, even for another Auth0 identity.
            const user = await opts.prisma.user.findUnique({ where: { auth0Sub: sub }, select: { id: true } });
            if (!user || (linkedUserId !== undefined && user.id !== linkedUserId)) {
                throw { status: 401, message: "No linked profile" };
            }
            return user.id;
        }
        const user = await opts.prisma.user.upsert({
            where: { auth0Sub: sub },
            update: {},
            create: { auth0Sub: sub },
        });
        return user.id;
    }

    return function requireUser() {
        return [
            async (req: any, res: Response, next: NextFunction) => {
                authenticate(req, res, async (err) => {
                    if (err) return next(err);

                    try {
                        const sub = (req as any).auth?.payload?.sub as string | undefined;
                        if (!sub) return next({ status: 401, expose: true, message: "missing_sub" });

                        const userId = await resolveUser(sub, res.locals.linkedUserId);

                        (req as any).authSubject = sub;
                        (req as any).userId = userId;

                        next();
                    } catch (e) {
                        next(e);
                    }
                });
            },
        ];
    };
}
