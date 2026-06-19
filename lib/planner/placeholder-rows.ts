/**
 * Daily placeholder-row generation for the planner table.
 *
 * The user-visible goal: a creator who has set `Campaign.dailyVideos = 3`
 * should see THREE empty rows for TODAY in the NOT_STARTED section — so
 * when they sit down to film, the table already shows the exact number
 * of videos they're committed to producing today.
 *
 * Implementation choice — CLIENT-SIDE placeholders (not persisted):
 *   - No nightly cron, no schema change.
 *   - Placeholders are recomputed every render from the campaign's
 *     dailyVideos minus any real rows that already occupy a slot for
 *     TODAY (in the user's local timezone).
 *   - On click, the existing draft-creation flow runs — the placeholder
 *     is replaced by a real ScheduledPost.
 *
 * TODAY-ONLY (FIX 1): we deliberately do NOT generate placeholders for
 * future days. Doing so cluttered the NOT_STARTED section with rows the
 * user couldn't act on until that day arrived, and made the count badge
 * meaningless ("12 posts" when there are zero real posts). One day of
 * placeholders matches the user's actual filming queue.
 *
 * Placeholder ids follow the convention `placeholder:<campaignId>:<date>:<slot>`
 * so callers can cheaply test `isPlaceholderRow(id)` without inspecting
 * the post shape.
 */
import type { PlannerPost } from "./grouping";

/**
 * @deprecated Kept exported so older imports don't break, but FIX 1 made
 * the helper ignore the lookahead window entirely — placeholders are
 * generated for TODAY only.
 */
export const PLACEHOLDER_LOOKAHEAD_DAYS = 1;

/** Stable prefix so any code path can detect a placeholder cheaply. */
export const PLACEHOLDER_ID_PREFIX = "placeholder:";

/** Slot 9:00 AM local — matches POST /api/posts/draft's defaultScheduledAt. */
const PLACEHOLDER_HOUR = 9;

export interface PlaceholderCampaignTarget {
  /** Campaign id — flows through to the optimistic draft on click. */
  readonly id: string;
  /** Per-day video target. Zero or negative → no placeholders. */
  readonly dailyVideos: number;
}

export interface PlaceholderArgs {
  /** Today's local-date string (YYYY-MM-DD) — the ONLY day we fill. */
  readonly today: string;
  /**
   * @deprecated FIX 1 — ignored. The helper now only generates placeholders
   * for `today`. Field is kept on the type so existing call sites don't
   * stop compiling, but the value is no longer read.
   */
  readonly lookaheadDays?: number;
  /** Campaigns to scan. Only those with dailyVideos > 0 produce placeholders. */
  readonly campaigns: ReadonlyArray<PlaceholderCampaignTarget>;
  /**
   * All real (non-placeholder) posts for the user, across EVERY creative
   * phase. The function counts how many already exist per (campaign, day)
   * for TODAY — regardless of phase — and only fills the deficit.
   *
   * Counting across all phases (not just NOT_STARTED) is deliberate: once
   * a creator fills a slot for today, that slot stays filled even after the
   * post moves to FILMING / EDITING / … / POSTED. Previously only
   * NOT_STARTED rows counted, so publishing a video (which leaves
   * NOT_STARTED) made the deficit grow and the placeholder reappear — the
   * "template blocks come back after you post" bug. A day's quota is about
   * how many videos were committed TODAY; a posted video still counts.
   */
  readonly existingPostsForDay: ReadonlyArray<PlannerPost>;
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
 * Returns an ISO string; we use the LOCAL timezone of the running
 * browser when constructing the Date so the displayed time matches
 * the user's expectations.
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

/** Local-date string (YYYY-MM-DD) for a Date in the caller's timezone. */
function localDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Generate placeholder rows for the NOT_STARTED section — TODAY ONLY.
 *
 * FIX 1: previously walked a `lookaheadDays` window. That cluttered the
 * NOT_STARTED section with rows the user couldn't act on yet. Now the
 * helper only fills the deficit for today (in the user's local timezone),
 * matching what the creator's filming queue actually looks like.
 *
 * Returns an empty array when no campaign has a positive dailyVideos
 * target or when today is fully booked by real rows.
 *
 * Pure function — no I/O, no random, no clock reads beyond what `today`
 * provides. Easy to unit test deterministically.
 */
export function buildPlaceholderRows(args: PlaceholderArgs): PlannerPost[] {
  // Count real NOT_STARTED rows for TODAY only — future-day rows can't
  // crowd out today's placeholder generation.
  const today = args.today;
  const realCount = new Map<string, number>(); // key = campaignId
  for (const p of args.existingPostsForDay) {
    if (!p.campaignId) continue;
    let day: string;
    try {
      day = localDateString(new Date(p.scheduledAt));
    } catch {
      continue;
    }
    if (day !== today) continue;
    realCount.set(p.campaignId, (realCount.get(p.campaignId) ?? 0) + 1);
  }

  const out: PlannerPost[] = [];
  for (const c of args.campaigns) {
    if (!c.dailyVideos || c.dailyVideos <= 0) continue;
    const have = realCount.get(c.id) ?? 0;
    const need = Math.max(0, c.dailyVideos - have);
    for (let slot = 0; slot < need; slot++) {
      out.push({
        id: makePlaceholderId(c.id, today, slot),
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
        description: null,
        scheduledAt: placeholderScheduledAt(today, slot, c.dailyVideos),
        campaignId: c.id,
      });
    }
  }
  return out;
}
