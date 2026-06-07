# Community Feature — Implementation Spec

Status: PLAN (no code written yet). Base compiles clean (tsc 0 errors).
Branch: clean worktree off `origin/main`.

## 0. Architecture summary (authoritative decisions)

- A **Community** is just a `User` with `role = BRAND` **and** a new
  discriminator `orgType = COMMUNITY`. There is NO parallel membership system.
  We reuse `BrandMembership`, `Campaign.brandId`, the brand session helpers,
  and the entire brand data model.
- Community behavior gates on `user.orgType === "COMMUNITY"`.
- COMMUNITY = **metrics only**: no posting, no payout calc, no pay-cycles, no
  payments, no post-approval. (Post-approval is already gone repo-wide — see
  migration `20260531000000_remove_approval_system`; we only need to keep it
  that way for community orgs.)
- A community **leader** = an authenticated brand-session user whose
  `orgType === "COMMUNITY"` (owner, or a `BrandTeamMember` of that org).
- A community **member** = any creator with a `BrandMembership` to that
  community (automatic; no per-creator consent).
- **Community is a layer ABOVE brands**: every aggregation groups by member
  `userId` across ALL their campaigns/brands, NOT a single `campaignId`. This
  is the fix for KNOWN BUG A (brand dashboard only counts the brand's own
  `campaignId`, so members' own-campaign posts roll up to 0).
- View-sync is dead (KNOWN BUG B) — OUT OF SCOPE. We just read `viewCount`; it
  populates once sync is fixed.

### Key integration points discovered during exploration

| Concern | File | Note |
|---|---|---|
| Server session | `lib/session.ts` | `requireSession()` → `{ userId, error }` |
| Brand session | `lib/brand-auth.ts` | `requireBrandSession()` resolves brandId from role===BRAND or `BrandTeamMember` |
| Brand single campaign | `lib/brand-campaign.ts` | `getOrCreateBrandCampaign(brandId)` — community must NOT use this (it scopes to one campaign) |
| Money | `lib/money.ts` | `toNum`, `toDecimal`, `Prisma.Decimal` arithmetic, serialize at boundary |
| JWT/session | `lib/auth.ts` | role baked at sign-in, re-read every 5 min (`shouldRefreshRole`) and on `update` trigger; `orgType` must be added to all three of: `authorize`/signIn user object, `jwt` callback, `session` callback |
| Middleware | `middleware.ts` | gates `/brand`, `/api/brand`, creator routes, `/admin`; uses `getToken()` (decodes cookie, does NOT run jwt callback) |
| App shell | `components/layout/AppLayout.tsx` | renders creator `Sidebar` for all authed non-shell-less pages; impersonation banner mounts here |
| Sidebar nav branch | `components/layout/Sidebar.tsx` | `const isBrand = userRole === "BRAND"` → `brandNavigation` vs `creatorNavigation` (L148); add `communityNavigation` branch on `orgType` |
| Route classification | `lib/route-classification.ts` | pure classifiers; add `/community` handling here, never inline in AppLayout |
| Member entry | `app/campaigns/page.tsx` | `CampaignCard.onClick` → `/campaigns/[id]`; community campaigns must route to member-facing community view instead |
| Brand leaderboard ref | `app/api/brand/leaderboard/route.ts` + `components/brand/Leaderboard.tsx` | single-campaign; community version is cross-campaign + window toggle |
| Brand dashboard ref | `app/api/brand/dashboard/route.ts` | the aggregation pattern to mirror (but group by member userId, not campaignId) |
| Conversion target | brand User id `cmq2rfc8i0002la04nfghbk8v` ("Creator Catalyst UGC Program") | |

---

## (a) Prisma schema diff — `prisma/schema.prisma`

### A1. New enum (place next to `AccountRole`, ~L31)

```prisma
// Org sub-type for BRAND-role accounts. BRAND = pays creators (full brand
// suite). COMMUNITY = metrics-only leader org (no posting/payouts/pay-cycles).
enum OrgType {
  BRAND
  COMMUNITY
}
```

### A2. `User` model — add one field in the "Brand fields" block (after `brandSeats`, ~L103)

```prisma
  // Org sub-type. Only meaningful when role == BRAND. COMMUNITY orgs are
  // metrics-only (see docs/plans/community-feature.md).
  orgType        OrgType   @default(BRAND)
```

No new relations on User are strictly required for impersonation if we key the
audit model by raw ids, but we add two back-relations for query ergonomics:

```prisma
  // Impersonation ("View as") audit — community leaders only.
  impersonationsAsLeader  ImpersonationSession[] @relation("ImpersonationLeader")
  impersonationsAsCreator ImpersonationSession[] @relation("ImpersonationCreator")
```

### A3. New model (place near `BrandMembership`, ~L1252)

```prisma
// Audit trail for a community leader's read-only "View as" session.
// One row per session; endedAt is null while the session is live.
model ImpersonationSession {
  id        String    @id @default(cuid())
  leaderId  String
  creatorId String
  startedAt DateTime  @default(now())
  endedAt   DateTime?

  leader  User @relation("ImpersonationLeader",  fields: [leaderId],  references: [id], onDelete: Cascade)
  creator User @relation("ImpersonationCreator", fields: [creatorId], references: [id], onDelete: Cascade)

  @@index([leaderId])
  @@index([creatorId])
  @@index([leaderId, endedAt]) // fast "is there a live session for this leader?"
}
```

---

## (b) Hand-authored migration SQL (no DB in worktree)

Create `prisma/migrations/20260606120000_add_community_org_type/migration.sql`.
Mirror the repo's drift-safe, roll-forward-only style (see
`20260528120000_add_max_plan` for the enum/`IF NOT EXISTS` idiom and
`20260531000000_remove_approval_system` for the header-comment convention).

```sql
-- Community feature: org sub-type discriminator + impersonation audit table.
-- Drift-safe (IF NOT EXISTS guards) — environments that applied the schema
-- manually won't error. Roll-forward only.

-- 1. OrgType enum. CREATE TYPE has no IF NOT EXISTS, so guard with a DO block.
DO $$ BEGIN
  CREATE TYPE "OrgType" AS ENUM ('BRAND', 'COMMUNITY');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- 2. User.orgType column, defaulting every existing row to BRAND.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "orgType" "OrgType" NOT NULL DEFAULT 'BRAND';

-- 3. ImpersonationSession audit table.
CREATE TABLE IF NOT EXISTS "ImpersonationSession" (
  "id"        TEXT NOT NULL,
  "leaderId"  TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt"   TIMESTAMP(3),
  CONSTRAINT "ImpersonationSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ImpersonationSession_leaderId_idx"
  ON "ImpersonationSession"("leaderId");
CREATE INDEX IF NOT EXISTS "ImpersonationSession_creatorId_idx"
  ON "ImpersonationSession"("creatorId");
CREATE INDEX IF NOT EXISTS "ImpersonationSession_leaderId_endedAt_idx"
  ON "ImpersonationSession"("leaderId", "endedAt");

-- FKs (guarded — re-running won't error).
DO $$ BEGIN
  ALTER TABLE "ImpersonationSession"
    ADD CONSTRAINT "ImpersonationSession_leaderId_fkey"
    FOREIGN KEY ("leaderId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ImpersonationSession"
    ADD CONSTRAINT "ImpersonationSession_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
```

Note: `prisma migrate deploy` runs in the prod build step
(`package.json` build script). Migration filename must sort AFTER
`20260605000000_portfolio_example_video_kind`.

---

## (c) Shared lib design — `lib/community/`

Small, focused, named-typed, immutable, zod-at-boundaries. Files (<400 lines):

### c1. `lib/community/types.ts`
Named TS types shared across routes/UI. No logic.
```ts
export type LeaderboardWindow = "7d" | "30d" | "all";
export interface CommunityMemberRow {
  creatorId: string; name: string | null; image: string | null;
  totalViews: number; videoCount: number; brandCount: number;
  brands: string[]; // distinct brand names across the member's campaigns
}
export interface CommunityLeaderboardEntry {
  rank: number; creatorId: string; name: string | null;
  image: string | null; totalViews: number; videoCount: number;
}
export interface CommunityDashboardResponse {
  communityName: string; totalMembers: number;
  totalVideos: number; totalViews: number;
  members: CommunityMemberRow[]; // leader view includes earnings? NO — see gating
  leaderboard: CommunityLeaderboardEntry[];
}
```

### c2. `lib/community/auth.ts` — `requireCommunityLeader()`
Mirrors `lib/brand-auth.ts` shape (discriminated success/error union with a
`NextResponse` error). Resolves the acting org from a brand session, then
asserts `orgType === COMMUNITY`.
```ts
interface CommunityLeaderSuccess {
  userId: string; communityId: string; teamRole: "OWNER" | "MANAGER"; error: null;
}
interface CommunityLeaderError {
  userId: null; communityId: null; teamRole: null; error: NextResponse;
}
export type CommunityLeaderResult = CommunityLeaderSuccess | CommunityLeaderError;

export async function requireCommunityLeader(): Promise<CommunityLeaderResult>;
```
Implementation: call `requireBrandSession()` (reuse); if error, propagate.
Then `prisma.user.findUnique({ where: { id: brandId }, select: { orgType, brandName }})`.
If `orgType !== "COMMUNITY"` → 403 `{ error: "Community access required" }`.

### c3. `lib/community/gating.ts` — backend 403 guards for COMMUNITY orgs
A reusable guard the brand mutating/payout/posting routes call to reject when
the acting brand user is a COMMUNITY org.
```ts
/** Returns a 403 NextResponse if the user's org is COMMUNITY, else null. */
export async function blockIfCommunityOrg(userId: string): Promise<NextResponse | null>;
// reads user.orgType; COMMUNITY → 403 { error: "Not available for communities" }
```
Also a pure helper for client gating decisions:
```ts
export const COMMUNITY_HIDDEN_BRAND_NAV = new Set([
  "/brand/payments", // pay-cycles + payments live here
]);
export function communityNavFor(/* orgType */): NavItem[];
```

### c4. `lib/community/membership.ts` — cross-brand member aggregation (BUG A fix)
The core "layer above brands" query helpers. Pure-ish (take prisma client).
```ts
/** All creators who are members of this community (BrandMembership.brandId == communityId). */
export async function getCommunityMemberIds(communityId: string): Promise<string[]>;

/**
 * Aggregate each member's PUBLISHED activity across ALL their campaigns/brands.
 * Groups by ScheduledPost.userId (NOT campaignId). Sums PostTarget.viewCount.
 * Computes distinct brands via Campaign.brand for the member's campaigns.
 * Optional window filter on PostTarget.publishedAt for the leaderboard.
 */
export async function aggregateMembers(
  memberIds: string[],
  window?: LeaderboardWindow,
): Promise<CommunityMemberRow[]>;
```
Aggregation rules (mirror `app/api/brand/dashboard/route.ts` style but
group by userId):
- videos: `prisma.scheduledPost` where `userId IN memberIds`, `status PUBLISHED`
  — NO campaignId filter.
- views: sum `targets.viewCount`. For windowed leaderboard, count only targets
  with `publishedAt` in window (mirror dashboard's `publishedTargetsForSeries`).
- brands: distinct `campaign.brand` names across the member's
  `Campaign` rows where `brandId != null`.
- NEVER read money for the member-facing path (see gating).

### c5. `lib/community/impersonation.ts` — start/resolve/end + read-only guard
Cookie-based, signed-claim read-only "View as".
- **Cookie name**: `ripple_imp`. Value: a JWT-signed payload
  `{ sessionId, leaderId, creatorId }` signed with `NEXTAUTH_SECRET`
  (reuse existing secret; do NOT add a new secret). HttpOnly, Secure,
  SameSite=Lax, Path=/, short maxAge (e.g. 2h).
```ts
export interface ImpersonationClaim { sessionId: string; leaderId: string; creatorId: string; }

/** Create audit row + signed cookie. Asserts member relationship. */
export async function startImpersonation(leaderId: string, creatorId: string):
  Promise<{ session: ImpersonationClaim; cookie: ResponseCookie } | { error: NextResponse }>;

/** Read + verify the cookie against the live JWT session leader. Returns null if absent/invalid/ended. */
export async function resolveImpersonation(): Promise<ImpersonationClaim | null>;

/** Close the audit row (set endedAt) + return a cookie-clearing directive. */
export async function endImpersonation(): Promise<{ cookie: ResponseCookie } | null>;

/**
 * Read-only guard for the impersonated surface. If an impersonation cookie is
 * present AND the request method is non-GET → returns a 403 NextResponse.
 * Mounted in middleware.ts (it runs on every request and sees req.method).
 */
export function blockMutationsWhileImpersonating(req: NextRequest): NextResponse | null;
```
Validation rules in `startImpersonation`:
1. leader's `orgType === COMMUNITY` (else 403).
2. `BrandMembership` exists for `(brandId=leaderId, creatorId)` (else 404) —
   automatic access, no consent.
3. Insert `ImpersonationSession { leaderId, creatorId }`, sign cookie with the
   new row id.
`resolveImpersonation` cross-checks the cookie's `leaderId` against the
real NextAuth session id (so a stolen cookie can't act for another leader)
and that the audit row's `endedAt` is null.

### c6. `lib/community/acting-user.ts` — impersonation-aware id resolver
The bridge that lets the existing creator read APIs serve the impersonated
creator's data WITHOUT touching 48 routes. Used ONLY by the small set of
read endpoints the read-only view consumes (see (e)).
```ts
/**
 * For GET reads on the impersonation surface: if a valid impersonation cookie
 * is present, returns the impersonated creatorId; otherwise the session userId.
 * Pairs with the middleware mutation block so non-GET can never reach here.
 */
export async function resolveActingUserId():
  Promise<{ actingUserId: string; impersonating: boolean; error: NextResponse | null }>;
```

---

## (d) API route contracts

All routes: `requireCommunityLeader()` (leader routes) or `requireSession()`
(member routes); zod at boundaries; Decimal→number via `toNum` if any money
ever surfaces (member path: none); consistent `{ error }` envelope.

### Leader routes

**`app/api/community/dashboard/route.ts`** — `GET`
- Guard: `requireCommunityLeader()`.
- Returns `CommunityDashboardResponse` using `aggregateMembers(memberIds)` (no
  window) + `leaderboard` (default window "all" or `?window=`).
- Leader path MAY include aggregate + per-creator earnings METRICS (decision 5),
  read-only, via a separate `lib/community/earnings.ts` helper that sums
  `Payment` across the member's campaigns where `creatorId IN memberIds`.
  Serialize Decimals with `toNum`. (Member path NEVER calls this.)

**`app/api/community/creators/route.ts`** — `GET`
- Guard: `requireCommunityLeader()`.
- Returns `{ creators: CommunityMemberRow[] }` (cross-brand aggregates +
  per-creator earnings for the leader). Mirrors `app/api/brand/creators`.

**`app/api/community/creators/[creatorId]/route.ts`** — `GET`
- Guard: `requireCommunityLeader()` + assert `BrandMembership(leaderId, creatorId)`.
- Per-member drilldown across ALL their campaigns (mirror
  `app/api/brand/creators/[id]/route.ts` but drop the single-campaign filter;
  include earnings, read-only). 404 if not a member.

**`app/api/community/leaderboard/route.ts`** — `GET`
- Guard: `requireCommunityLeader()`.
- Query: `?window=7d|30d|all` (zod enum, default `all`).
- Returns `CommunityLeaderboardEntry[]` ranked by total views in window.
- NO `campaignId` param (cross-campaign — contrast with brand leaderboard).

**`app/api/community/impersonate/[creatorId]/route.ts`** — `POST` (start)
- Guard: `requireCommunityLeader()`.
- Calls `startImpersonation(leaderId, creatorId)`; on success sets `ripple_imp`
  cookie and returns `{ ok: true, redirect: "/community/view/" + creatorId }`.
- 404 if not a member, 403 if not a community leader.

**`app/api/community/impersonate/exit/route.ts`** — `POST` (end)
- Guard: `requireSession()` (the cookie itself is the authority; we still want a
  logged-in user). Calls `endImpersonation()`; clears cookie; `{ ok: true }`.

### Member-facing route

**`app/api/communities/[id]/route.ts`** — `GET`  (note plural `communities`)
- Guard: `requireSession()`.
- `[id]` = the community **campaign id** the member clicked (a campaign whose
  `brand.orgType === COMMUNITY`). Resolve `communityId = campaign.brandId`.
- Authorize: the caller must have a `BrandMembership(brandId=communityId,
  creatorId=callerId)` (else 403). Members only see communities they belong to.
- Returns peers + leaderboard with **money hidden**: reuse
  `aggregateMembers` + leaderboard helper, but strip earnings entirely
  (the member `CommunityMemberRow` carries no earnings field by design).
- `?window=` supported for the embedded leaderboard.

---

## (e) Pages + member entry

### Leader pages — new route group `app/community/*` (mirrors `app/brand/*`)

- `app/community/layout.tsx` — client guard mirroring `app/brand/layout.tsx`:
  redirect to `/dashboard` unless `role==="BRAND" && orgType==="COMMUNITY"`.
  (Needs `orgType` on the session — see (f)/auth changes.)
- `app/community/dashboard/page.tsx` — leader dashboard: stat cards
  (members, videos, views, aggregate earnings), member table (reuse the brand
  creator-performance table shape), and the leaderboard with the 7d/30d/all
  window toggle. Each member row has a "View as" button → POST
  `/api/community/impersonate/[creatorId]` then `router.push` to the returned
  redirect.
- `app/community/creators/page.tsx` — full member list (cross-brand).
- `app/community/creators/[creatorId]/page.tsx` — member drilldown (mirror
  `app/brand/creators/[id]/page.tsx`), earnings shown read-only.
- `app/community/leaderboard/page.tsx` — standalone leaderboard page (optional;
  the dashboard already embeds it). Window toggle.

### Read-only impersonation surface

- `app/community/view/[creatorId]/page.tsx` — the entry that, after the cookie
  is set, **renders the creator's full dashboard read-only**. Two viable
  shapes; chosen approach: this page redirects into the real creator
  `/dashboard` (the cookie is already set), and the existing creator pages
  render unchanged. The read-only affordances come from:
  - **Banner**: a persistent `ImpersonationBanner` mounted in
    `components/layout/AppLayout.tsx` (reads a client hook that checks a
    non-HttpOnly mirror flag `ripple_imp_active=1` cookie, OR a
    `/api/community/impersonate/status` GET). Text: `Viewing as <name> —
    read-only — Exit`. Exit button POSTs `/api/community/impersonate/exit` then
    `router.push("/community/dashboard")`.
  - **Disabled actions**: a client context `ImpersonationContext` provides
    `{ readOnly: boolean }`; action buttons across the creator UI consult it.
    For the first cut, gate at the data layer (middleware blocks non-GET → all
    mutations 403) and globally disable submit via the banner's presence; a
    follow-up can thread `readOnly` into individual buttons. Backend block is
    the security boundary; button-disable is UX.
  - **Data source**: the impersonated creator's data is served because the
    small read set honors `resolveActingUserId()`. Minimum read endpoints to
    update to use `resolveActingUserId()` instead of `requireSession().userId`:
    `app/api/dashboard/route.ts` (GET only), plus any the dashboard page calls
    (`/api/dashboard/instagram-insights`). Other creator pages (campaigns,
    finances) similarly read via `resolveActingUserId` IF we want them visible
    in the read-only tour. Scope the first cut to the dashboard + campaigns +
    finances read GETs.

### Member entry — `app/campaigns/page.tsx` click-through

- `Campaign` interface already exposes `brand` — extend the
  `/api/campaigns` payload (or the campaign card) to include
  `brand.orgType`. In `CampaignCard.onClick`, if
  `campaign.brand?.orgType === "COMMUNITY"`, `router.push("/communities/" +
  campaign.id)` (member-facing view) instead of `/campaigns/[id]`.
- New member-facing page `app/communities/[id]/page.tsx` — client page that
  fetches `GET /api/communities/[id]`: shows peers (videos/views/brands) and the
  leaderboard with window toggle; **no money anywhere**. Reuses
  `components/brand/Leaderboard.tsx` via its `apiPath` prop pointing at
  `/api/communities/[id]?window=...` (Leaderboard already supports `apiPath`).
- `/api/campaigns/route.ts` must add `brand: { select: { orgType: true, ...}}`
  to its include so the client can branch.

---

## (f) COMMUNITY gating

### Frontend (hide nav/pages)
- `components/layout/Sidebar.tsx`: add `communityNavigation`
  (Dashboard `/community/dashboard`, Members `/community/creators`,
  Leaderboard `/community/leaderboard`, Team `/brand/team`, Settings
  `/brand/settings`) and branch: `isCommunity = isBrand && orgType ===
  "COMMUNITY"` → use `communityNavigation`. This DROPS "Creator Payments"
  (`/brand/payments`). Requires `orgType` on the session user.
- `app/brand/payments/page.tsx`: if `orgType === COMMUNITY`, redirect to
  `/community/dashboard` (defense in depth; nav already hides it).
- The community route group dashboard never renders payout/pay-cycle/post UI.

### Backend (403 guards)
Add `blockIfCommunityOrg(userId)` (from `lib/community/gating.ts`) at the top of
every brand mutating / payout / posting / pay-cycle route, immediately after the
existing role check. Concretely, the routes that must 403 for COMMUNITY orgs:
- Payments/payouts: `app/api/brand/payments/route.ts` (POST),
  `app/api/brand/payments/[id]/route.ts`,
  `app/api/brand/payments/[id]/payout/paypal/route.ts`,
  `app/api/brand/payments/[id]/payout/wise/route.ts`.
- Pay-cycles: `app/api/brand/pay-cycles/route.ts` (POST),
  `app/api/brand/pay-cycles/[id]/route.ts`,
  `app/api/brand/pay-cycles/[id]/close/route.ts`.
- Payment integrations: `app/api/brand/integrations/**` (paypal/wise OAuth).
- Posting (creator posting endpoints are creator-session, not community, so the
  leader literally cannot post — the leader org has no posting UI; the
  read-only impersonation surface blocks non-GET globally via middleware).
- Post-approval: already removed repo-wide (migration
  `20260531000000_remove_approval_system`) — nothing to guard; note in code
  that approval is intentionally absent.

### Middleware (`middleware.ts`)
1. Add `/community` + `/api/community` + `/api/communities` to the auth-gated
   prefixes (same `getToken()` 401/redirect treatment as `/brand`). Community
   pages additionally require `token.role === "BRAND"`; community APIs
   re-verify `orgType` server-side (token may be stale — jwt callback re-reads
   role every 5 min but `orgType` only via the jwt callback, not `getToken`).
2. Add the impersonation mutation block: near the top of `middleware()`, if the
   `ripple_imp` cookie is present AND `req.method !== "GET"` AND the path is an
   `/api/` route (and not the `/api/community/impersonate/exit` exit route),
   return 403. This is the hard read-only boundary for "View as".

---

## (g) Conversion script — `scripts/convert-brand-to-community.ts`

Mirror `scripts/promote-user.ts` invocation style.
```
Usage:
  npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts            # DRY RUN
  npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts --apply    # APPLY
```
Target brand User id is hardcoded constant `cmq2rfc8i0002la04nfghbk8v`
(overridable via `--id=<userId>`). Behavior:
1. Load the user; assert `role === "BRAND"`; print current `orgType`.
2. Find every creator with a `Campaign.brandId == targetId`
   (`distinct userId`), excluding the brand's own user id.
3. For each such creator, ensure a `BrandMembership(brandId=targetId,
   creatorId)` exists (idempotent upsert on the `@@unique([brandId,creatorId])`).
4. Set `user.orgType = "COMMUNITY"`.
- DRY RUN (default): print exactly what WOULD change (orgType transition, count
  of memberships to create, list of creator ids) and make NO writes.
- `--apply`: wrap steps 3-4 in a single `prisma.$transaction`. Idempotent:
  re-running with `--apply` is a no-op once converted + memberships exist.
- Hard guard: refuse to run if `process.env.NODE_ENV === "production"` OR the
  `DATABASE_URL` host looks like prod (heuristic: contains the prod host
  substring) UNLESS an explicit `--i-understand-prod` flag is passed. NEVER run
  against prod from this worktree.
- Exit non-zero on any assertion failure; `console.log` is allowed in scripts/
  (the no-console rule is for app code only — confirmed: existing scripts use it).

---

## (h) Test plan

### Unit (`vitest`, `lib/community/__tests__/*` and `lib/__tests__`)
- `aggregateMembers`: groups by member userId across MULTIPLE campaigns/brands
  (BUG A regression: a member with posts under their own campaign copy must
  roll up, not 0). Distinct-brand counting. Window filter (7d/30d/all)
  includes/excludes by `publishedAt`. `viewCount` null coalesces to 0 (BUG B —
  all 0 today, must not throw / NaN).
- `requireCommunityLeader`: BRAND+COMMUNITY → success; BRAND+BRAND → 403;
  CREATOR → 403 (via requireBrandSession); unauth → 401.
- `blockIfCommunityOrg`: COMMUNITY → 403; BRAND → null.
- `impersonation`: cookie sign/verify round-trips; `resolveImpersonation`
  rejects when cookie leaderId ≠ session id, when audit row ended, when absent.
- `blockMutationsWhileImpersonating`: GET → null; POST with cookie → 403; POST
  on the exit route → null.
- Member-facing serializer: `CommunityMemberRow` for the member path carries NO
  earnings field (compile-time + runtime assertion that no money key leaks).

### Integration (`__tests__/api`, mock prisma like existing brand route tests)
- `GET /api/community/dashboard`: leader sees members + leaderboard (+ earnings);
  non-community brand → 403.
- `GET /api/community/leaderboard?window=7d|30d|all`: ranking + window param zod
  validation (bad window → 400).
- `POST /api/community/impersonate/[creatorId]`: member → 200 + cookie + audit
  row inserted; non-member → 404; non-leader → 403.
- `POST /api/community/impersonate/exit`: sets `endedAt`, clears cookie.
- `GET /api/communities/[id]`: member of the community → peers + leaderboard,
  NO money in payload; non-member → 403; campaign whose brand is not COMMUNITY
  → 404/403.
- Gating: `POST /api/brand/payments` and `POST /api/brand/pay-cycles` as a
  COMMUNITY org → 403.

### Edge cases
- Community with 0 members → empty arrays, 200 (mirror brand dashboard's
  empty-campaign early return).
- Member belongs to multiple communities → only sees the one in the URL.
- Leader removed from `BrandTeamMember` mid-impersonation → next read 403 (cookie
  leaderId no longer maps to a live community leader).
- Stale JWT: user converted to COMMUNITY but token still says BRAND/orgType BRAND
  → server-side `orgType` re-check in API guards catches it; nav may lag until
  next session refresh (document as acceptable, matches existing role-refresh
  behavior in `lib/auth.ts`).
- Impersonation cookie present but `?demo=true` on dashboard → demo branch must
  run BEFORE acting-user resolution (don't impersonate demo data).

### E2E (`playwright`, `test:e2e`)
- Leader logs in → `/community/dashboard` renders, payments nav absent.
- Leader clicks "View as" on a member → banner "Viewing as … — read-only —
  Exit" appears; creator dashboard data shown; an action button (e.g. New
  Campaign) is disabled; a manual non-GET (intercept) returns 403; Exit returns
  to `/community/dashboard` and banner disappears.
- Member opens `/campaigns`, clicks the community campaign card → lands on
  `/communities/[id]`; sees peers + leaderboard; NO money visible; window toggle
  switches 7d/30d/all.

---

## Risks / watch-outs

- **`orgType` propagation through JWT** is the highest-risk piece: it must be
  added to `lib/auth.ts` in the `authorize` return, the Google signIn user
  object, the `jwt` callback (initial + `update` + the 5-min role re-check
  block — fetch `orgType` alongside `role`), and the `session` callback. Miss
  any one and the sidebar/layout branch silently shows the wrong UI. Middleware
  `getToken()` does NOT run the jwt callback, so community API guards must
  re-verify `orgType` from the DB (don't trust the token alone).
- **Do NOT use `getOrCreateBrandCampaign`** in community aggregation — it scopes
  to a single campaign and would re-introduce BUG A.
- **Money must never reach the member path** — enforce by type (member row has no
  earnings field) and by test.
- Migration filename must sort after the latest existing migration and the
  prod build runs `prisma migrate deploy` — verify locally via tsc + vitest
  only (worktree has no DB; per repo memory, `next build` can't run in /tmp
  worktrees — gate the real build on Vercel).
- `next-auth.d.ts` does not exist; session fields are inline-cast today. Keep
  that convention (cast `orgType` at read sites) OR add a typed augmentation —
  pick one consistently to avoid `any` creep.
