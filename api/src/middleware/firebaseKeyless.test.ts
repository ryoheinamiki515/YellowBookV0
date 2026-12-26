import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import { test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Request, Response } from "express";
import { firebaseLinksFromEnv } from "./firebaseLinks.js";
import { makeRequireUser } from "./requireUser.js";

test("keyless: real Admin signature verification with a synthetic public-key response", async t => {
    // In-memory fixture only, not a service-account key. No provider contact or token logging.
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keys = { fixture: publicKey.export({ type: "spki", format: "pem" }) };
    const requests: string[] = [];
    t.mock.method(https, "request", (options: https.RequestOptions, callback: (response: Readable) => void) => {
        requests.push(`${options.hostname}${options.path}`);
        const res = Object.assign(Readable.from([Buffer.from(JSON.stringify(keys))]), {
            statusCode: 200,
            headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
        });
        return Object.assign(new EventEmitter(), { setTimeout() {}, end() { callback(res); } });
    });
    const links = [1, 2].map(i => ({
        uid: `uid-${i}`, auth0Sub: `auth0|fixture-${i}`, userId: `00000000-0000-4000-8000-00000000000${i}`,
    }));
    const config = firebaseLinksFromEnv({
        NODE_ENV: "development", YB_FIREBASE_KEYLESS: "1", YB_FIREBASE_LINKS: JSON.stringify(links),
        YB_FIREBASE_PROJECT_ID: "demo-yellowbook",
    })!;
    assert.equal(config.keyless, true);
    const now = Math.floor(Date.now() / 1000);
    const encode = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
    function token(overrides = {}) {
        const payload = encode({
            iss: `https://securetoken.google.com/${config.projectId}`, aud: config.projectId,
            sub: "uid-1", iat: now, auth_time: now, exp: now + 3600,
            email_verified: true, email: "same@example.invalid", firebase: { sign_in_provider: "password" },
            ...overrides,
        });
        const data = `${encode({ alg: "RS256", kid: "fixture" })}.${payload}`;
        return `${data}.${sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url")}`;
    }
    const prisma = { user: { findUnique: ({ where }: { where: { auth0Sub: string } }) => {
        const link = links.find(l => l.auth0Sub === where.auth0Sub);
        return link && { id: link.userId };
    } } } as unknown as PrismaClient;
    const [handler] = makeRequireUser({ prisma, firebaseLinks: config,
        authenticate: () => assert.fail("Firebase token fell back to Auth0"),
    })();
    function result(jwt: string) {
        const req = { header: () => `Bearer ${jwt}` } as unknown as Request & { userId: string };
        return new Promise<string | number>((resolve, reject) => {
            handler!(req, { locals: {} } as Response, (err?: any) => {
                if (err && !err.status) return reject(err);
                resolve(err ? err.status : req.userId);
            });
        });
    }
    const valid = token();
    assert.equal(await result(valid), links[0]!.userId);
    const second = token({ sub: "uid-2" });
    assert.equal(await result(second), links[1]!.userId);
    // Swap in a different *mapped* UID while retaining the original signature.
    const tampered = `${second.slice(0, second.lastIndexOf('.'))}.${valid.split('.')[2]}`;
    for (const rejected of [tampered, token({ exp: now - 120 }), token({ exp: undefined }),
        token({ iss: "https://securetoken.google.com/other" }), token({ aud: "other" }),
        token({ email_verified: false }), token({ sub: "not-mapped" })]) {
        assert.equal(await result(rejected), 401);
    }
    assert.deepEqual(requests, ["www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"]);
});
