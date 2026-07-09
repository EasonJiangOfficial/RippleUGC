-- Expression index for case-insensitive PublicCreator identity lookups:
-- (platform, lower(username)). The table's @@unique([platform, username])
-- index is exact-case only, so predicates that match handles by
-- lower("username") have no supporting index and scan the table.
-- The Same-Campaign fan-out sync resolves identities through
-- RefreshTarget.dedupKey (its own unique index); this index is
-- defense-in-depth for the remaining case-insensitive paths (e.g. the
-- disconnect flow's insensitive handle lookup) and any raw
-- lower("username") = $n query.
-- Prisma schema cannot express functional indexes — raw SQL by design
-- (authored DB-free per this repo's `prisma migrate diff` conventions).
-- Strictly additive: no table/column changes, safe to re-apply.
CREATE INDEX IF NOT EXISTS "PublicCreator_platform_lower_username_idx"
ON "PublicCreator" ("platform", lower("username"));
