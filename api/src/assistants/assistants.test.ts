/**
 * End-to-end tests of assistant access: the real MCP client, over HTTP, against a real database.
 * Needs a disposable, migrated Postgres in ASSISTANT_TEST_DATABASE_URL; skipped without one.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, describe, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FirebaseLinks } from "../middleware/firebaseLinks.js";
import { deleteAccount } from "../services/accountDeletion.js";
import { makeAssistantApp } from "./router.js";
import { assistantSignInFromEnv, firebaseSignIn } from "./signIn.js";

const databaseUrl = process.env.ASSISTANT_TEST_DATABASE_URL;
const NY = "America/New_York";
const REDIRECT = "https://assistant.example/callback?keep=1";
type Json = Record<string, any>;

test("assistants stay off unless Firebase links and the web API key are both set", () => {
    const prisma = {} as PrismaClient;
    const links = { links: [] } as unknown as FirebaseLinks;
    assert.equal(assistantSignInFromEnv({}, prisma, undefined), undefined);
    assert.equal(assistantSignInFromEnv({ YB_FIREBASE_WEB_API_KEY: "key" }, prisma, undefined), undefined);
    assert.equal(assistantSignInFromEnv({}, prisma, links), undefined);
    assert.equal(assistantSignInFromEnv({ YB_FIREBASE_WEB_API_KEY: "key" }, prisma, links)?.page.kind, "firebase");
});

describe("assistant access", { skip: databaseUrl ? false : "ASSISTANT_TEST_DATABASE_URL is not set" }, () => {
    const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl ?? "postgresql://unset" } } });
    const projectId = "demo-yellowbook";
    const users = ["owner", "partner"].map((uid) => ({ uid, userId: randomUUID(), auth0Sub: `auth0|test-${randomUUID()}` }));
    const [owner, partner] = users as [typeof users[0], typeof users[0]];
    const ageOfSignIn = new Map<string, number>();
    const links: FirebaseLinks = {
        projectId,
        links: [...users],
        auth: {
            // Stands in for Google: the "token" is just the UID.
            async verifyIdToken(uid: string) {
                const now = Math.floor(Date.now() / 1000);
                return {
                    iss: `https://securetoken.google.com/${projectId}`, aud: projectId, uid, sub: uid, exp: now + 3600,
                    auth_time: now - (ageOfSignIn.get(uid) ?? 0), email_verified: uid !== "unverified",
                    firebase: { sign_in_provider: "password" },
                } as any;
            },
        },
    };
    let http: Server;
    let base: string;

    before(async () => {
        await prisma.user.createMany({
            data: users.map(({ userId, auth0Sub, uid }) => ({ id: userId, auth0Sub, displayName: uid })),
        });
        const app = express();
        app.use(express.json());
        http = app.listen(0);
        base = `http://localhost:${(http.address() as AddressInfo).port}`;
        app.use(makeAssistantApp({ prisma, signIn: firebaseSignIn(prisma, links, "web-key"), baseUrl: base }));
    });

    after(async () => {
        http.close();
        await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.userId) } } });
        await prisma.assistantClient.deleteMany({ where: { grants: { none: {} } } });
        await prisma.$disconnect();
    });

    // Rate limits are per address, as reported by the hosting proxy.
    const anyAddress = () => `10.${randomBytes(3).join(".")}`;
    const postJson = (path: string, body: unknown, address = anyAddress()) =>
        fetch(base + path, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Forwarded-For": address },
            body: JSON.stringify(body),
        });

    async function register(extra: Json = {}): Promise<Json> {
        const res = await postJson("/register", {
            client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra,
        });
        return { status: res.status, ...(await res.json() as Json) };
    }

    async function authorize(client: Json, uid: string) {
        const verifier = randomBytes(32).toString("base64url");
        const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
        const request = { clientId: client.client_id, redirectUri: REDIRECT, codeChallenge, state: "s&1" };
        const res = await postJson("/oauth/approve", { credential: uid, request });
        const { redirectTo } = await res.json() as Json;
        return { status: res.status, verifier, request, redirect: redirectTo ? new URL(redirectTo) : undefined };
    }

    async function token(client: Json, params: Record<string, string>) {
        const res = await fetch(`${base}/token`, {
            method: "POST",
            headers: { "X-Forwarded-For": anyAddress() },
            body: new URLSearchParams({
                client_id: client.client_id,
                ...(client.client_secret ? { client_secret: client.client_secret } : {}),
                ...params,
            }),
        });
        return { status: res.status, body: await res.json() as Json };
    }

    async function connectApp(uid: string, client?: Json) {
        client ??= await register();
        const { redirect, verifier } = await authorize(client, uid);
        const code = redirect!.searchParams.get("code")!;
        const exchange = { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, resource: `${base}/mcp` };
        const { status, body } = await token(client, exchange);
        assert.equal(status, 200, JSON.stringify(body));
        return { client, tokens: body, exchange };
    }

    async function assistant(uid: string) {
        const { tokens } = await connectApp(uid);
        const mcp = new Client({ name: "test", version: "1" });
        await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
            requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
        }) as any);
        async function raw(name: string, args: Json = {}) {
            return await mcp.callTool({ name, arguments: args }) as Json;
        }
        return {
            mcp,
            async call(name: string, args: Json = {}): Promise<Json> {
                const result = await raw(name, args);
                assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
                assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
                return result.structuredContent;
            },
            async fails(name: string, args: Json, message: RegExp) {
                const result = await raw(name, args);
                assert.equal(result.isError, true, `${name} should fail`);
                assert.match(result.content[0].text, message);
            },
        };
    }

    const useToken = (accessToken: string) => fetch(`${base}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    // --- Signing in -----------------------------------------------------------

    test("an unauthenticated assistant can discover how to sign in", async () => {
        const res = await fetch(`${base}/mcp`, { method: "POST" });
        assert.equal(res.status, 401);
        const metadataUrl = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1]!;
        const resource = await (await fetch(metadataUrl)).json() as Json;
        assert.equal(resource.resource, `${base}/mcp`);
        const server = await (await fetch(new URL("/.well-known/oauth-authorization-server", resource.authorization_servers[0]))).json() as Json;
        assert.equal(server.registration_endpoint, `${base}/register`);
        assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
        assert.ok(server.scopes_supported.includes("offline_access"));
    });

    test("the approval page escapes the assistant's name and can't be framed", async () => {
        const client = await register({ client_name: `</script><img src=x onerror="alert(1)">` });
        const query = new URLSearchParams({
            client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code",
            code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "</script><b>",
        });
        const res = await fetch(`${base}/authorize?${query}`);
        const html = await res.text();
        assert.equal(res.status, 200);
        assert.ok(!html.includes("<img") && !html.includes("</script><b>"));
        assert.ok(html.includes("assistant.example"));
        assert.match(res.headers.get("content-security-policy")!, /frame-ancestors 'none'/);

        query.set("redirect_uri", "https://evil.example/");
        assert.equal((await fetch(`${base}/authorize?${query}`, { redirect: "manual" })).status, 400);
        query.set("redirect_uri", REDIRECT);
        query.set("resource", "https://other.example/mcp");
        const wrongResource = await fetch(`${base}/authorize?${query}`, { redirect: "manual" });
        assert.match(wrongResource.headers.get("location")!, /error=invalid_target/);
    });

    test("only https and localhost redirects can be registered, and secrets don't expire", async () => {
        for (const uri of ["http://assistant.example/cb", "javascript:alert(1)", "myapp://cb"]) {
            assert.equal((await register({ redirect_uris: [uri] })).status, 400, uri);
        }
        const confidential = await register({ token_endpoint_auth_method: "client_secret_post" });
        assert.equal(confidential.client_secret_expires_at, 0);
        await connectApp("owner", confidential);
        const { status } = await token({ ...confidential, client_secret: "wrong" }, { grant_type: "refresh_token", refresh_token: "x" });
        assert.equal(status, 400);
    });

    test("only a fresh, verified, linked sign-in can approve, and only to a registered redirect", async () => {
        const client = await register();
        assert.equal((await authorize(client, "stranger")).status, 401);
        assert.equal((await authorize(client, "unverified")).status, 401);
        ageOfSignIn.set("owner", 3600);
        assert.equal((await authorize(client, "owner")).status, 401);
        ageOfSignIn.delete("owner");

        const { status, redirect, request } = await authorize(client, "owner");
        assert.equal(status, 200);
        assert.equal(redirect!.searchParams.get("state"), "s&1");
        assert.equal(redirect!.searchParams.get("keep"), "1");
        const stolen = await postJson("/oauth/approve", { credential: "owner", request: { ...request, redirectUri: "https://evil.example/" } });
        assert.equal(stolen.status, 400);
    });

    test("codes need the right verifier and client, and work once", async () => {
        const client = await register();
        const { redirect, verifier } = await authorize(client, "owner");
        const exchange = { grant_type: "authorization_code", code: redirect!.searchParams.get("code")!, code_verifier: verifier };
        assert.equal((await token(client, { ...exchange, code_verifier: "b".repeat(43) })).body.error, "invalid_grant");
        assert.equal((await token(await register(), exchange)).body.error, "invalid_grant");
        assert.equal((await token(client, { ...exchange, redirect_uri: "https://evil.example/" })).body.error, "invalid_grant");
        const results = await Promise.all([token(client, exchange), token(client, exchange)]);
        assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
    });

    test("tokens are stored hashed, refresh, and stop working once an old one is reused", async () => {
        const { client, tokens } = await connectApp("owner");
        const refresh = (refresh_token: string) => token(client, { grant_type: "refresh_token", refresh_token });
        const stored = JSON.stringify(await prisma.assistantToken.findMany());
        assert.ok(!stored.includes(tokens.access_token) && !stored.includes(tokens.refresh_token));
        assert.equal((await useToken(tokens.access_token)).status, 200);
        assert.equal((await useToken(tokens.refresh_token)).status, 401);

        const next = (await refresh(tokens.refresh_token)).body;
        assert.equal((await useToken(next.access_token)).status, 200);
        assert.equal((await refresh(tokens.refresh_token)).status, 200, "an immediate retry is allowed");

        const tokenHash = createHash("sha256").update(tokens.refresh_token).digest("hex");
        await prisma.assistantToken.update({ where: { tokenHash }, data: { rotatedAt: new Date(Date.now() - 3600_000) } });
        assert.equal((await refresh(tokens.refresh_token)).body.error, "invalid_grant");
        assert.equal((await useToken(next.access_token)).status, 401);
    });

    test("expired tokens are refused", async () => {
        const { client, tokens } = await connectApp("owner");
        await prisma.assistantToken.updateMany({
            where: { grant: { clientId: client.client_id } }, data: { expiresAt: new Date(Date.now() - 1000) },
        });
        assert.equal((await useToken(tokens.access_token)).status, 401);
        assert.equal((await token(client, { grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status, 400);
    });

    test("removing someone's Firebase link cuts off their assistants", async () => {
        const { client, tokens } = await connectApp("partner");
        links.links = [owner];
        try {
            assert.equal((await useToken(tokens.access_token)).status, 401);
            assert.equal((await token(client, { grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status, 400);
        } finally {
            links.links = [...users];
        }
        assert.equal((await useToken(tokens.access_token)).status, 200);
    });

    test("people can see and disconnect only their own assistants", async () => {
        const { tokens } = await connectApp("partner");
        const list = async (uid: string) =>
            (await (await postJson("/oauth/connected-assistants", { credential: uid })).json() as Json).apps as Json[];
        const [app] = await list("partner");
        assert.equal(app!.name, "Test Assistant");
        assert.ok(!(await list("owner")).some((other) => other.id === app!.id));

        await postJson("/oauth/connected-assistants/disconnect", { credential: "owner", id: app!.id });
        assert.equal((await useToken(tokens.access_token)).status, 200);
        await postJson("/oauth/connected-assistants/disconnect", { credential: "partner", id: app!.id });
        assert.equal((await useToken(tokens.access_token)).status, 401);
        assert.equal((await postJson("/oauth/connected-assistants", { credential: "stranger" })).status, 401);
    });

    test("sign-in attempts are limited per address", async () => {
        const tryFrom = async (address: string) => (await postJson("/oauth/connected-assistants", { credential: "stranger" }, address)).status;
        for (let i = 0; i < 30; i++) assert.equal(await tryFrom("192.0.2.1"), 401);
        assert.equal(await tryFrom("192.0.2.1"), 429);
        assert.equal(await tryFrom("192.0.2.2"), 401);
    });

    // --- Tools ----------------------------------------------------------------

    test("every tool says whether it changes or deletes anything", async () => {
        const { mcp } = await assistant("owner");
        const { tools } = await mcp.listTools();
        assert.deepEqual(tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name).sort(),
            ["get_person", "get_plan", "list_people", "list_plans"]);
        for (const name of ["delete_person", "delete_plan"]) {
            assert.equal(tools.find((tool) => tool.name === name)!.annotations!.destructiveHint, true);
        }
        assert.ok(tools.every((tool) => tool.description && tool.inputSchema.type === "object"));
        assert.equal((await fetch(`${base}/mcp`)).status, 401);
    });

    test("people: add, search, edit, archive and delete", async () => {
        const { call, fails } = await assistant("owner");
        const { person } = await call("add_person", { name: "Maya Lopez", note: "Loves ramen", birthday: { month: 2, day: 29 } });
        assert.deepEqual(person.birthday, { month: 2, day: 29, year: null });
        await call("add_person", { name: "Zed" });

        assert.deepEqual((await call("list_people", { query: "maya" })).people.map((p: Json) => p.name), ["Maya Lopez"]);
        const first = await call("list_people", { limit: 1 });
        const second = await call("list_people", { limit: 1, cursor: first.next_cursor });
        assert.deepEqual([first.people[0].name, second.people[0].name, second.next_cursor], ["Maya Lopez", "Zed", null]);

        const person_id = person.person_id;
        const edited = await call("update_person", { person_id, append_note: "Allergic to peanuts", neighborhood: "Mission" });
        assert.equal(edited.person.note, "Loves ramen\nAllergic to peanuts");
        assert.equal(edited.person.name, "Maya Lopez");
        assert.equal((await call("update_person", { person_id, neighborhood: null })).person.neighborhood, null);

        await call("update_person", { person_id, archived: true });
        assert.equal((await call("list_people", { query: "maya" })).people.length, 0);
        assert.equal((await call("list_people", { query: "maya", include_archived: true })).people[0].archived, true);
        assert.equal((await call("update_person", { person_id, archived: false })).person.archived, false);

        await fails("update_person", { person_id, note: "a", append_note: "b" }, /not both/);
        await fails("update_person", { person_id, nickname: "M" }, /nickname/);
        await fails("add_person", { name: "X", birthday: { month: 2, day: 30 } }, /calendar date/);
        await call("delete_person", { person_id });
        await fails("get_person", { person_id }, /Not found/);
    });

    test("plans: add, edit, search, change status and delete", async () => {
        const { call, fails } = await assistant("owner");
        const { person } = await call("add_person", { name: "Sam" });
        const when = { kind: "exact", datetime: "2027-01-15T19:30", timezone: NY };
        const { plan } = await call("add_plan", {
            title: "Ramen night", when, location: "Union Sq", note: "Bring the book", person_ids: [person.person_id], guest_names: ["Ana"],
        });
        const plan_id = plan.plan_id;
        assert.deepEqual(plan.when, when);
        assert.deepEqual([plan.status, plan.is_owner, plan.note], ["open", true, "Bring the book"]);
        assert.deepEqual(plan.people.map((p: Json) => p.name).sort(), ["Ana", "Sam"]);

        const day = { kind: "day", date: "2027-01-16", timezone: NY };
        const edited = (await call("update_plan", { plan_id, when: day, append_note: "and cake" })).plan;
        assert.deepEqual([edited.when, edited.title, edited.note], [day, "Ramen night", "Bring the book\nand cake"]);
        assert.deepEqual((await call("update_plan", { plan_id, when: { kind: "whenever" } })).plan.when, { kind: "whenever" });

        const ids = async (args: Json) => (await call("list_plans", args)).plans.map((p: Json) => p.plan_id);
        assert.deepEqual(await ids({ query: "ramen", person_id: person.person_id }), [plan_id]);
        assert.deepEqual(await ids({ query: "union sq" }), [plan_id]);
        for (const status of ["done", "let_go", "open"]) {
            assert.equal((await call("set_plan_status", { plan_id, status })).plan.status, status);
            assert.deepEqual(await ids({ query: "ramen", status }), [plan_id]);
            assert.deepEqual(await ids({ query: "ramen", status: status === "open" ? "done" : "open" }), []);
        }

        const more = await call("add_people_to_plan", { plan_id, person_ids: [person.person_id], guest_names: ["Ana", "Lee"] });
        assert.deepEqual(more.plan.people.map((p: Json) => p.name).sort(), ["Ana", "Lee", "Sam"]);
        const lee = more.plan.people.find((p: Json) => p.name === "Lee").participant_id;
        const fewer = await call("remove_people_from_plan", { plan_id, participant_ids: [lee] });
        assert.deepEqual(fewer.plan.people.map((p: Json) => p.name).sort(), ["Ana", "Sam"]);

        // The plan still reads well after the person is deleted.
        await call("delete_person", { person_id: person.person_id });
        assert.deepEqual((await call("get_plan", { plan_id })).plan.people.map((p: Json) => p.name).sort(), ["Ana", "Sam"]);

        await fails("add_plan", { title: "x", when: { kind: "day", date: "2027-01-16" } }, /timezone is required/);
        await fails("add_plan", { title: "x", when: { kind: "window", start_date: "2027-01-16", timezone: NY } }, /end_date is required/);
        await fails("add_plan", { title: "x", person_ids: [randomUUID()] }, /Not found/);
        await fails("remove_people_from_plan", { plan_id, participant_ids: [randomUUID()] }, /aren't on this plan/);
        await call("delete_plan", { plan_id });
        await fails("get_plan", { plan_id }, /Not found/);
    });

    test("notes added at the same time are all kept", async () => {
        const { call } = await assistant("owner");
        const lines = Array.from({ length: 8 }, (_, i) => `line ${i}`);
        const { person_id } = (await call("add_person", { name: "Busy" })).person;
        await Promise.all(lines.map((append_note) => call("update_person", { person_id, append_note })));
        assert.deepEqual((await call("get_person", { person_id })).person.note.split("\n").sort(), lines);

        const { plan_id } = (await call("add_plan", { title: "Busy plan" })).plan;
        await Promise.all(lines.map((append_note) => call("update_plan", { plan_id, append_note })));
        assert.deepEqual((await call("get_plan", { plan_id })).plan.note.split("\n").sort(), lines);
    });

    test("paging through one person's plans returns each exactly once", async () => {
        const { call } = await assistant("owner");
        const { person } = await call("add_person", { name: "Pager" });
        for (let i = 0; i < 5; i++) await call("add_plan", { title: `Page ${i}`, person_ids: [person.person_id] });
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const page: Json = await call("list_plans", { person_id: person.person_id, limit: 2, ...(cursor ? { cursor } : {}) });
            seen.push(...page.plans.map((p: Json) => p.title));
            cursor = page.next_cursor;
        } while (cursor && seen.length < 20);
        assert.deepEqual(seen, ["Page 4", "Page 3", "Page 2", "Page 1", "Page 0"]);
    });

    test("one person's assistant can't see or touch the other's things", async () => {
        const mine = await assistant("owner");
        const theirs = await assistant("partner");
        const { person } = await mine.call("add_person", { name: "Secret friend" });
        const { plan } = await mine.call("add_plan", { title: "Secret plan", person_ids: [person.person_id] });
        const { plan_id, people } = plan;

        assert.equal((await theirs.call("list_people", { query: "secret", include_archived: true })).people.length, 0);
        assert.equal((await theirs.call("list_plans", { query: "secret", status: "all" })).plans.length, 0);
        assert.equal((await theirs.call("list_plans", { person_id: person.person_id, status: "all" })).plans.length, 0);
        for (const [name, args] of [
            ["get_person", { person_id: person.person_id }],
            ["update_person", { person_id: person.person_id, append_note: "hi" }],
            ["delete_person", { person_id: person.person_id }],
            ["add_plan", { title: "x", person_ids: [person.person_id] }],
            ["get_plan", { plan_id }],
            ["update_plan", { plan_id, title: "x" }],
            ["update_plan", { plan_id, append_note: "x" }],
            ["set_plan_status", { plan_id, status: "done" }],
            ["add_people_to_plan", { plan_id, guest_names: ["x"] }],
            ["remove_people_from_plan", { plan_id, participant_ids: [people[0].participant_id] }],
            ["delete_plan", { plan_id }],
        ] as [string, Json][]) {
            await theirs.fails(name, args, /Not found/);
        }
        assert.equal((await mine.call("get_plan", { plan_id })).plan.title, "Secret plan");
    });

    test("a plan shared with someone is theirs to mark done, not to change", async () => {
        const mine = await assistant("owner");
        const theirs = await assistant("partner");
        const { plan_id } = (await mine.call("add_plan", { title: "Shared picnic", note: "it's a surprise" })).plan;
        await prisma.planMembership.create({ data: { planId: plan_id, userId: partner.userId } });

        const { plan } = await theirs.call("get_plan", { plan_id });
        assert.deepEqual([plan.is_owner, plan.owner_name, plan.note], [false, "owner", null]);
        assert.ok(!JSON.stringify(await theirs.call("list_plans", { query: "picnic" })).includes("surprise"));
        for (const [name, args] of [
            ["update_plan", { title: "x" }],
            ["add_people_to_plan", { guest_names: ["x"] }],
            ["remove_people_from_plan", { participant_ids: [randomUUID()] }],
            ["set_plan_status", { status: "let_go" }],
            ["delete_plan", {}],
        ] as [string, Json][]) {
            await theirs.fails(name, { plan_id, ...args }, /Only the plan's owner/);
        }

        assert.equal((await theirs.call("set_plan_status", { plan_id, status: "done" })).plan.status, "done");
        assert.equal((await theirs.call("list_plans", { query: "picnic", status: "done" })).plans.length, 1);
        assert.equal((await theirs.call("list_plans", { query: "picnic" })).plans.length, 0);
        assert.equal((await mine.call("get_plan", { plan_id })).plan.status, "open");
        assert.equal((await theirs.call("set_plan_status", { plan_id, status: "open" })).plan.status, "open");
    });

    // Last: it removes the partner.
    test("deleting an account also deletes its assistant connections", async () => {
        const { client, tokens } = await connectApp("partner");
        await deleteAccount(prisma, { userId: partner.userId, deleteProfileImage: async () => {} });
        assert.equal(await prisma.assistantGrant.count({ where: { clientId: client.client_id } }), 0);
        assert.equal((await useToken(tokens.access_token)).status, 401);
        assert.equal((await authorize(client, "partner")).status, 401);
    });
});
