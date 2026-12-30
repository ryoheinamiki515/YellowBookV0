-- CreateEnum
CREATE TYPE "AssistantTokenKind" AS ENUM ('ACCESS', 'REFRESH');

-- CreateTable
CREATE TABLE "AssistantClient" (
    "id" VARCHAR(64) NOT NULL,
    "info" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantAuthCode" (
    "codeHash" VARCHAR(64) NOT NULL,
    "clientId" VARCHAR(64) NOT NULL,
    "userId" UUID NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" VARCHAR(128) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantAuthCode_pkey" PRIMARY KEY ("codeHash")
);

-- CreateTable
CREATE TABLE "AssistantGrant" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "clientId" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantToken" (
    "tokenHash" VARCHAR(64) NOT NULL,
    "grantId" UUID NOT NULL,
    "kind" "AssistantTokenKind" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rotatedAt" TIMESTAMP(3),

    CONSTRAINT "AssistantToken_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "AssistantAuthCode_userId_idx" ON "AssistantAuthCode"("userId");

-- CreateIndex
CREATE INDEX "AssistantAuthCode_clientId_idx" ON "AssistantAuthCode"("clientId");

-- CreateIndex
CREATE INDEX "AssistantGrant_userId_idx" ON "AssistantGrant"("userId");

-- CreateIndex
CREATE INDEX "AssistantGrant_clientId_idx" ON "AssistantGrant"("clientId");

-- CreateIndex
CREATE INDEX "AssistantToken_grantId_idx" ON "AssistantToken"("grantId");

-- AddForeignKey
ALTER TABLE "AssistantAuthCode" ADD CONSTRAINT "AssistantAuthCode_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AssistantClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAuthCode" ADD CONSTRAINT "AssistantAuthCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantGrant" ADD CONSTRAINT "AssistantGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantGrant" ADD CONSTRAINT "AssistantGrant_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AssistantClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantToken" ADD CONSTRAINT "AssistantToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "AssistantGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

