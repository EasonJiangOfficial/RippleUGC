import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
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
 * This sweep is the missing half. It reads the owner's existing `post_link`
 * column (L) back off the Sheet — non-blank IS the published signal — and
 * settles the row through the SAME helpers the ordinary publish path uses, so
 * a staff-published post is indistinguishable from an auto-published one
 * everywhere downstream.
 *
 * ═══ 2026-08-14: REMAPPED ONTO THE OWNER'S EXISTING SHEET ══════════════════
 * The owner's sheet has no cell a staff member types an exact publish TIME
 * into — `status` (K) is a free-text workflow label with no known fixed
 * vocabulary to trust, and `post_link` (L) is a URL, not a timestamp. So the
 * signal and the timestamp are now two DIFFERENT things:
 *
 *   • THE SIGNAL: `post_link` non-blank. Staff pasting the real permalink is
 *     strictly stronger evidence than a status word, and it doubles as the
 *     source `parseStaffPostUrls` extracts a platform post id from — no sheet
 *     change was needed for this.
 *   • THE TIMESTAMP: `publishedAt = new Date(now)` — the instant THIS SWEEP
 *     TICK observed the signal, not a value staff typed. Nothing in the sheet
 *     carries the real publish moment, so this is the smallest thing that (a)
 *     needs zero changes to the owner's sheet and (b) is a genuine
 *     measurement, not an invention — accurate to within one sweep interval
 *     (60s), which `WRITEBACK_OVERDUE_MS` below already treats as the
 *     tolerance for "how promptly does this have to happen" elsewhere in this
 *     module. If exact-to-the-minute publish times ever matter, the smallest
 *     addition is a staff-filled timestamp column — this sweep does not need
 *     one to close the loop correctly.
 *
 * See `HANDOFF_SHEET_HEADER_ROW` in ./handoff-writer.ts for the full column
 * map and per-column ownership (which columns Ripple may never write).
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
import { loadHandoffScan } from "./handoff-scan-state";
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

/**
 * Ceiling on the ANSWERED-row id list built from the sheet (see the second
 * pass in {@link syncStaffPublishedHandoffs}). Ten batches: high enough that a
 * real backlog is drained in a handful of ticks, low enough that a sheet with
 * thousands of stale answered rows cannot build a pathological `IN (…)`.
 */
const ANSWERED_LOOKUP_LIMIT = WRITEBACK_BATCH * 10;

/** The columns the settle needs, written once and used by both scan passes. */
const WRITEBACK_POST_SELECT = {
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
} as const;

/** Bounded id sample folded into an alert. The `count` carries the true total. */
const ALERT_SAMPLE_IDS = 20;

/**
 * How far past its scheduled slot a SHEET_WRITTEN row may sit with an EMPTY
 * `post_link` before it is reported as overdue.
 *
 * Not a correctness knob — nothing is written on this timer, it only decides
 * when silence becomes a WARN. 6h is deliberately generous: staff publish in
 * batches, and a row published 40 minutes late is the system working, not an
 * incident. Anything past this is either "the creator's post never went out"
 * or "it went out and nobody filled the column", and both need the same human.
 */
export const WRITEBACK_OVERDUE_MS = 6 * 60 * 60 * 1000;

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
export const SETTLEABLE_POST_STATUS_LIST = [
  "SCHEDULED",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
] as const;

const SETTLEABLE_POST_STATUSES = new Set<string>(SETTLEABLE_POST_STATUS_LIST);

/**
 * Platforms the writeback may mint a `PlatformPost` for.
 *
 * Instagram is included so a staff-published IG post is tracked. Staff paste
 * a permalink SHORTCODE; `trackPublishedPost` also stores `permalinkUrl`,
 * the join partner analytics and later IG sync already keep. Excluding IG
 * left staff-published Reels with zero views and zero earnings.
 */
const MINTABLE_PLATFORMS = new Set<string>([
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
  "INSTAGRAM",
]);

// ─── "post_link" — the published signal AND the URL source ─────────────────
//
// ⚠️ NO DATE-PARSING SECTION LIVES HERE ANYMORE (removed 2026-08-14). The
// owner's sheet has no staff-typed timestamp cell to validate — see the
// module docblock's "REMAPPED ONTO THE OWNER'S EXISTING SHEET" section for
// where the publish TIME now comes from instead (the sweep's own clock).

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
 * Decode the free-text `post_link` cell.
 *
 * The cell being NON-BLANK is the published signal (checked by the caller,
 * before this ever runs) — this function's job is narrower: pull a
 * `platformPostId` out of whatever staff pasted, WHEN it is confidently
 * extractable, and never otherwise. A permalink that fails to parse, or text
 * that carries no id at all, still lets the settle proceed with NO id — this
 * function only decides what the URL is worth, never whether the row counts as
 * published. What is NOT optional is refusing to guess: a token that is not an
 * absolute http(s) URL, or is on a host we do not publish to, is dropped rather
 * than stored, because a `platformPostId` is a key other systems join on and a
 * wrong one is worse than a missing one.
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
        // Shortcode from the public URL. Minted as platformPostId together
        // with permalinkUrl so staff-published IG is tracked.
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
 * `platform` / `account_handle` cells carry one entry per target, joined
 * `", "`-separated in parallel — see `uniqueSortedHandoffTargets` in
 * ./handoff-writer.ts). Two IG URLs and two IG targets in a free-text cell
 * have no reliable ordering, and putting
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

/**
 * A SETTLED target on a MINTABLE platform (TikTok/YouTube/Facebook/Instagram)
 * that still ended up with no `PlatformPost` — no matching `post_link`, or
 * the mint threw.
 */
export interface WritebackUntrackedPublish {
  readonly postId: string;
  readonly platform: string;
  readonly reason: string;
}

export interface HandoffWritebackResult {
  /** SHEET_WRITTEN rows this tick examined. */
  scanned: number;
  /** Rows settled: targets published, parent recomputed, marker terminal. */
  settled: number;
  /** Rows whose `post_link` is still blank — staff have not published yet. */
  awaitingStaff: number;
  /** Rows whose identity key is not in the sheet at all (row deleted/edited). */
  missingFromSheet: number;
  /** Rows the sweep REFUSED. Still SHEET_WRITTEN; nothing was written. */
  rejected: WritebackRejection[];
  /** Rows past their slot + grace with nothing come back. */
  overdue: number;
  /**
   * Targets THIS TICK settled that reached PUBLISHED with NO view/earnings
   * tracking — informational only (what this specific tick observed).
   *
   * ⚠️ NOT what SHEET_WRITEBACK_PUBLISHED_UNTRACKED is derived from. That
   * alert reads the TRUE, CUMULATIVE state via `checkUntrackedPublishedPosts`
   * on every call, independent of this field — a post this tick did NOT
   * settle (because it settled on an EARLIER tick, or because nothing was
   * SHEET_WRITTEN at all this tick) can still be untracked, and the alert
   * must stay open for it. Deriving the alert from this per-tick field was
   * the exact bug: a post leaves the SHEET_WRITTEN scan the moment it
   * settles, so the very next tick's empty array would auto-resolve the
   * alert while the post stayed untracked forever, invisibly.
   */
  untrackedPublished: WritebackUntrackedPublish[];
  /** Why the sweep could not even try. `null` on a tick that ran. */
  blocked: null | {
    kind: "NOT_CONFIGURED" | "AUTH" | "NOT_FOUND" | "TRANSIENT" | "SCHEMA_MISMATCH";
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
  untrackedPublished: [],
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
  // ⚠️ UNCONDITIONAL, FIRST STATEMENT — see `checkUntrackedPublishedPosts`'s
  // docblock. It must run on EVERY call, before any early return below,
  // because it is the ONLY thing that decides whether
  // SHEET_WRITEBACK_PUBLISHED_UNTRACKED is open. A version of this that ran
  // conditionally (or read a per-tick set) is exactly the bug this closes.
  await checkUntrackedPublishedPosts(now);

  const writtenWhere = { publishHandoff: "SHEET_WRITTEN" as const, publishTransport: null };

  // ═══ A POST THE CREATOR CALLED OFF IS NOT WAITING ON STAFF ═══════════════
  // (2026-09-05, boosted-writeback-04.) Nothing in the repo ever writes
  // `publishHandoff` back — lib/sheets/handoff-recovery.ts says so in as many
  // words — so a CANCELLED / DELETED / re-held post keeps SHEET_WRITTEN
  // forever. Unfiltered, each one permanently occupied one of the fifty slots
  // in the scan below AND was counted under SHEET_WRITEBACK_OVERDUE ("the
  // post_link column is still empty"), which is a WARN about a post nobody is
  // waiting for. Its sheet row was already marked RETRACTED by the exit path.
  //
  // ⛔ THIS IS NOT A WAY TO STOP HEARING ABOUT ONE. The answered-row pass
  // further down carries NO status filter, so the moment a staff member
  // actually fills post_link on a retracted row it is still scanned, still
  // refused, and still alerted.
  const settleableWhere = {
    ...writtenWhere,
    status: { in: [...SETTLEABLE_POST_STATUS_LIST] },
  };

  // Oldest slot first: the rows most likely to have been published, and the
  // ones whose silence matters most. Bounded, so a permanently-stuck row
  // (staff will never publish a cancelled post) cannot consume the whole tick —
  // it does keep its slot in the window, which is why it is ALERTED rather than
  // merely counted.
  const written = await prisma.scheduledPost.findMany({
    where: settleableWhere,
    orderBy: { scheduledAt: "asc" },
    take: WRITEBACK_BATCH,
    select: WRITEBACK_POST_SELECT,
  });

  // A cancelled post still has SHEET_WRITTEN. Only a status-independent
  // empty database check proves there can be no answered incident to inspect.
  if (written.length === 0 && await prisma.scheduledPost.count({ where: writtenWhere }) === 0) {
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED);
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED);
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_OVERDUE);
    return { ...EMPTY, rejected: [], settledIds: [], untrackedPublished: [] };
  }

  const result: HandoffWritebackResult = {
    ...EMPTY,
    scanned: written.length,
    rejected: [],
    settledIds: [],
    // ⚠️ MUST be a fresh array, same reason `rejected`/`settledIds` are: a
    // spread of EMPTY copies the ARRAY REFERENCE, not its contents. Every
    // call would otherwise push onto the SAME module-level array forever.
    untrackedPublished: [],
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

  // ═══ THE SECOND PASS: EVERY ROW STAFF HAVE ACTUALLY ANSWERED ═════════════
  // (2026-09-05, boosted-writeback-05.) The scan above is 50 rows ordered by
  // slot, and NOTHING removes a row it can never settle. Fifty rows that are
  // permanently unsettleable — never appended, cancelled, or (before the
  // identity fix) key-mismatched — therefore occupied all fifty slots and
  // starved every newer staff-published post FOREVER: measured at 5 ticks,
  // scanned=50 settled=0 each time, and the fresh answered row settled on the
  // very next tick once the fifty were deleted.
  //
  // The sheet read above already holds every row, so the answered set is free.
  // Anything a human has actually filled in is fetched by ID and settled this
  // tick regardless of how much older rubbish sits in front of it.
  //
  // ⛔ NO STATUS FILTER HERE, ON PURPOSE. A row a staff member answered for a
  // CANCELLED post is a real incident, and this is the pass that still finds
  // it and refuses it loudly (SHEET_WRITEBACK_ROW_REJECTED).
  let checkpoint: Awaited<ReturnType<typeof loadHandoffScan>>;
  try { checkpoint = await loadHandoffScan(config.value.spreadsheetId, config.value.tab); }
  catch {
    result.blocked = { kind: "TRANSIENT", error: "Handoff scan checkpoint is unavailable; retrying without changing posts.", missing: [] };
    await alertWritebackBlocked(result, written, now);
    return result;
  }
  const allAnsweredIds = [...new Set([...staffRows.value.values()]
    .filter(row => row.postLink.trim().length > 0).map(row => row.postId))].sort();
  const remaining = allAnsweredIds.filter(id => checkpoint.state.afterId === null || id > checkpoint.state.afterId);
  const answeredIds = remaining.slice(0, ANSWERED_LOOKUP_LIMIT);
  const foundAnswers = answeredIds.length === 0 ? [] : await prisma.scheduledPost.findMany({
    where: { ...writtenWhere, id: { in: answeredIds } },
    take: ANSWERED_LOOKUP_LIMIT, select: WRITEBACK_POST_SELECT,
  });
  // Use the same comparison as the Sheet cursor, independent of database
  // collation. All matches in this bounded lookup fit before slicing work.
  const answered = foundAnswers.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).slice(0, WRITEBACK_BATCH);
  // A full DB page may have more unsettled matches behind it. Stop at the last
  // returned ID instead of skipping the rest of this lookup window.
  const lastId = answered.length >= WRITEBACK_BATCH ? answered[answered.length - 1].id : answeredIds.at(-1) ?? null;
  const scanComplete = lastId === null || !remaining.some(id => id > lastId);

  // De-duplicated: a mocked or racing `findMany` must never hand the same post
  // to the settle twice in one tick.
  const seen = new Set<string>();
  const scanSet = [...written, ...answered].filter((post) =>
    seen.has(post.id) ? false : (seen.add(post.id), true),
  );
  result.scanned = scanSet.length;

  for (const post of scanSet) {
    const row = staffRows.value.get(handoffSheetRowKey(post.id, post.scheduledAt));
    if (!row) {
      // Keyed on (post id, scheduled-for), exactly like the recovery sweep: a
      // RESCHEDULED post has a NEW row for its NEW time, and matching the old
      // row would settle the post against a slot staff are not working from.
      result.missingFromSheet += 1;
      continue;
    }
    if (row.postLink.length === 0) {
      result.awaitingStaff += 1;
      continue;
    }

    try {
      const outcome = await settleOneStaffPublishedPost(post, row, now);
      if (outcome.settled) {
        result.settled += 1;
        result.settledIds.push(post.id);
        for (const u of outcome.untracked) {
          result.untrackedPublished.push({ postId: post.id, ...u });
        }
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
    where: {
      ...settleableWhere,
      scheduledAt: { lte: new Date(now - WRITEBACK_OVERDUE_MS) },
    },
  });

  const rejectedInScan = checkpoint.state.rejected || result.rejected.length > 0;
  let committed = false;
  try { committed = await checkpoint.commit({ afterId: scanComplete ? null : lastId, rejected: scanComplete ? false : rejectedInScan }); }
  catch { /* Preserve the open incident and retry the same cursor next tick. */ }
  await alertWritebackRejections(result, now, committed && scanComplete && !rejectedInScan);
  await alertWritebackOverdue(result, now);
  if (committed) {
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED);
  } else {
    result.blocked = { kind: "TRANSIENT", error: "Writeback processed this batch but could not save scan progress. The batch will retry idempotently.", missing: [] };
    await alertWritebackBlocked(result, written, now);
  }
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
): Promise<
  | { settled: true; untracked: { platform: string; reason: string }[] }
  | { settled: false; reason: string }
> {
  const owner = await prisma.scheduledPost.findUnique({ where: { id: post.id }, select: { publishTransport: true, publishHandoff: true } });
  if (!owner || (!isLegacyPublishTransport(owner) || owner.publishHandoff !== "SHEET_WRITTEN")) return { settled: false, reason: "Post belongs to another publishing transport." };
  if (row.postLink.trim().length === 0) {
    // Unreachable — the caller checked. Kept so a blank post_link can never
    // fall through to a settle if this function is ever called from elsewhere.
    return { settled: false, reason: `sheet row ${row.rowNumber} has no post_link` };
  }
  // THE TIMESTAMP: the instant THIS TICK observed the signal, not a value
  // staff typed — the owner's sheet has no such cell. See the module
  // docblock's "REMAPPED ONTO THE OWNER'S EXISTING SHEET" section.
  const publishedAt = new Date(now);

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

  const assigned = assignStaffPostUrls(targets, parseStaffPostUrls(row.postLink));

  // ── 1. The targets. Same columns the worker's success path writes. ────────
  const claimed = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${post.id} FOR UPDATE`;
    const fresh = await tx.scheduledPost.findUnique({ where: { id: post.id }, select: { publishTransport: true, publishHandoff: true } });
    if (!fresh || !isLegacyPublishTransport(fresh) || fresh.publishHandoff !== "SHEET_WRITTEN") return null;
    const claimed: { target: WritebackTarget; url: ParsedStaffPostUrl | undefined }[] = [];
    for (const target of targets) {
      if (target.status !== "SCHEDULED") continue;
      const url = assigned.get(target.id);
      const claim = await tx.postTarget.updateMany({
        // THE PER-TARGET IDEMPOTENCY KEY. A target another tick already published
        // matches nothing, so nothing downstream of this claim runs for it.
        where: { id: target.id, status: "SCHEDULED", scheduledPost: { publishTransport: null, publishHandoff: "SHEET_WRITTEN" } },
        data: {
          status: "PUBLISHED",
          publishedAt,
          // `providerPostId` stays NULL on purpose, and it is load-bearing TWICE.
          // (a) The stuck-PUBLISHING recovery sweep resolves rows by asking
          //     Post-for-Me about that id; a fabricated one sends it looking for a
          //     post PFM has never heard of.
          // (b) `scripts/backfill-platform-post-mints.ts` selects
          //     `providerPostId: { not: null }`, so a NULL keeps every row this
          //     sweep settles OUT of the one operator tool that would otherwise
          //     mint a PlatformPost straight from `PostTarget.platformPostId` —
          //     which for Instagram is a SHORTCODE. Writeback mints IG itself
          //     (see MINTABLE_PLATFORMS); the backfill script must not mint a
          //     second row from this same shortcode.
          ...(url?.platformPostId ? { platformPostId: url.platformPostId } : {}),
        },
      });
      if (claim.count > 0) claimed.push({ target, url });
    }

    return claimed;
  }, { maxWait: 5_000, timeout: 10_000 });
  if (claimed === null) return { settled: false, reason: "Post publishing ownership changed before settlement." };

  // Recount rather than trust the loop: a target may already have been
  // PUBLISHED by an earlier (crashed) pass, and a post whose every target is
  // CANCELLED must not be declared published on the strength of a sheet cell.
  const publishedTargets = await prisma.postTarget.count({
    where: { scheduledPostId: post.id, status: "PUBLISHED", scheduledPost: { publishTransport: null } },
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

  // ── 2. Tracking. Mint on every MINTABLE platform, including Instagram. ──
  //
  // ═══ THE MINT SET IS RE-DERIVED FROM THE DATABASE, NOT FROM `claimed` ════
  // (2026-09-05, boosted-writeback-08.) It used to be exactly `claimed` — the
  // targets THIS pass won the CAS on. That made the settle re-entrant only up
  // to the marker: a process that died AFTER the per-target CAS (target
  // PUBLISHED, platformPostId written) and BEFORE this loop left a post whose
  // next tick claimed ZERO targets, minted nothing, recomputed the parent and
  // flipped the marker to SHEET_PUBLISHED — out of the scan set forever. The
  // post was live in Ripple with no PlatformPost: no views, no earnings, and
  // only a PUBLISHED_UNTRACKED alert to say so. The module docblock promised
  // that re-entry was a harmless no-op; it was not.
  //
  // Asking the DATABASE "which target is PUBLISHED, carries a platform post
  // id, and still has no PlatformPost?" answers for BOTH cases in one query
  // and needs no extra bookkeeping: this pass's own claims wrote that id a few
  // lines above, and a crashed pass's claims wrote it on an earlier tick.
  // `platformPost: { is: null }` is the same predicate
  // `checkUntrackedPublishedPosts` alerts on, so what the alert would report is
  // exactly what this now repairs.
  let minted = 0;
  const excludedPlatforms = new Set<string>();
  const untracked: { platform: string; reason: string }[] = [];
  for (const { target } of claimed) {
    if (!MINTABLE_PLATFORMS.has(target.platform)) {
      excludedPlatforms.add(target.platform);
    }
  }

  const toMint = await prisma.postTarget.findMany({
    where: {
      scheduledPostId: post.id,
      scheduledPost: { publishTransport: null },
      status: "PUBLISHED",
      platformPostId: { not: null },
      platformPost: { is: null },
      connectedAccount: {
        platform: { in: [...MINTABLE_PLATFORMS] as Platform[] },
      },
    },
    select: {
      id: true,
      connectedAccountId: true,
      platformPostId: true,
      publishedAt: true,
      connectedAccount: { select: { platform: true } },
    },
  });

  for (const target of toMint) {
    const platform = target.connectedAccount.platform;
    try {
      await trackPublishedPost({
        postTargetId: target.id,
        connectedAccountId: target.connectedAccountId,
        platform: platform as Platform,
        platformPostId: target.platformPostId as string,
        // Caption is owned by the feed sync on an existing row; on a fresh mint
        // we have nothing better than "unknown" and a wrong caption is worse.
        caption: null,
        mediaUrl: null,
        // The permalink is only in hand when THIS pass matched the URL to the
        // target. On a crash re-entry the cell is still in `assigned` (it is
        // built from every target, not only the claimable ones); if it somehow
        // is not, a null permalink is honest — the id is what earnings join on.
        permalinkUrl: assigned.get(target.id)?.url ?? null,
        postedAt: target.publishedAt ?? publishedAt,
      });
      minted += 1;
    } catch (err) {
      // `trackPublishedPost` files its own PUBLISH_PLATFORM_POST_MINT_FAILED
      // alert before re-throwing. The post IS live either way, and the feed
      // sync will pick it up — so this must not un-publish anything.
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        `[sheet-handoff-writeback] post ${post.id} target ${target.id}: ` +
          `PlatformPost mint failed —`,
        message,
      );
      untracked.push({ platform, reason: `mint failed: ${message}` });
    }
  }

  // A target this pass PUBLISHED on a mintable platform that no post_link
  // could be matched to never reaches the query above (it has no id), so it is
  // reported here — the real gap audit 2.5 flags.
  for (const { target, url } of claimed) {
    if (!MINTABLE_PLATFORMS.has(target.platform)) continue;
    if (url?.platformPostId) continue;
    untracked.push({
      platform: target.platform,
      reason: "no post_link could be matched to this account",
    });
  }

  // ── 3. The paper trail — when THIS pass published, or repaired tracking. ──
  // `minted > 0` with `claimed.length === 0` is the crash re-entry above: the
  // publish happened on an earlier tick and this tick fixed what it left.
  if (claimed.length > 0 || minted > 0) {
    await prisma.postLog
      .create({
        data: {
          scheduledPostId: post.id,
          level: "INFO",
          message:
            (claimed.length > 0
              ? `Publication confirmed at ${publishedAt.toISOString()} from the scheduling queue and recorded against ${claimed.length} account(s)`
              : `Tracking repaired at ${new Date(now).toISOString()} for previously published accounts`) +
            (minted > 0 ? `, ${minted} now tracked for views and earnings` : "") +
            (excludedPlatforms.size > 0
              ? `, ${excludedPlatforms.size} on ${[...excludedPlatforms].join("/")} not tracked (excluded by design)`
              : "") +
            (untracked.length > 0
              ? `, ${untracked.length} target(s) published with NO view/earnings tracking ` +
                `(${untracked.map((u) => `${u.platform}: ${u.reason}`).join("; ")}) — ` +
                `see the SHEET_WRITEBACK_PUBLISHED_UNTRACKED alert`
              : "") +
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
    where: { id: post.id, publishHandoff: "SHEET_WRITTEN", publishTransport: null },
    data: { publishHandoff: "SHEET_PUBLISHED" },
  });

  return { settled: true, untracked };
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
  mayResolve: boolean,
): Promise<void> {
  if (result.rejected.length === 0) {
    if (mayResolve) await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED);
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

/** Bound on the DURABLE untracked-check — see its docblock for why this is cheap. */
const UNTRACKED_CHECK_LIMIT = 500;

/**
 * THE DURABLE HALF OF audit 2.5's fix, and a bugfix in its own right (Codex
 * review of c3835129): the FIRST version of this alert was derived from the
 * per-tick `result.untrackedPublished` set — the targets THIS TICK happened
 * to settle untracked. That is transient: a settled post leaves the
 * SHEET_WRITTEN scan PERMANENTLY the instant it settles (the module's own
 * idempotency key 1), so the very next tick — even one that does nothing at
 * all (`written: []`) — would see an EMPTY set and auto-resolve the alert,
 * while the post from the previous tick was still, durably, untracked.
 * Reproduced: a tick with zero SHEET_WRITTEN rows unconditionally resolved
 * this code, with no query of the actual state. Green board, real gap,
 * invisible forever — worse than not alerting.
 *
 * This function re-derives the TRUE, CUMULATIVE state on EVERY call,
 * independent of anything any particular tick scanned or settled: every
 * `PostTarget` that is PUBLISHED, on a MINTABLE platform (TikTok/YouTube/
 * Facebook/Instagram — via the SAME `MINTABLE_PLATFORMS` set the mint
 * loop uses, not a copy that could drift),
 * belongs to a staff-handoff post (`ScheduledPost.publishHandoff =
 * SHEET_PUBLISHED`), and STILL has no `PlatformPost`. Self-correcting in
 * BOTH directions with no extra bookkeeping: stays open for as long as any
 * such target exists, and clears itself the moment one is backfilled
 * (`scripts/backfill-platform-post-mints.ts` or a manual mint) — the next
 * call simply finds one fewer row.
 *
 * CHEAP ENOUGH TO RUN UNCONDITIONALLY EVERY TICK: the join's SELECTIVE side
 * is `ScheduledPost.publishHandoff = SHEET_PUBLISHED`, which is (a) covered
 * by the existing `@@index([publishHandoff, scheduledAt])` and (b) only EVER
 * set on the small staff-handoff cohort (boosted campaigns routed to the
 * partner Sheet) — never on the bulk of ordinary auto-published posts, which
 * stay `publishHandoff: null` forever. Postgres's planner picks its own join
 * order from that selectivity regardless of which model roots the Prisma
 * query textually, so this is nowhere near a scan of `PostTarget` (or
 * `ScheduledPost`) as a whole. `UNTRACKED_CHECK_LIMIT` is a defensive cap,
 * not a tuning knob — hitting it means hundreds of untracked posts, which is
 * already a five-alarm incident regardless of this alert.
 *
 * DB-only (no Google Sheets call), so it is called FIRST, unconditionally,
 * before the Sheet is even reached — it must run whether or not the rest of
 * the sweep can.
 */
async function checkUntrackedPublishedPosts(now: number): Promise<void> {
  // Rooted from PostTarget, not ScheduledPost: a single flat query for
  // exactly the rows this alert is about, and — deliberately — a DIFFERENT
  // Prisma call shape from the `written` scan a few lines below, so the two
  // can never be confused for the same query at a glance or in a mock.
  const rows = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHED",
      platformPost: { is: null },
      connectedAccount: { platform: { in: [...MINTABLE_PLATFORMS] as Platform[] } },
      scheduledPost: { publishHandoff: "SHEET_PUBLISHED" as const, publishTransport: null },
    },
    take: UNTRACKED_CHECK_LIMIT,
    select: { scheduledPostId: true, connectedAccount: { select: { platform: true } } },
  });

  const untracked = rows.map((t) => ({
    postId: t.scheduledPostId,
    platform: t.connectedAccount.platform,
  }));

  if (untracked.length === 0) {
    await resolveWritebackAlert(ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED);
    return;
  }

  const sample = untracked.slice(0, ALERT_SAMPLE_IDS);
  for (const u of untracked) {
    console.error(
      `[sheet-handoff-writeback] post ${u.postId} is PUBLISHED with NO tracking on ${u.platform}`,
    );
  }

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED,
    ids: sample.map((u) => `${u.postId}:${u.platform}`),
    now,
  });
  if (decision.suppress) return;
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED,
    message:
      `${untracked.length} staff-published target(s) are PUBLISHED with NO view or ` +
      `earnings tracking, right now — this is the durable count, not a per-tick sample. ` +
      `Each looks live and normal everywhere except it will never accrue views or pay ` +
      `out. Find the real post_link and reconcile via the PlatformPost backfill tooling; ` +
      `this alert clears itself once none remain.`,
    context: { count: untracked.length, sample },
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
      // Same predicate as the count above, or the sample names posts the
      // count did not include.
      where: {
        publishHandoff: "SHEET_WRITTEN",
        publishTransport: null,
        status: { in: [...SETTLEABLE_POST_STATUS_LIST] },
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
      `more than ${hours}h past their scheduled time with no "post_link" filled in. ` +
      `Sample (${sampleIds.length} of ${result.overdue}): ${sampleIds.join(", ")}`,
  );
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK,
    code: ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
    message:
      `${result.overdue} scheduled post(s) are in the staff Sheet more than ${hours}h past ` +
      `their slot with the "post_link" column still empty. Either they were never ` +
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
