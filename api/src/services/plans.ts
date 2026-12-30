import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ifMatchFailed, planEtag } from "../api/etag.js";
import { decodeCursor, encodeCursor } from "../api/pagination/planCursor.js";
import { PlanPatchSchema, toPrismaUpdate, validateTimeSemantics } from "../api/patch/planPatch.js";
import { serializeSocialPlan } from "../api/serializers/socialPlan.js";
import { assertPlanPermission, loadConnectionMapForUser } from "./planView.js";

const SocialPlanConstraints = z
    .object({
        timePrecision: z.enum(["UNSPECIFIED", "NONE", "WINDOW", "EXACT"]),
        anchorStart: z.date().nullable(),
        anchorEnd: z.date().nullable(),
    })
    .superRefine((data, ctx) => {
        if (data.timePrecision === "NONE" || data.timePrecision === "UNSPECIFIED") {
            if (data.anchorStart !== null || data.anchorEnd !== null) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `anchorStart and anchorEnd must be null when timePrecision is ${data.timePrecision}`,
                    path: ["timePrecision"],
                });
            }
        }

        if (data.timePrecision === "WINDOW" || data.timePrecision === "EXACT") {
            if (data.anchorStart === null) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `anchorStart is required when timePrecision is ${data.timePrecision}`,
                    path: ["anchorStart"],
                });
            }
        }

        if (data.anchorStart && data.anchorEnd && data.anchorEnd < data.anchorStart) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "anchorEnd cannot be before anchorStart",
                path: ["anchorEnd"],
            });
        }
    });

const CreatePlanSchema = z
    .object({
        intentText: z.string().min(1).max(2000),
        contextNote: z.string().max(2000).optional(),
        locationText: z.string().max(500).optional(),
        timePrecision: z.enum(["UNSPECIFIED", "NONE", "WINDOW", "EXACT"]).default("NONE"),
        anchorStart: z.string().datetime().nullable().optional(),
        anchorEnd: z.string().datetime().nullable().optional(),
        timezone: z.string().max(64).optional(),
    })
    .superRefine((data, ctx) => {
        // Run deep constraints
        SocialPlanConstraints.parse({
            timePrecision: data.timePrecision,
            anchorStart: data.anchorStart ? new Date(data.anchorStart) : null,
            anchorEnd: data.anchorEnd ? new Date(data.anchorEnd) : null,
        });
    });

const AddParticipantSchema = z.object({
    personId: z.string().uuid().nullable().optional(),
    displayName: z.string().max(120).nullable().optional(),
    isPrimary: z.boolean().default(false),
}).refine(
    (d) => d.personId || d.displayName,
    { message: "At least one of personId or displayName is required" }
);

export type NewParticipant = { personId?: string; displayName?: string };

/** Creates a plan, optionally with people on it. Every personId must be in the owner's People Library. */
export async function createPlan(
    prisma: PrismaClient,
    ownerId: string,
    body: unknown,
    participants: NewParticipant[] = []
) {
    const data = CreatePlanSchema.parse(body);
    const parsed = participants.map((participant) => AddParticipantSchema.parse(participant));
    await assertPeopleOwned(prisma, ownerId, parsed.flatMap((p) => p.personId ?? []));

    return prisma.socialPlan.create({
        data: {
            ownerId,
            intentText: data.intentText,
            contextNote: data.contextNote ?? null,
            locationText: data.locationText ?? null,
            timePrecision: data.timePrecision,
            anchorStart: data.anchorStart ? new Date(data.anchorStart) : null,
            anchorEnd: data.anchorEnd ? new Date(data.anchorEnd) : null,
            timezone: data.timezone ?? null,
            memberships: {
                create: { userId: ownerId, role: "OWNER", response: "ACCEPTED" },
            },
            ...(parsed.length > 0
                ? {
                    participants: {
                        create: parsed.map((p) => ({
                            personId: p.personId ?? null,
                            displayName: p.displayName ?? null,
                            isPrimary: p.isPrimary,
                        })),
                    },
                }
                : {}),
        },
    });
}

async function assertPeopleOwned(prisma: PrismaClient, ownerId: string, personIds: string[]): Promise<void> {
    const unique = [...new Set(personIds)];
    if (unique.length === 0) return;
    const owned = await prisma.person.count({ where: { id: { in: unique }, ownerId } });
    if (owned !== unique.length) throw { status: 404, expose: true, message: "person_not_found" };
}

export type ListPlansOptions = {
    scope: "owned" | "subscribed" | "all";
    states?: ("OPEN" | "DONE" | "DROPPED" | "ARCHIVED")[];
    /**
     * How to treat plans the viewer personally marked done (which leaves a shared plan open for others):
     * hide them, return only them, ignore the mark, or return them together with DONE plans.
     */
    viewerDone: "hide" | "only" | "any" | "finished";
    participantPersonId?: string | undefined;
    /** Case-insensitive match on the plan's title or place. */
    q?: string | undefined;
    limit: number;
    cursor?: string | undefined;
};

export async function listPlans(prisma: PrismaClient, userId: string, options: ListPlansOptions) {
    const { scope, states = [], viewerDone, participantPersonId, q, limit } = options;

    // Each condition is a separate AND entry: several of them use the same key (OR, memberships).
    const and: Prisma.SocialPlanWhereInput[] = [
        {
            memberships: {
                some: {
                    userId,
                    ...(scope === "owned" ? { role: "OWNER" } : scope === "subscribed" ? { role: "MEMBER" } : {}),
                    ...(viewerDone === "hide" ? { markedDoneAt: null } : {}),
                    ...(viewerDone === "only" ? { markedDoneAt: { not: null } } : {}),
                },
            },
        },
    ];

    if (viewerDone === "finished") {
        and.push({
            OR: [{ state: "DONE" }, { memberships: { some: { userId, markedDoneAt: { not: null } } } }],
        });
    }
    if (states.length > 0) and.push({ state: { in: states } });
    if (q) {
        and.push({
            OR: [
                { intentText: { contains: q, mode: "insensitive" } },
                { locationText: { contains: q, mode: "insensitive" } },
            ],
        });
    }

    if (options.cursor) {
        try {
            const c = decodeCursor(options.cursor);
            const updatedAt = new Date(c.updatedAt);
            and.push({ OR: [{ updatedAt: { lt: updatedAt } }, { updatedAt, id: { lt: c.id } }] });
        } catch (_e) {
            throw { status: 400, expose: true, message: "invalid_cursor" };
        }
    }

    if (participantPersonId != null) {
        const person = await prisma.person.findFirst({
            where: { id: participantPersonId, ownerId: userId },
            select: { id: true, linkedUserId: true },
        });
        const linkedUserId = person?.linkedUserId;
        and.push(
            person
                ? {
                    OR: [
                        { participants: { some: { personId: person.id } } },
                        ...(linkedUserId
                            ? [
                                { ownerId: linkedUserId },
                                { participants: { some: { person: { is: { linkedUserId } } } } },
                            ]
                            : []),
                    ],
                }
                : { id: { in: [] } }
        );
    }

    const rows = await prisma.socialPlan.findMany({
        where: { AND: and },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: {
            owner: { select: { displayName: true, profileImageUrl: true } },
            memberships: {
                where: { userId },
                take: 1,
            },
            participants: {
                include: {
                    person: {
                        select: {
                            linkedUserId: true,
                            displayName: true,
                            linkedUser: { select: { profileImageUrl: true } },
                        },
                    },
                },
            },
        },
    });

    const hasNext = rows.length > limit;
    const pageItems = hasNext ? rows.slice(0, limit) : rows;

    let nextCursor: string | null = null;
    if (hasNext && pageItems.length > 0) {
        const last = pageItems[pageItems.length - 1]!;
        nextCursor = encodeCursor({ updatedAt: last.updatedAt.toISOString(), id: last.id });
    }

    const connectionMap = await loadConnectionMapForUser(prisma, userId);

    const serialized = pageItems.map((row) => {
        const membership = row.memberships[0]!;
        const role = membership.role === "OWNER" ? "owner" as const : "member" as const;
        const context = membership.role === "OWNER"
            ? { role: "owner" as const }
            : { role: "member" as const, connectionMap, viewerUserId: userId };
        return {
            ...serializeSocialPlan(row, context),
            role,
            membership: {
                role,
                response: membership.response,
                privateNote: membership.privateNote,
                markedDoneAt: membership.markedDoneAt?.toISOString() ?? null,
            },
        };
    });

    return { data: serialized, page: { limit, nextCursor } };
}

export async function patchPlan(
    prisma: Prisma.TransactionClient,
    userId: string,
    planId: string,
    body: unknown,
    ifMatch?: string
) {
    await assertPlanPermission(prisma, userId, planId, "canEdit");

    const current = await prisma.socialPlan.findFirst({ where: { id: planId, ownerId: userId } });
    if (!current) throw { status: 404, expose: true, message: "not_found" };

    const currentEtag = planEtag(current);
    if (ifMatchFailed(ifMatch, currentEtag)) {
        throw { status: 409, expose: true, message: "etag_mismatch" };
    }

    const patch = PlanPatchSchema.parse(body);

    // Apply patch in-memory to validate cross-field semantics against the *final* state.
    const finalTimePrecision = (("timePrecision" in patch) ? patch.timePrecision : current.timePrecision) ?? "UNSPECIFIED";
    const finalAnchorStart =
        ("anchorStart" in patch)
            ? (patch.anchorStart === null ? null : (patch.anchorStart === undefined ? current.anchorStart : new Date(patch.anchorStart)))
            : current.anchorStart;
    const finalAnchorEnd =
        ("anchorEnd" in patch)
            ? (patch.anchorEnd === null ? null : (patch.anchorEnd === undefined ? current.anchorEnd : new Date(patch.anchorEnd)))
            : current.anchorEnd;

    validateTimeSemantics({
        timePrecision: finalTimePrecision as any,
        anchorStart: finalAnchorStart,
        anchorEnd: finalAnchorEnd,
    });

    return prisma.socialPlan.update({
        where: { id: current.id },
        data: toPrismaUpdate(patch),
        include: { participants: true },
    });
}

/** Adds a line to a plan's private note, along with any other changes. Simultaneous calls all keep their line. */
export async function appendPlanNote(
    prisma: PrismaClient,
    userId: string,
    planId: string,
    line: string,
    patch: Record<string, unknown> = {}
) {
    return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "SocialPlan" WHERE "id" = ${planId}::uuid AND "ownerId" = ${userId}::uuid FOR UPDATE`;
        const { plan } = await assertPlanPermission(tx, userId, planId, "canEdit");
        return patchPlan(tx, userId, planId, {
            ...patch,
            contextNote: [plan.contextNote, line].filter(Boolean).join("\n"),
        });
    });
}

export async function deletePlan(prisma: PrismaClient, userId: string, planId: string): Promise<void> {
    await assertPlanPermission(prisma, userId, planId, "canDelete");

    await prisma.socialPlan.delete({ where: { id: planId } });
}

async function assertPlanOwned(prisma: PrismaClient, ownerId: string, planId: string): Promise<void> {
    const plan = await prisma.socialPlan.findFirst({ where: { id: planId, ownerId }, select: { id: true } });
    if (!plan) throw { status: 404, expose: true, message: "not_found" };
}

export async function addParticipant(prisma: PrismaClient, ownerId: string, planId: string, body: unknown) {
    await assertPlanOwned(prisma, ownerId, planId);

    const data = AddParticipantSchema.parse(body);
    if (data.personId) await assertPeopleOwned(prisma, ownerId, [data.personId]);

    const [participant] = await prisma.$transaction([
        prisma.socialPlanParticipant.create({
            data: {
                planId: planId,
                personId: data.personId ?? null,
                displayName: data.displayName ?? null,
                isPrimary: data.isPrimary,
            },
        }),
        prisma.socialPlan.update({
            where: { id: planId },
            data: { updatedAt: new Date() },
        }),
    ]);
    return participant;
}

export async function removeParticipant(
    prisma: PrismaClient,
    ownerId: string,
    planId: string,
    participantId: string
): Promise<void> {
    await assertPlanOwned(prisma, ownerId, planId);

    const result = await prisma.socialPlanParticipant.deleteMany({
        where: { id: participantId, planId },
    });

    if (result.count === 0) {
        throw { status: 404, expose: true, message: "not_found" };
    }

    await prisma.socialPlan.update({
        where: { id: planId },
        data: { updatedAt: new Date() },
    });
}
