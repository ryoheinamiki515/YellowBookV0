/**
 * Converts between a plan's stored time anchors (UTC) and the local calendar dates and
 * wall-clock times that assistants work with, so a model never has to do UTC arithmetic.
 * The kinds mirror the app's (mobile/src/lib/planWhen.ts).
 */
export type When =
    | { kind: "whenever" }
    | { kind: "day"; date: string; timezone: string }
    | { kind: "window"; start_date: string; end_date: string; timezone: string }
    | { kind: "exact"; datetime: string; timezone: string };

export type StoredWhen = {
    timePrecision: "UNSPECIFIED" | "NONE" | "WINDOW" | "EXACT";
    anchorStart: string | null;
    anchorEnd: string | null;
    timezone: string | null;
};

export class WhenError extends Error {}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

export function toStoredWhen(when: When): StoredWhen {
    if (when.kind === "whenever") {
        return { timePrecision: "NONE", anchorStart: null, anchorEnd: null, timezone: null };
    }

    const { timezone } = when;
    if (!isTimeZone(timezone)) {
        throw new WhenError(`"${timezone}" is not an IANA time zone, for example "America/New_York".`);
    }

    if (when.kind === "exact") {
        return { timePrecision: "EXACT", anchorStart: parseDateTime(when.datetime, timezone), anchorEnd: null, timezone };
    }
    if (when.kind === "day") {
        return { timePrecision: "WINDOW", anchorStart: middayOf(when.date, timezone), anchorEnd: null, timezone };
    }
    if (when.end_date < when.start_date) throw new WhenError("end_date cannot be before start_date.");
    return {
        timePrecision: "WINDOW",
        anchorStart: middayOf(when.start_date, timezone),
        anchorEnd: middayOf(when.end_date, timezone),
        timezone,
    };
}

export function fromStoredWhen(stored: StoredWhen): When | null {
    if (stored.timePrecision === "UNSPECIFIED") return null;
    if (stored.timePrecision === "NONE" || !stored.anchorStart) return { kind: "whenever" };

    const timezone = stored.timezone && isTimeZone(stored.timezone) ? stored.timezone : "UTC";
    const start = wallClock(new Date(stored.anchorStart), timezone);
    if (stored.timePrecision === "EXACT") return { kind: "exact", datetime: start, timezone };
    if (!stored.anchorEnd) return { kind: "day", date: start.slice(0, 10), timezone };
    return {
        kind: "window",
        start_date: start.slice(0, 10),
        end_date: wallClock(new Date(stored.anchorEnd), timezone).slice(0, 10),
        timezone,
    };
}

function isTimeZone(value: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

/** Midday keeps the calendar date the same when the plan is viewed from a nearby time zone. */
function middayOf(date: string, timezone: string): string {
    return zonedToUtc(date, 12, 0, timezone);
}

function parseDateTime(value: string, timezone: string): string {
    const match = DATETIME.exec(value);
    if (!match) throw new WhenError(`"${value}" is not a local date and time like 2027-01-31T19:30.`);
    const [, date, hour, minute, offset] = match;
    assertCalendarDate(date!);
    if (offset) return new Date(value).toISOString();
    return zonedToUtc(date!, Number(hour), Number(minute), timezone);
}

function assertCalendarDate(date: string): [number, number, number] {
    const match = DATE.exec(date);
    const parts = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])] as [number, number, number];
    const parsed = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    if (!match || parsed.getUTCMonth() !== parts[1] - 1 || parsed.getUTCDate() !== parts[2]) {
        throw new WhenError(`"${date}" is not a calendar date like 2027-01-31.`);
    }
    return parts;
}

function zonedToUtc(date: string, hour: number, minute: number, timezone: string): string {
    const [year, month, day] = assertCalendarDate(date);
    const asIfUtc = Date.UTC(year, month - 1, day, hour, minute);
    // The offset depends on the instant, which depends on the offset; the second pass settles DST changes.
    const firstGuess = asIfUtc - offsetMs(asIfUtc, timezone);
    const instant = new Date(asIfUtc - offsetMs(firstGuess, timezone));

    const requested = new Date(asIfUtc).toISOString().slice(0, 16);
    if (wallClock(instant, timezone) !== requested) {
        throw new WhenError(`${requested} doesn't exist in ${timezone} because the clocks change then. Ask for another time.`);
    }
    return instant.toISOString();
}

function offsetMs(instant: number, timezone: string): number {
    return Date.parse(`${wallClock(new Date(instant), timezone)}:00Z`) - Math.floor(instant / 60_000) * 60_000;
}

function wallClock(instant: Date, timezone: string): string {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
            timeZone: timezone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        })
            .formatToParts(instant)
            .map((part) => [part.type, part.value])
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
