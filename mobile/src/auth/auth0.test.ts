import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
    createAccount,
    exchangeCode,
    LoginError,
    sendPasswordReset,
    signInWithPassword,
} from "./auth0";

describe("Auth0 login", () => {
    const originalFetch = globalThis.fetch;
    const originalEnv = process.env;
    const connection = "Username-Password-Authentication";
    const email = "user@example.com";
    const password = " spaces + & % ";
    const requests: { url: string; body: Record<string, string> }[] = [];

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            EXPO_PUBLIC_AUTH0_DOMAIN: "example.auth0.com",
            EXPO_PUBLIC_AUTH0_CLIENT_ID: "test-client",
            EXPO_PUBLIC_AUTH0_AUDIENCE: "https://api.example.com",
        };
        requests.length = 0;
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        process.env = originalEnv;
    });

    function respond(response: Response) {
        globalThis.fetch = async (url, init) => {
            assert.equal(init?.method, "POST");
            requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
            return response;
        };
    }

    test("sends the unmodified password to Auth0 and preserves session and profile data", async () => {
        const claims = Buffer.from(JSON.stringify({ nickname: "  Ren " })).toString("base64url");
        respond(Response.json({ access_token: "access", refresh_token: "refresh", id_token: `a.${claims}.c` }));
        const session = await signInWithPassword(` ${email} `, password);
        assert.deepEqual(requests, [{
            url: "https://example.auth0.com/oauth/token",
            body: {
                client_id: "test-client",
                grant_type: "http://auth0.com/oauth/grant-type/password-realm",
                realm: connection,
                audience: "https://api.example.com",
                username: email,
                password,
                scope: "openid profile email offline_access create:socialplans read:socialplans",
            },
        }]);
        assert.deepEqual(session, {
            accessToken: "access", refreshToken: "refresh", profileNameSuggestion: "Ren",
        });
    });

    test("signup and password reset use the same database and reset sends no password", async () => {
        respond(Response.json({ _id: "new" }));
        await createAccount(email, password);
        respond(new Response("Check your inbox"));
        await sendPasswordReset(` ${email} `);
        assert.deepEqual(requests, [
            {
                url: "https://example.auth0.com/dbconnections/signup",
                body: { client_id: "test-client", email, password, connection },
            },
            {
                url: "https://example.auth0.com/dbconnections/change_password",
                body: { client_id: "test-client", email, connection },
            },
        ]);
    });

    test("provider login exchanges only the PKCE code and verifier", async () => {
        respond(Response.json({ access_token: "access" }));
        const result = await exchangeCode("code", "verifier", "yellowbook://login");
        assert.equal(result.refreshToken, null);
        assert.equal(result.profileNameSuggestion, null);
        assert.deepEqual(requests[0].body, {
            client_id: "test-client",
            grant_type: "authorization_code",
            code: "code",
            code_verifier: "verifier",
            redirect_uri: "yellowbook://login",
        });
    });

    test("rejects incomplete sessions and does not expose raw provider errors", async () => {
        respond(Response.json({ id_token: "missing-access" }));
        await assert.rejects(signInWithPassword(email, password), LoginError);
        respond(Response.json({ error: "invalid_grant", error_description: "private details" }, { status: 403 }));
        await assert.rejects(signInWithPassword(email, password), (err: LoginError) => {
            assert.match(err.message, /email and password/);
            assert.doesNotMatch(err.message, /private details/);
            return !err.needsBrowser;
        });
    });

    test("flags MFA and disabled password grants for an explicit browser choice", async () => {
        for (const error of ["mfa_required", "unauthorized_client"]) {
            respond(Response.json({ error }, { status: 403 }));
            await assert.rejects(signInWithPassword(email, password), (err: LoginError) => err.needsBrowser);
        }
        assert.equal(requests.length, 2);
    });

    test("never sends credentials if configuration is missing", async () => {
        delete process.env.EXPO_PUBLIC_AUTH0_DOMAIN;
        respond(Response.json({}));
        await assert.rejects(signInWithPassword(email, password), /configured/);
        assert.equal(requests.length, 0);
    });
});
