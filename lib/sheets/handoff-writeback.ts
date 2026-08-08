/**
 * lib/sheets/handoff-writeback.ts — THE RETURN LEG OF THE STAFF-SHEET HANDOFF.
 *
 * ═══ THE DEFECT THIS CLOSES ════════════════════════════════════════════════
 * `publishHandoff` shipped with two states and no third: SHEET_PENDING (routed)
 * -> SHEET_WRITTEN (the row is in front of staff). NOTHING ever read back "a
 * human published it". So the moment staff did their job, the post entered a
 * state no code owned:
 *
 *   • `ScheduledPost.status` stayed SCHEDULED forever,
 *   • every `PostTarget` stayed SCHEDULED, with `publishedAt` NULL,
 *   • no `PlatformPost` was ever minted, so the post had ZERO views tracking
 *     and ZERO earnings — a creator on the plan that costs the most got the
 *     analytics of a post that does not exist,
 *   • the creator was never told it went out (spec Q10 forbids saying a human
 *     is involved, which is exactly why the ORDINARY success email had to fire
 *     — and did not),
 *   • and the planner/finances pages showed a post that had been live for days
 *     as still "scheduled".
 *
 * This sweep is the missing half. It reads the staff-filled "Posted at (UTC)"
 * column back off the Sheet and settles the row through the SAME helpers the
 * ordinary publish path uses, so a staff-published post is indistinguishable
 * from an auto-published one everywhere downstream.
 *
 * ═══ WHAT STAFF MUST ADD TO THE SHEET ══════════════════════════════════════
 * Two columns, APPENDED to the right of the ten Ripple writes — K and L. See
 * `HANDOFF_SHEET_STAFF_COLUMNS` in ./handoff-writer.ts for why they can never
 * be inserted anywhere earlier (columns A and C are the recovery sweep's
 * identity key, computed as a LETTER range).
 *
 * ═══ IDEMPOTENCY — THE SWEEP RUNS EVERY 60 SECONDS ═════════════════════════
 * The "posted" cell is still there on the next tick, and the tick after that,
 * forever. Reading it twice must not publish twice, email twice, or count
 * earnings twice. FOUR independent keys, all of them CAS-shaped, none of them
 * relying on the sweep running only once:
 *
 *   1. THE SCAN PREDICATE. Only `publishHandoff = SHEET_WRITTEN` is scanned,
 *      and settling a row moves it to SHEET_PUBLISHED — out of the scan set
 *      permanently. This is the primary key and it is a DB state transition,
 *      not a flag in memory.
 *   2. THE MARKER CAS. That transition is `updateMany WHERE publishHandoff =
 *      'SHEET_WRITTEN'`, so two concurrent ticks cannot both claim it. Exactly
 *      how `confirmHandoffSheetRow` narrows its own flip.
 *   3. THE PER-TARGET CAS. Each target flips `WHERE id = ? AND status =
 *      'SCHEDULED'`. A target someone else already published is claimed by
 *      nobody, so nothing downstream of the claim (the PlatformPost mint) runs
 *      for it — which is what makes the whole settle re-entrant after a crash.
 *   4. THE MINT'S OWN UNIQUE KEY. `trackPublishedPost` upserts on
 *      `(connectedAccountId, platformPostId)`, the same key every feed sync
 *      uses, so even a duplicated call updates rather than doubling the row.
 *
 * The sweep is also inside worker/index.ts's fleet-wide
 * `scheduled-overdue-recovery` cron lock — single-flight across replicas —
 * exactly like the recovery sweep it sits beside.
 *
 * ═══ CONSERVATISM: WHAT IT REFUSES TO DO ═══════════════════════════════════
 * Marking a post published is a WRITE TO REAL STATE that cannot be taken back:
 * it starts earnings accrual, sends the creator a success email, and tells
 * every automated publish path to keep its hands off forever. A spreadsheet
 * filled in by a tired human at 2am produces blanks, typos, half-filled rows,
 * dates in three formats, and rows filled in for a post the creator cancelled
 * an hour ago. So the rule is: WHEN IN DOUBT, WRITE NOTHING AND ALERT.
 * Every refusal is counted, sampled and filed under
 * `SHEET_WRITEBACK_ROW_REJECTED`; none of them can throw out of the tick.
 *
 * PRISMA/FETCH-ONLY. Imported by `worker/index.ts`; never by `lib/scheduling`
 * and never by the Next app.
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { shouldSuppressUnchangedSetAlert } from "@/lib/alerts/unchanged-set-suppression";
import { recomputeScheduledPostStatusAfterRecovery } from "@/lib/posts/recompute-status";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import { getHandoffSheetConfig } from "./handoff-config";
import { getHandoffAccessToken } from "./client";
import {
  fetchHandoffSheetStaffRows,
  handoffSheetRowKey,
  type HandoffSheetStaffRow,
} from "./handoff-writer";

/** Rows one tick may settle. The token and the sheet read are minted ONCE. */
const WRITEBACK_BATCH = 50;

/** Bounded id sample folded into an alert. The `count` carries the true total. */
const ALERT_SAMPLE_IDS = 20;

/**
 * How far past its scheduled slot a SHEET_WRITTEN row may sit with an EMPTY
 * "Posted at" before it is reported as overdue.
 *
 * Not a correctness knob — nothing is written on this timer, it only decides
 * when silence becomes a WARN. 6h is deliberately generous: staff publish in
 * batches, and a row published 40 minutes late is the system working, not an
 * incident. Anything past this is either "the creator's post never went out"
 * or "it went out and nobody filled the column", and both need the same human.
 */
export const WRITEBACK_OVERDUE_MS = 6 * 60 * 60 * 1000;

/**
 * How far in the FUTURE a staff-typed "Posted at" may be before it is refused.
 *
 * A post cannot have been published later than now. The tolerance exists only
 * for clock skew and for the staff member who types the time they are ABOUT to
 * post at; a value beyond it is a typo (the classic being next year's date), and
 * a typo must never become a `publishedAt` that freezes an earnings window in
 * the future.
 */
export const POSTED_AT_FUTURE_TOLERANCE_MS = 6 * 60 * 60 * 1000;

/**
 * How far BEFORE the post's scheduled slot a staff-typed "Posted at" may be.
 *
 * Staff sometimes publish early, and a timezone mix-up shifts a value by hours,
 * so this cannot be zero. Seven days is wide enough to swallow both and narrow
 * enough that a wrong YEAR, a wrong month, or a Sheets serial read against the
 * wrong epoch lands outside it and is refused rather than silently backdating a
 * post's earnings.
 */
export const POSTED_AT_EARLY_TOLERANCE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The ONLY parent statuses a write-back may settle onto.
 *
 * SCHEDULED is the normal one — a handed-off post never enters Ripple's own
 * publish rail, so it sits SCHEDULED until a human publishes it.
 *
 * PUBLISHED / PARTIALLY_PUBLISHED are here for RE-ENTRY, not for new work: the
 * settle writes targets first and flips the marker last (so a crash in between
 * leaves an idempotently-repeatable state rather than a marker claiming a
 * settlement that never happened), which means the next tick legitimately finds
 * a post whose status the previous tick already recomputed.
 *
 * Everything else is refused and alerted: CANCELLED and REJECTED mean staff
 * published something the creator called off — a real incident, and precisely
 * the case where writing "published" would be worse than writing nothing.
 * PENDING_APPROVAL means it was never released. FAILED/PUBLISHING mean Ripple's
 * own rail touched it and a human must untangle the two.
 */
const SETTLEABLE_POST_STATUSES = new Set<string>([
  "SCHEDULED",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
]);

/**
 * Platforms where the id embedded in a public permalink is BYTE-IDENTICAL to
 * the `platformPostId` the feed sync writes — the only ones it is safe to mint
 * a `PlatformPost` from.
 *
 * ⛔ INSTAGRAM IS ABSENT AND MUST STAY ABSENT. An instagram.com URL carries the
 * SHORTCODE (`/reel/DAbC-1xyz/`); `lib/sync/instagram-sync.ts` writes the Graph
 * API's NUMERIC media id (`18354684430209500`). They are different strings for
 * the same post, and `PlatformPost` is unique on
 * `(connectedAccountId, platformPostId)` — so minting from a shortcode would
 * create a row the IG sync can never match, and the sync would then mint a
 * SECOND row for the same video. Two rows, both counted: the post's views and
 * its EARNINGS would be double-counted, permanently, with no way to tell which
 * row is real. Not minting costs the publish-time link; minting wrong costs
 * money. See this module's `settleStaffPublishedPost` for what IG does get.
 */
const MINTABLE_PLATFORMS = new Set<string>(["TIKTOK", "YOUTUBE", "FACEBOOK"]);

/**
 * Days between the Google Sheets / Excel serial-date epoch (1899-12-30) and the
 * Unix epoch. Serial 25569 IS 1970-01-01.
 */
const SHEETS_SERIAL_UNIX_EPOCH = 25569;
const MS_PER_DAY = 86_400_000;

// ─── "Posted at (UTC)" ───────────────────────────────────────────────────────

/** What a staff-typed "Posted at" cell turned out to be. */
export type StaffPostedAt =
  /** The cell is empty — staff have NOT said this post went out. Not an error. */
  | { readonly kind: "BLANK" }
  | { readonly kind: "OK"; readonly at: Date }
  /** Present but untrustworthy. `reason` is quoted verbatim into the alert. */
  | { readonly kind: "REJECTED"; readonly reason: string };

/**
 * Turn one staff-typed cell into a trustworthy instant, or refuse it.
 *
 * ═══ WHY THIS IS NOT `new Date(cell)` ══════════════════════════════════════
 * `new Date("2026-08-01 14:32")` parses as LOCAL time — on a Railway container
 * that is UTC, on a developer's laptop it is not, so the same sheet would
 * produce different `publishedAt` values in different environments. Worse,
 * `new Date("posted!")` is `Invalid Date`, whose `.getTime()` is `NaN`, which
 * compares FALSE against every bound — so a naive range check lets garbage
 * through rather than catching it.
 *
 * ═══ THE TWO SHAPES A REAL SHEET PRODUCES ══════════════════════════════════
 * 1. A NUMBER. This is the common case and it surprises people: the sheet is
 *    read with `valueRenderOption=UNFORMATTED_VALUE`, so a cell Sheets has
 *    typed as a date comes back as its SERIAL (days since 1899-12-30), not as
 *    the text the human typed. Read as UTC, which is what the column header
 *    instructs; a sheet whose display timezone is not UTC therefore shifts the
 *    recorded minute, and the range check below is what bounds the damage.
 * 2. TEXT, when the cell is formatted as plain text. Accepted ONLY in ISO
 *    order (`YYYY-MM-DD`, optional time, optional offset). `8/1/2026` is
 *    REFUSED on purpose: it is 1 August to half the world and 8 January to the
 *    other half, and there is no way to tell which human typed it.
 *
 * Anything else — "yes", "TRUE", "posted", a stray apostrophe — is REJECTED
 * and alerted. It is never silently coerced into `now`.
 */
export function parseStaffPostedAt(
  raw: string,
  bounds: { scheduledAt: Date; now: number },
): StaffPostedAt {
  const cell = raw.trim();
  if (cell.length === 0) return { kind: "BLANK" };

  const at = interpretPostedAtCell(cell);
  if (!at) {
    return {
      kind: "REJECTED",
      reason:
        `"Posted at (UTC)" is ${JSON.stringify(cell)}, which is not a date this ` +
        `sweep will trust. Use ISO order — 2026-08-01, 2026-08-01 14:32, or ` +
        `2026-08-01T14:32:00Z — or let Sheets format the cell as a date. ` +
        `Day/month-ambiguous formats like 8/1/2026 are refused on purpose.`,
    };
  }

  const earliest = bounds.scheduledAt.getTime() - POSTED_AT_EARLY_TOLERANCE_MS;
  const latest = bounds.now + POSTED_AT_FUTURE_TOLERANCE_MS;
  if (at.getTime() < earliest || at.getTime() > latest) {
    return {
      kind: "REJECTED",
      reason:
        `"Posted at (UTC)" reads ${at.toISOString()}, which is outside the ` +
        `window this post could have been published in ` +
        `(${new Date(earliest).toISOString()} … ${new Date(latest).toISOString()}, ` +
        `derived from its ${bounds.scheduledAt.toISOString()} slot). That is a ` +
        `typo or a wrong-epoch/wrong-timezone value, and writing it would ` +
        `back- or forward-date the post's earnings window.`,
    };
  }
  return { kind: "OK", at };
}

/** ISO-ORDER text only. Deliberately narrow — see {@link parseStaffPostedAt}. */
const ISO_ORDER_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?\s*(Z|z|[+-]\d{2}:?\d{2})?)?$/;

/** The shape decoding half of {@link parseStaffPostedAt}. Null = untrustworthy. */
function interpretPostedAtCell(cell: string): Date | null {
  // ── Shape 1: a Sheets serial date. ──
  if (/^\d+(\.\d+)?$/.test(cell)) {
    const serial = Number(cell);
    // Serial 1 is 1899-12-31 and 100000 is year 2173. Outside that it is not a
    // date at all — most likely a pasted view count or an order number.
    if (!Number.isFinite(serial) || serial < 1 || serial > 100_000) return null;
    return new Date(Math.round((serial - SHEETS_SERIAL_UNIX_EPOCH) * MS_PER_DAY));
  }

  // ── Shape 2: ISO-order text. ──
  const m = ISO_ORDER_RE.exec(cell);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, ms, zone] = m;
  // A bare date, or a date-time with NO offset, is read as UTC — the column is
  // headed "(UTC)" and that instruction is the only disambiguator that exists.
  const offsetSuffix = zone && zone.toUpperCase() !== "Z" ? zone : "Z";
  const normalized =
    `${y}-${mo}-${d}T${hh ?? "00"}:${mm ?? "00"}:${ss ?? "00"}` +
    `.${(ms ?? "0").padEnd(3, "0")}${normalizeOffset(offsetSuffix)}`;
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return null;
  // `Date.parse` accepts out-of-range components by rolling them over
  // (2026-02-31 becomes 3 March). A rolled-over date is a typo, not a date, so
  // round-trip the calendar fields and refuse any that moved.
  const back = new Date(parsed);
  if (
    back.getUTCFullYear() !== Number(y) ||
    back.getUTCMonth() + 1 !== Number(mo) ||
    back.getUTCDate() !== Number(d)
  ) {
    // A non-UTC offset legitimately shifts the calendar day, so only refuse the
    // rollover when we read the value as UTC.
    if (offsetSuffix === "Z") return null;
  }
  return back;
}

/** `+0200` / `+02:00` / `Z` -> a form `Date.parse` accepts. */
function normalizeOffset(zone: string): string {
  if (zone.toUpperCase() === "Z") return "Z";
  return zone.includes(":") ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
}

// ─── "Post URLs" ─────────────────────────────────────────────────────────────

/** One permalink a staff member pasted, decoded as far as it can be. */
export interface ParsedStaffPostUrl {
  readonly url: string;
  readonly platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  /** The platform's own post id, when the URL shape carries one. */
  readonly platformPostId: string | null;
  /** The handle in the URL, when it carries one (TikTok). Used to disambiguate. */
  readonly username: string | null;
}

/**
 * Decode the free-text "Post URLs" cell.
 *
 * OPTIONAL BY DESIGN — an empty cell never blocks a settle, it only costs the
 * post its platform id. What is NOT optional is refusing to guess: a token that
 * is not an absolute http(s) URL, or is on a host we do not publish to, is
 * dropped rather than stored, because a `platformPostId` is a key other systems
 * join on and a wrong one is worse than a missing one.
 */
export function parseStaffPostUrls(raw: string): ParsedStaffPostUrl[] {
  const out: ParsedStaffPostUrl[] = [];
  for (const token of raw.split(/[\s,;|]+/)) {
    const trimmed = token.trim().replace(/[.,)\]]+$/, "");
    if (!/^https?:\/\//i.test(trimmed)) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|vm|vt)\./, "");
    const path = parsed.pathname;

    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
      const withHandle = /^\/@([^/]+)\/(?:video|photo)\/(\d+)/.exec(path);
      const idOnly = /\/(?:video|photo)\/(\d+)/.exec(path);
      out.push({
        url: trimmed,
        platform: "TIKTOK",
        // A vm.tiktok.com short link resolves only by following a redirect,
        // which this sweep will not do — no id, and the target still publishes.
        platformPostId: withHandle?.[2] ?? idOnly?.[1] ?? null,
        username: withHandle?.[1] ?? null,
      });
      continue;
    }
    if (host === "youtu.be") {
      const id = path.slice(1).split("/")[0];
      out.push({
        url: trimmed,
        platform: "YOUTUBE",
        platformPostId: isYouTubeId(id) ? id : null,
        username: null,
      });
      continue;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const fromQuery = parsed.searchParams.get("v");
      const fromPath = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(path)?.[1];
      const id = fromQuery ?? fromPath ?? "";
      out.push({
        url: trimmed,
        platform: "YOUTUBE",
        platformPostId: isYouTubeId(id) ? id : null,
        username: null,
      });
      continue;
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) {
      const shortcode = /^\/(?:[^/]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/.exec(
        path,
      )?.[1];
      out.push({
        url: trimmed,
        platform: "INSTAGRAM",
        // A SHORTCODE, not the Graph numeric media id — see MINTABLE_PLATFORMS.
        platformPostId: shortcode ?? null,
        username: null,
      });
      continue;
    }
    if (host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.watch") {
      const id =
        /^\/reel\/(\d+)/.exec(path)?.[1] ?? /\/videos\/(\d+)/.exec(path)?.[1];
      out.push({
        url: trimmed,
        platform: "FACEBOOK",
        platformPostId: id ?? null,
        username: null,
      });
    }
  }
  return out;
}

/** YouTube video ids are 11 url-safe chars; anything else is not one. */
function isYouTubeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(id);
}

/** The target rows the settle needs. */
export interface WritebackTarget {
  id: string;
  status: string;
  connectedAccountId: string;
  platform: string;
  username: string | null;
}

/**
 * Decide which permalink belongs to which target — or, far more often, decide
 * that it CANNOT be decided and assign nothing.
 *
 * A post can hold two accounts on the SAME platform (that is why the sheet's
 * "Platforms" column carries `platform (@username)` per target). Two IG URLs
 * and two IG targets in a free-text cell have no reliable ordering, and putting
 * account A's post id on account B's target would attribute A's views and
 * earnings to B. So the rule is unambiguity or nothing:
 *
 *   • exactly one target and one usable URL on a platform  -> assign;
 *   • otherwise, assign only where the URL's own handle matches exactly one
 *     target's username (TikTok permalinks carry it);
 *   • anything still ambiguous gets NO id, and the target still publishes.
 */
export function assignStaffPostUrls(
  targets: readonly WritebackTarget[],
  urls: readonly ParsedStaffPostUrl[],
): Map<string, ParsedStaffPostUrl> {
  const assigned = new Map<string, ParsedStaffPostUrl>();
  const usedUrls = new Set<ParsedStaffPostUrl>();

  const platforms = new Set(urls.map((u) => u.platform));
  for (const platform of platforms) {
    const platformTargets = targets.filter((t) => t.platform === platform);
    const platformUrls = urls.filter(
      (u) => u.platform === platform && u.platformPostId !== null,
    );
    if (platformTargets.length === 0 || platformUrls.length === 0) continue;

    if (platformTargets.length === 1 && platformUrls.length === 1) {
      assigned.set(platformTargets[0].id, platformUrls[0]);
      usedUrls.add(platformUrls[0]);
      continue;
    }

    for (const target of platformTargets) {
      const handle = (target.username ?? "").trim().toLowerCase().replace(/^@/, "");
      if (handle.length === 0) continue;
      const matches = platformUrls.filter(
        (u) =>
          !usedUrls.has(u) &&
          (u.username ?? "").trim().toLowerCase().replace(/^@/, "") === handle,
      );
      if (matches.length === 1) {
        assigned.set(target.id, matches[0]);
        usedUrls.add(matches[0]);
      }
    }
  }
  return assigned;
}

// ─── The sweep ───────────────────────────────────────────────────────────────

/** Why a scanned row was refused, for the alert an operator reads. */
export interface WritebackRejection {
  readonly postId: string;
  readonly reason: string;
}

export interface HandoffWritebackResult {
  /** SHEET_WRITTEN rows this tick examined. */
  scanned: number;
  /** Rows settled: targets published, parent recomputed, marker terminal. */
  settled: number;
  /** Rows whose "Posted at" is still blank — staff have not published yet. */
  awaitingStaff: number;
  /** Rows whose identity key is not in the sheet at all (row deleted/edited). */
  missingFromSheet: number;
  /** Rows the sweep REFUSED. Still SHEET_WRITTEN; nothing was written. */
  rejected: WritebackRejection[];
  /** Rows past their slot + grace with nothing come back. */
  overdue: number;
  /** Why the sweep could not even try. `null` on a tick that ran. */
  blocked: null | {
    kind: "NOT_CONFIGURED" | "AUTH" | "NOT_FOUND" | "TRANSIENT";
    error: string;
    missing: readonly string[];
  };
  /** Ids settled this tick, for logging. */
  settledIds: string[];
}

const EMPTY: HandoffWritebackResult = {
  scanned: 0,
  settled: 0,
  awaitingStaff: 0,
  missingFromSheet: 0,
  rejected: [],
  overdue: 0,
  blocked: null,
  settledIds: [],
};

/**
 * Read "staff published it" back off the Sheet and settle every row that says
 * so.
 *
 * Safe to run on every worker tick. Makes NO Google call at all when nothing is
 * SHEET_WRITTEN — which is every tick in every environment until the handoff
 * variables are set AND a post has actually been handed off.
 *
 * NEVER THROWS: the caller is a 60s cron shared with three other sweeps, and a
 * malformed spreadsheet cell must not be able to stop the Drive recovery that
 * runs after it.
 */
export async function syncStaffPublishedHandoffs(
  now: number = Date.now(),
): Promise<HandoffWritebackResult> {
  const writtenWhere = { publishHandoff: "SHEET_WRITTEN" as const };

  // Oldest slot first: the rows most likely to have been published, and the
  // ones whose silence matters most. Bounded, so a permanently-stuck row
  // (staff will never publish a cancelled post) cannot consume the whole tick —
  // it does keep its slot in the window, which is why it is ALERTED rather than
  // merely counted.
  const written = await prisma.scheduledPost.findMany({
    where: writtenWhere,
    orderBy: { scheduledAt: "asc" },
    take: WRITEBACK_BATCH,
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      targets: {
        select: {
          id: true,
          status: true,
          connectedAccountId: true,
          connectedAccount: { select: { platform: true, username: true } },
        },
      },
    },
  });

  if (written.length === 0) {
    // Nothing is waiting on staff anywhere: close all three incidents so a
    // later recurrence reopens fresh instead of deduping into a stale row.
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED);
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED);
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_OVERDUE);
    return { ...EMPTY, rejected: [], settledIds: [] };
  }

  const result: HandoffWritebackResult = {
    ...EMPTY,
    scanned: written.length,
    rejected: [],
    settledIds: [],
  };

  // ── Can we read the sheet at all? ────────────────────────────────────────
  // Same ordering as the delivery path: configuration before any network call,
  // so the overwhelmingly common failure is answered instantly and for free.
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    result.blocked = {
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `${written.length} scheduled post(s) are sitting SHEET_WRITTEN, waiting for ` +
        `staff to confirm they were published, but the handoff Sheet is not ` +
        `configured on this service (${config.missing.join(", ")} missing or blank). ` +
        `Until it is, none of them can be marked published and none will get views ` +
        `or earnings tracking.`,
    };
    await alertWritebackBlocked(result, written, now);
    return result;
  }

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) {
    result.blocked = { kind: token.kind, error: token.error, missing: [] };
    await alertWritebackBlocked(result, written, now);
    return result;
  }

  // ONE read for the whole batch. A failed read is NOT "nothing was posted" —
  // it is "we do not know", and the sweep writes nothing on not-knowing.
  const staffRows = await fetchHandoffSheetStaffRows(config.value, token.value);
  if (!staffRows.ok) {
    result.blocked = { kind: staffRows.kind, error: staffRows.error, missing: [] };
    await alertWritebackBlocked(result, written, now);
    return result;
  }

  for (const post of written) {
    const row = staffRows.value.get(handoffSheetRowKey(post.id, post.scheduledAt));
    if (!row) {
      // Keyed on (post id, scheduled-for), exactly like the recovery sweep: a
      // RESCHEDULED post has a NEW row for its NEW time, and matching the old
      // row would settle the post against a slot staff are not working from.
      result.missingFromSheet += 1;
      continue;
    }
    if (row.postedAt.length === 0) {
      result.awaitingStaff += 1;
      continue;
    }

    try {
      const outcome = await settleOneStaffPublishedPost(post, row, now);
      if (outcome.settled) {
        result.settled += 1;
        result.settledIds.push(post.id);
      } else {
        result.rejected.push({ postId: post.id, reason: outcome.reason });
      }
    } catch (err) {
      // A settle that threw mid-way left an idempotently-repeatable state (see
      // the module header's key 3), so the honest report is "refused this
      // tick", and the next tick retries. It must never abort the loop or the
      // cron: the sweeps that run after this one are unrelated.
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        `[sheet-handoff-writeback] post ${post.id} threw while settling:`,
        message,
      );
      result.rejected.push({
        postId: post.id,
        reason:
          `settling the post from sheet row ${row.rowNumber} threw (${message}). ` +
          `Nothing was half-written — every write in the settle is a CAS, so the ` +
          `next tick repeats it safely — but if this recurs the row needs a human.`,
      });
    }
  }

  if (result.settledIds.length > 0) {
    console.log(
      `[sheet-handoff-writeback] settled ${result.settledIds.length} staff-published ` +
        `post(s) from the handoff Sheet: ${result.settledIds.join(", ")}`,
    );
  }

  // A fresh COUNT, not arithmetic on the loop: rows settled this tick have
  // already left the set, the batch is capped, and a concurrent handoff can add
  // to it mid-tick. Windowed on the slot so a post whose time has not come yet
  // is never called overdue.
  result.overdue = await prisma.scheduledPost.count({
    where: { ...writtenWhere, scheduledAt: { lte: new Date(now - WRITEBACK_OVERDUE_MS) } },
  });

  await alertWritebackRejections(result, now);
  await alertWritebackOverdue(result, now);
  await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED);
  return result;
}

/** The per-row settle. Returns the refusal reason instead of writing on doubt. */
async function settleOneStaffPublishedPost(
  post: {
    id: string;
    status: string;
    scheduledAt: Date;
    targets: {
      id: string;
      status: string;
      connectedAccountId: string;
      connectedAccount: { platform: string; username: string | null };
    }[];
  },
  row: HandoffSheetStaffRow,
  now: number,
): Promise<{ settled: true } | { settled: false; reason: string }> {
  const postedAt = parseStaffPostedAt(row.postedAt, {
    scheduledAt: post.scheduledAt,
    now,
  });
  if (postedAt.kind === "BLANK") {
    // Unreachable — the caller checked. Kept because "blank" must never fall
    // through to a settle if this function is ever called from somewhere else.
    return { settled: false, reason: `sheet row ${row.rowNumber} has no posted-at` };
  }
  if (postedAt.kind === "REJECTED") {
    return {
      settled: false,
      reason: `sheet row ${row.rowNumber}: ${postedAt.reason}`,
    };
  }

  if (!SETTLEABLE_POST_STATUSES.has(post.status)) {
    return {
      settled: false,
      reason:
        `sheet row ${row.rowNumber} says this post was published, but the post is ` +
        `${post.status}. It was NOT marked published. If it really did go out, ` +
        `that is a post the creator called off (or one Ripple's own rail already ` +
        `touched) now live on the platform — a human has to reconcile it.`,
    };
  }

  const targets: WritebackTarget[] = post.targets.map((t) => ({
    id: t.id,
    status: t.status,
    connectedAccountId: t.connectedAccountId,
    platform: t.connectedAccount.platform,
    username: t.connectedAccount.username,
  }));
  if (targets.length === 0) {
    return {
      settled: false,
      reason:
        `sheet row ${row.rowNumber} says this post was published, but it has no ` +
        `PostTarget rows at all — there is no account to mark published.`,
    };
  }

  const assigned = assignStaffPostUrls(targets, parseStaffPostUrls(row.postUrls));

  // ── 1. The targets. Same columns the worker's success path writes. ────────
  const claimed: { target: WritebackTarget; url: ParsedStaffPostUrl | undefined }[] = [];
  for (const target of targets) {
    if (target.status !== "SCHEDULED") continue;
    const url = assigned.get(target.id);
    const claim = await prisma.postTarget.updateMany({
      // THE PER-TARGET IDEMPOTENCY KEY. A target another tick already published
      // matches nothing, so nothing downstream of this claim runs for it.
      where: { id: target.id, status: "SCHEDULED" },
      data: {
        status: "PUBLISHED",
        publishedAt: postedAt.at,
        // `providerPostId` stays NULL on purpose, and it is load-bearing TWICE.
        // (a) The stuck-PUBLISHING recovery sweep resolves rows by asking
        //     Post-for-Me about that id; a fabricated one sends it looking for a
        //     post PFM has never heard of.
        // (b) `scripts/backfill-platform-post-mints.ts` selects
        //     `providerPostId: { not: null }`, so a NULL keeps every row this
        //     sweep settles OUT of the one operator tool that would otherwise
        //     mint a PlatformPost straight from `PostTarget.platformPostId` —
        //     which for Instagram is a SHORTCODE, i.e. exactly the double-count
        //     MINTABLE_PLATFORMS exists to prevent.
        ...(url?.platformPostId ? { platformPostId: url.platformPostId } : {}),
      },
    });
    if (claim.count > 0) claimed.push({ target, url });
  }

  // Recount rather than trust the loop: a target may already have been
  // PUBLISHED by an earlier (crashed) pass, and a post whose every target is
  // CANCELLED must not be declared published on the strength of a sheet cell.
  const publishedTargets = await prisma.postTarget.count({
    where: { scheduledPostId: post.id, status: "PUBLISHED" },
  });
  if (publishedTargets === 0) {
    return {
      settled: false,
      reason:
        `sheet row ${row.rowNumber} says this post was published, but none of its ` +
        `${targets.length} target(s) could be marked published (they are ` +
        `${[...new Set(targets.map((t) => t.status))].join("/")}). Nothing was written.`,
    };
  }

  // ── 2. Tracking. Only where the id provably matches the feed sync's key. ──
  let minted = 0;
  for (const { target, url } of claimed) {
    if (!url?.platformPostId) continue;
    if (!MINTABLE_PLATFORMS.has(target.platform)) continue;
    try {
      await trackPublishedPost({
        postTargetId: target.id,
        connectedAccountId: target.connectedAccountId,
        platform: target.platform as Platform,
        platformPostId: url.platformPostId,
        // Caption is owned by the feed sync on an existing row; on a fresh mint
        // we have nothing better than "unknown" and a wrong caption is worse.
        caption: null,
        mediaUrl: null,
        postedAt: postedAt.at,
      });
      minted += 1;
    } catch (err) {
      // `trackPublishedPost` files its own PUBLISH_PLATFORM_POST_MINT_FAILED
      // alert before re-throwing. The post IS live either way, and the feed
      // sync will pick it up — so this must not un-publish anything.
      console.error(
        `[sheet-handoff-writeback] post ${post.id} target ${target.id}: ` +
          `PlatformPost mint failed —`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // ── 3. The paper trail — only when THIS pass did the publishing. ──────────
  if (claimed.length > 0) {
    await prisma.postLog
      .create({
        data: {
          scheduledPostId: post.id,
          level: "INFO",
          message:
            `Published at ${postedAt.at.toISOString()} — confirmed from the ` +
            `scheduling queue and recorded against ${claimed.length} account(s)` +
            (minted > 0 ? `, ${minted} now tracked for views and earnings` : "") +
            `.`,
        },
      })
      // A missing log line must never cost a settled publish.
      .catch(() => {});
  }

  // ── 4. The parent, through the SAME helper the recovery cron uses. ────────
  // `derivePublishStatus` + creativePhase + the realtime event +
  // `runPublishOutcomeEffects` (auto-link, success/failure email, in-app
  // notification), all idempotent. Sharing it is the whole point: bug C8 was
  // two copies of this ladder disagreeing, and a staff-published post must be
  // indistinguishable from an auto-published one downstream.
  await recomputeScheduledPostStatusAfterRecovery(post.id);

  // ── 5. THE TERMINAL CLAIM — last, and narrowed. ───────────────────────────
  // Last because every write above is repeatable and this one is not: a crash
  // before it leaves a row the next tick settles again harmlessly, whereas a
  // crash after flipping it first would strand a half-settled post in a state
  // no sweep looks at — the exact failure this whole module exists to end.
  await prisma.scheduledPost.updateMany({
    where: { id: post.id, publishHandoff: "SHEET_WRITTEN" },
    data: { publishHandoff: "SHEET_PUBLISHED" },
  });

  return { settled: true };
}

// ─── Alerting (the registry pattern the recovery sweep established) ──────────

/** Bounded, deterministic sample (oldest slot first). */
function sampleIdsOf(rows: { id: string }[]): string[] {
  return rows.slice(0, ALERT_SAMPLE_IDS).map((r) => r.id);
}

async function resolveWritebackAlert(code: string): Promise<void> {
  await resolveAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: code as (typeof ALERT_CODES)[keyof typeof ALERT_CODES],
  });
}

/**
 * The sweep could not read the sheet while rows wait on it. NOT_CONFIGURED and
 * AUTH are CRITICAL — no retry fixes either, and every tick that passes is
 * another published post Ripple does not know about.
 */
async function alertWritebackBlocked(
  result: HandoffWritebackResult,
  written: { id: string }[],
  now: number,
): Promise<void> {
  const blocked = result.blocked;
  if (!blocked) return;
  const sampleIds = sampleIdsOf(written);
  console.error(`[sheet-handoff-writeback] ${blocked.error}`);

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED,
    ids: [...sampleIds, `kind:${blocked.kind}`, `count:${written.length}`],
    now,
  });
  if (decision.suppress) return;
  await recordAlert({
    severity:
      blocked.kind === "NOT_CONFIGURED" || blocked.kind === "AUTH"
        ? "CRITICAL"
        : "ERROR",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED,
    message: blocked.error,
    context: {
      kind: blocked.kind,
      missing: [...blocked.missing],
      awaitingWritebackCount: written.length,
      sampleIds,
      setFingerprint: decision.setFingerprint,
    },
  });
}

/**
 * Rows the sweep REFUSED. ERROR, not WARN: each one is a sheet that CLAIMS a
 * creator's post is live while Ripple's record says otherwise, and only a human
 * can decide which is true.
 */
async function alertWritebackRejections(
  result: HandoffWritebackResult,
  now: number,
): Promise<void> {
  if (result.rejected.length === 0) {
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED);
    return;
  }
  const sample = result.rejected.slice(0, ALERT_SAMPLE_IDS);
  for (const r of result.rejected) {
    console.error(`[sheet-handoff-writeback] REFUSED post ${r.postId}: ${r.reason}`);
  }

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED,
    // The REASON is part of the set: a row whose staff correct one typo into a
    // different typo is a genuinely new fact and must re-alert.
    ids: sample.map((r) => `${r.postId}:${r.reason}`),
    now,
  });
  if (decision.suppress) return;
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED,
    message:
      `${result.rejected.length} handoff Sheet row(s) claim a post was published but ` +
      `could not be trusted, so NOTHING was written for them: the post is still ` +
      `unpublished in Ripple (no analytics, no earnings) while the sheet says it is ` +
      `live. Each needs a human to correct the row or reconcile the post.`,
    context: {
      count: result.rejected.length,
      scanned: result.scanned,
      settled: result.settled,
      rejections: sample,
      setFingerprint: decision.setFingerprint,
    },
  });
}

/**
 * Rows past their slot with nothing come back. WARN and set-suppressed — the
 * sweep runs every 60s and an unchanged backlog would otherwise alert ~1,440
 * times a day for nothing new.
 */
async function alertWritebackOverdue(
  result: HandoffWritebackResult,
  now: number,
): Promise<void> {
  if (result.overdue === 0) {
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_OVERDUE);
    return;
  }
  const sampleIds = sampleIdsOf(
    await prisma.scheduledPost.findMany({
      where: {
        publishHandoff: "SHEET_WRITTEN",
        scheduledAt: { lte: new Date(now - WRITEBACK_OVERDUE_MS) },
      },
      orderBy: { scheduledAt: "asc" },
      take: ALERT_SAMPLE_IDS,
      select: { id: true },
    }),
  );

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
    ids: [...sampleIds, `count:${result.overdue}`],
    now,
  });
  if (decision.suppress) return;

  const hours = Math.round(WRITEBACK_OVERDUE_MS / (60 * 60 * 1000));
  console.warn(
    `[sheet-handoff-writeback] ${result.overdue} post(s) have sat in the staff Sheet ` +
      `more than ${hours}h past their scheduled time with no "Posted at (UTC)" filled in. ` +
      `Sample (${sampleIds.length} of ${result.overdue}): ${sampleIds.join(", ")}`,
  );
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
    message:
      `${result.overdue} scheduled post(s) are in the staff Sheet more than ${hours}h past ` +
      `their slot with the "Posted at (UTC)" column still empty. Either they were never ` +
      `published — the creator's post is late and spec Q10 means the creator has not been ` +
      `told — or they WERE published and nobody filled the column, in which case Ripple ` +
      `will never mark them live and they will never earn. Both need the same human.`,
    context: {
      count: result.overdue,
      scanned: result.scanned,
      settled: result.settled,
      awaitingStaff: result.awaitingStaff,
      missingFromSheet: result.missingFromSheet,
      sampleIds,
      setFingerprint: decision.setFingerprint,
    },
  });
}
