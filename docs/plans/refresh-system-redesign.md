# Plan: Refresh system redesign (#177 / Cluster E)

> Phase 0 — architecture + additive schema only. **No runtime cutover yet.**
> `InspirationSource` and all existing refresh paths remain authoritative until Phase 3+.

## Context

RippleUGC today runs **six independent refresh pipelines** with different caps, dedup rules, and scheduling semantics:

| Pipeline | Trigger | Cap / limit | Dedup unit | Key files |
|----------|---------|-------------|------------|-----------|
| User dashboard view sync | Manual POST | `User.dashboardRefreshCount` / plan cap (`lib/refresh-cap.ts`) | Per connected account per request | `app/api/dashboard/route.ts`, `app/api/campaigns/[id]/refresh-views/route.ts` |
| Daily auto view sync | Hourly cron + UTC catch-up | None (admin toggle only) | Per connected account across campaigns | `lib/auto-refresh-schedule.ts`, `worker/index.ts` (~4163) |
| Campaign inspiration scrape | Manual + daily cron | `Campaign.viewsRefreshCount` (3/day) + admin batch cap | Per `PublicCreator` | `app/api/campaigns/[id]/inspiration/*`, `worker/index.ts` (~2916) |
| Public creator full scrape | BullMQ `scrapeQueue` | Admin `inspirationMaxScrapePerRun` | Per `PublicCreator` row | `lib/scrape/refresh-public-creator.ts` |
| Popular-creator metric refresh | Daily 06:00 UTC cron | `METRIC_REFRESH_DAILY_CAP` | Per `PublicCreatorVideo` tier | `worker/popular-creator-metric-refresh.ts` |
| Payday roster view sync | Daily 07:00 UTC cron | Brand-scoped | Per brand paying today | `lib/pay-cycle-payday-refresh.ts` |

**Pain points driving the redesign:**

1. **Campaign-bound sources** — `InspirationSource` ties a competitor account to one campaign. The same IG handle tracked in two campaigns is two rows pointing at one `PublicCreator`, but refresh scheduling and UI filtering cannot express cross-campaign groupings (e.g. "all competitors", "brand roster", custom sets).
2. **No tag model** — users cannot label, filter, or batch-refresh arbitrary subsets of tracked accounts.
3. **Source-type fragmentation** — competitor scrapes (`PublicCreator`), owned-account view sync (`ConnectedAccount`), and metric-only refreshes (`PublicCreatorVideo`) share no canonical identity; dedup logic is reimplemented in each path.
4. **Cron sprawl** — five+ daily/hourly crons touch views with inconsistent gating (UTC catch-up vs exact-hour-only), separate heartbeats, and no unified observability surface.
5. **Cap inconsistency** — user daily cap (`claimDailyRefresh`), campaign inspiration cap (`viewsRefreshCount`), and admin auto-refresh (uncapped) are unrelated counters with different reset semantics.

**Non-goals for this redesign:** pay-cycle view snapshots (`PayCycleViewSnapshot`), OAuth token refresh, Drive token refresh — those stay on their own lifecycles.

---

## Target architecture

### Core concepts

```
┌─────────────┐     M2M      ┌──────────────────┐
│ RefreshTag  │◄────────────►│ RefreshTarget    │
│ (user-owned │              │ (deduped entity) │
│  label)     │              └────────┬─────────┘
└─────────────┘                       │
                                      │ 1:N (optional)
                              ┌───────▼──────────────┐
                              │ CampaignRefreshLink  │
                              │ (campaign membership)│
                              └──────────────────────┘
```

1. **`RefreshTarget`** — source-agnostic, globally deduped refresh entity. One row per logical thing-we-refresh regardless of how many campaigns or tags reference it.
2. **`RefreshTag`** — user-owned label (e.g. "Competitors", "Brand roster", "Fitness niche"). Many-to-many with targets via join table.
3. **`CampaignRefreshLink`** — optional campaign ↔ target membership (replaces `InspirationSource` over time). Carries `origin` (`MANUAL` | `CAMPAIGN`) for the same manual vs auto-synced semantics as today.

Video/catalog data stays on existing tables (`PublicCreatorVideo`, `PlatformPost`). The refresh system only answers **what to refresh** and **how to group it** — not **where video rows live**.

---

## Tag M2M model

### `RefreshTag`

- Scoped to **`userId`** (the campaign owner / creator who manages their refresh sets).
- `name` unique per user (`@@unique([userId, name])`).
- Optional `color`, `sortOrder` for UI (Phase 4).
- System tags (Phase 2): seeded defaults `"Competitors"`, `"Brand creators"`, `"My accounts"` — not required in Phase 0 schema.

### `RefreshTagOnTarget` (join)

- Composite PK `(tagId, targetId)`.
- Assigning a tag to a target is idempotent (`upsert` / ignore duplicate).
- Removing a tag does **not** delete the target or any campaign links.
- A target may carry zero tags (untagged bucket still refreshable).

### Query patterns (future phases)

| Use case | Query |
|----------|-------|
| Inspiration panel for campaign X | `CampaignRefreshLink WHERE campaignId = X` → join `RefreshTarget` → `PublicCreator.videos` |
| Refresh all "Competitors" for user U | `RefreshTag WHERE userId = U AND name = 'Competitors'` → `RefreshTagOnTarget` → targets |
| Batch scrape by tag set | Union of targets for tag IDs, dedupe by `RefreshTarget.dedupKey` before enqueue |

---

## Source-agnostic dedup

### Dedup key (`RefreshTarget.dedupKey`)

Canonical string, **`@unique` globally** — the single identity for refresh scheduling and API rate limits:

| Kind | `RefreshTargetKind` | `dedupKey` format | FK |
|------|---------------------|-------------------|-----|
| Competitor / inspiration account | `PUBLIC_CREATOR` | `pc:{platform}:{usernameLower}` | `publicCreatorId` |
| Creator's own connected account | `CONNECTED_ACCOUNT` | `ca:{connectedAccountId}` | `connectedAccountId` |

**Rules:**

- Username normalization: lowercase, strip leading `@`, trim — must match `PublicCreator @@unique([platform, username])` lookup.
- At most one FK populated per row; enforced in application layer (Phase 1 validator), not DB CHECK (Prisma limitation).
- `lastRefreshedAt` on `RefreshTarget` becomes the cross-pipeline "when did we last touch this entity" timestamp (Phase 2 worker writes).
- Video-level dedup stays on existing unique constraints (`PublicCreatorVideo @@unique([creatorId, platformVideoId])`, `PlatformPost @@unique([connectedAccountId, platformPostId])`) — **not** duplicated on `RefreshTarget`.

### Why not dedupe on `InspirationSource`?

`InspirationSource` is `(campaignId, publicCreatorId)` — the same creator in two campaigns is two source rows but one scrape. Today the scrape dedupes only because both rows share `publicCreatorId` and `refreshPublicCreator(creatorId)` is idempotent. The new model makes that explicit at the scheduling layer so tag batching, cron selection, and cap accounting can operate on targets without joining through campaigns.

---

## Migration from `InspirationSource`

**Principle:** additive dual-write → backfill → read cutover → deprecate. `InspirationSource` is **not dropped** until Phase 5.

### Phase 0 (this PR) — schema only

- Add `RefreshTag`, `RefreshTagOnTarget`, `RefreshTarget`, `CampaignRefreshLink`.
- Zero application code changes; existing inspiration APIs untouched.

### Phase 1 — dual-write helpers

New `lib/refresh/targets.ts`:

```typescript
// Pseudocode — not shipped in Phase 0
ensureRefreshTarget({ kind, publicCreatorId?, connectedAccountId? })
linkTargetToCampaign({ campaignId, targetId, origin })
assignTag({ userId, tagId, targetId })
```

Wire into existing write paths:

| Existing write | Also calls |
|----------------|------------|
| `POST /api/campaigns/[id]/inspiration` | `ensureRefreshTarget(PUBLIC_CREATOR)` + `linkTargetToCampaign` |
| `lib/brand-inspiration.ts` upserts | same |
| `DELETE` inspiration source | remove `CampaignRefreshLink` only (target retained if other links/tags exist) |

### Phase 2 — backfill script

One-off `scripts/backfill-refresh-targets.ts`:

1. For each `InspirationSource` with `publicCreatorId`:
   - `ensureRefreshTarget` from `PublicCreator(platform, username)`
   - `linkTargetToCampaign(campaignId, targetId, origin)`
2. For each active `ConnectedAccount` (optional — owned-account targets):
   - `ensureRefreshTarget(CONNECTED_ACCOUNT)`
   - Link to account's campaign if inspiration-relevant (product decision: auto-tag `"My accounts"`).
3. Seed default tags per user from `origin`:
   - `MANUAL` → tag `"Competitors"`
   - `CAMPAIGN` → tag `"Brand creators"`
4. Log counts; dry-run mode; idempotent via `dedupKey` upsert.

### Phase 3 — read cutover

- Inspiration GET routes read via `CampaignRefreshLink` → `RefreshTarget` → `PublicCreator`.
- Feature flag `REFRESH_READ_FROM_TARGETS=true` for staged rollout.
- Parity tests: old `InspirationSource` query vs new path return identical video sets.

### Phase 4 — UI

- Tag CRUD in campaign inspiration panel.
- Multi-select tag filter; "Refresh tagged" batch action respecting unified cap.

### Phase 5 — deprecation

- Stop dual-write to `InspirationSource`.
- Migration to drop `InspirationSource` + legacy `InspirationVideo` (after `InspirationVideo` migration to `PublicCreatorVideo` completes).
- Remove `Campaign.viewsRefreshCount` once caps move to target/tag scope.

### Mapping table

| Legacy | New |
|--------|-----|
| `InspirationSource.id` | `CampaignRefreshLink.id` (new cuid; store `legacyInspirationSourceId` on link during migration if needed for audit) |
| `InspirationSource.campaignId` | `CampaignRefreshLink.campaignId` |
| `InspirationSource.publicCreatorId` | `RefreshTarget.publicCreatorId` |
| `InspirationSource.origin` | `CampaignRefreshLink.origin` |
| N/A | `RefreshTag` + `RefreshTagOnTarget` |

---

## Cron consolidation plan

### Current crons (view-related only)

| Cron name | Schedule | Gating | Heartbeat |
|-----------|----------|--------|-----------|
| `auto-refresh-views` | `0 * * * *` | UTC hour + same-day catch-up (`shouldRunAutoRefresh`) | `auto-refresh-views` |
| `inspiration-refresh` | `0 * * * *` | UTC hour, exact match only (no catch-up) | `inspiration-scraper` |
| `popular-creator-metric-refresh` | `0 6 * * *` | Fixed 06:00 UTC | `popular-creator-metric-refresh` |
| `payday-view-refresh` | `0 7 * * *` | Env kill-switch | `payday-view-refresh` |

Token refresh (`02:00`), Drive token refresh (`*/45`), and enrichment crons are **out of scope**.

### Target: unified refresh scheduler (Phase 2 worker)

Single hourly tick `refresh-orchestrator` replacing `auto-refresh-views` + `inspiration-refresh` enqueue logic:

```
hourly tick (UTC)
  ├─ read SiteSettings.refreshOrchestratorHour (replaces separate auto/inspiration hours)
  ├─ shouldRunAutoRefresh(...)  — reuse lib/auto-refresh-schedule.ts
  ├─ if due:
  │    ├─ Job A: sync connected accounts (today's auto-refresh-views body)
  │    ├─ Job B: enqueue stale RefreshTargets kind=CONNECTED_ACCOUNT
  │    └─ Job C: enqueue stale RefreshTargets kind=PUBLIC_CREATOR (cap: inspirationMaxScrapePerRun)
  └─ single heartbeat: refresh-orchestrator
```

**Metric refresh** stays a separate daily cron initially — it operates on `PublicCreatorVideo` rows with tier logic (`lastMetricSyncAt`, `retiredAt`) that does not map cleanly to `RefreshTarget`. Revisit in Phase 3 after target-level `lastRefreshedAt` proves stable.

**Payday refresh** stays separate — brand/billing calendar semantics, not user refresh.

### Scheduling fixes (Phase 1, no schema)

1. **UTC everywhere** — `inspiration-refresh` already uses `getUTCHours()` (line ~2934); verify worker deploy sets `TZ=UTC`. Remove stale LOW_TASKS note once confirmed in prod.
2. **Catch-up parity** — apply `shouldRunAutoRefresh` pattern to inspiration batch enqueue so a missed 03:00 tick heals same-day (today it silently skips until tomorrow).
3. **Admin settings merge** — deprecate `inspirationRefreshHour` in favor of one `refreshOrchestratorHour` (keep old columns readable during transition; write both in admin PATCH until cutover).

### Cap unification (Phase 2)

| Cap type | Today | Target |
|----------|-------|--------|
| User manual refresh | `claimDailyRefresh` | unchanged — applies to user-initiated "Sync my views" |
| Auto refresh | uncapped | unchanged — system-initiated |
| Inspiration/competitor scrape | per-campaign 3/day | per-user daily cap on `kind=PUBLIC_CREATOR` target refreshes (configurable in `SiteSettings`) |
| Tag batch refresh | N/A | counts against same user cap as manual dashboard refresh |

`claimDailyRefresh` remains the atomic counter for user-initiated work; orchestrator jobs bypass it (same as today's auto-refresh).

---

## Phase 0 schema (additive)

New models in `prisma/schema.prisma`:

- `RefreshTargetKind` enum
- `RefreshTarget`
- `RefreshTag`
- `RefreshTagOnTarget`
- `CampaignRefreshLink`

Relations added (read-only from existing models' perspective):

- `User.refreshTags`
- `Campaign.campaignRefreshLinks`
- `PublicCreator.refreshTargets`
- `ConnectedAccount.refreshTargets`

**No changes** to `InspirationSource`, `InspirationVideo`, or `Campaign.viewsRefreshCount`.

Migration: `20260703300000_refresh_system_phase0`

---

## Phased delivery summary

| Phase | Deliverable | Risk |
|-------|-------------|------|
| **0** | This doc + additive schema | None — unused tables |
| **1** | `lib/refresh/targets.ts` dual-write + UTC/catch-up cron fixes | Low — parallel writes |
| **2** | Backfill script + unified orchestrator cron | Medium — worker behavior |
| **3** | Read cutover + feature flag | Medium — UI parity |
| **4** | Tag UI + batch refresh | Low |
| **5** | Drop legacy tables | High — requires Phase 3 stable 30d |

---

## Test strategy

| Phase | Tests |
|-------|-------|
| 0 | `npm run build` (Prisma generate + tsc) |
| 1 | Unit: dedup key normalization, dual-write idempotency; extend `lib/__tests__/brand-inspiration.test.ts` |
| 2 | Worker: orchestrator decision matrix; heartbeat staleness; keep `__tests__/lib/auto-refresh-schedule.test.ts` |
| 3 | Parity: inspiration GET old vs new; `e2e/brand/inspiration-flow.spec.ts` |
| 4 | Component: tag CRUD; cap enforcement `__tests__/api/refresh-views-cap.test.ts` patterns |

---

## Critical files (by phase)

| Phase | Files |
|-------|-------|
| 0 | `prisma/schema.prisma`, `docs/plans/refresh-system-redesign.md` |
| 1 | `lib/refresh/targets.ts`, `lib/brand-inspiration.ts`, `app/api/campaigns/[id]/inspiration/route.ts`, `worker/index.ts` |
| 2 | `scripts/backfill-refresh-targets.ts`, `lib/auto-refresh-schedule.ts`, `app/api/admin/settings/route.ts` |
| 3 | `lib/inspiration/campaign-videos.ts`, `components/campaigns/InspirationSection.tsx` |

---

## Risks and guardrails

- **Pay snapshots** — refresh orchestrator must never mutate `PayCycleViewSnapshot` or pay-cycle frozen view counts; only live `PlatformPost` / `PublicCreatorVideo` metrics.
- **Platform sync** — `ConnectedAccount` refresh continues through `syncPostsForAccount`; target rows are scheduling metadata only.
- **Brand inspiration reconcile** — daily `reconcileAllBrandInspirations` must dual-write `CampaignRefreshLink` until cutover.
- **Merge order** — Wave 2, merge **last** among parallel clusters (touches worker + schema + inspiration).
