-- K-5 (codex findings 4 + 7): seed the singleton SiteSettings row so the toggle
-- READ path (getSiteSettings) never has to upsert it lazily.
--
-- Lazily creating the row on read made the funding-preview GET a WRITER (a write on
-- a read-only route) and forced a SECOND pooled connection inside the funding-locked
-- Connect transfer tx (createTransfer -> assertEnabled -> getSiteSettings), which
-- self-blocks at connection_limit=1. getSiteSettings is now findUnique + in-memory
-- defaults; this migration guarantees the row exists so the read hits it directly.
--
-- Idempotent + non-clobbering: only "id" is set (every other column has a DB default;
-- updatedAt is set to NOW() because @updatedAt is a Prisma-level default with no DB
-- default). ON CONFLICT DO NOTHING leaves an existing row — and any admin-tuned
-- values on it — untouched. No RLS change (existing table policies apply).
--
-- KNOWN TIMESTAMP NOTE: named 20260716140000 (strictly AFTER 20260716130000). The
-- community branch also introduced a 20260716130000_* migration — a DIFFERENT dir
-- name, so no filesystem collision here; the orchestrator reconciles ordering at
-- merge.
INSERT INTO "SiteSettings" ("id", "updatedAt")
VALUES ('default', NOW())
ON CONFLICT ("id") DO NOTHING;
