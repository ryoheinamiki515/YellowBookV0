import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
    InvalidClientMetadataError,
    InvalidGrantError,
    InvalidRequestError,
    InvalidTargetError,
    InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { redirectUriMatches } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
    OAuthClientInformationFull,
    OAuthTokenRevocationRequest,
    OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { generateToken } from "../api/tokens.js";
import type { AssistantSignIn } from "./signIn.js";

export const ASSISTANT_SCOPE = "yellowbook";
export const ASSISTANT_SCOPES = [ASSISTANT_SCOPE, "offline_access"];

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const AUTH_CODE_TTL = 5 * MINUTE;
const ACCESS_TOKEN_TTL = 60 * MINUTE;
const REFRESH_TOKEN_TTL = 90 * DAY;
/** A client may retry a refresh whose response it never received, or refresh twice at once. */
const REFRESH_RETRY_WINDOW = 5 * MINUTE;
const MAX_CLIENT_METADATA_LENGTH = 10_000;

/** What the approval page sends back once someone has signed in. */
export type ApprovalRequest = {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    state?: string | undefined;
};

type RenderApproval = (
    res: Response,
    request: ApprovalRequest,
    client: OAuthClientInformationFull
) => void;

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const after = (ms: number) => new Date(Date.now() + ms);

/**
 * The OAuth authorization server that ChatGPT, Claude and other assistants sign in through.
 * The MCP SDK handles the protocol (validation, PKCE, metadata); this stores clients, codes and tokens.
 */
export class AssistantOAuthProvider implements OAuthServerProvider {
    readonly clientsStore: OAuthRegisteredClientsStore;

    constructor(
        private readonly prisma: PrismaClient,
        private readonly signIn: AssistantSignIn,
        private readonly resourceUrl: URL,
        private readonly renderApproval: RenderApproval
    ) {
        this.clientsStore = {
            getClient: async (clientId) => {
                const client = await prisma.assistantClient.findUnique({ where: { id: clientId } });
                return client ? (client.info as unknown as OAuthClientInformationFull) : undefined;
            },
            registerClient: async (metadata) => {
                const client = metadata as OAuthClientInformationFull;
                if (!client.redirect_uris.every(isAllowedRedirectUri)) {
                    throw new InvalidClientMetadataError("redirect_uris must use https, or http on localhost");
                }
                const info = JSON.parse(JSON.stringify(client));
                if (JSON.stringify(info).length > MAX_CLIENT_METADATA_LENGTH) {
                    throw new InvalidClientMetadataError("Client metadata is too large");
                }
                await prisma.assistantClient.create({ data: { id: client.client_id, info } });
                return client;
            },
        };
    }

    async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
        this.assertResource(params.resource);
        this.renderApproval(
            res,
            {
                clientId: client.client_id,
                redirectUri: params.redirectUri,
                codeChallenge: params.codeChallenge,
                state: params.state,
            },
            client
        );
    }

    /** Called after the person has signed in and approved. Returns where to send their browser. */
    async approve(userId: string, request: ApprovalRequest): Promise<string> {
        const client = await this.clientsStore.getClient(request.clientId);
        if (!client?.redirect_uris.some((registered) => redirectUriMatches(request.redirectUri, registered))) {
            throw new InvalidRequestError("Unknown client or redirect_uri");
        }

        const code = generateToken();
        await this.prisma.assistantAuthCode.deleteMany({ where: { expiresAt: { lt: new Date() } } });
        await this.prisma.assistantAuthCode.create({
            data: {
                codeHash: hash(code),
                clientId: request.clientId,
                userId,
                redirectUri: request.redirectUri,
                codeChallenge: request.codeChallenge,
                expiresAt: after(AUTH_CODE_TTL),
            },
        });

        const url = new URL(request.redirectUri);
        url.searchParams.set("code", code);
        if (request.state !== undefined) url.searchParams.set("state", request.state);
        return url.href;
    }

    async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
        const stored = await this.prisma.assistantAuthCode.findFirst({
            where: { codeHash: hash(code), clientId: client.client_id, expiresAt: { gt: new Date() } },
        });
        if (!stored) throw new InvalidGrantError("Invalid or expired authorization code");
        return stored.codeChallenge;
    }

    async exchangeAuthorizationCode(
        client: OAuthClientInformationFull,
        code: string,
        _codeVerifier?: string,
        redirectUri?: string,
        resource?: URL
    ): Promise<OAuthTokens> {
        this.assertResource(resource);
        const where = { codeHash: hash(code), clientId: client.client_id, expiresAt: { gt: new Date() } };

        return this.prisma.$transaction(async (tx) => {
            const stored = await tx.assistantAuthCode.findFirst({ where });
            if (!stored || (redirectUri !== undefined && redirectUri !== stored.redirectUri)) {
                throw new InvalidGrantError("Invalid or expired authorization code");
            }
            // Of two simultaneous exchanges, only the one that deletes the code gets tokens.
            const { count } = await tx.assistantAuthCode.deleteMany({ where });
            if (count !== 1) throw new InvalidGrantError("Authorization code already used");

            const { userId } = stored;
            await tx.assistantGrant.deleteMany({
                where: { userId, tokens: { none: { expiresAt: { gt: new Date() } } } },
            });
            const grant = await tx.assistantGrant.create({ data: { userId, clientId: client.client_id } });
            return issueTokens(tx, grant.id);
        });
    }

    async exchangeRefreshToken(
        client: OAuthClientInformationFull,
        refreshToken: string,
        _scopes?: string[],
        resource?: URL
    ): Promise<OAuthTokens> {
        this.assertResource(resource);
        const tokenHash = hash(refreshToken);
        const stored = await this.prisma.assistantToken.findFirst({
            where: {
                tokenHash,
                kind: "REFRESH",
                expiresAt: { gt: new Date() },
                grant: { clientId: client.client_id },
            },
            include: { grant: { include: { user: { select: { id: true, auth0Sub: true } } } } },
        });
        if (!stored || !this.signIn.isAllowed(stored.grant.user)) {
            throw new InvalidGrantError("Invalid or expired refresh token");
        }
        if (stored.rotatedAt && stored.rotatedAt < after(-REFRESH_RETRY_WINDOW)) {
            // An old token turning up again may mean it leaked, so end this connection entirely.
            await this.prisma.assistantGrant.deleteMany({ where: { id: stored.grantId } });
            throw new InvalidGrantError("Refresh token already used");
        }

        return this.prisma.$transaction(async (tx) => {
            await tx.assistantToken.updateMany({
                where: { tokenHash, rotatedAt: null },
                data: { rotatedAt: new Date() },
            });
            await tx.assistantToken.deleteMany({
                where: { grantId: stored.grantId, expiresAt: { lt: new Date() } },
            });
            return issueTokens(tx, stored.grantId);
        });
    }

    async verifyAccessToken(token: string): Promise<AuthInfo> {
        const stored = await this.prisma.assistantToken.findFirst({
            where: { tokenHash: hash(token), kind: "ACCESS", expiresAt: { gt: new Date() } },
            include: { grant: { include: { user: { select: { id: true, auth0Sub: true } } } } },
        });
        if (!stored || !this.signIn.isAllowed(stored.grant.user)) {
            throw new InvalidTokenError("Invalid or expired access token");
        }
        return {
            token,
            clientId: stored.grant.clientId,
            scopes: ASSISTANT_SCOPES,
            expiresAt: Math.floor(stored.expiresAt.getTime() / 1000),
            resource: this.resourceUrl,
            extra: { userId: stored.grant.userId },
        };
    }

    async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
        await this.prisma.assistantGrant.deleteMany({
            where: { clientId: client.client_id, tokens: { some: { tokenHash: hash(request.token) } } },
        });
    }

    /** Tokens only ever work at /mcp on this server, so refuse to issue one meant for anywhere else. */
    private assertResource(resource: URL | undefined): void {
        if (resource && resource.origin !== this.resourceUrl.origin) {
            throw new InvalidTargetError("Unknown resource");
        }
    }
}

async function issueTokens(
    tx: Pick<PrismaClient, "assistantToken">,
    grantId: string
): Promise<OAuthTokens> {
    const accessToken = generateToken();
    const refreshToken = generateToken();
    await tx.assistantToken.createMany({
        data: [
            { grantId, kind: "ACCESS", tokenHash: hash(accessToken), expiresAt: after(ACCESS_TOKEN_TTL) },
            { grantId, kind: "REFRESH", tokenHash: hash(refreshToken), expiresAt: after(REFRESH_TOKEN_TTL) },
        ],
    });
    return {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "bearer",
        expires_in: ACCESS_TOKEN_TTL / 1000,
        scope: ASSISTANT_SCOPES.join(" "),
    };
}

function isAllowedRedirectUri(value: string): boolean {
    const url = new URL(value);
    return url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}
