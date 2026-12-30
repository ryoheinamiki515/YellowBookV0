import express, { type ErrorRequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { ASSISTANT_SCOPE, ASSISTANT_SCOPES, AssistantOAuthProvider } from "./oauthProvider.js";
import { displayClientName, sendApprovalPage, sendConnectedAppsPage } from "./pages.js";
import type { AssistantSignIn } from "./signIn.js";
import { createAssistantServer } from "./tools.js";

const Credential = z.object({ credential: z.string().min(1).max(8192) });
const Approval = Credential.extend({
    request: z.object({
        clientId: z.string().max(64),
        redirectUri: z.string().url().max(4096),
        codeChallenge: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
        state: z.string().max(4096).optional(),
    }),
});
const Disconnect = Credential.extend({ id: z.string().uuid() });

/**
 * Lets AI assistants use YellowBook: an MCP server at /mcp, and the OAuth sign-in in front of it.
 * Mount at the application root, before the OpenAPI validator.
 */
export function makeAssistantApp({ prisma, signIn, baseUrl }: {
    prisma: PrismaClient;
    signIn: AssistantSignIn;
    baseUrl: string;
}): express.Express {
    const mcpUrl = new URL("/mcp", baseUrl);
    const provider = new AssistantOAuthProvider(prisma, signIn, mcpUrl, (res, request, client) =>
        sendApprovalPage(res, signIn.page, request, client.client_name)
    );

    // A separate app so that trusting the hosting proxy, which rate limits need, applies only here.
    const app = express();
    app.set("trust proxy", 1);
    app.disable("x-powered-by");

    app.use(
        mcpAuthRouter({
            provider,
            issuerUrl: new URL(baseUrl),
            resourceServerUrl: mcpUrl,
            resourceName: "YellowBook",
            scopesSupported: ASSISTANT_SCOPES,
            // The default of 30 days would quietly break working connections.
            clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
        })
    );

    const signInLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

    app.post("/oauth/approve", signInLimit, async (req, res) => {
        const { credential, request } = Approval.parse(req.body);
        const userId = await signIn.resolveUserId(credential);
        res.set("Cache-Control", "no-store").json({ redirectTo: await provider.approve(userId, request) });
    });

    app.get("/connected-assistants", (_req, res) => sendConnectedAppsPage(res, signIn.page));

    app.post("/oauth/connected-assistants", signInLimit, async (req, res) => {
        const { credential } = Credential.parse(req.body);
        const userId = await signIn.resolveUserId(credential);
        const grants = await prisma.assistantGrant.findMany({
            where: { userId, tokens: { some: { expiresAt: { gt: new Date() } } } },
            include: { client: true },
            orderBy: { createdAt: "desc" },
        });
        res.set("Cache-Control", "no-store").json({
            apps: grants.map((grant) => ({
                id: grant.id,
                name: displayClientName((grant.client.info as unknown as OAuthClientInformationFull).client_name),
                connectedAt: grant.createdAt.toISOString(),
            })),
        });
    });

    app.post("/oauth/connected-assistants/disconnect", signInLimit, async (req, res) => {
        const { credential, id } = Disconnect.parse(req.body);
        const userId = await signIn.resolveUserId(credential);
        await prisma.assistantGrant.deleteMany({ where: { id, userId } });
        res.json({ disconnected: true });
    });

    const requireAssistant = requireBearerAuth({
        verifier: provider,
        requiredScopes: [ASSISTANT_SCOPE],
        resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    });

    app.all("/mcp", requireAssistant, async (req, res) => {
        // Stateless: every request stands alone, so there is no stream to open or session to end.
        if (req.method !== "POST") {
            res.status(405).set("Allow", "POST").json({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Method not allowed." },
                id: null,
            });
            return;
        }
        const server = createAssistantServer(prisma, req.auth!.extra!.userId as string);
        const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
        res.on("close", () => void server.close());
        // The SDK's types aren't written for exactOptionalPropertyTypes.
        await server.connect(transport as Parameters<typeof server.connect>[0]);
        await transport.handleRequest(req, res, req.body);
    });

    const handleError: ErrorRequestHandler = (err, req, res, next) => {
        if (res.headersSent) return next(err);
        const status = err instanceof z.ZodError || err instanceof OAuthError ? 400 : err?.status === 401 ? 401 : 500;
        if (status === 500) console.error("[assistant-error]", { path: req.path, name: err?.name, code: err?.code });
        res.status(status).json({ error: status === 401 ? "unauthorized" : status === 400 ? "invalid_request" : "server_error" });
    };
    app.use(handleError);

    return app;
}
