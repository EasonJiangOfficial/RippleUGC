/**
 * Planner for "inert" `PublicCreator` rows — rows whose `username` was never
 * a real public identity AND which nothing references, so they can be deleted
 * outright rather than carried forever.
 *
 * PURE: no Prisma, no I/O, no dates. `scripts/repair-inert-creators.ts` does
 * every read and every write; this module only decides. Same split
 * `lib/inspiration/repair-ref-creators.ts` (PR #1124) uses, and for the same
 * reason — the decision rules are the part worth unit-testing exhaustively.
 *
 * ─── The two cohorts, and the producer behind each ─────────────────────────
 *
 * 1. YOUTUBE `source: PLATFORM` — minted by
 *    `lib/inspiration/connected-account-popular-sync.ts` from
 *    `ConnectedAccount.username`, which on YouTube is the channel TITLE
 *    (`app/api/oauth/youtube/callback/route.ts` stores `snippet.title`).
 *    Measured 2026-07-27: 33 such rows, **0 with a video, 0 with a
 *    refreshTarget, 0 popular**. 9 of them are the unmergeable halves of the
 *    9 YouTube fold collisions `scripts/dedupe-public-creators.ts` refuses to
 *    touch — and it is right to refuse, because a title is not an identity:
 *    one canonical "maria" is worn by 5 DISTINCT real channels, "jake" by 4,
 *    "alex" by 3. Producer closed the same day by
 *    `isTitleOnlyAccountUsernamePlatform` in
 *    `lib/inspiration/creator-identity.ts`.
 *
 * 2. Non-handle-shaped INSTAGRAM/TIKTOK — minted by
 *    `POST /api/campaigns/[id]/inspiration`, whose `addSourceSchema` checked
 *    only `min(1).max(60)` before 2026-07-27. Measured: 11 rows, every one
 *    `source: ADMIN`, every one with 0 videos, including a whole pasted URL
 *    (`"https://www.instagram.com/reels/dysiwk2sotk/"`) and display names
 *    like `"loki | fitness and health"`. Producer closed the same day by
 *    that schema now applying `canonicalCreatorUsername` +
 *    `isHandleShapedUsername`.
 *
 * NOT IN SCOPE — `ref:<platform>:<id>` placeholder stubs. They look similar
 * and are deliberately excluded: `scripts/repair-ref-placeholder-creators.ts`
 * (PR #1124) already owns that cohort, and it does something strictly
 * smarter than deletion — it re-points a stub's real videos onto the
 * handle-bearing twin. Deleting them here would destroy data that script
 * recovers. {@link isRepairableInertUsername} enforces the exclusion.
 *
 * ─── Why "0 videos and 0 references" is the whole safety argument ──────────
 *
 * These rows cannot be repaired into something useful, only removed. A
 * YouTube row can never gain a video (YOUTUBE is in `UNSYNCABLE_PLATFORMS`,
 * and the worker answers `Scraping for platform "YOUTUBE" is not yet
 * implemented at the worker level` — 12 production rows carry exactly that
 * `scrapeError`). A URL-shaped IG "handle" can never resolve (`Looter2 /id
 * returned status=false … This account does not exist.`). So the only
 * question that matters is whether anything currently points at the row —
 * and {@link planInertCreatorRepair} refuses to delete when ANYTHING does.
 */
import {
  canonicalCreatorUsername,
  isHandleShapedUsername,
  isTitleOnlyAccountUsernamePlatform,
} from "@/lib/inspiration/creator-identity";
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";

/** The `PublicCreator` columns + reference counts the planner reads. */
export interface InertCandidateRow {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
  source: string;
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  popularCampaignId: string | null;
  /** `PublicCreatorVideo` rows owned by this creator. */
  videoCount: number;
  /** `RefreshTarget` rows pointing at this creator. */
  refreshTargetCount: number;
  /** `CampaignRefreshLink` rows reachable through those targets. */
  campaignLinkCount: number;
  /** `ScheduledPost.referenceVideoId` rows pointing at one of its videos. */
  plannerReferenceCount: number;
}

/** One row the planner decided to delete. */
export interface InertDeletePlan {
  row: InertCandidateRow;
  /** Which producer cohort this row belongs to — for the printed report. */
  cohort: "youtube-channel-title" | "non-handle-username";
}

/** One row that LOOKS inert but is referenced, so it is reported, not deleted. */
export interface InertKeptPlan {
  row: InertCandidateRow;
  cohort: "youtube-channel-title" | "non-handle-username";
  /** Every reason the row was spared, in a stable order. */
  reasons: string[];
}

export interface InertCreatorRepairPlan {
  deletes: InertDeletePlan[];
  kept: InertKeptPlan[];
}

/**
 * True when `username` is one this repair may consider AT ALL.
 *
 * Excludes `ref:` placeholder stubs outright — see this module's doc for why
 * (PR #1124's script recovers their videos; deleting them would lose data).
 * Everything else is judged by shape alone here; the platform-level rule is
 * applied by {@link classifyInertCohort}.
 */
export function isRepairableInertUsername(username: string): boolean {
  return !isPlaceholderHandle(username);
}

/**
 * Which producer cohort a row belongs to, or `null` when the row's username
 * is a perfectly good handle and this repair has no business touching it.
 *
 * The YOUTUBE test is deliberately checked FIRST and does not consult shape:
 * on YouTube the stored string is a channel title whether or not it happens
 * to look like a handle, which is the entire lesson of the 9 unmergeable fold
 * pairs (7 of the 9 are shape-passing one-word titles like "maria" and
 * "jake"). Restricting it to `source: PLATFORM` keeps ADMIN-curated YouTube
 * rows — which an admin typed deliberately and which carry campaign links —
 * out of the delete set entirely.
 */
export function classifyInertCohort(
  row: Pick<InertCandidateRow, "platform" | "source" | "username">,
): InertDeletePlan["cohort"] | null {
  if (!isRepairableInertUsername(row.username)) return null;
  if (
    isTitleOnlyAccountUsernamePlatform(row.platform) &&
    row.source === "PLATFORM"
  ) {
    return "youtube-channel-title";
  }
  if (!isHandleShapedUsername(canonicalCreatorUsername(row.username))) {
    return "non-handle-username";
  }
  return null;
}

/**
 * Every reason `row` must NOT be deleted, in a stable order. Empty array means
 * the row is provably inert and safe to remove.
 *
 * `excludedByAdmin` is on this list on purpose even though such a row is
 * otherwise dead weight: the flag is a deliberate admin tombstone ("I removed
 * this, keep it removed"), and deleting the row would let the SAME junk
 * handle be re-added later with a clean slate. `scripts/dedupe-public-
 * creators.ts` protects it under the identical rule (its safety gate (d), "no
 * excludedByAdmin flag is lost").
 */
export function inertKeepReasons(row: InertCandidateRow): string[] {
  const reasons: string[] = [];
  if (row.videoCount > 0) reasons.push(`videos=${row.videoCount}`);
  if (row.refreshTargetCount > 0)
    reasons.push(`refreshTargets=${row.refreshTargetCount}`);
  if (row.campaignLinkCount > 0)
    reasons.push(`campaignLinks=${row.campaignLinkCount}`);
  if (row.plannerReferenceCount > 0)
    reasons.push(`plannerRefs=${row.plannerReferenceCount}`);
  if (row.isPopular) reasons.push("isPopular");
  if (row.promotedByAdmin) reasons.push("promotedByAdmin");
  if (row.excludedByAdmin) reasons.push("excludedByAdmin");
  if (row.popularCampaignId) reasons.push("popularCampaignId");
  return reasons;
}

/**
 * Split `rows` into "delete these" and "these look inert but something points
 * at them". Rows whose username is a real handle on a scrapeable platform are
 * dropped from the plan entirely (neither deleted nor reported) — they are
 * simply not this repair's business.
 *
 * Deterministic and total: same input, same output, no clock, no randomness.
 */
export function planInertCreatorRepair(
  rows: readonly InertCandidateRow[],
): InertCreatorRepairPlan {
  const deletes: InertDeletePlan[] = [];
  const kept: InertKeptPlan[] = [];

  for (const row of rows) {
    const cohort = classifyInertCohort(row);
    if (!cohort) continue;
    const reasons = inertKeepReasons(row);
    if (reasons.length === 0) deletes.push({ row, cohort });
    else kept.push({ row, cohort, reasons });
  }

  return { deletes, kept };
}

/**
 * Fold collisions (`platform` + `lower(btrim(username))` shared by >1 row)
 * that the plan's deletions would fully resolve — i.e. groups reduced to a
 * single surviving row.
 *
 * Reported rather than acted on: this is the number that answers "did we
 * actually fix what `scripts/dedupe-public-creators.ts` kept refusing to
 * merge?", and it must be computed from the SAME fold expression the database
 * index uses, so it is derived here from `canonicalCreatorUsername` rather
 * than re-spelled in SQL.
 */
export function collisionsResolvedBy(
  allRows: readonly Pick<InertCandidateRow, "id" | "platform" | "username">[],
  deletedIds: ReadonlySet<string>,
): { fold: string; platform: string; before: number; after: number }[] {
  const groups = new Map<
    string,
    { platform: string; fold: string; ids: string[] }
  >();
  for (const r of allRows) {
    const fold = canonicalCreatorUsername(r.username);
    const key = `${r.platform}:${fold}`;
    const g = groups.get(key);
    if (g) g.ids.push(r.id);
    else groups.set(key, { platform: r.platform, fold, ids: [r.id] });
  }

  const resolved: {
    fold: string;
    platform: string;
    before: number;
    after: number;
  }[] = [];
  for (const g of groups.values()) {
    if (g.ids.length < 2) continue;
    const after = g.ids.filter((id) => !deletedIds.has(id)).length;
    if (after < g.ids.length) {
      resolved.push({
        fold: g.fold,
        platform: g.platform,
        before: g.ids.length,
        after,
      });
    }
  }
  resolved.sort((a, b) =>
    a.platform === b.platform
      ? a.fold.localeCompare(b.fold)
      : a.platform.localeCompare(b.platform),
  );
  return resolved;
}
