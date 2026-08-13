-- Dead-creator-handle terminal state.
--
-- Soft-failures like Looter2 `status=false … This account does not exist`
-- currently stay scrape candidates forever and re-bill RapidAPI on every
-- rotation / daily-sync / profile-backfill turn. Restricted profiles
-- (`This account is a restricted profile`) prove the account EXISTS and
-- must NEVER be treated as dead. Timeouts / network errors prove nothing.
--
-- Purely ADDITIVE — four columns on PublicCreator, no backfill, no rewrite
-- of any existing row. On PostgreSQL 11+ `ADD COLUMN` with a constant
-- DEFAULT (or no default) is a metadata-only catalog change. DO NOT run
-- against prod from an agent — deploy is out-of-band (`prisma migrate
-- deploy` in the Vercel production build and the Railway release command).
--
-- handleDeadAt is stamped ONLY after HANDLE_DEAD_CONFIRMATIONS_REQUIRED
-- (lib/inspiration/handle-dead-state.ts) SEPARATE scrape attempts each
-- independently get a genuine "account does not exist" signal — never from
-- a single failure, a restricted/private profile, a budget denial, or a
-- network hiccup. handleDeadConfirmedCount tracks progress and resets on
-- any non-confirming signal; handleDeadAt clears (a "way back") the moment
-- a later attempt proves the handle is alive (successful scrape OR an
-- EXISTS+PRIVATE restricted-profile signal). Scrape-selection queries
-- filter `handleDeadAt IS NULL`. Content is never deleted.
--
-- No index on handleDeadAt: low-cardinality boolean-ish filter combined
-- with other selective predicates at every call site (same reasoning as
-- thumbnailDeadAt / thumbnailMirroredAt).
ALTER TABLE "PublicCreator" ADD COLUMN "handleDeadAt" TIMESTAMP(3);
ALTER TABLE "PublicCreator" ADD COLUMN "handleDeadReason" TEXT;
ALTER TABLE "PublicCreator" ADD COLUMN "handleDeadConfirmedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PublicCreator" ADD COLUMN "handleDeadLastAttemptAt" TIMESTAMP(3);
