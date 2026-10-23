# Security — Database & API Access Posture

## Row Level Security (RLS)

All tables in the `public` PostgreSQL schema have RLS **enabled with no permissive policies**.

This means:
- The Supabase REST API returns zero rows for `anon` and `authenticated` roles — implicit deny.
- `REVOKE ALL` has also been issued on every table for `anon` and `authenticated` as a belt-and-suspenders measure.

### New tables MUST get RLS (recurring `rls_disabled_in_public` alert)

Prisma migrations run **exactly once**, so a one-time "enable RLS on everything"
migration only covers the tables that existed when it ran. Any table created by
a **later** migration is exposed via the anon PostgREST API with RLS disabled,
and Supabase re-raises the CRITICAL `rls_disabled_in_public` alert.

The fix is an **idempotent, catalog-driven** migration that re-scans
`pg_tables WHERE rowsecurity = false` at apply time and enables RLS on whatever
is missing it (excluding `_prisma_migrations`):

- `prisma/migrations/20260526000000_enable_rls_on_public_tables` — original lockdown.
- `prisma/migrations/20260609110000_enable_rls_all_public_tables` — catch-up + future-proof; re-enables RLS on every table the original migration missed (tables added since: SystemAlert, StripeEvent, EmailOutbox, EnrichmentBatchRun, ImpersonationSession, TrustedDevice, UsageSnapshot, BrandMonthlyDownloads, CampaignMessaging, CreatorApprovalChannel, ApprovalRecord).
- `prisma/migrations/20260630000000_enable_rls_all_public_tables_v3` — v3 catalog re-scan.
- `prisma/migrations/20260707130000_enable_rls_all_public_tables_v4` — v4 catch-up (UltraLead, refresh-system, referral, EditorTrendAlert, VaTrendAlert, SponsoredCampaignClick, CreatorReferralCode).

**Ultra managed-tier tables (Inc 1-9) enable RLS INLINE in their own creation
migrations.** The per-table `ENABLE ROW LEVEL SECURITY` + `REVOKE ALL FROM
anon, authenticated` block was copied into each `CREATE TABLE` migration rather
than deferred to a later catch-up, so no `_v5` re-scan was needed:

- `VaProfile`: `20260708120000_ultra_inc2_foundation` (RLS enabled inline). <!-- migration.sql: ALTER TABLE "VaProfile" ENABLE ROW LEVEL SECURITY + REVOKE ALL --> (`VaWarmupTask` was created + RLS'd by the same migration and **DROPPED** by `20260808170000_delete_in_app_warmup_product`.)
- `EditTask`: `20260708130000_ultra_inc6b_edit_task` (RLS enabled inline). <!-- migration.sql: ALTER TABLE "public"."EditTask" ENABLE ROW LEVEL SECURITY + REVOKE ALL -->
- `UltraApplication`, `VaAssignment`, `VaInvite`: `20260702200000_ultra_phase0` (RLS enabled inline). **DROPPED 2026-08-08** by `20260808170000_delete_in_app_warmup_product`: `WarmupTask` (was `20260703130000_va_warmup_queue`), `WarmupEntitlement` (was `20260703180000_warmup_entitlement`), `VaWarmupTask` and `VaTrendAlert` — the whole in-app warmup product. Their RLS policies went with the tables.
- `VaInvite.tokenHash`: `20260708153000_ultra_inc9_va_invite_token_hash` is a column ADD on the already-RLS-covered `VaInvite` table (no new table, so no new RLS policy). It stores the SHA-256 hex of the raw emailed token and overwrites the legacy `token` column with the same digest, so **no raw invite token remains at rest** (see the migration header + `lib/va/invite-token.ts`). <!-- migration UPDATE "VaInvite" SET token = tokenHash -->
- `EditBreak` (durable editor pause/resume tracking for per-post net edit time, PR #714): `20260708160000_ultra_inc8_edit_break` (RLS enabled inline, v4 pattern: `ALTER TABLE "public"."EditBreak" ENABLE ROW LEVEL SECURITY` + `REVOKE ALL ... FROM anon, authenticated`). Two new DEFAULTED columns (`ScheduledPost.editNetMs`/`editBreakCount`) are additive, no new table, no RLS impact. <!-- prisma/migrations/20260708160000_ultra_inc8_edit_break/migration.sql (both the RLS block and the migration header confirm this) -->

**When you add a new table:** either rely on replaying the catalog-driven
migration above, or copy its `DO $$ … pg_tables WHERE rowsecurity = false …`
block into a fresh migration (or the inline per-table block the Ultra
migrations use). Do not hand-maintain a table list.

### Who bypasses RLS (by design)

| Client | Role | Bypass mechanism |
|--------|------|-----------------|
| Prisma ORM | `postgres` superuser | `BYPASSRLS` attribute on the role |
| Supabase service-role key | `service_role` | Supabase grants BYPASSRLS to service_role by default |

There is **no browser-side Supabase client** in this project. `NEXT_PUBLIC_SUPABASE_ANON_KEY` is not used. The anon key has zero table access by design.

The Supabase service-role key is used **only** for Storage operations (the `videos` bucket) via `lib/supabase.ts`. It does not query tables directly.

### Adding a feature that requires direct Supabase table access

If you ever add a browser-side Supabase client or a server route that authenticates as `anon`/`authenticated`:

1. Write and apply an RLS policy on the specific table(s) before shipping.
2. Use the `(SELECT auth.uid())` pattern (not `auth.uid()` bare) to avoid per-row function calls.
3. Index the column used in the RLS policy predicate.
4. Update this document.

## Schema Drift

The following models exist in `prisma/schema.prisma` but have no `CREATE TABLE` statement in the migration history (they were baselined via `prisma db push` before the migration baseline was established):

- BrandMembership
- BrandTeamMember
- BrandInvite
- CampaignDocument
- CreatorPayoutInfo
- DriveWatchFolder
- Feedback
- Notification
- PayCycle
- PayCycleEntry
- PaymentIntegration
- PaymentTransaction
- PostComment

These are tracked and included in the RLS migration. They should be investigated and re-baselined properly when time allows.

## Sensitive Columns

Tables with PII or credentials — never expose to unauthenticated callers:

| Table | Sensitive columns |
|-------|------------------|
| `User` | email, passwordHash, stripeCustomerId, stripeSubscriptionId |
| `ConnectedAccount` | accessToken, refreshToken, pageAccessToken, browserCookies, proxyUrl |
| `Account` | refresh_token, access_token, id_token |
| `Session` | sessionToken |
| `CampaignMessaging` | botAccessToken, slackBotToken |
| `DriveWatchFolder` | driveAccessToken, driveRefreshToken |
| `PaymentIntegration` | paypalClientId, paypalClientSecret, wiseApiToken |
| `CreatorPayoutInfo` | details (encrypted JSON with payout credentials) |

All token columns are encrypted at rest with AES-256-GCM via `lib/encrypt.ts`.
