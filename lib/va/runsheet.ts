/**
 * lib/va/runsheet.ts — the MONEY-FREE VA posting runsheet read model
 * (ultra-workflow-v2.md §3 Phase 2 / §4a).
 *
 * `getVaRunsheet` loads the acting VA's per-post warmup tasks (VaWarmupTask)
 * for ONE local day and projects them into a flat, chronological runsheet the
 * /va/today List + Agenda both render. Each row names the exact Chrome profile
 * ({Student}-{Brand}, §2.1), the VPN region, and the IG/TikTok @handles to
 * scroll — everything a warmup needs, and NOTHING money-related.
 *
 * IDOR (HARD CONSTRAINT): the query is DOUBLE-scoped — `vaUserId` (stamped on
 * the task at mint = the assigned VA) AND `scheduledPost.userId ∈ creatorIds`
 * (the creators requireVa resolved for this VA). A stale assignment can never
 * leak another creator's task. `creatorIds.length === 0` → empty runsheet.
 *
 * MONEY-FREE by construction: the select reaches platform + username (warmup is
 * impossible without the account) but NEVER a token, account id beyond need,
 * follower count, pay/CPM, or any Stripe field — deliberately NOT the shared
 * `VIEWER_POST_SELECT` (which strips accounts), a dedicated VA-only select.
 */
import { prisma } from "@/lib/prisma";
import { deriveChromeProfileName } from "@/lib/va/profile-name";
import { VA_MIN_GAP } from "@/lib/va/schedule/types";
import { NON_PUBLISHABLE_WARMUP_POST_STATUSES } from "@/lib/va/warmup-shared";
import {
  instantToLocal,
  localMinToUtc,
  startOfLocalDayUtc,
  addCalendarDays,
} from "@/lib/va/schedule/tz";

const MS_PER_MIN = 60_000;
const DEFAULT_TIMEZONE = "America/Los_Angeles";

export type RunsheetTaskKind = "PRE" | "POST";
export type RunsheetTaskStatus = "PENDING" | "DONE" | "MISSED";

export interface RunsheetPlatformHandle {
  readonly platform: "INSTAGRAM" | "TIKTOK";
  readonly handle: string;
}

/** One warmup task (PRE or POST) as rendered on the runsheet. */
export interface RunsheetRow {
  readonly taskId: string;
  readonly kind: RunsheetTaskKind;
  readonly status: RunsheetTaskStatus;
  /** True once a VA has claimed (stamped claimedAt) but not yet completed. */
  readonly claimed: boolean;
  readonly windowStart: string;
  readonly windowEnd: string;
  /** The scheduled post the task belongs to (also the deep-link anchor). */
  readonly postId: string;
  /** The publish moment (informational — publishing is automatic). */
  readonly scheduledAt: string;
  readonly creator: { readonly id: string; readonly name: string | null };
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly brandName: string | null;
  };
  readonly chromeProfileName: string;
  readonly vpnRegion: string | null;
  readonly platformHandles: readonly RunsheetPlatformHandle[];
  /** True when a DIFFERENT post's warmup falls within VA_MIN_GAP of this one. */
  readonly tightSpacing: boolean;
}

export interface RunsheetLunch {
  readonly start: string;
  readonly end: string;
}

export interface VaRunsheet {
  /** The local calendar day this runsheet covers (ISO of its UTC start). */
  readonly dayStart: string;
  readonly timezone: string;
  /** Lunch/break windows (UTC instants) for the List's lunch divider. */
  readonly lunch: readonly RunsheetLunch[];
  readonly rows: readonly RunsheetRow[];
}

interface ParsedBreak {
  readonly startMin: number;
  readonly endMin: number;
}

/** "HH:MM" → minutes-from-midnight, or null when malformed. */
function hhmmToMin(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Extract the VA's lunch/break windows from the raw workingHours JSON. */
function parseBreaks(workingHours: unknown): ParsedBreak[] {
  if (!workingHours || typeof workingHours !== "object") return [];
  const breaks = (workingHours as { breaks?: unknown }).breaks;
  if (!Array.isArray(breaks)) return [];
  const out: ParsedBreak[] = [];
  for (const b of breaks) {
    if (!b || typeof b !== "object") continue;
    const startMin = hhmmToMin((b as { start?: unknown }).start);
    const endMin = hhmmToMin((b as { end?: unknown }).end);
    if (startMin === null || endMin === null || startMin >= endMin) continue;
    out.push({ startMin, endMin });
  }
  return out;
}

/** Dedupe IG/TikTok accounts to `{platform, handle}` (mirrors warmup-reminder). */
function dedupeHandles(
  targets: { connectedAccount: { platform: string; username: string } | null }[],
): RunsheetPlatformHandle[] {
  const seen = new Set<string>();
  const out: RunsheetPlatformHandle[] = [];
  for (const t of targets) {
    const a = t.connectedAccount;
    if (!a) continue;
    if (a.platform !== "INSTAGRAM" && a.platform !== "TIKTOK") continue;
    const key = `${a.platform}:${a.username}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ platform: a.platform, handle: a.username });
  }
  return out;
}

/**
 * Load the VA's runsheet for the local day containing `date`.
 *
 * @param vaUserId    the acting VA (from requireVa)
 * @param creatorIds  the VA's assignment-scoped creators (from requireVa)
 * @param date        any instant inside the target local day (default: now)
 */
export async function getVaRunsheet(
  vaUserId: string,
  creatorIds: readonly string[],
  date: Date = new Date(),
): Promise<VaRunsheet> {
  const profile = await prisma.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true, workingHours: true },
  });
  const timezone = profile?.timezone ?? DEFAULT_TIMEZONE;

  // Local-day boundaries → UTC instants (DST-correct via the schedule tz math).
  // Use the gap-TOLERANT day-boundary helper: in zones whose clocks jump at
  // local midnight the throwing localMinToUtc(…, 0, …) would 500 the runsheet.
  const { cal } = instantToLocal(date, timezone);
  const dayStart = startOfLocalDayUtc(cal, timezone);
  const dayEnd = startOfLocalDayUtc(addCalendarDays(cal, 1), timezone);

  const lunch: RunsheetLunch[] = parseBreaks(profile?.workingHours).map((b) => ({
    start: localMinToUtc(cal, b.startMin, timezone).toISOString(),
    end: localMinToUtc(cal, b.endMin, timezone).toISOString(),
  }));

  const rows = await loadWarmupRows(vaUserId, creatorIds, dayStart, dayEnd);
  return { dayStart: dayStart.toISOString(), timezone, lunch, rows };
}

/** Options for the rolling-window calendar-feed read. */
export interface WarmupEventsOptions {
  /** Any instant inside the first local day of the window (default: now). */
  readonly fromDate?: Date;
  /** Number of local calendar days to span forward (default: 14). */
  readonly days?: number;
}

/** Default rolling-feed horizon — two weeks of warmups (§4b). */
export const DEFAULT_CALENDAR_DAYS = 14;

/**
 * Load the VA's warmup tasks across a ROLLING WINDOW (today..+`days`) for the
 * subscribable calendar feed (§4b). Reuses the EXACT money-free select + row
 * projection as `getVaRunsheet` (one widened query, NOT N day-reads), so the
 * feed is scoped identically to the runsheet. The lunch/tightSpacing metadata a
 * calendar does not need is skipped.
 *
 * @param vaUserId    the acting VA
 * @param creatorIds  the VA's assignment-scoped creators (from resolveVaCreatorIds)
 */
export async function getVaWarmupEvents(
  vaUserId: string,
  creatorIds: readonly string[],
  options: WarmupEventsOptions = {},
): Promise<readonly RunsheetRow[]> {
  const days = options.days ?? DEFAULT_CALENDAR_DAYS;
  const from = options.fromDate ?? new Date();

  const profile = await prisma.vaProfile.findUnique({
    where: { vaUserId },
    select: { timezone: true },
  });
  const timezone = profile?.timezone ?? DEFAULT_TIMEZONE;

  // Gap-tolerant day boundaries (see getVaRunsheet) so the ICS feed never 500s
  // on a spring-forward-at-midnight zone.
  const { cal } = instantToLocal(from, timezone);
  const windowStart = startOfLocalDayUtc(cal, timezone);
  const windowEnd = startOfLocalDayUtc(addCalendarDays(cal, days), timezone);

  return loadWarmupRows(vaUserId, creatorIds, windowStart, windowEnd);
}

/**
 * Shared money-free task read → RunsheetRow[] over an arbitrary UTC window.
 * `windowStart` inclusive, `windowEnd` exclusive. Empty `creatorIds`
 * short-circuits WITHOUT touching the task/assignment tables (IDOR guard).
 */
async function loadWarmupRows(
  vaUserId: string,
  creatorIds: readonly string[],
  windowStart: Date,
  windowEnd: Date,
): Promise<RunsheetRow[]> {
  if (creatorIds.length === 0) return [];

  // Per-creator VPN region (VaAssignment has no post relation — join in app).
  const assignments = await prisma.vaAssignment.findMany({
    where: { vaUserId, creatorUserId: { in: [...creatorIds] } },
    select: { creatorUserId: true, vpnRegion: true },
  });
  const vpnByCreator = new Map<string, string | null>(
    assignments.map((a) => [a.creatorUserId, a.vpnRegion]),
  );

  const tasks = await prisma.vaWarmupTask.findMany({
    where: {
      vaUserId,
      // DOUBLE-scope (IDOR) AND dead-post exclusion: a CANCELLED/REJECTED/FAILED
      // post never goes live, so its warmup is not actionable work — drop it from
      // the runsheet + calendar feed. Shares NON_PUBLISHABLE_WARMUP_POST_STATUSES
      // with the missed-sweep so the two read paths can never diverge (the sweep
      // already excludes these; the runsheet previously did not).
      scheduledPost: {
        userId: { in: [...creatorIds] },
        status: { notIn: [...NON_PUBLISHABLE_WARMUP_POST_STATUSES] },
      },
      windowStart: { gte: windowStart, lt: windowEnd },
    },
    select: {
      id: true,
      kind: true,
      status: true,
      claimedAt: true,
      windowStart: true,
      windowEnd: true,
      scheduledPost: {
        select: {
          id: true,
          scheduledAt: true,
          userId: true,
          user: { select: { id: true, name: true } },
          campaign: {
            select: {
              id: true,
              name: true,
              color: true,
              brand: { select: { brandName: true } },
            },
          },
          targets: {
            select: {
              connectedAccount: { select: { platform: true, username: true } },
            },
          },
        },
      },
    },
    orderBy: [{ windowStart: "asc" }],
  });

  // Tight-spacing: a task is tight when ANOTHER post's warmup window opens
  // within VA_MIN_GAP. Comparing across posts avoids flagging a post's own
  // PRE/POST pair (which is intentionally < VA_MIN_GAP apart).
  const gapMs = VA_MIN_GAP * MS_PER_MIN;
  const starts = tasks.map((t) => ({
    postId: t.scheduledPost.id,
    startMs: t.windowStart.getTime(),
  }));

  return tasks.map((t) => {
    const post = t.scheduledPost;
    const startMs = t.windowStart.getTime();
    const tight = starts.some(
      (o) => o.postId !== post.id && Math.abs(o.startMs - startMs) < gapMs,
    );
    const brandName = post.campaign?.brand?.brandName ?? null;
    const platformHandles = dedupeHandles(post.targets);
    const chromeProfileName = deriveChromeProfileName({
      creatorFirstName: post.user.name,
      // Fallback identity when the creator name is missing OR email-shaped.
      handle: platformHandles[0]?.handle,
      brandName: brandName ?? post.campaign?.name,
    });
    return {
      taskId: t.id,
      kind: t.kind === "POST" ? "POST" : "PRE",
      status:
        t.status === "DONE" ? "DONE" : t.status === "MISSED" ? "MISSED" : "PENDING",
      claimed: t.claimedAt !== null,
      windowStart: t.windowStart.toISOString(),
      windowEnd: t.windowEnd.toISOString(),
      postId: post.id,
      scheduledAt: post.scheduledAt.toISOString(),
      creator: { id: post.user.id, name: post.user.name },
      campaign: {
        id: post.campaign?.id ?? "",
        name: post.campaign?.name ?? "Scheduled post",
        color: post.campaign?.color ?? "#6366f1",
        brandName,
      },
      chromeProfileName,
      vpnRegion: vpnByCreator.get(post.userId) ?? null,
      platformHandles,
      tightSpacing: tight,
    };
  });
}
