import assert from "node:assert/strict";
import { test } from "node:test";
import { WhenError, fromStoredWhen, toStoredWhen, type When } from "./when.js";

const NY = "America/New_York";

test("local times are stored as UTC and read back unchanged, in winter and summer", () => {
    const winter: When = { kind: "exact", datetime: "2027-01-15T19:30", timezone: NY };
    assert.equal(toStoredWhen(winter).anchorStart, "2027-01-16T00:30:00.000Z");
    assert.deepEqual(fromStoredWhen(toStoredWhen(winter)), winter);

    const summer: When = { kind: "exact", datetime: "2027-07-15T19:30", timezone: NY };
    assert.equal(toStoredWhen(summer).anchorStart, "2027-07-15T23:30:00.000Z");
    assert.deepEqual(fromStoredWhen(toStoredWhen(summer)), summer);
});

test("local times are right on both sides of a daylight saving change", () => {
    for (const [datetime, utc] of [
        ["2027-03-14T01:30", "2027-03-14T06:30:00.000Z"],
        ["2027-03-14T03:30", "2027-03-14T07:30:00.000Z"],
        ["2027-11-07T00:30", "2027-11-07T04:30:00.000Z"],
        ["2027-11-07T03:00", "2027-11-07T08:00:00.000Z"],
    ] as const) {
        assert.equal(toStoredWhen({ kind: "exact", datetime, timezone: NY }).anchorStart, utc);
    }
});

test("days and windows keep their dates in every time zone", () => {
    for (const timezone of [NY, "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kolkata", "UTC"]) {
        const day: When = { kind: "day", date: "2028-02-29", timezone };
        assert.equal(toStoredWhen(day).anchorEnd, null);
        assert.deepEqual(fromStoredWhen(toStoredWhen(day)), day);

        const range: When = { kind: "window", start_date: "2026-12-30", end_date: "2027-01-02", timezone };
        assert.equal(toStoredWhen(range).timePrecision, "WINDOW");
        assert.deepEqual(fromStoredWhen(toStoredWhen(range)), range);
    }
});

test("a time skipped by a daylight saving change is refused, not moved", () => {
    for (const [datetime, timezone] of [["2027-03-14T02:30", NY], ["2027-03-28T01:15", "Europe/London"]] as const) {
        assert.throws(() => toStoredWhen({ kind: "exact", datetime, timezone }), /doesn't exist/);
    }
});

test("an explicit UTC offset wins over the time zone", () => {
    const stored = toStoredWhen({ kind: "exact", datetime: "2027-01-15T19:30:00-08:00", timezone: NY });
    assert.equal(stored.anchorStart, "2027-01-16T03:30:00.000Z");
});

test("whenever has no date, undecided is null and a missing time zone reads as UTC", () => {
    const whenever = toStoredWhen({ kind: "whenever" });
    assert.deepEqual(whenever, { timePrecision: "NONE", anchorStart: null, anchorEnd: null, timezone: null });
    assert.deepEqual(fromStoredWhen(whenever), { kind: "whenever" });
    assert.equal(fromStoredWhen({ ...whenever, timePrecision: "UNSPECIFIED" }), null);
    assert.deepEqual(
        fromStoredWhen({ timePrecision: "EXACT", anchorStart: "2027-01-15T19:30:00.000Z", anchorEnd: null, timezone: null }),
        { kind: "exact", datetime: "2027-01-15T19:30", timezone: "UTC" }
    );
});

test("rejects dates and zones that don't exist", () => {
    for (const bad of [
        { kind: "day", date: "2027-02-29", timezone: NY },
        { kind: "day", date: "2027-02-01T10:00", timezone: NY },
        { kind: "day", date: "2027-02-01", timezone: "Eastern" },
        { kind: "exact", datetime: "2027-02-01", timezone: NY },
        { kind: "exact", datetime: "2027-02-01T24:00", timezone: NY },
        { kind: "exact", datetime: "2027-02-30T10:00", timezone: NY },
        { kind: "window", start_date: "2027-02-02", end_date: "2027-02-01", timezone: NY },
    ] as When[]) {
        assert.throws(() => toStoredWhen(bad), WhenError, JSON.stringify(bad));
    }
});
