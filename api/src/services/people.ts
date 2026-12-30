import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { nullIfBlank } from "../api/displayName.js";
import { decodeDisplayNameCursor, encodeDisplayNameCursor } from "../api/pagination/planCursor.js";
import { linkedUserProfileSelect, serializePerson } from "../api/serializers/person.js";

export const PersonBirthdaySchema = z
    .object({
        month: z.number().int().min(1).max(12),
        day: z.number().int().min(1).max(31),
        year: z.number().int().min(1900).max(2100).nullable().optional(),
    })
    .superRefine((data, ctx) => {
        // Validate actual calendar day while allowing yearless birthdays.
        const year = data.year ?? 2000; // leap-safe reference year
        const dt = new Date(Date.UTC(year, data.month - 1, data.day));
        const valid =
            dt.getUTCFullYear() === year &&
            dt.getUTCMonth() === data.month - 1 &&
            dt.getUTCDate() === data.day;

        if (!valid) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "birthday is not a valid calendar date",
                path: ["day"],
            });
        }
    });

const CreatePersonSchema = z.object({
    displayName: z.string().trim().min(1).max(120),
    pronouns: z.string().trim().min(1).max(80).nullable().optional(),
    neighborhood: z.string().trim().min(1).max(120).nullable().optional(),
    notes: z.string().trim().max(20000).nullable().optional(),
    birthday: PersonBirthdaySchema.nullable().optional(),
});

const PatchPersonSchema = z.object({
    displayName: z.string().trim().min(1).max(120).optional(),
    pronouns: z.string().trim().min(1).max(80).nullable().optional(),
    neighborhood: z.string().trim().min(1).max(120).nullable().optional(),
    notes: z.string().trim().max(20000).nullable().optional(),
    birthday: PersonBirthdaySchema.nullable().optional(),
    archivedAt: z.string().datetime().nullable().optional(),
});

function toPersonCreateData(ownerId: string, input: z.infer<typeof CreatePersonSchema>): Prisma.PersonUncheckedCreateInput {
    return {
        ownerId,
        displayName: input.displayName,
        pronouns: nullIfBlank(input.pronouns),
        neighborhood: nullIfBlank(input.neighborhood),
        notes: nullIfBlank(input.notes),
        birthdayMonth: input.birthday?.month ?? null,
        birthdayDay: input.birthday?.day ?? null,
        birthdayYear: input.birthday?.year ?? null,
        archivedAt: null,
    };
}

function toPersonPatchData(patch: z.infer<typeof PatchPersonSchema>): Prisma.PersonUncheckedUpdateInput {
    const data: Prisma.PersonUncheckedUpdateInput = {};

    if ("displayName" in patch && patch.displayName !== undefined) data.displayName = patch.displayName;
    if ("pronouns" in patch) data.pronouns = nullIfBlank(patch.pronouns);
    if ("neighborhood" in patch) data.neighborhood = nullIfBlank(patch.neighborhood);
    if ("notes" in patch) data.notes = nullIfBlank(patch.notes);
    if ("birthday" in patch) {
        data.birthdayMonth = patch.birthday?.month ?? null;
        data.birthdayDay = patch.birthday?.day ?? null;
        data.birthdayYear = patch.birthday?.year ?? null;
    }
    if ("archivedAt" in patch) {
        data.archivedAt = patch.archivedAt ? new Date(patch.archivedAt) : null;
    }

    return data;
}

const include = { linkedUser: { select: linkedUserProfileSelect } } as const;

export async function listPeople(
    prisma: PrismaClient,
    ownerId: string,
    { q, cursor: cursorStr, limit, includeArchived = true }: {
        q?: string | undefined;
        cursor?: string | undefined;
        limit: number;
        includeArchived?: boolean;
    }
) {
    let cursor: { displayName: string; id: string } | null = null;
    if (cursorStr) {
        try {
            cursor = decodeDisplayNameCursor(cursorStr);
        } catch (_e) {
            throw { status: 400, expose: true, message: "invalid_cursor" };
        }
    }

    const where: Prisma.PersonWhereInput = {
        ownerId,
        ...(includeArchived ? {} : { archivedAt: null }),
        ...(q
            ? { displayName: { contains: q, mode: "insensitive" } }
            : {}),
        ...(cursor
            ? {
                OR: [
                    { displayName: { gt: cursor.displayName } },
                    { displayName: cursor.displayName, id: { gt: cursor.id } },
                ],
            }
            : {}),
    };

    const rows = await prisma.person.findMany({
        where,
        include,
        orderBy: [{ displayName: "asc" }, { id: "asc" }],
        take: limit + 1,
    });

    const hasNext = rows.length > limit;
    const pageRows = hasNext ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasNext && lastRow
        ? encodeDisplayNameCursor({ displayName: lastRow.displayName, id: lastRow.id })
        : null;

    return { data: pageRows.map(serializePerson), page: { limit, nextCursor } };
}

export async function createPerson(prisma: PrismaClient, ownerId: string, body: unknown) {
    const input = CreatePersonSchema.parse(body);
    const person = await prisma.person.create({ data: toPersonCreateData(ownerId, input), include });
    return serializePerson(person);
}

async function findOwnedPerson(prisma: Prisma.TransactionClient, ownerId: string, personId: string) {
    const person = await prisma.person.findFirst({ where: { id: personId, ownerId }, include });
    if (!person) throw { status: 404, expose: true, message: "not_found" };
    return person;
}

export async function getPerson(prisma: Prisma.TransactionClient, ownerId: string, personId: string) {
    return serializePerson(await findOwnedPerson(prisma, ownerId, personId));
}

export async function patchPerson(prisma: Prisma.TransactionClient, ownerId: string, personId: string, body: unknown) {
    const current = await findOwnedPerson(prisma, ownerId, personId);
    const data = toPersonPatchData(PatchPersonSchema.parse(body));
    if (Object.keys(data).length === 0) return serializePerson(current);

    const updated = await prisma.person.update({ where: { id: current.id }, data, include });
    return serializePerson(updated);
}

export async function deletePerson(prisma: PrismaClient, ownerId: string, personId: string): Promise<void> {
    const result = await prisma.person.deleteMany({ where: { id: personId, ownerId } });
    if (result.count === 0) throw { status: 404, expose: true, message: "not_found" };
}

/** Adds a line to a person's note, along with any other changes. Simultaneous calls all keep their line. */
export async function appendPersonNote(
    prisma: PrismaClient,
    ownerId: string,
    personId: string,
    line: string,
    patch: Record<string, unknown> = {}
) {
    return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Person" WHERE "id" = ${personId}::uuid AND "ownerId" = ${ownerId}::uuid FOR UPDATE`;
        const { notes } = await getPerson(tx, ownerId, personId);
        return patchPerson(tx, ownerId, personId, { ...patch, notes: [notes, line].filter(Boolean).join("\n") });
    });
}
