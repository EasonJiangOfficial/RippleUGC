# Creator Marketplace ("Creator Catalyst") — Plan

Status: DRAFT (planning). Decisions locked + open decisions flagged below.

## Decisions locked (from the owner)
- **Profile = Portfolio**, one data source → two views: a creator edits ONE
  in-app profile; that data drives both a fast in-app/brand/community-facing
  profile AND the existing bespoke generated portfolio site.
- **Public discovery directory** (a true marketplace) PLUS per-creator profiles.
- **Public** — anyone (no account) can browse the directory + view profiles.
- **Logged-out contact** = a public inquiry form (→ creator inbox); acting
  (shortlist / invite-to-campaign / pay) still needs an account.

## Concept
A public, SEO-indexable marketplace where brands discover creators. Every
creator's profile IS their portfolio (work, top accounts, brands worked with,
metrics) — auto-populated from data RippleUGC already has (connected accounts +
campaigns), then curated by the creator. Brand + community dashboards get a
"View profile" click-through to the same profile.

## Data model — reuse first (architecture map)
Almost everything exists; the marketplace is mostly an exposure + editing layer.

Reuse:
- **Profile source = `Portfolio` + `PortfolioAsset`** (`prisma/schema.prisma`):
  already holds slug/subdomain, `formData` brief (name, bio, niches, aesthetic),
  work assets (videos/screenshots with `brand` + `viewCount`), `userId` (claimed
  owner), and `liveExamples*` (connected-account sync). This becomes the canonical
  creator profile.
- **Auto-pull sources**: top videos = `PlatformPost` by `viewCount` (connected
  accounts); top accounts = `ConnectedAccount` (followers/views); brands worked
  with = campaigns' `brand.brandName`; headline metrics = `PlatformPost.viewCount`
  sums + `UnifiedVideo`-deduped counts.
- **Brand-facing creator data** already assembled by `GET /api/brand/creators/[id]`
  (`app/api/brand/creators/[id]/route.ts`) — views, platforms, top videos, charts.
- **Cross-member aggregation**: `lib/community/dashboard/aggregate.ts`
  (`aggregateMembers`, `getCommunityMemberIds`).
- **Payouts**: `Payment` (status SENT|CONFIRMED = paid), `aggregatePayouts`
  (`lib/brand/overview.ts:210`).

New (small):
- `Portfolio` marketplace fields: `marketplaceListed Boolean @default(false)`,
  `marketplaceTags String[]` (niches/categories for filter), `headline String?`
  (+ later `rateRange`, `availability`).
- `CreatorInquiry` model: public inquiry-form submissions → creator inbox
  (`{ portfolioId/creatorId, fromName, fromEmail, fromBrand?, message, status, createdAt }`),
  rate-limited + spam-guarded.
- `SavedCreator` (brand shortlist): `{ brandId, creatorId, createdAt }`.

## Creator side
- **Profile editor** (new, in-app, e.g. `/dashboard/profile`): auto-pulls top
  videos / top accounts / brands / metrics; creator curates (hide / reorder /
  pick), edits name, bio, pic, niches, headline. Writes to `Portfolio.formData`
  + assets.
- **One action** "Refresh / publish profile" → updates the in-app profile, the
  directory listing, and (re)generates the portfolio site from the same data.
- **Marketplace controls**: opt-in toggle + searchable tags; later rates/availability.
- **Inbox**: receive + manage `CreatorInquiry` leads; basic profile-view analytics.

## Brand side
- **Public directory** `/marketplace`: search + filter (niche, platform, view
  count, brands-worked-with) + sort; shortlist (`SavedCreator`).
- **"View profile" button** on the existing brand creator detail
  (`app/brand/creators/[id]`) + directory cards → the public profile.
- **Act**: shortlist, **invite-to-campaign** (reuse existing campaigns + Stripe
  Connect payout flow), or (logged-out) public inquiry.

## Community side
- **"View profile/portfolio" button** on the member roster
  (`app/community/creators` + `/[creatorId]`).
- **Total-payout tile** (leader-only) on the community dashboard — see Phase 0.
- Later: a community-branded mini-directory of its roster to show brands.

## Public marketplace surfaces
- `/marketplace` — public, SSR/ISR, filterable directory (SEO).
- `/creators/[slug]` (or the existing `slug.rippleugc.com` site) — public profile;
  in-app compact card view + "View full portfolio" → the generated site.
- Public inquiry form on the profile (no auth) → `CreatorInquiry`.

## Phasing
- **Phase 0 (now, concrete):** (a) community-dashboard total-payout tile
  (leader-only, reuse `aggregateMembers` + `Payment` sum, gated to COMMUNITY
  leader, members still see no money); (b) "View profile/portfolio" buttons on
  brand + community creator detail (link the existing portfolio slug).
- **Phase 1:** Creator profile editor — Portfolio as the profile; auto-pull +
  curate; marketplace opt-in fields.
- **Phase 2:** Public directory + public profile pages (filter/sort/SEO).
- **Phase 3:** Inquiry flow (public form → creator inbox) + brand shortlist +
  invite-to-campaign.
- **Phase 4:** Refinements — rates/availability, community mini-directory,
  verification badges, ranking/boosting.

## Open decisions (defaults in [...] — override any)
1. Profile fields beyond name/bio/videos/accounts/brands: rates / availability /
   services / location / booking link? [niches + contact/booking now; rates later]
2. In-app profile = compact stats card → "View full portfolio" site? [yes]
3. Directory v1 filters [niche, platform, view count, brands-worked-with];
   default sort [recent performance].
4. Listing: opt-in [yes] vs auto-list-all.
5. Eligibility to list [connected account + complete profile].
6. Brand primary action [shortlist + invite-to-campaign reusing payouts].
7. Brands see creator earnings/$ ? [no — only views/engagement/brands].
8. Plan gating [free to browse; contacting/inviting = brand PRO].
9. Name: "Creator Catalyst" vs working title?

## Phase 0 detail — community total-payout tile
- Extend `GET /api/community/overview` to include leader-only
  `payouts: { total, paid, pending }` = sum of `Payment` for `creatorId IN
  getCommunityMemberIds(communityId)`, status SENT|CONFIRMED (paid) /
  PENDING|APPROVED (pending), windowed by the period selector.
- Render an `OverviewTile` ("Payouts") in `BrandOverviewSection` for
  `variant="community"` (currently gated off at line ~695) — leader-only; the
  member-facing community path stays money-free.
