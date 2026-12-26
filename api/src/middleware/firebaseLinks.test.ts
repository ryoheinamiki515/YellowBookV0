import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Request, Response } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import { firebaseLinksFromEnv, parseLinks, type FirebaseLinks } from "./firebaseLinks.js";
import { makeRequireUser, type Authenticate } from "./requireUser.js";

const users = Array.from({ length: 6 }, (_, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i + 1}`,
    auth0Sub: `auth0|fixture-${i + 1}`,
}));
const pairs = users.slice(0, 2).map(({ id, auth0Sub }, i) => ({ uid: `uid-${i}`, userId: id, auth0Sub }));
const projectId = "demo-yellowbook";
const issuer = `https://securetoken.google.com/${projectId}`;

// Exact synthetic tokens accepted by separate verifier doubles. No provider, keys or network.
function fixture(prisma: PrismaClient) {
    const accepted = new Map<string, DecodedIdToken>();
    function firebase(uid: string, extra = {}) {
        const claims = { iss: issuer, aud: projectId, uid, sub: uid, exp: Math.floor(Date.now() / 1000) + 3600, email_verified: true,
            email: "same@example.invalid", firebase: { sign_in_provider: "password" }, ...extra };
        const token = encode(claims);
        accepted.set(token, claims as DecodedIdToken);
        return token;
    }
    const firebaseCalls: boolean[] = [];
    const auth0Calls: string[] = [];
    const config: FirebaseLinks = {
        projectId, links: parseLinks(JSON.stringify(pairs)),
        auth: { async verifyIdToken(token, checkRevoked) {
            firebaseCalls.push(checkRevoked === true);
            const claims = accepted.get(token);
            if (!claims) throw new Error('untrusted token');
            return claims;
        } },
    };
    const auth0Tokens = new Map([...users.map(u => u.auth0Sub), 'google-oauth2|fixture'].map(sub =>
        [encode({ iss: 'https://auth.example.invalid/', sub, email: 'same@example.invalid' }), sub] as const));
    const authenticate: Authenticate = (req, _res, next) => {
        const token = req.header('Authorization')!.slice(7);
        auth0Calls.push(token);
        const sub = auth0Tokens.get(token);
        if (!sub) return next({ status: 401 });
        Object.assign(req, { auth: { payload: { sub } } });
        next();
    };
    function request(token: string, enabled = true) {
        const [handler] = makeRequireUser({ prisma, authenticate, firebaseLinks: enabled ? config : undefined })();
        const req = { header: () => `Bearer ${token}` } as unknown as Request & { userId?: string; authSubject?: string };
        return new Promise<{ status: number; id?: string; subject?: string }>((resolve, reject) => {
            handler!(req, { locals: {} } as Response, (err?: any) => {
                if (err && !err.status) return reject(err);
                resolve(err ? { status: err.status } : { status: 200, id: req.userId!, subject: req.authSubject! });
            });
        });
    }
    return { request, firebase, config, auth0Tokens: [...auth0Tokens.keys()], auth0Calls, firebaseCalls };
}

function encode(payload: unknown) {
    return `fixture.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.fixture`;
}

function memory() {
    let writes = 0;
    const lookup = ({ where }: { where: { auth0Sub: string } }) => users.find(u => u.auth0Sub === where.auth0Sub);
    const prisma = { user: { findUnique: lookup, upsert(args: Parameters<typeof lookup>[0]) {
        writes++;
        return lookup(args);
    } } } as unknown as PrismaClient;
    return { ...fixture(prisma), upserts: () => writes };
}

async function exercise(prismaFixture: ReturnType<typeof fixture>) {
    const { request, firebase, auth0Tokens } = prismaFixture;
    for (const [i, user] of users.entries()) {
        const expected = { status: 200, id: user.id, subject: user.auth0Sub };
        assert.deepEqual(await request(auth0Tokens[i]!), expected);
        if (i < 2) assert.deepEqual(await request(firebase(`uid-${i}`)), expected);
    }
    assert.equal((await request(auth0Tokens[6]!)).status, 401); // Google: same email, no original row
    assert.equal((await request(firebase('unknown'))).status, 401);
    const first = prismaFixture.config.links[0]!;
    first.userId = users[2]!.id;
    assert.equal((await request(firebase(first.uid))).status, 401);
    first.userId = users[0]!.id;
    first.auth0Sub = 'auth0|missing';
    assert.equal((await request(firebase(first.uid))).status, 401);
}

test('both providers resolve the same IDs; unmapped and mismatched identities never provision', async () => {
    const f = memory();
    await exercise(f);
    assert.equal(f.upserts(), 0);
});

test('only the selected verifier authorizes; no fallback after Firebase rejection', async () => {
    const f = memory();
    const good = f.firebase('uid-0');
    for (const token of [good + 'tampered', 'bad', f.firebase('uid-0', { iss: issuer + '-other' }),
        f.firebase('uid-0', { aud: 'other' }), f.firebase('uid-0', { email_verified: false }),
        f.firebase('uid-0', { sub: 'uid-1' }), f.firebase('uid-0', { firebase: { sign_in_provider: 'google.com' } }),
        f.firebase('uid-0', { firebase: { sign_in_provider: 'password', tenant: 'other' } })]) {
        assert.deepEqual(await f.request(token), { status: 401 });
    }
    assert.ok(f.firebaseCalls.length > 0 && f.firebaseCalls.every(Boolean));
    assert.equal(f.auth0Calls.length, 0);
    assert.equal(f.upserts(), 0);
});

test('removing configuration restores Auth0 and refuses Firebase without calling Firebase', async () => {
    assert.equal(firebaseLinksFromEnv({}), undefined);
    const f = memory();
    const token = f.firebase('uid-0');
    const original = await f.request(f.auth0Tokens[0]!, false);
    assert.equal(original.status, 200);
    assert.deepEqual(await f.request(token), original);
    assert.deepEqual(await f.request(token, false), { status: 401 });
    assert.deepEqual(await f.request(f.auth0Tokens[0]!, false), original);
    assert.equal(f.firebaseCalls.length, 1);
});

test('accept one owner first, reject ambiguous links, unsigned tokens and dev bypass', () => {
    assert.deepEqual(parseLinks(JSON.stringify([pairs[0]])), [pairs[0]]);
    for (const key of ['uid', 'auth0Sub', 'userId'] as const) {
        assert.throws(() => parseLinks(JSON.stringify([pairs[0], { ...pairs[1], [key]: pairs[0]![key] }])));
    }
    for (const invalid of [[], [...pairs, pairs[0]], [{ ...pairs[0], auth0Sub: 'google-oauth2|same' }]]) {
        assert.throws(() => parseLinks(JSON.stringify(invalid)));
    }
    const env = { YB_FIREBASE_LINKS: JSON.stringify(pairs), YB_FIREBASE_PROJECT_ID: 'demo-yellowbook' };
    for (const override of [{ DEV_AUTH: '1' }, { FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' },
        { YB_FIREBASE_SPIKE: '1' }, { YB_FIREBASE_PROJECT_ID: '' }]) {
        assert.throws(() => firebaseLinksFromEnv({ ...env, ...override }));
    }
});

test('one staged owner cannot log in as the second; all original logins still work', async () => {
    const f = memory();
    f.config.links = parseLinks(JSON.stringify([pairs[0]]));
    assert.equal((await f.request(f.firebase('uid-1'))).status, 401);
    assert.equal((await f.request(f.auth0Tokens[1]!)).id, users[1]!.id);
    assert.equal((await f.request(f.firebase('uid-0'))).id, users[0]!.id);
    assert.equal(f.upserts(), 0);
});
