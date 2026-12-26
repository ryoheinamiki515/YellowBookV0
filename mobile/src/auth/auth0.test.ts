import assert from "node:assert/strict";
import { test } from "node:test";
import { getProfileNameSuggestion } from "./auth0";
import { firebaseError } from "./firebaseError";

test("hosted login still extracts optional profile hints", () => {
    const claims = Buffer.from(JSON.stringify({ nickname: "  Ren " })).toString("base64url");
    assert.equal(getProfileNameSuggestion(`a.${claims}.c`), "Ren");
    assert.equal(getProfileNameSuggestion(undefined), null);
});

test("Firebase errors never display provider details or distinguish unknown users", () => {
    const error = (code: string) => firebaseError({ code, message: "private" });
    assert.equal(error("auth/user-not-found"), error("auth/wrong-password"));
    assert.doesNotMatch(error("other"), /private/);
    assert.match(error("auth/multi-factor-auth-required"), /second factor/);
    assert.match(error("auth/too-many-requests"), /wait/);
});
