# Community Routing, Nav, Login, Settings & Team — Build Plan

A COMMUNITY = a `User` with `role === "BRAND"` and `orgType === "COMMUNITY"` (metrics-only:
no posting/payouts/pay-cycles). `orgType` is on `session.user.orgType`. This plan adds the
4 product-owner-chosen pieces: auto-route brand→community, a branded `/community/login`,
`/community/settings`, and `/community/team`. The rest of the brand surface stays hidden.

## Hard constraints (carry into every file)
- **Client components NEVER import the `@/lib/community` barrel** (`index.ts`) — it pulls
  Prisma/ioredis/server-only code into the browser bundle and breaks `next build`. Import
  the constant from `@/lib/community/constants` (`COMMUNITY_ORG_TYPE`), types from
  `@/lib/community/types`.
- Server-only imports (prisma/auth/session/`requireCommunityLeader`) live ONLY in route
  handlers + server components — never in a `"use client"` file.
- `"use client"` only on files using hooks. zod at every API boundary. Immutable updates.
  No `console.log`. Mirror existing page/styling patterns (GlassCard, Input, Button,
  `text-themed*` tokens, `font-display italic` accent headings).
- Verify gate after build: `tsc --noEmit` AND `next build` AND `vitest run` must all pass.
  `next build` is the one that catches client/server boundary bundling errors tsc misses.

## Key reusable contracts
- `requireCommunityLeader()` from `@/lib/community/auth` (SERVER ONLY). Returns a
  discriminated union:
  - success: `{ userId, communityId, communityName, teamRole: "OWNER"|"MANAGER", error: null }`
  - error: `{ ...nulls, error: NextResponse }` (401 unauth / 403 not-brand / 403
    "Community access required" when `orgType !== "COMMUNITY"`).
  - `communityId` === the brand org's user id (the leader's brand `User.id`). Use it as
    `brandId` for memberships/invites.
  - Usage: `const { communityId, error } = await requireCommunityLeader(); if (error) return error;`
- `COMMUNITY_ORG_TYPE` — import from `@/lib/community/constants` in client files,
  from `@/lib/community/gating` (or auth) only in server files.
- Branding fields on `User`: `brandName`, `name`, `brandWebsite`, `brandLogo`,
  `brandColors {primary,secondary,background?}`, `brandSlug`. Logo upload/delete already
  exists at `/api/brand/logo` (POST/DELETE) and emits `brand-logo-updated` / sign via
  `/api/brand/logo?v=...`.

## LANE routing-nav

### Edit `app/brand/layout.tsx` (`"use client"`)
Currently only checks `role === "BRAND"`. Add a community bounce so a COMMUNITY org hitting
ANY `/brand/*` URL lands in the community app:
- `import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";`
- Widen the session cast to `{ role?: string; orgType?: string }`.
- In the `useEffect` (status === "authenticated" branch): if `role === "BRAND" &&
  orgType === COMMUNITY_ORG_TYPE` → `router.push("/community/dashboard")` and return
  (check this BEFORE the existing `role !== "BRAND"` → `/dashboard` redirect).
- In the render-time guard: return `null` when the user is a community org (so the brand
  UI never flashes before the redirect). i.e. `if (unauthenticated || role !== "BRAND" ||
  isCommunity) return null;`.
- Reuse existing `Spinner` loading branch unchanged.

### Edit `components/layout/Sidebar.tsx`
`communityNavigation` currently points Team/Settings at `/brand/team` & `/brand/settings`.
Repoint to the new community routes:
- `{ name: "Team", href: "/community/team", icon: UserCog }`
- `{ name: "Settings", href: "/community/settings", icon: Settings }`
`UserCog` and `Settings` are already imported. `COMMUNITY_ORG_TYPE` already imported here.
(The active-tab logic already special-cases `/community/dashboard`; the `startsWith` match
handles `/community/settings` and `/community/team` automatically.)

## LANE login

### Create `app/community/login/page.tsx` (`"use client"`)
Fork the **markup/copy/branding only** from `app/login/page.tsx` + `app/login/brand/page.tsx`
— REUSE the exact same NextAuth flow (`signIn("credentials", {redirect:false})` and
`signIn("google", {callbackUrl})`). Do NOT build separate auth.
- Logic copied verbatim from `app/login/page.tsx`: `email`/`password`/`error`/`isLoading`/
  `isGoogleLoading` state, `handleGoogleSignIn`, `handleSubmit` with `signIn("credentials")`.
- Differences:
  - `callbackUrl` fixed to `/community/dashboard` (still sanitize any `?callbackUrl=` param
    with the same `startsWith("/") && !startsWith("//")` guard, default `/community/dashboard`).
  - On credentials success: push `callbackUrl` (`/community/dashboard`); `router.refresh()`.
    Drop the creator-login's "BRAND accounts must use brand login" sign-out branch — community
    leaders ARE brand-role, so that check would lock them out. (The `/community/*` layout +
    `requireCommunityLeader()` already gate non-community accounts; a wrong-type user simply
    gets bounced by the layout after sign-in. Same-credentials-for-everyone requirement met.)
  - Community styling/copy: heading "Community Login" / "Sign in to your community dashboard";
    a community icon (e.g. `Users` from lucide) in the GlassCard badge; reuse the brand-login
    blob background + gradient primary button. Footer link back to `/login` ("Creator login").
- Components reused: `GlassCard`, `Button`, `Input`, lucide icons, `framer-motion`, the same
  Google `<svg>` block from `app/login/page.tsx`.

## LANE settings

### Create `app/community/settings/page.tsx` (`"use client"`)
Mirror `app/brand/settings/page.tsx` but scope to **name/branding only** — NO program details
(description/hashtags/daily videos), NO campaign sync, NO payout/posting, NO delete-account
danger zone (community is metrics-only; keep it minimal).
- Two GlassCards:
  1. **Community Profile**: `brandName` (label "Community Name", required), `name`
     (Contact Name), `brandWebsite` (Website), logo upload/delete (reuse `/api/brand/logo`
     POST/DELETE + `brand-logo-updated` event + `/api/brand/logo?v=` preview, copied from
     brand settings). Save → `PATCH /api/community/settings`.
  2. **Brand Colors**: primary/secondary/background pickers + live preview + Save (copied
     from brand settings colors block). Save → `PATCH /api/community/settings` with
     `{ brandColors }`. Dispatch `brand-colors-updated` so `BrandThemeInjector` re-fetches.
- Fetch on mount: `GET /api/community/settings`.
- Use `useToast`, `Spinner` loading state, `readableText` helper (copy from brand settings).

### Create `app/api/community/settings/route.ts` (SERVER)
Guard with `requireCommunityLeader()` (NOT `requireSession`/role-BRAND — community must be
asserted). The existing `/api/brand/settings` is gated only on `role === "BRAND"`, which a
community org passes, BUT it also exposes `brandSlug` and isn't community-scoped — so add a
dedicated community route for clarity + correct guard + community-only field whitelist.
- `GET`: `const { communityId, error } = await requireCommunityLeader(); if (error) return error;`
  then `prisma.user.findUnique({ where:{ id: communityId }, select:{ id,name,email,brandName,
  brandLogo,brandWebsite,brandColors }})`. Return profile.
- `PATCH`: same guard; zod `patchSchema` = subset of brand settings schema:
  `brandName?(1..200)`, `name?(1..100)`, `brandWebsite?(url,max2048)`,
  `brandColors?{primary hex, secondary hex, background hex|null}`. NO `brandSlug`, NO
  program/payout fields. Reject empty update with 400. `prisma.user.update({ where:{ id:
  communityId }, data, select })`. Reuse the exact zod hex regexes from
  `app/api/brand/settings/route.ts`.
- Logo upload stays on `/api/brand/logo` (already role-BRAND gated; community passes) — no new
  logo route needed.

## LANE team

### Create `app/community/team/page.tsx` (`"use client"`)
Goal: a community LEADER invites **creators** to join the community (NOT staff/team-members).
Per the spec, an accepted invite adds the creator as a community member = a `BrandMembership`
with `brandId = communityId`. This matches the existing **brand→creator** invite flow
(`/api/brand/invites`, magic-link + `BrandInvite` → on accept creates `BrandMembership`),
NOT the brand staff flow (`/api/brand/team` → `BrandTeamMember`). So mirror
`/api/brand/invites`, not `/api/brand/team`.
- UI mirrors `app/brand/team/page.tsx` invite card + list, but:
  - Header: "Community team" / invite creators copy.
  - Invite card: email input → `POST /api/community/invites`. Show success/error inline
    (same `inviteError`/`inviteSuccess` pattern).
  - List: pending/accepted invites from `GET /api/community/invites` (mirror the
    `/api/brand/invites` GET `enriched` shape: id,email,status,acceptedAt,expiresAt,expired).
    Render member/invite rows like the brand team list (avatar initial, email, status badge).
    (No role dropdown / remove-staff controls — these are creator invites, not staff.)
- `useState`/`useEffect`/`useCallback` for load + invite, `GlassCard`/`Button`, lucide
  `Users`/`UserPlus`.

### Create `app/api/community/invites/route.ts` (SERVER)
Mirror `app/api/brand/invites/route.ts` but guard with `requireCommunityLeader()` and use
`communityId` as the `brandId`:
- `POST`: `const { communityId, error } = await requireCommunityLeader(); if (error) return error;`
  zod `{ email }`. Reuse the SAME invite mechanics: `getOrCreateBrandCampaign(communityId)`,
  block inviting a BRAND account, block existing `brandMembership` (brandId=communityId),
  Serializable check-then-create of `BrandInvite` (PENDING, 7d expiry, `crypto` token),
  `sendBrandInviteEmail(...)` best-effort, in-app `createNotification` for existing creators.
  Accept URL `${NEXTAUTH_URL}/invites/${token}` (same accept page — membership is created on
  accept by the existing `/invites/[token]` flow with `brandId = communityId`, so no new accept
  logic needed). Return 201 with the invite summary.
- `GET`: same guard; `prisma.brandInvite.findMany({ where:{ brandId: communityId }, ... })`
  returning the same enriched shape as the brand route.
- Reuse helpers: `requireCommunityLeader`, `getOrCreateBrandCampaign`, `sendBrandInviteEmail`,
  `createNotification`, `createSignedDownloadUrl`, `toNumOrNull`, `crypto`, `prisma`, `zod`.
- NOTE: `/api/brand/invites` uses `console.error` for best-effort email/logo failures. Keep
  parity but DO NOT add `console.log`; `console.error` for genuine failure logging is the
  existing convention in that file (acceptable). If lint forbids it, swap for silent catch.

## Files summary
**Create**
- `app/community/login/page.tsx`
- `app/community/settings/page.tsx`
- `app/api/community/settings/route.ts`
- `app/community/team/page.tsx`
- `app/api/community/invites/route.ts`

**Edit**
- `app/brand/layout.tsx` (community bounce)
- `components/layout/Sidebar.tsx` (Team→/community/team, Settings→/community/settings)

## Invite / membership mechanics (reference)
1. Leader POSTs email → `BrandInvite{ brandId: communityId, campaignId, token, PENDING, 7d }`.
2. Email + (if existing creator) in-app notification sent with `/invites/{token}`.
3. Creator opens `/invites/{token}` → existing accept flow creates `BrandMembership{
   brandId: communityId, creatorId }` → creator now appears in `/api/community/creators` &
   `/api/community/dashboard` aggregations (which group by member across all brands).
4. No payout/posting is ever enabled for the community org (gating layer already blocks it).
