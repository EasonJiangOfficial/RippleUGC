/**
 * Daily placeholder-row generation for the planner table.
 *
 * The user-visible goal: a creator who has set `Campaign.dailyVideos = 3`
 * should see THREE empty rows PER DAY in the NOT_STARTED section — and those
 * empty rows ACCUMULATE. If the creator falls behind, yesterday's unfilled
 * slots stay on the table (a running "video debt"), oldest day on top, so the
 * backlog they owe is always visible. The owner's mental model: "3 rows at the
 * beginning of each day, and they keep adding."
 *
 * History — this helper was originally a TODAY-ONLY generator, then disabled
 * entirely in PR #173 ("drop template/placeholder rows"). It is now re-enabled
 * and reworked into the accumulating backlog described above.
 *
 * Implementation choice — CLIENT-SIDE placeholders (not persisted):
 *   - No nightly cron, no schema change.
 *   - Placeholders are recomputed every render from each campaign's
 *     dailyVideos minus the real rows that already occupy a slot on that
 *     local day (in the user's local timezone).
 *   - On click, the existing draft-creation flow runs — the placeholder is
 *     replaced by a real ScheduledPost.
 *
 * Backlog anchoring & bounds (both required so the table can't explode):
 *   - The backlog is ANCHORED at the campaign's `startDate` (createdAt): we
 *     never generate a placeholder for a day BEFORE the campaign existed, so a
 *     brand-new campaign shows no phantom debt.
 *   - `MAX_BACKLOG_DAYS` (default 14, env-overridable via PLANNER_BACKLOG_DAYS)
 *     caps how far back the window reaches from today.
 *   - `MAX_PLACEHOLDERS_PER_CAMPAIGN` (default 30) caps how many placeholder
 *     rows a single campaign can emit in one build; when truncating we keep the
 *     OLDEST days (the real backlog) and drop the newest overflow.
 *
 * Ordering: each placeholder carries a packed negative `sortOrder` (see
 * `placeholderSortOrder`) so the planner's existing `sortOrder DESC` sort
 * (grouping.ts) puts the OLDEST unfilled day at the TOP of NOT_STARTED, slot 0
 * first, and keeps every placeholder BELOW real rows.
 *
 * Placeholder ids follow the convention `placeholder:<campaignId>:<date>:<slot>`
 * so callers can cheaply test `isPlaceholderRow(id)` without inspecting the
 * post shape.
 *
 * Cross-phase counting is deliberate: once a creator fills a slot for a day,
 * that slot stays filled even after the post moves to FILMING / EDITING / … /
 * POSTED. A day's quota is about how many videos were committed that day; a
 * posted video still counts.
 */
import type { PlannerPost } from "./grouping";

/**
 * Maximum number of days back from `today` we will generate a backlog for.
 * Overridable via the PLANNER_BACKLOG_DAYS env var (parsed defensively).
 *
 * NOTE: `process.env.NEXT_PUBLIC_*` is the only env reliably available in the
 * browser bundle, but this constant is read once at module load and the helper
 * itself stays pure (it closes over the resolved number, not the env). Callers
 * that want a different bound can pass `maxBacklogDays` in the args.
 */
function resolveMaxBacklogDays(): number {
  const raw =
    typeof process !== "undefined"
      ? process.env?.PLANNER_BACKLOG_DAYS ??
        process.env?.NEXT_PUBLIC_PLANNER_BACKLOG_DAYS
      : undefined;
  const parsed = raw != null ? parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  return 14;
}

/** Default backlog window (days back from today). */
export const MAX_BACKLOG_DAYS = resolveMaxBacklogDays();

/**
 * Hard cap on placeholder rows emitted for a single campaign in one build.
 * Guards pathological combinations (e.g. dailyVideos=10 × 14 days = 140). When
 * the deficit exceeds this, the OLDEST days are kept and the newest overflow is
 * dropped.
 */
export const MAX_PLACEHOLDERS_PER_CAMPAIGN = 30;

/**
 * @deprecated Superseded by the accumulating-backlog model. Kept exported so
 * older imports don't break. The backlog window is now governed by
 * `MAX_BACKLOG_DAYS`, not this value.
 */
export const PLACEHOLDER_LOOKAHEAD_DAYS = 1;

/** Stable prefix so any code path can detect a placeholder cheaply. */
export const PLACEHOLDER_ID_PREFIX = "placeholder:";

/** Slot 9:00 AM local — matches POST /api/posts/draft's defaultScheduledAt. */
const PLACEHOLDER_HOUR = 9;

/** Milliseconds in one day — for stepping the backlog window. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Slots-per-day reserved for the sortOrder packing below. A day can never have
 * more than this many placeholder slots in practice (dailyVideos is small), so
 * this keeps each day's slots contiguous and strictly ordered.
 */
const SORT_SLOTS_PER_DAY = 1000;

/**
 * Large negative offset so EVERY placeholder sortOrder lands far below any real
 * row's sortOrder (real rows use small fractional-index integers around 0).
 * This guarantees placeholders render BELOW real rows in the NOT_STARTED
 * section's `sortOrder DESC` sort (see grouping.ts).
 */
const PLACEHOLDER_SORT_BASE = -1_000_000_000;

export interface PlaceholderCampaignTarget {
  /** Campaign id — flows through to the optimistic draft on click. */
  readonly id: string;
  /** Per-day video target. Zero or negative → no placeholders. */
  readonly dailyVideos: number;
  /**
   * The campaign's creation timestamp (Campaign.createdAt). Accepts a `Date`
   * or an ISO string; parsed defensively. This is the backlog ANCHOR — we
   * never generate a placeholder for a day before the campaign existed, so a
   * brand-new campaign shows no phantom debt. A missing/invalid value falls
   * back to `today` (so only today's quota is generated).
   */
  readonly startDate?: Date | string | null;
}

export interface PlaceholderArgs {
  /** Today's local-date string (YYYY-MM-DD) — the END of the backlog window. */
  readonly today: string;
  /** Campaigns to scan. Only those with dailyVideos > 0 produce placeholders. */
  readonly campaigns: ReadonlyArray<PlaceholderCampaignTarget>;
  /**
   * All real (non-placeholder) posts for the user, across EVERY creative
   * phase, in or around the backlog window. The function buckets them by
   * local day and only fills each day's deficit.
   *
   * Counting across all phases (not just NOT_STARTED) is deliberate — see the
   * file docstring. A posted video still occupies its slot for the day.
   */
  readonly existingPosts: ReadonlyArray<PlannerPost>;
  /**
   * @deprecated Old name for `existingPosts`. Still read as a fallback so
   * stale call sites keep compiling; prefer `existingPosts`.
   */
  readonly existingPostsForDay?: ReadonlyArray<PlannerPost>;
  /** Override the default backlog window (days back from today). */
  readonly maxBacklogDays?: number;
  /** Override the per-campaign placeholder cap. */
  readonly maxPerCampaign?: number;
}

/** True if `id` came from `buildPlaceholderRows`. */
export function isPlaceholderRow(id: string): boolean {
  return id.startsWith(PLACEHOLDER_ID_PREFIX);
}

/** Compose a placeholder id from its inputs (helps tests stay readable). */
export function makePlaceholderId(
  campaignId: string,
  date: string,
  slot: number,
): string {
  return `${PLACEHOLDER_ID_PREFIX}${campaignId}:${date}:${slot}`;
}

/**
 * Build the ISO timestamp for a placeholder's scheduledAt. Slot 0 is
 * 09:00 local; subsequent slots step every (12/dailyVideos) hours so
 * 3 videos/day land at 09:00, ~13:00, ~17:00 local — a reasonable
 * default that respects waking hours without crowding the morning.
 *
 * Because the Date is built from the day + slot in LOCAL time, an earlier day
 * always yields an earlier timestamp than a later day — so the planner's
 * existing scheduledAt sort puts the oldest debt at the top of NOT_STARTED.
 *
 * Returns an ISO string; we use the LOCAL timezone of the running browser when
 * constructing the Date so the displayed time matches the user's expectations.
 */
export function placeholderScheduledAt(
  date: string,
  slot: number,
  perDay: number,
): string {
  const [y, m, d] = date.split("-").map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date().toISOString();
  }
  // Spread slots across a ~12-hour creative window starting at 09:00 local.
  const stepHours = perDay > 1 ? 12 / perDay : 0;
  const hour = PLACEHOLDER_HOUR + Math.round(slot * stepHours);
  // Date(y, m-1, d, h) constructs in LOCAL time (intentional).
  const dt = new Date(y, m - 1, d, Math.min(hour, 23), 0, 0, 0);
  return dt.toISOString();
}

/**
 * Render-order key for a placeholder, packed so the planner's existing
 * `sortOrder DESC` sort (grouping.ts) surfaces the OLDEST unfilled day at the
 * TOP, slot 0 first within a day — and keeps every placeholder BELOW real rows.
 *
 * Construction: an older day has a smaller epoch-day count, so we negate it
 * (older → larger value → sorts higher under DESC). Slot is subtracted as a
 * minor term so slot 0 outranks slot 1 the same day. The whole thing is offset
 * by PLACEHOLDER_SORT_BASE so it sits far below real rows' near-zero sortOrders.
 *
 * Exported for unit testing and so the wiring layer can reason about ordering.
 */
export function placeholderSortOrder(date: string, slot: number): number {
  const day = parseLocalDay(date);
  const epochDays = day ? Math.floor(day.getTime() / MS_PER_DAY) : 0;
  // Older day (smaller epochDays) → larger (less negative) primary term.
  return PLACEHOLDER_SORT_BASE - epochDays * SORT_SLOTS_PER_DAY - slot;
}

/** Local-date string (YYYY-MM-DD) for a Date in the caller's timezone. */
function localDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse a YYYY-MM-DD string into a LOCAL midnight Date, or null if invalid. */
function parseLocalDay(date: string): Date | null {
  const [y, m, d] = date.split("-").map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

/** Matches a bare YYYY-MM-DD date (no time component). */
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Resolve a campaign's local START day (YYYY-MM-DD) from its `startDate`.
 * Falls back to `today` when missing/invalid so a campaign with no createdAt
 * only ever generates today's quota (never phantom backlog).
 *
 * A bare `YYYY-MM-DD` string is treated as a LOCAL day (not parsed via
 * `new Date()`, which would read it as UTC midnight and shift it a day back in
 * western timezones). Timestamps (ISO with a time/zone) and Date instances are
 * converted to the caller's local day.
 */
function resolveStartDay(
  startDate: Date | string | null | undefined,
  today: string,
): string {
  if (startDate == null) return today;
  if (typeof startDate === "string" && DATE_ONLY_RE.test(startDate)) {
    return startDate;
  }
  const d = startDate instanceof Date ? startDate : new Date(startDate);
  if (Number.isNaN(d.getTime())) return today;
  return localDateString(d);
}

/**
 * Generate accumulating-backlog placeholder rows for the NOT_STARTED section.
 *
 * For each campaign with dailyVideos > 0, we walk every local day D from
 * `max(localDay(startDate), today - MAX_BACKLOG_DAYS)` through `today`
 * (inclusive). Per day we emit `dailyVideos - realPostsThatDay` placeholders
 * (slots 0..need-1). Oldest day first, slot ascending — so the existing
 * scheduledAt sort surfaces the oldest debt at the top.
 *
 * Bounded by `MAX_BACKLOG_DAYS` (window) and `MAX_PLACEHOLDERS_PER_CAMPAIGN`
 * (total per campaign — keeps the oldest, drops the newest overflow).
 *
 * Pure function — no I/O, no random, no clock reads beyond what `today`
 * provides. Easy to unit test deterministically.
 */
export function buildPlaceholderRows(args: PlaceholderArgs): PlannerPost[] {
  const today = args.today;
  const todayDate = parseLocalDay(today);
  if (!todayDate) return [];

  const maxBacklogDays = Number.isFinite(args.maxBacklogDays as number)
    ? Math.max(0, args.maxBacklogDays as number)
    : MAX_BACKLOG_DAYS;
  const maxPerCampaign = Number.isFinite(args.maxPerCampaign as number)
    ? Math.max(0, args.maxPerCampaign as number)
    : MAX_PLACEHOLDERS_PER_CAMPAIGN;

  // Earliest day the window can reach (today - maxBacklogDays), local.
  const windowFloorDate = new Date(todayDate.getTime() - maxBacklogDays * MS_PER_DAY);
  const windowFloor = localDateString(windowFloorDate);

  // Bucket real posts by (campaignId, local-day) once. Placeholders never
  // appear here — the caller filters them out — but guard anyway.
  const realByCampaignDay = new Map<string, number>(); // key = `${campaignId}|${day}`
  const realPosts = args.existingPosts ?? args.existingPostsForDay ?? [];
  for (const p of realPosts) {
    if (!p.campaignId) continue;
    if (isPlaceholderRow(p.id)) continue;
    let day: string;
    try {
      const dt = new Date(p.scheduledAt);
      if (Number.isNaN(dt.getTime())) continue;
      day = localDateString(dt);
    } catch {
      continue;
    }
    const key = `${p.campaignId}|${day}`;
    realByCampaignDay.set(key, (realByCampaignDay.get(key) ?? 0) + 1);
  }

  const out: PlannerPost[] = [];
  for (const c of args.campaigns) {
    if (!c.dailyVideos || c.dailyVideos <= 0) continue;

    // Backlog starts at the LATER of (campaign start, window floor) — never
    // before the campaign existed, never further back than the bound.
    const startDay = resolveStartDay(c.startDate, today);
    const firstDay = startDay > windowFloor ? startDay : windowFloor;
    if (firstDay > today) continue; // campaign created in the future → nothing

    const firstDate = parseLocalDay(firstDay);
    if (!firstDate) continue;

    // Collect this campaign's placeholders oldest-first, then truncate.
    const campaignRows: PlannerPost[] = [];
    for (
      let cursor = firstDate.getTime();
      localDateString(new Date(cursor)) <= today;
      cursor += MS_PER_DAY
    ) {
      const day = localDateString(new Date(cursor));
      const have = realByCampaignDay.get(`${c.id}|${day}`) ?? 0;
      const need = Math.max(0, c.dailyVideos - have);
      for (let slot = 0; slot < need; slot++) {
        campaignRows.push({
          id: makePlaceholderId(c.id, day, slot),
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: placeholderScheduledAt(day, slot, c.dailyVideos),
          campaignId: c.id,
          // Packed so the planner's `sortOrder DESC` sort puts the oldest
          // unfilled day on top, slot 0 first, all below real rows.
          sortOrder: placeholderSortOrder(day, slot),
        });
      }
    }

    // Cap per campaign — keep the OLDEST rows (already oldest-first), drop the
    // newest overflow.
    const capped =
      campaignRows.length > maxPerCampaign
        ? campaignRows.slice(0, maxPerCampaign)
        : campaignRows;
    for (const row of capped) out.push(row);
  }
  return out;
}
