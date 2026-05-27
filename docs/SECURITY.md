# Security — Database & API Access Posture

## Row Level Security (RLS)

All tables in the `public` PostgreSQL schema have RLS **enabled with no permissive policies**.

This means:
- The Supabase REST API returns zero rows for `anon` and `authenticated` roles — implicit deny.
- `REVOKE ALL` has also been issued on every table for `anon` and `authenticated` as a belt-and-suspenders measure.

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
