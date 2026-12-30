import { randomBytes } from "node:crypto";
import type { Response } from "express";
import type { ApprovalRequest } from "./oauthProvider.js";
import type { AssistantSignIn } from "./signIn.js";

type SignInPage = AssistantSignIn["page"];

const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** JSON that is safe inside a <script> element. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Assistants choose their own names, so keep them short and on one line. */
export function displayClientName(name: string | undefined): string {
    const cleaned = name?.replace(/[\p{C}\s]+/gu, " ").trim() ?? "";
    return cleaned ? cleaned.slice(0, 60) : "An unnamed app";
}

export function sendApprovalPage(
    res: Response,
    signIn: SignInPage,
    request: ApprovalRequest,
    clientName: string | undefined
): void {
    const name = escapeHtml(displayClientName(clientName));
    const redirect = new URL(request.redirectUri);
    const cancelUrl = new URL(request.redirectUri);
    cancelUrl.searchParams.set("error", "access_denied");
    if (request.state !== undefined) cancelUrl.searchParams.set("state", request.state);

    sendPage(res, signIn, {
        title: `Connect ${name}`,
        intro: `
<p><strong>${name}</strong> would like to use your YellowBook. If you connect it, it can:</p>
<ul>
  <li>see your people and plans, including your private notes</li>
  <li>add, change and delete people and plans when you ask it to</li>
</ul>
<p>It can't share plans, invite anyone or delete your account. What it reads is handled under that app's own privacy policy.</p>
<p>You'll go back to <strong>${escapeHtml(redirect.host)}</strong>. Only continue if you just started this yourself.</p>`,
        submitLabel: "Sign in and connect",
        extra: `<a class="secondary" href="${escapeHtml(cancelUrl.href)}">Cancel</a>`,
        script: `
async function onSignedIn(credential) {
    const { redirectTo } = await post("/oauth/approve", { credential, request: page.request });
    location.assign(redirectTo);
}`,
        data: { request },
    });
}

export function sendConnectedAppsPage(res: Response, signIn: SignInPage): void {
    sendPage(res, signIn, {
        title: "Connected assistants",
        intro: "<p>Sign in to see which assistants can use your YellowBook, and disconnect any you no longer want.</p>",
        submitLabel: "Sign in",
        extra: `<ul id="apps" class="apps" hidden></ul>`,
        script: `
async function onSignedIn(credential) {
    const { apps } = await post("/oauth/connected-assistants", { credential });
    const list = document.getElementById("apps");
    form.hidden = true;
    list.hidden = false;
    list.replaceChildren(...apps.map((app) => {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = app.name + " · connected " + new Date(app.connectedAt).toLocaleDateString();
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Disconnect";
        button.onclick = () => attempt(button, async () => {
            await post("/oauth/connected-assistants/disconnect", { credential, id: app.id });
            await onSignedIn(credential);
        });
        item.append(label, button);
        return item;
    }));
    if (apps.length === 0) list.textContent = "No assistants are connected.";
}`,
        data: {},
    });
}

function sendPage(
    res: Response,
    signIn: SignInPage,
    page: { title: string; intro: string; submitLabel: string; extra: string; script: string; data: object }
): void {
    const nonce = randomBytes(16).toString("base64");
    const fields = signIn.kind === "firebase"
        ? `
    <p class="muted">Use the same email and password as the YellowBook app.</p>
    <label>Email <input name="email" type="email" autocomplete="username" required /></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required /></label>`
        : `
    <p class="muted">Local testing (DEV_AUTH=1): no password needed.</p>
    <label>Dev user <input name="dev" value="alice" pattern="[a-z0-9\\-]{1,40}" required /></label>`;

    res.status(200)
        .type("html")
        .set({
            "Cache-Control": "no-store",
            "Content-Security-Policy": [
                "default-src 'none'",
                `script-src 'nonce-${nonce}'`,
                `style-src 'nonce-${nonce}'`,
                "connect-src 'self' https://identitytoolkit.googleapis.com",
                "base-uri 'none'",
                "form-action 'none'",
                "frame-ancestors 'none'",
            ].join("; "),
            "Referrer-Policy": "strict-origin",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
        })
        .send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${page.title} · YellowBook</title>
<style nonce="${nonce}">
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: #FBF8F3; color: #2A2420; line-height: 1.6;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 440px; margin: 0 auto; padding: 40px 20px 64px; }
  .brand { font-weight: 700; color: #8A5A00; letter-spacing: 0.02em; }
  h1 { font-size: 28px; line-height: 1.25; margin: 8px 0 16px; overflow-wrap: anywhere; }
  p, li { color: #3D342E; }
  ul { padding-left: 20px; }
  .muted { color: #6B5F55; font-size: 15px; margin: 24px 0 8px; }
  label { display: block; font-weight: 600; margin: 12px 0; }
  input { display: block; width: 100%; margin-top: 4px; padding: 12px; font: inherit; color: inherit;
    background: #fff; border: 1px solid #8A7D72; border-radius: 10px; }
  button, .secondary { display: block; width: 100%; min-height: 48px; margin-top: 16px; padding: 12px;
    font: inherit; font-weight: 600; text-align: center; border-radius: 10px; cursor: pointer; }
  button { color: #2A2420; background: #F2C14E; border: 0; }
  button:disabled { opacity: 0.6; cursor: default; }
  .secondary { color: #6B5F55; text-decoration: none; margin-top: 4px; }
  :focus-visible { outline: 3px solid #8A5A00; outline-offset: 2px; }
  [role=alert] { color: #9B2C1F; font-weight: 600; }
  .apps { list-style: none; padding: 0; }
  .apps li { padding: 16px 0; border-top: 1px solid #E4DACE; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
  <div class="brand">YellowBook</div>
  <h1>${page.title}</h1>
  ${page.intro}
  <form>${fields}
    <button type="submit">${page.submitLabel}</button>
  </form>
  <p role="alert" id="problem" hidden></p>
  ${page.extra}
  <noscript><p>Please turn on JavaScript to sign in.</p></noscript>
</main>
<script type="application/json" id="page-data" nonce="${nonce}">${scriptJson({ ...page.data, signIn })}</script>
<script nonce="${nonce}">
"use strict";
const page = JSON.parse(document.getElementById("page-data").textContent);
const form = document.querySelector("form");
const problem = document.getElementById("problem");

async function post(path, body) {
    const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    throw new Error(
        res.status === 401 ? "That sign-in isn't linked to a YellowBook profile yet, or its email hasn't been verified."
        : res.status === 429 ? "Too many tries. Please wait a few minutes."
        : "Something went wrong. Please go back to your assistant and start again.");
}

// The password goes straight from this browser to Firebase, never to YellowBook or the assistant.
async function getCredential() {
    const fields = new FormData(form);
    if (page.signIn.kind === "dev") return "dev:" + fields.get("dev");
    const url = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + encodeURIComponent(page.signIn.apiKey);
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: fields.get("email").trim(), password: fields.get("password"), returnSecureToken: true }),
    });
    const body = await res.json();
    if (res.ok && body.idToken) return body.idToken;
    const code = String(body.error && body.error.message);
    throw new Error(
        /INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL/.test(code) ? "That email and password don't match. You can reset your password in the YellowBook app."
        : /TOO_MANY_ATTEMPTS/.test(code) ? "Too many tries. Please wait a few minutes."
        : "Sign-in isn't available right now. Please try again later.");
}

async function attempt(button, action) {
    problem.hidden = true;
    button.disabled = true;
    try {
        await action();
    } catch (error) {
        problem.textContent = error instanceof TypeError ? "Couldn't connect. Check your internet and try again." : error.message;
        problem.hidden = false;
        button.disabled = false;
    }
}
${page.script}
form.addEventListener("submit", (event) => {
    event.preventDefault();
    attempt(form.querySelector("button"), async () => onSignedIn(await getCredential()));
});
</script>
</body>
</html>`);
}
