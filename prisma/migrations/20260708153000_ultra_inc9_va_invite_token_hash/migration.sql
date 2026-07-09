-- ULTRA managed tier — Increment 9: VA-invite token hashing
-- (.claude/plan/ultra-workflow-v2.md §5.5, ultra-build-log.md Inc 9).
--
-- ADDITIVE ONLY: one nullable, uniquely-indexed TEXT column on the existing,
-- already-RLS-covered VaInvite table. No new table → no new RLS policy. No
-- DROP / RENAME / NOT-NULL-without-default. Safe to `migrate deploy` on prod.
--
-- Raw invite tokens must never sit in the DB (a leak would be replayable into
-- an accepted invite). Backfill strategy = store-hash-of-existing-token, NOT
-- dual-lookup: (a) dual-lookup would keep raw, usable tokens at rest for the
-- full 7-day invite TTL — exactly the exposure being closed; (b) hashing in
-- place keeps every OUTSTANDING emailed link working, because the SHA-256 of
-- the raw token in the email equals the backfilled tokenHash (both lowercase
-- hex over UTF-8 bytes — parity with lib/va/invite-token.ts hashInviteToken);
-- (c) a single lookup path leaves no legacy branch to maintain. The legacy
-- "token" column is then overwritten with the same digest so no raw token
-- remains at rest (uniqueness preserved: SHA-256 of unique values).
-- New rows write token = tokenHash = digest (token stays NOT NULL @unique
-- without any non-additive ALTER).

-- AlterTable
ALTER TABLE "VaInvite" ADD COLUMN     "tokenHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "VaInvite_tokenHash_key" ON "VaInvite"("tokenHash");

-- Backfill: hash every existing raw token (sha256() is a Postgres ≥11
-- builtin; encode(..,'hex') yields the same lowercase hex as Node's
-- createHash("sha256").update(raw,"utf8").digest("hex")).
UPDATE "VaInvite"
SET    "tokenHash" = encode(sha256(convert_to("token", 'UTF8')), 'hex')
WHERE  "tokenHash" IS NULL;

-- Destroy the raw tokens at rest: the legacy column now carries the digest
-- too. Guarded so a re-run (or an already-hashed row) is a no-op.
UPDATE "VaInvite"
SET    "token" = "tokenHash"
WHERE  "tokenHash" IS NOT NULL
  AND  "token" <> "tokenHash";
