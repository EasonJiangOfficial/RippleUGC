/**
 * Server-side daily generation of REAL empty draft rows for the planner.
 *
 * GOAL
 * ────
 * A creator who set `Campaign.dailyVideos = N` (e.g. Frase = 3) should see N
 * real, empty, fillable draft rows for TODAY — accumulating day to day. Unlike
 * the prior CLIENT-SIDE synthetic "placeholder" approach (reverted), these are
 * PERSISTED `ScheduledPost` rows, identical in shape to a POST /api/posts/draft
 * row: no video, no targets, `description: ""`, `creativePhase: NOT_STARTED`,
 * `status: SCHEDULED`. They render as normal fillable rows in the planner and
 * survive day to day until the user fills or deletes them.
 *
 * WHY THESE ROWS ARE PUBLISH-SAFE
 * ───────────────────────────────
 *   - videoId is null and there are no targets → the publish-recovery sweep
 *     skips "videoless/targetless SCHEDULED shells" (lib/posts/recover-scheduled.ts),
 *     so an empty draft never reaches the publish path.
 *   - Rows are dated TODAY (the local-day window), never the past — so they are
 *     never even overdue.
 *
 * ANCHOR AT TODAY (no backfill)
 * ─────────────────────────────
 * We only ever generate for the single local day `today`. We never backfill
 * past days. A campaign whose local `createdAt` day is AFTER today (clock
 * skew / a future campaign) is skipped.
 *
 * DEFICIT, NOT DUPLICATE
 * ──────────────────────
 * Per campaign we count EVERY real ScheduledPost whose `scheduledAt` lands in
 * today's local-day window (any status / phase — a filled-or-posted slot still
 * counts so today's quota never re-grows once met). `deficit = max(0,
 * dailyVideos − count)`.
 *
 * ANTI-RUNAWAY BOUND
 * ──────────────────
 * Unfilled rows accumulate day to day. To stop an idle creator from piling up
 * forever, if a campaign already has ≥ the plan's runway of EMPTY unfilled
 * drafts (videoId null AND no targets), we create 0 for it today.
 *
 * ⬅️ THE BOUND IS PER-PLAN SINCE 2026-08-08 (`plannerRunwayRows`,
 * lib/plan/max-benefits.ts). It used to be the flat `MAX_UNFILLED_AUTO_ROWS`
 * (30), whose own comment sized it as "ten days at 3/day" — which is about two
 * HOURS of one campaign for a MAX creator entitled to 100 API posts a day. MAX
 * (and ADMIN) now get 120; **LITE, PRO and FREE resolve to the same 30 they
 * always had**, so this is purely additive and no existing customer's planner
 * changed. The constant is still exported and is still that 30 — see
 * `PLANNER_RUNWAY_ROWS_BASE`.
 *
 * RACE TOLERANCE
 * ──────────────
 * The whole compute-and-create runs inside a `$transaction` that re-counts
 * inside the transaction to shrink the double-creation window across concurrent
 * tab loads. Minor over-creation is acceptable (extra empty rows are harmless
 * and user-deletable) — we deliberately do not take a heavier lock.
 */
import { prisma } from "@/lib/prisma";
import { createScheduledPostRows } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import {
  PLANNER_RUNWAY_ROWS_BASE,
  plannerRunwayRows,
} from "@/lib/plan/max-benefits";
import {
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
} from "@/lib/va/managed-creator";

/**
 * Cap on accumulated EMPTY unfilled drafts (videoId null AND no targets) per
 * campaign, for every tier BELOW Max. Once a campaign holds this many, daily
 * generation stops adding more until the creator fills or deletes some.
 * 30 ≈ ten days at 3/day.
 *
 * ⚠️ THIS VALUE HAS NOT MOVED AND MUST NOT. It is what LITE, PRO and FREE get,
 * and it is byte-identical to the flat constant every tier shared before the
 * per-plan runway existed — the proof that MAX's larger runway took nothing
 * from anybody. Aliased to `PLANNER_RUNWAY_ROWS_BASE` rather than re-typed so
 * the two can never drift; the export is kept because existing tests and
 * callers name it.
 */
export const MAX_UNFILLED_AUTO_ROWS = PLANNER_RUNWAY_ROWS_BASE;

/** Local-day window expressed as a UTC half-open interval `[startUtc, endUtc)`. */
export interface LocalDayWindow {
  /** UTC instant at which the local day begins (inclusive). */
  readonly startUtc: Date;
  /** UTC instant at which the local day ends (exclusive). */
  readonly endUtc: Date;
}

export interface EnsureDailyRowsArgs {
  /** The user whose campaigns to fill. */
  readonly userId: string;
  /** Client's local date `YYYY-MM-DD`. The ONLY day we generate for. */
  readonly today: string;
  /**
   * `new Date().getTimezoneOffset()` from the client (minutes). The browser's
   * convention: local = UTC − offset (EST → 300, i.e. UTC is 5h ahead). So a
   * local wall-clock time T maps to UTC = T + offset.
   */
  readonly tzOffsetMinutes: number;
}

export interface EnsureDailyRowsResult {
  /** How many empty draft rows this call created across all campaigns. */
  readonly created: number;
}

/** Parsed `YYYY-MM-DD` components, or null when malformed. */
interface DateParts {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number; // 1-31
}

/**
 * Parse a `YYYY-MM-DD` string into numeric parts. Returns null when the string
 * is malformed or the components are out of range. Pure — exported for tests.
 */
export function parseLocalDate(date: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * The UTC half-open interval `[startUtc, endUtc)` covering the local day
 * `today`. Because a local wall-clock time T maps to UTC = T + offset, midnight
 * local maps to `Date.UTC(y, m-1, d) + offsetMs`. Pure — exported for tests.
 *
 * Returns null when `today` is malformed.
 */
export function localDayWindowUtc(
  today: string,
  tzOffsetMinutes: number,
): LocalDayWindow | null {
  const parts = parseLocalDate(today);
  if (parts === null) return null;
  const offsetMs = tzOffsetMinutes * 60_000;
  const startUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0) + offsetMs;
  const endUtc = startUtc + 86_400_000;
  return { startUtc: new Date(startUtc), endUtc: new Date(endUtc) };
}

/**
 * Local hour for slot `s` of `n` videos/day. Slot 0 → 09:00, then each slot
 * steps `12 / n` hours so 3/day lands at 09:00, ~13:00, ~17:00 — matching the
 * old client placeholder spacing. Clamped to ≤ 23 so a high `n` never spills
 * into the next day. Pure — exported for tests.
 */
export function slotLocalHour(slot: number, perDay: number): number {
  const stepHours = perDay > 1 ? 12 / perDay : 0;
  const hour = 9 + Math.round(slot * stepHours);
  return Math.min(hour, 23);
}

/**
 * UTC `Date` for slot `s` on the local day `today`. Converts the slot's local
 * wall-clock time to UTC via `Date.UTC(...) + offsetMs` (local T → UTC T+offset).
 * Pure — exported for tests. Returns null when `today` is malformed.
 */
export function slotScheduledAtUtc(
  today: string,
  slot: number,
  perDay: number,
  tzOffsetMinutes: number,
): Date | null {
  const parts = parseLocalDate(today);
  if (parts === null) return null;
  const hour = slotLocalHour(slot, perDay);
  const offsetMs = tzOffsetMinutes * 60_000;
  const utcMs = Date.UTC(parts.year, parts.month - 1, parts.day, hour, 0, 0) + offsetMs;
  return new Date(utcMs);
}

/** Minimal campaign shape the generation engine reads. */
interface ActiveCampaign {
  readonly id: string;
  readonly dailyVideos: number;
  readonly createdAt: Date;
  readonly masterCampaignId: string | null;
}

/** A row to be inserted via `createMany`. */
interface DraftRowInput {
  readonly userId: string;
  readonly campaignId: string;
  readonly description: "";
  readonly scheduledAt: Date;
  readonly status: "SCHEDULED";
  readonly creativePhase: "NOT_STARTED";
  /**
   * Approval is opt-out (owner, 2026-08-10). Typed as the literal `true`, not
   * `boolean`, so this seam cannot quietly start emitting rows the slide-out
   * would render OFF — see the note at the row literal below.
   */
  readonly creatorRequireApproval: true;
  readonly sortOrder: number;
}

/**
 * Whether a campaign created at `createdAt` (local time) should be considered
 * for generation on local day `today`. We skip campaigns whose local-creation
 * day is strictly AFTER `today` (clock skew / future campaign). A campaign
 * created on or before today is eligible — we anchor at today regardless. Pure.
 */
export function isCampaignEligibleForDay(
  createdAt: Date,
  window: LocalDayWindow,
): boolean {
  // The campaign exists for today's window as long as it was created before
  // the window ends. A createdAt at/after endUtc means it is a future-day
  // campaign relative to `today` → skip.
  return createdAt.getTime() < window.endUtc.getTime();
}

/**
 * Generate the deficit of empty draft rows for each active campaign on the
 * client's local day `today`. Idempotent (deficit-based): repeated calls on the
 * same day converge to `dailyVideos` real rows per campaign (capped by the
 * anti-runaway bound on accumulated empty drafts).
 */
export async function ensureDailyRows(
  args: EnsureDailyRowsArgs,
): Promise<EnsureDailyRowsResult> {
  const { userId, today, tzOffsetMinutes } = args;

  // ROSTERED + STILL-ENTITLED creators receive script-filled rows from the daily
  // script-drop cron (worker/ultra-script-drop.ts) — empty ensure-daily shells
  // would collide, so suppress them. The script drop applies the SAME
  // entitlement × membership gate, which is what keeps the two in agreement: a
  // creator whose plan lapses stops receiving dropped scripts, so they must
  // start receiving ordinary self-serve daily rows again in the same instant, or
  // they would get NO rows at all. See lib/va/managed-creator.ts.
  const owner = await prisma.user.findUnique({
    where: { id: userId },
    select: MANAGED_FULFILMENT_SELECT,
  });
  if (isVaManagedFulfilmentActive(owner)) {
    return { created: 0 };
  }

  // The planner runway is per-plan (lib/plan/max-benefits.ts). NO EXTRA QUERY:
  // `MANAGED_FULFILMENT_SELECT` already spreads `EFFECTIVE_PLAN_SELECT`, so the
  // four columns `effectivePlan` needs were loaded above for the fulfilment
  // gate. Resolve the EFFECTIVE plan, never the raw column — most stored MAX
  // rows are trial-created and a lapsed trial must get the base runway.
  // A missing/short row falls through to the base 30, i.e. fail-closed onto the
  // value every tier had before this existed.
  const runwayRows = owner
    ? plannerRunwayRows(effectivePlan(owner as EffectivePlanUser))
    : PLANNER_RUNWAY_ROWS_BASE;

  const window = localDayWindowUtc(today, tzOffsetMinutes);
  if (window === null) {
    // Malformed date — the route validates this, but defend in depth.
    return { created: 0 };
  }

  const campaigns = (await prisma.campaign.findMany({
    // Communities (owning brand orgType === COMMUNITY) are metrics-only — you
    // can't post videos "for" a community, so they must never generate postable
    // daily rows. Keep own (brandId null) + partnered-brand campaigns.
    // isMaster campaigns are admin group TEMPLATES (excluded from GET
    // /api/campaigns) — posts tied to them render as "uncategorized".
    where: {
      userId,
      isMaster: false,
      archivedAt: null,
      OR: [
        { brandId: null },
        { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } },
      ],
    },
    select: {
      id: true,
      dailyVideos: true,
      createdAt: true,
      masterCampaignId: true,
    },
  })) as ActiveCampaign[];

  let eligible = campaigns.filter(
    (c) =>
      c.dailyVideos > 0 && isCampaignEligibleForDay(c.createdAt, window),
  );
  if (eligible.length === 0) return { created: 0 };

  // ⛳ THE ACCOUNTS GATE, PER CAMPAIGN (owner, 2026-08-14) — the root-cause
  // half of the fix; see lib/posts/require-linked-account-campaign.ts for the
  // whole-user version this complements at the creation routes.
  //
  // THIS is what stops the specific bug that motivated both: production held
  // 1,334 overdue ScheduledPost rows with no video and no PostTarget — empty
  // planner shells generated, day after day, for a campaign nothing was ever
  // connected to. A campaign with `dailyVideos > 0` but zero LIVE linked
  // accounts must generate ZERO shell rows here. Do not relax this back to
  // "any active campaign" — accumulating unfillable rows forever is exactly
  // the bug this filter exists to stop, and it is invisible in the moment
  // (each row alone looks harmless) which is why it went unnoticed this long.
  const linkedAccountCampaignIds = new Set(
    (
      await prisma.connectedAccount.findMany({
        where: {
          userId,
          disconnectedAt: null,
          campaignId: { in: eligible.map((c) => c.id) },
        },
        select: { campaignId: true },
        distinct: ["campaignId"],
      })
    )
      .map((a) => a.campaignId)
      .filter((id): id is string => id !== null),
  );
  eligible = eligible.filter((c) => linkedAccountCampaignIds.has(c.id));
  if (eligible.length === 0) return { created: 0 };

  // Hygiene: legacy empty shells tied to isMaster templates (created before
  // isMaster was excluded). Soft-cancel so they vanish from the planner.
  await prisma.scheduledPost.updateMany({
    where: {
      userId,
      status: "SCHEDULED",
      videoId: null,
      targets: { none: {} },
      creativePhase: "NOT_STARTED",
      description: "",
      campaign: { isMaster: true },
    },
    data: { status: "CANCELLED" },
  });

  // Sync stale replica dailyVideos from the linked master (e.g. Phrasely master
  // raised to 6/day but the creator copy still reads 2 from join time).
  const masterIds = [
    ...new Set(
      eligible
        .map((c) => c.masterCampaignId)
        .filter((id): id is string => id !== null),
    ),
  ];
  if (masterIds.length > 0) {
    const masters = await prisma.campaign.findMany({
      where: { id: { in: masterIds } },
      select: { id: true, dailyVideos: true },
    });
    const masterDaily = new Map(masters.map((m) => [m.id, m.dailyVideos]));
    eligible = await Promise.all(
      eligible.map(async (campaign) => {
        if (!campaign.masterCampaignId) return campaign;
        const masterDv = masterDaily.get(campaign.masterCampaignId);
        if (masterDv === undefined || masterDv === campaign.dailyVideos) {
          return campaign;
        }
        await prisma.campaign.update({
          where: { id: campaign.id },
          data: { dailyVideos: masterDv },
        });
        return { ...campaign, dailyVideos: masterDv };
      }),
    );
    eligible = eligible.filter(
      (c) =>
        c.dailyVideos > 0 && isCampaignEligibleForDay(c.createdAt, window),
    );
    if (eligible.length === 0) return { created: 0 };
  }

  // Run the count-then-create inside a transaction, re-counting INSIDE so two
  // concurrent tab loads see each other's writes and the double-creation
  // window shrinks. Minor over-creation is acceptable; we don't lock harder.
  const created = await prisma.$transaction(async (tx) => {
    let total = 0;
    const offsetBase = Date.now() % 1_000_000;

    for (const campaign of eligible) {
      // Today's slot occupancy: ANY real row (any status/phase) in the window
      // counts so a filled-or-posted slot never re-grows the deficit.
      const todayCount = await tx.scheduledPost.count({
        where: {
          userId,
          campaignId: campaign.id,
          scheduledAt: { gte: window.startUtc, lt: window.endUtc },
        },
      });
      const deficit = Math.max(0, campaign.dailyVideos - todayCount);
      if (deficit === 0) continue;

      // Anti-runaway: if accumulated EMPTY unfilled drafts already hit the
      // cap, create nothing for this campaign today.
      const unfilledCount = await tx.scheduledPost.count({
        where: {
          userId,
          campaignId: campaign.id,
          videoId: null,
          targets: { none: {} },
          // Only LIVE unfilled drafts count toward the anti-runaway cap.
          // Dismissed auto-shells are soft-cancelled (status → CANCELLED, a
          // terminal state) while keeping videoId=null + no targets, so without
          // this predicate they'd match forever and permanently freeze daily
          // generation once ≥ MAX_UNFILLED_AUTO_ROWS accumulate. Excluding them
          // restores the documented "delete/dismiss to recover" path.
          status: { not: "CANCELLED" },
        },
      });
      if (unfilledCount >= runwayRows) continue;

      // Never let the day's fill push total empty drafts past the cap.
      const room = runwayRows - unfilledCount;
      const toCreate = Math.min(deficit, room);
      if (toCreate <= 0) continue;

      const rows: DraftRowInput[] = [];
      for (let slot = 0; slot < toCreate; slot++) {
        const scheduledAt = slotScheduledAtUtc(
          today,
          // Number new rows into the UNFILLED remainder of the day, not from 0.
          // An incremental same-day fill (deficit>0 with todayCount>0, e.g. a
          // mid-day dailyVideos raise or a deleted row) must not restart at
          // 09:00 and clone an existing slot — mirrors script-drop's
          // `droppedToday + slot`.
          todayCount + slot,
          campaign.dailyVideos,
          tzOffsetMinutes,
        );
        if (scheduledAt === null) continue;
        rows.push({
          userId,
          campaignId: campaign.id,
          description: "",
          scheduledAt,
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          // Approval is opt-out — same default, same reasoning, as
          // POST /api/posts/draft. These placeholder rows open in the SAME
          // slide-out, and its toggle reads the persisted column, so leaving
          // this null would render the control OFF on every auto-created
          // planner row while the "+"-created ones read ON. Inert until the row
          // has targets (it has none here) and on brand-managed campaigns.
          creatorRequireApproval: true,
          // Distinct sortOrder per row so they don't collide; mirrors the
          // POST /api/posts/draft offset convention (INITIAL_TOP + small offset).
          // `total` makes the offset unique across campaigns within this call.
          sortOrder: INITIAL_TOP_SORT_ORDER + offsetBase + total + slot,
        });
      }

      if (rows.length > 0) {
        // Shared scheduling layer (lib/scheduling/create.ts) — batch variant.
        // Videoless, targetless, no publish job.
        //
        // ⚠️ NOTE for the credits implementer: this path is reached from a
        // WORKER CRON as well as from the client. `runDailyDiscordDigest` →
        // `prepareCreatorForDigest` calls it, so a naive "a row costs a
        // credit" rule would start charging users from a Discord digest.
        await createScheduledPostRows(
          {
            origin: "PLANNER_DAILY_ROWS",
            userId,
            campaignId: campaign.id,
            hasVideo: false,
            hasTargets: false,
            willPublish: false,
          },
          () => tx.scheduledPost.createMany({ data: rows }),
        );
        total += rows.length;
      }
    }

    return total;
  });

  return { created };
}
