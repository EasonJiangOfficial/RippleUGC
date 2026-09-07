-- CreateTable
CREATE TABLE "SwelloCreatorMapping" (
    "id" TEXT NOT NULL,
    "remoteCreatorId" INTEGER NOT NULL,
    "lastSyncedAt" TIMESTAMP(3),
    "creatorUserId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "verifiedByUserId" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SwelloCreatorMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SwelloAccountMapping" (
    "id" TEXT NOT NULL,
    "remoteAccountId" INTEGER NOT NULL,
    "creatorMappingId" TEXT NOT NULL,
    "connectedAccountId" TEXT,
    "platform" "Platform" NOT NULL,
    "schedulable" BOOLEAN NOT NULL,
    "unschedulableReason" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SwelloAccountMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SwelloCreatorMapping_remoteCreatorId_key" ON "SwelloCreatorMapping"("remoteCreatorId");

-- CreateIndex
CREATE UNIQUE INDEX "SwelloCreatorMapping_campaignId_key" ON "SwelloCreatorMapping"("campaignId");

-- CreateIndex
CREATE INDEX "SwelloCreatorMapping_creatorUserId_idx" ON "SwelloCreatorMapping"("creatorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "SwelloAccountMapping_remoteAccountId_key" ON "SwelloAccountMapping"("remoteAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "SwelloAccountMapping_connectedAccountId_key" ON "SwelloAccountMapping"("connectedAccountId");

-- CreateIndex
CREATE INDEX "SwelloAccountMapping_creatorMappingId_idx" ON "SwelloAccountMapping"("creatorMappingId");

-- AddForeignKey
ALTER TABLE "SwelloCreatorMapping" ADD CONSTRAINT "SwelloCreatorMapping_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwelloCreatorMapping" ADD CONSTRAINT "SwelloCreatorMapping_verifiedByUserId_fkey" FOREIGN KEY ("verifiedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwelloCreatorMapping" ADD CONSTRAINT "SwelloCreatorMapping_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwelloAccountMapping" ADD CONSTRAINT "SwelloAccountMapping_creatorMappingId_fkey" FOREIGN KEY ("creatorMappingId") REFERENCES "SwelloCreatorMapping"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwelloAccountMapping" ADD CONSTRAINT "SwelloAccountMapping_connectedAccountId_fkey" FOREIGN KEY ("connectedAccountId") REFERENCES "ConnectedAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Server-only partner identities and request data (docs/SECURITY.md).
-- No policies: access stays with the application owner/bypassrls role.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['SwelloCreatorMapping', 'SwelloAccountMapping'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
