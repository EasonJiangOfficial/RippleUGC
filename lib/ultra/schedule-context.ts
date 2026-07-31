/**
 * lib/ultra/schedule-context.ts — DB-side loader for the ULTRA VA scheduler.
 *
 * Given a brand-approved ScheduledPost, assemble the RICH inputs the pure
 * grid+fill scheduler (`@/lib/va/schedule`) needs:
 *   - the assigned VA's shift profile (VaShiftProfile),
 *   - the VA-global roster of active brand campaigns (CampaignSlot[]),
 *   - the VA-global already-placed post times (stagger pool), and
 *   - the last post on THIS campaign's account (same-account gap).
 *
 * Modeled on worker/index.ts:loadVaDriveScheduleContext but living in `lib/`
 * (never import worker code into the Next.js app) and producing the Inc-1 rich
 * inputs rather than the flat drive VaWorkingHours. Prisma READS only — no
 * writes, no side effects. The dispatch choke point (lib/ultra/dispatch.ts)
 * feeds this into buildDayGrids + onBrandApproval.
 *
 * SCOPE: approval→dispatch path only. The worker drive-flow context loader is
 * untouched (deferred to Inc 5).
 */

import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  MANAGED_CREATOR_WHERE,
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
} from "@/lib/va/managed-creator";
import {
  instantToLocal,
  localMinToUtc,
  DEFAULT_INTERVAL,
  VA_MIN_GAP,
  WARMUP_PRE,
  WARMUP_POST,
  type CampaignSlot,
  type VaShiftProfile,
} from "@/lib/va/schedule";

/** Statuses that occupy a VA-global slot (stagger pool). */
const OCCUPYING_STATUSES = ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"] as const;
/** Statuses counted as a prior post on the same campaign account. */
const PRIOR_POST_STATUSES = [
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
] as const;

const DEFAULT_TIMEZONE = "America/Los_Angeles";
const DEFAULT_SHIFT_START_MIN = 9 * 60; // 09:00
const DEFAULT_SHIFT_END_MIN = 17 * 60; // 17:00

/**
 * The fully-resolved scheduling context for one brand-approved post — the exact
 * plain inputs `buildDayGrids` + `onBrandApproval` consume.
 */
export interface UltraScheduleContext {
  /** The assigned VA (User.id) — owner of the warmup tasks/reminders. */
  readonly vaUserId: string;
  /** Per-student VPN region for the Chrome profile (nullable). */
  readonly vpnRegion: string | null;
  /** The creator (post.userId). */
  readonly creatorUserId: string;
  /** The post's campaign (non-null — dispatch requires a campaign). */
  readonly campaignId: string;
  /** The VA's shift profile (timezone + window + gap + warmup lead). */
  readonly profile: VaShiftProfile;
  /** Active brand campaigns across the VA's whole roster. */
  readonly campaigns: readonly CampaignSlot[];
  /** VA-global placed post times today (excludes the post being dispatched). */
  readonly placedTimesUtc: readonly Date[];
  /** Most recent prior post on THIS campaign's account, or null. */
  readonly lastPostOnAccountUtc: Date | null;
}

/** HH:MM (24h). */
const HHMM = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "expected HH:MM");

const workingHoursSchema = z
  .object({
    start: HHMM,
    end: HHMM,
    breaks: z
      .array(z.object({ start: HHMM, end: HHMM }))
      .optional()
      .default([]),
    prePostScrollMin: z.number().int().positive().optional(),
    postPostScrollMin: z.number().int().positive().optional(),
  })
  .refine((d) => hhmmToMin(d.start) < hhmmToMin(d.end), {
    message: "shift start must precede shift end",
  });

function hhmmToMin(value: string): number {
  const [h, m] = value.split(":");
  return Number(h) * 60 + Number(m);
}

/**
 * Build the VaShiftProfile from a PRESENT VaProfile row (the caller — see
 * loadUltraScheduleContext — requires the row and throws when it is missing, so
 * a VA with no profile is never silently scheduled on default hours).
 *
 * `workingHours: null` is the ONLY allowed fallback: a configured VA that
 * intentionally uses the global/default 09:00–17:00 shift (warmup PRE 10 /
 * POST 5). A PRESENT-but-MALFORMED `workingHours` JSON (bad shape, start >= end,
 * or an out-of-range HH:MM like "25:00") is a real misconfiguration and THROWS
 * rather than falling back — dispatch catches it → admin alert + the post stays
 * PENDING_APPROVAL for config repair.
 */
export function buildShiftProfile(row: {
  timezone: string;
  workingHours: unknown;
}): VaShiftProfile {
  const timezone = row.timezone ?? DEFAULT_TIMEZONE;

  // Only null → default hours. Do NOT default on a malformed value.
  if (row.workingHours == null) {
    return {
      timezone,
      shiftStartMin: DEFAULT_SHIFT_START_MIN,
      shiftEndMin: DEFAULT_SHIFT_END_MIN,
      breaks: [],
      vaMinGapMin: VA_MIN_GAP,
      warmupPreMin: WARMUP_PRE,
      warmupPostMin: WARMUP_POST,
    };
  }

  const parsed = workingHoursSchema.safeParse(row.workingHours);
  if (!parsed.success) {
    throw new Error(
      `malformed VaProfile.workingHours: ${parsed.error.issues
        .map((i) => i.message)
        .join("; ")}`,
    );
  }

  const wh = parsed.data;
  return {
    timezone,
    shiftStartMin: hhmmToMin(wh.start),
    shiftEndMin: hhmmToMin(wh.end),
    breaks: wh.breaks.map((b) => ({
      startMin: hhmmToMin(b.start),
      endMin: hhmmToMin(b.end),
    })),
    vaMinGapMin: VA_MIN_GAP,
    warmupPreMin: wh.prePostScrollMin ?? WARMUP_PRE,
    warmupPostMin: wh.postPostScrollMin ?? WARMUP_POST,
  };
}

/**
 * A Prisma client OR an interactive-transaction client — both expose the model
 * delegates this loader uses, so the roster helper can run inside a Serializable
 * `$transaction` (VaAssignment create guard) or standalone (dailyVideos edit).
 */
export type PrismaClientOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * The VA-global roster of active brand campaigns → `CampaignSlot[]`, built the
 * ONE way the scheduler expects. This is the EXACT query + mapping
 * `loadUltraScheduleContext` uses, extracted so the admin capacity guard
 * (Inc 5) computes over the same roster dispatch will — admin preview ==
 * dispatch reality.
 *
 * FAIL-CLOSED brand filter: `brandId` set + `brand.orgType != COMMUNITY` +
 * `dailyVideos > 0` (community/personal campaigns never occupy a VA grid).
 */
/**
 * Serialize per-VA slot selection with a Postgres transaction-scoped advisory
 * lock keyed on the VA that manages `creatorUserId`. MUST be the FIRST statement
 * inside a `$transaction` that then reads the placed pool and creates/claims the
 * row, so a concurrent create/dispatch for the SAME VA queues behind us and
 * re-reads our committed slot — closing the non-atomic read→pick→write race that
 * let two overlapping requests pick the SAME grid slot. Auto-released at
 * COMMIT/ROLLBACK.
 *
 * Best-effort by design: a `tx` without `$executeRaw` (the lighter unit mocks)
 * skips the lock — on real Postgres the advisory lock is the primary guard, and
 * the partial-unique index on (campaignId, scheduledAt) + P2002 re-snap retry
 * remain the DB-level backstop. A creator with no VA assigned no-ops (the
 * caller's context loader surfaces that misconfig).
 */
export async function acquireVaSlotLockForCreator(
  tx: PrismaClientOrTx,
  creatorUserId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") return;
  const assignment = await tx.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) return;
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ultra-va-slot:${assignment.vaUserId}`}, 0))`,
  );
}

export async function loadVaRosterCampaignSlots(
  managedCreatorIds: readonly string[],
  client: PrismaClientOrTx = prisma,
): Promise<CampaignSlot[]> {
  if (managedCreatorIds.length === 0) return [];
  const rows = await client.campaign.findMany({
    where: {
      userId: { in: [...managedCreatorIds] },
      archivedAt: null,
      // PRODUCT MODEL (owner): a managed creator's posts are ALL VA-managed —
      // the roster grid is built from every active campaign of the roster's
      // creators (own / community / brand alike). The old brand filter
      // (`brandId != null` + non-COMMUNITY brand) is retired.
      //
      // Membership, not plan (spec Q17 deleted ULTRA; see
      // lib/va/managed-creator.ts). Still a pure DB join — `VaAssignment
      // .creatorUserId` is @unique, so this is a relational EXISTS, exactly as
      // cheap as the `user.plan` equality it replaced. Redundant with
      // `userId: { in: managedCreatorIds }` above by construction, and kept for
      // the same defense-in-depth reason: a creator taken OFF the roster
      // contributes no grid slots even if a caller passes a stale id set.
      user: MANAGED_CREATOR_WHERE,
      dailyVideos: { gt: 0 },
    },
    select: {
      id: true,
      userId: true,
      dailyVideos: true,
      postIntervalMin: true,
      // Entitlement half of the gate — see the filter below.
      user: { select: MANAGED_FULFILMENT_SELECT },
    },
  });
  // ENTITLEMENT HALF OF THE GATE. The `where` narrows by ROSTER only, because
  // `effectivePlan` is not expressible as a Prisma filter (it upgrades a FREE
  // row with a live trial to MAX, and re-encoding the lapse rule in SQL would
  // duplicate it). A creator whose plan lapsed contributes NO grid slots, so the
  // VA grid stops allocating their capacity — while their VaAssignment row and
  // their campaigns are left completely untouched.
  return rows
    .filter((c) => isVaManagedFulfilmentActive(c.user))
    .map((c) => ({
    campaignId: c.id,
    creatorId: c.userId,
    dailyVideos: c.dailyVideos,
    intervalMin: c.postIntervalMin ?? DEFAULT_INTERVAL,
    // accountKey ≈ campaign per §2.0 (brand ≈ account).
    accountKey: c.id,
  }));
}

/** Local-midnight (VA tz) as a UTC instant — the VA-global "today" boundary. */
function computeDayStartUtc(now: Date, timezone: string): Date {
  const { cal } = instantToLocal(now, timezone);
  try {
    return localMinToUtc(cal, 0, timezone);
  } catch {
    // Midnight is a spring-forward gap (extremely rare) — use 01:00 local.
    return localMinToUtc(cal, 60, timezone);
  }
}

/**
 * Load the scheduling context for a brand-approved post.
 *
 * @throws Error when the post is missing, has no campaign, the creator has no VA
 *         assigned, the assigned VA has no VaProfile row, or that profile's
 *         workingHours JSON is malformed — all real misconfigurations the caller
 *         surfaces as an admin alert (never a silent bad schedule).
 */
export async function loadUltraScheduleContext(
  postId: string,
  now: Date = new Date(),
  client: PrismaClientOrTx = prisma,
): Promise<UltraScheduleContext> {
  const post = await client.scheduledPost.findUnique({
    where: { id: postId },
    select: { id: true, userId: true, campaignId: true },
  });
  if (!post) {
    throw new Error(`loadUltraScheduleContext: post ${postId} not found`);
  }
  if (!post.campaignId) {
    throw new Error(
      `loadUltraScheduleContext: post ${postId} has no campaign — cannot schedule`,
    );
  }

  const assignment = await client.vaAssignment.findUnique({
    where: { creatorUserId: post.userId },
    select: { vaUserId: true, vpnRegion: true },
  });
  if (!assignment) {
    throw new Error(
      `loadUltraScheduleContext: creator ${post.userId} has no VA assigned`,
    );
  }
  const { vaUserId, vpnRegion } = assignment;

  // The VA's whole managed roster (2–3 creators). Includes this creator.
  const managed = await client.vaAssignment.findMany({
    where: { vaUserId },
    select: { creatorUserId: true },
  });
  const managedCreatorIds = managed.map((m) => m.creatorUserId);

  // REQUIRE the VaProfile row — a missing row is a real misconfiguration, not a
  // cue to schedule on silent default hours. Dispatch catches this throw → admin
  // alert + the post stays PENDING_APPROVAL for config repair.
  const vaProfileRow = await client.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true, workingHours: true },
  });
  if (vaProfileRow == null) {
    throw new Error(
      `loadUltraScheduleContext: VA ${vaUserId} has no VaProfile row — cannot schedule (config repair needed)`,
    );
  }
  const profile = buildShiftProfile(vaProfileRow);

  // Active brand campaigns across the VA's roster → CampaignSlot[] (shared query
  // so the admin capacity guard sees the same roster). The campaignOccupied vs
  // vaGlobalScheduled split is Inc 5b.
  const campaigns = await loadVaRosterCampaignSlots(managedCreatorIds, client);

  // VA-global placed pool for the stagger check — today onward, excluding the
  // post being dispatched so it never collides with itself.
  const dayStartUtc = computeDayStartUtc(now, profile.timezone);
  const placedRows = await client.scheduledPost.findMany({
    where: {
      userId: { in: managedCreatorIds },
      status: { in: [...OCCUPYING_STATUSES] },
      scheduledAt: { gte: dayStartUtc },
      id: { not: postId },
    },
    select: { scheduledAt: true },
  });
  const placedTimesUtc = placedRows.map((r) => r.scheduledAt);

  // Most recent prior post on THIS campaign's account (same-account 120-min gap).
  const lastRow = await client.scheduledPost.findFirst({
    where: {
      campaignId: post.campaignId,
      id: { not: postId },
      scheduledAt: { lt: now },
      status: { in: [...PRIOR_POST_STATUSES] },
    },
    orderBy: { scheduledAt: "desc" },
    select: { scheduledAt: true },
  });
  const lastPostOnAccountUtc = lastRow?.scheduledAt ?? null;

  return {
    vaUserId,
    vpnRegion,
    creatorUserId: post.userId,
    campaignId: post.campaignId,
    profile,
    campaigns,
    placedTimesUtc,
    lastPostOnAccountUtc,
  };
}

/**
 * The subset of {@link UltraScheduleContext} the CREATE-time snap (Inc 5b) needs
 * — no post row exists yet, so this is keyed by (creatorUserId, campaignId)
 * rather than a postId. Prisma READS only.
 */
export interface UltraSnapContext {
  /** The assigned VA (User.id) — the advisory-lock key AND the owner of the
   *  PRE/POST warmup tasks the non-approval create path mints (Inc 9 fix). */
  readonly vaUserId: string;
  readonly profile: VaShiftProfile;
  readonly campaigns: readonly CampaignSlot[];
  readonly placedTimesUtc: readonly Date[];
  readonly lastPostOnAccountUtc: Date | null;
}

/**
 * Load the grid-scheduling context for a post that does NOT exist yet (manual
 * create / Drive batch import). Mirrors {@link loadUltraScheduleContext}'s reads
 * but takes the campaign + creator directly.
 *
 * @throws Error when the creator has no VA assigned or the VA has no VaProfile
 *         row — the snap caller catches this and falls back to the requested
 *         time (a brand-held post gets its real slot at VA approval anyway).
 */
export async function loadUltraSnapContext(
  creatorUserId: string,
  campaignId: string,
  now: Date = new Date(),
  client: PrismaClientOrTx = prisma,
): Promise<UltraSnapContext> {
  const assignment = await client.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) {
    throw new Error(
      `loadUltraSnapContext: creator ${creatorUserId} has no VA assigned`,
    );
  }
  const { vaUserId } = assignment;

  const managed = await client.vaAssignment.findMany({
    where: { vaUserId },
    select: { creatorUserId: true },
  });
  const managedCreatorIds = managed.map((m) => m.creatorUserId);

  const vaProfileRow = await client.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true, workingHours: true },
  });
  if (vaProfileRow == null) {
    throw new Error(
      `loadUltraSnapContext: VA ${vaUserId} has no VaProfile row — cannot snap`,
    );
  }
  const profile = buildShiftProfile(vaProfileRow);

  const campaigns = await loadVaRosterCampaignSlots(managedCreatorIds, client);

  const dayStartUtc = computeDayStartUtc(now, profile.timezone);
  const placedRows = await client.scheduledPost.findMany({
    where: {
      userId: { in: managedCreatorIds },
      status: { in: [...OCCUPYING_STATUSES] },
      scheduledAt: { gte: dayStartUtc },
    },
    select: { scheduledAt: true },
  });
  const placedTimesUtc = placedRows.map((r) => r.scheduledAt);

  const lastRow = await client.scheduledPost.findFirst({
    where: {
      campaignId,
      scheduledAt: { lt: now },
      status: { in: [...PRIOR_POST_STATUSES] },
    },
    orderBy: { scheduledAt: "desc" },
    select: { scheduledAt: true },
  });
  const lastPostOnAccountUtc = lastRow?.scheduledAt ?? null;

  return { vaUserId, profile, campaigns, placedTimesUtc, lastPostOnAccountUtc };
}
