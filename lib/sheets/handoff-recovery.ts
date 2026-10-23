/**
 * lib/sheets/handoff-recovery.ts — THE SWEEP THAT OWNS A FAILED HANDOFF.
 *
 * ═══ THE DEFECT THIS CLOSES (D1) ═══════════════════════════════════════════
 * `handOffToExternalSheet` (lib/scheduling/enqueue.ts) persists
 * `publishHandoff = SHEET_PENDING` BEFORE it writes the Sheet, on purpose: an
 * un-written but sweep-excluded row fails to publish (recoverable), whereas an
 * unmarked row publishes itself with no staff intent (irreversible).
 *
 * That ordering was right. What was missing is the OTHER half. A row left
 * SHEET_PENDING is excluded from `recoverOverdueScheduledPosts`, from
 * `recoverDriveTargetlessShells` and from the worker's publish claim (all of
 * which filter `NOT_HANDED_OFF_WHERE`), AND it is absent from the Sheet. So it
 * was in no queue at all: not on the publish rail, not in front of staff, and —
 * because spec Q10 forbids telling the customer a human is involved — with
 * nobody to notice. The creator's post simply never went out. THIS MODULE IS THE
 * MISSING OWNER.
 *
 * ⛳ AND SINCE 2026-08-13 IT OWNS THE MONEY TOO. `refundUnplaceableScheduledPost`
 * used to refund the credits the instant the append failed. This sweep then
 * placed the same row, the partner posted it, and nothing re-charged (the debit's
 * idempotency key is claimed) — a premium post delivered free. The refund is now
 * gated on the row having reached NO rail, so a `SHEET_PENDING` row stays
 * CHARGED because THIS sweep is expected to deliver it. The corollary is a duty:
 * the STALE alert below names the held credits, because if a human cancels the
 * post instead of placing it, that human owes the refund.
 *
 * ═══ WHY THE MARKER IS RETRIED, NEVER CLEARED ══════════════════════════════
 * The tempting alternative is "on a Sheet-write failure, clear `publishHandoff`
 * so the ordinary recovery sweeps own the row again". That is REFUSED, and the
 * reason is idempotency, not tidiness:
 *
 *   A failed `values:append` is NOT proof that nothing was appended. A request
 *   that timed out, was aborted at our 8s ceiling, or died between Google
 *   committing the row and the response reaching us, is INDISTINGUISHABLE from
 *   one Google never saw. Clearing the marker on that evidence hands the post
 *   back to the auto-publisher — so the worker publishes it AND a staff member
 *   publishes the row sitting in the Sheet. A double post is irreversible; a
 *   late post is not.
 *
 * Clearing it is also a direct contradiction of spec Q4 for the NOT_CONFIGURED
 * and AUTH cases, where nothing is wrong with the post at all — only with this
 * service's credentials — and auto-publishing a PRO/MAX post is precisely the
 * outcome the whole unit exists to prevent.
 *
 * ═══ SO THE RETRY IS MADE IDEMPOTENT INSTEAD ═══════════════════════════════
 * Before appending anything, the sweep READS the sheet's identity columns and
 * asks the question the failure left open: "is the row I was trying to write
 * already there?" (`handoffSheetRowKey` = post id + scheduled-for; see that
 * function for why the post id alone is not enough). If it is, the earlier
 * append DID land and the sweep only flips the marker to SHEET_WRITTEN. If it
 * is not, the append genuinely never happened and is safe to redo.
 *
 * That read is what makes retrying safe, and it is why this sweep — not a
 * `catch` in the delivery path — is where recovery belongs: at the moment of
 * failure we cannot afford the extra round-trip inside a user's request (two of
 * the scheduling call sites hold a 10s advisory lock), and we do not yet know
 * whether Google is reachable at all.
 *
 * ═══ AND THE ALERTING OWNER DECISION D6 REQUIRES ═══════════════════════════
 * D6 (docs/plans/ripple-v2-owner-decisions-2026-08-03.md): "Stale-Sheet-row
 * alerting ships AT THE SAME TIME, not after. Q10 traded away customer-facing
 * transparency IN EXCHANGE FOR internal alerting. Only half that trade has been
 * paid." Every row this sweep cannot place is alerted, and the sweep being
 * unable to run AT ALL (unset variables, revoked staff token, unreadable sheet)
 * is alerted separately — because those two need different humans.
 *
 * PRISMA/FETCH-ONLY. Imported by `worker/index.ts`; never by `lib/scheduling`.
 */
import type { PublishHandoff } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { shouldSuppressUnchangedSetAlert } from "@/lib/alerts/unchanged-set-suppression";
import { getHandoffSheetConfig } from "./handoff-config";
import { getHandoffAccessToken } from "./client";
import {
  appendScheduledPostRow,
  confirmHandoffSheetRow,
  fetchHandoffSheetRowKeys,
  handoffSheetRowKey,
  retractHandoffSheetRowsForPost,
} from "./handoff-writer";

/**
 * How long a row must have sat SHEET_PENDING before the sweep may touch it.
 *
 * ⛔ THIS IS A DOUBLE-APPEND GUARD, NOT A POLITENESS DELAY. A handoff in flight
 * is SHEET_PENDING for the whole window between the marker write and the append
 * response — up to two 8s Google calls (`REQUEST_TIMEOUT_MS` in ./client.ts).
 * A sweep that picked such a row up would race the request that owns it, and
 * the identity read cannot help: the in-flight append may not have reached
 * Google yet when the sweep reads. Five minutes is ~19x that ceiling.
 */
export const HANDOFF_PENDING_GRACE_MS = 5 * 60 * 1000;

/**
 * Rows one tick may attempt. Each miss costs ONE `values:append`; the token and
 * the identity read are minted once for the whole batch.
 */
const SWEEP_BATCH = 50;

/**
 * How long a row must have sat SHEET_PENDING before the ALERT may name it.
 *
 * Deliberately MUCH shorter than the append grace above, because the two guard
 * different things. The append grace must clear the whole in-flight request
 * (two 8s Google calls) AND stay clear of the request that owns the row.
 * Alerting only has to avoid calling a live handoff "stranded", so ~2x that
 * 16s ceiling is enough — and a shorter window is what makes the incident
 * survive a creator who keeps editing the post: every edit pushes `updatedAt`
 * forward, and at a 5-minute window a row edited every four minutes is invisible
 * to the count, so the sweep RESOLVES the incident under a post that is charged
 * and absent from the Sheet.
 */
const HANDOFF_STRANDED_ALERT_GRACE_MS = 30 * 1000;

/**
 * The only status a stranded row may still be PLACED under.
 *
 * ⛔ WITHOUT THIS THE SWEEP PUBLISHES CANCELLED WORK. Nothing in the repo ever
 * writes `publishHandoff` back to `null` — the marker is set at handoff and only
 * ever moves forward to SHEET_WRITTEN / SHEET_PUBLISHED. So a row whose append
 * failed keeps SHEET_PENDING through a creator cancel (`PATCH {status:
 * "CANCELLED"}`), through a DELETE, and through every demotion back to
 * PENDING_APPROVAL (approval rising edge, resubmit, superseded-video re-hold).
 * Scanning on the marker alone therefore hands a human a video the creator
 * called off, or one nobody approved — irreversible once published.
 *
 * This is the same rule `handoff-writeback.ts` already enforces on the way back
 * (`SETTLEABLE_POST_STATUSES`); it is not duplicated by import because that set
 * also admits PUBLISHED / PARTIALLY_PUBLISHED for settle RE-ENTRY, which are not
 * things to place in front of staff a second time.
 *
 * An unplaceable row is NOT dropped: it stays SHEET_PENDING and is counted by
 * the STALE alert below, whose text names the credits still held on it.
 */
const PLACEABLE_POST_STATUS = "SCHEDULED" as const;

/** Bounded id sample folded into an alert. The `count` carries the true total. */
const ALERT_SAMPLE_IDS = 20;

/**
 * Every row that is charged, marked SHEET_PENDING and not plausibly in flight —
 * regardless of status, and regardless of the append window. This is the ALERT
 * set, deliberately WIDER than the set the sweep may place.
 */
function strandedWhereAt(now: number) {
  return {
    publishHandoff: "SHEET_PENDING" as const,
    publishTransport: null,
    updatedAt: { lte: new Date(now - HANDOFF_STRANDED_ALERT_GRACE_MS) },
  };
}

export interface HandoffRecoveryResult {
  /** Rows past the grace window this tick examined. */
  scanned: number;
  /** Rows whose earlier append HAD landed — marker corrected, nothing appended. */
  confirmedAlreadyWritten: number;
  /** Rows genuinely re-appended and confirmed by this sweep. */
  reWritten: number;
  /** Rows the sweep tried and could not place. Still SHEET_PENDING. */
  stillPending: number;
  /** Rows whose append threw outright. Counted, never fatal to the batch. */
  appendErrors: number;
  /**
   * Why the sweep could not even try, when it could not. `null` on a tick that
   * ran (including one with nothing to do).
   */
  blocked: null | {
    kind: "NOT_CONFIGURED" | "AUTH" | "NOT_FOUND" | "TRANSIENT" | "SCHEMA_MISMATCH";
    error: string;
    missing: readonly string[];
  };
  /** Ids this sweep placed (confirmed or re-written), for logging. */
  placedIds: string[];
}

const EMPTY: HandoffRecoveryResult = {
  scanned: 0,
  confirmedAlreadyWritten: 0,
  reWritten: 0,
  stillPending: 0,
  appendErrors: 0,
  blocked: null,
  placedIds: [],
};

/**
 * Find `SHEET_PENDING` rows whose handoff never completed, place them in the
 * staff Sheet idempotently, and alert on whatever is left.
 *
 * Safe to run on every worker tick and at boot. Makes NO Google call at all
 * when there is nothing pending — which is every tick in every environment
 * until the four handoff variables are set AND a handoff has failed.
 */
export async function recoverPendingSheetHandoffs(
  now: number = Date.now(),
): Promise<HandoffRecoveryResult> {
  const cutoff = new Date(now - HANDOFF_PENDING_GRACE_MS);
  const at = new Date(now);

  // `updatedAt` is the age signal, NOT `publishHandoffAt` — that column stays
  // NULL for exactly this set (see the schema docblock), which is what makes
  // "handed off but never written" expressible in the first place. Any later
  // edit to the row pushes `updatedAt` forward and DELAYS the retry by another
  // grace window; that is the safe direction (never early, never a race with
  // the request that owns the row) and it is why the alert below counts what is
  // still pending rather than trusting this window to be exhaustive (see
  // `strandedWhereAt`, which is what actually makes that sentence true).
  const pendingWhere = {
    publishHandoff: "SHEET_PENDING" as const,
    publishTransport: null,
    status: PLACEABLE_POST_STATUS,
    updatedAt: { lte: cutoff },
    // ⛔ NEVER PLACE A ROW FOR A TORN-DOWN DEAL (owner ruling 2026-09-06).
    // Without this the two sweeps in this file fight each other: this one
    // APPENDS an archived deal's stranded row into the Sheet and
    // `retractArchivedCampaignHandoffs` deletes it again on the same tick, and
    // in the window between them a partner posts for a deal that no longer
    // exists. `campaignId: null` (an ordinary personal post) is unaffected —
    // the OR is what keeps a nullable relation from excluding it.
    OR: [{ campaignId: null }, { campaign: { archivedAt: null } }],
  };

  const pending = await prisma.scheduledPost.findMany({
    where: pendingWhere,
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true, scheduledAt: true, status: true },
  });

  if (pending.length === 0) {
    // Nothing this tick may PLACE. That is not the same as "nothing is
    // stranded": a CANCELLED / PENDING_APPROVAL row keeps the marker and keeps
    // its charged credits, and a row edited inside the grace window is merely
    // deferred. Count those before closing anything, or the incident is
    // resolved out from under a post that is paid for and not in the Sheet.
    const idle: HandoffRecoveryResult = { ...EMPTY };
    idle.stillPending = await prisma.scheduledPost.count({
      where: strandedWhereAt(now),
    });
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
      code: ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
    });
    // Resolves STALE itself when the count is 0, so a later recurrence reopens
    // fresh rather than deduping into a stale row.
    await alertStillPending(idle, now);
    return idle;
  }

  const result: HandoffRecoveryResult = {
    ...EMPTY,
    scanned: pending.length,
    placedIds: [],
  };

  // ── Can we act at all? ────────────────────────────────────────────────────
  // Each of these is a DIFFERENT human's problem, so each is reported as such
  // rather than flattened into "the sweep failed". Note the ordering mirrors
  // the delivery path: configuration is checked before any network call.
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    result.blocked = {
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `${pending.length} scheduled post(s) are marked SHEET_PENDING but the ` +
        `handoff Sheet is not configured on this service (${config.missing.join(", ")} ` +
        `missing or blank), so they cannot be placed. They will NOT auto-publish.`,
    };
    await alertBlocked(result, pending, now);
    return result;
  }

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) {
    result.blocked = { kind: token.kind, error: token.error, missing: [] };
    await alertBlocked(result, pending, now);
    return result;
  }

  // ONE read for the whole batch. This is the idempotency mechanism — see the
  // module header. A failure to READ must never be treated as "not present":
  // that is the assumption that appends a duplicate row.
  const existing = await fetchHandoffSheetRowKeys(config.value, token.value);
  if (!existing.ok) {
    result.blocked = { kind: existing.kind, error: existing.error, missing: [] };
    await alertBlocked(result, pending, now);
    return result;
  }

  for (const post of pending) {
    // One row must never cost the other 49 their tick. `appendScheduledPostRow`
    // documents that it never throws, but a breach of that (or of the two
    // prisma writes here) would otherwise abort the loop AND skip the alerting
    // at the tail — leaving the batch neither placed nor reported.
    try {
      const key = handoffSheetRowKey(post.id, post.scheduledAt);
      if (existing.value.has(key)) {
        // The earlier append DID land; only the marker (or the response) was
        // lost. Correcting the marker is the entire remedy — appending here is
        // what would put the same post in front of staff twice.
        const claimed = await confirmHandoffSheetRow(post.id, at);
        if (claimed > 0) {
          result.confirmedAlreadyWritten += 1;
          result.placedIds.push(post.id);
        }
        continue;
      }

      const written = await appendScheduledPostRow({
        postId: post.id,
        config: config.value,
        now: at,
        accessToken: token.value,
      });
      if (written.ok) {
        result.reWritten += 1;
        result.placedIds.push(post.id);
      } else if (written.kind === "POST_UNAVAILABLE") {
        // The row was deleted between the scan and the append. Nothing to place
        // and nothing stranded — it is not counted as a failure.
        continue;
      } else {
        console.error(
          `[sheet-handoff-recovery] post ${post.id} could not be placed in the ` +
            `staff Sheet (${written.kind}): ${written.error}`,
        );
      }
    } catch (err) {
      result.appendErrors += 1;
      console.error(
        `[sheet-handoff-recovery] post ${post.id} threw while being placed; the ` +
          `rest of the batch continues and the row stays SHEET_PENDING: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  if (result.placedIds.length > 0) {
    console.log(
      `[sheet-handoff-recovery] placed ${result.placedIds.length} stranded handoff(s) ` +
        `(${result.confirmedAlreadyWritten} already in the Sheet, ${result.reWritten} re-appended): ` +
        result.placedIds.join(", "),
    );
  }

  // ── What is STILL pending? ────────────────────────────────────────────────
  // A fresh COUNT rather than arithmetic on the loop: the batch cap, a row that
  // was edited mid-tick, and a concurrent handoff all make the count the only
  // honest total. Counted over the WIDER stranded set, not the placeable one —
  // a row this sweep may not place (cancelled, held, freshly edited) is exactly
  // the row a human must be told about, credits and all.
  result.stillPending = await prisma.scheduledPost.count({
    where: strandedWhereAt(now),
  });
  await alertStillPending(result, now);
  return result;
}

/** Bounded, deterministic sample of the scanned rows (oldest slot first). */
function sampleIdsOf(rows: { id: string }[]): string[] {
  return rows.slice(0, ALERT_SAMPLE_IDS).map((r) => r.id);
}

/**
 * The sweep could not run. Fires SWEEP_BLOCKED (an OPERATOR fixes credentials)
 * AND leaves the pending rows counted under STALE (a HUMAN must publish them),
 * because both facts are true and they need different people.
 */
async function alertBlocked(
  result: HandoffRecoveryResult,
  pending: { id: string }[],
  now: number,
): Promise<void> {
  const blocked = result.blocked;
  if (!blocked) return;
  const sampleIds = sampleIdsOf(pending);

  console.error(`[sheet-handoff-recovery] ${blocked.error}`);

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
    code: ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
    ids: [...sampleIds, `kind:${blocked.kind}`, `count:${pending.length}`],
    now,
  });
  if (!decision.suppress) {
    await recordAlert({
      // NOT_CONFIGURED and AUTH can never clear on their own — no retry helps
      // and every tick that passes is another creator's post not going out.
      severity:
        blocked.kind === "NOT_CONFIGURED" || blocked.kind === "AUTH"
          ? "CRITICAL"
          : "ERROR",
      source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
      code: ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
      message: blocked.error,
      context: {
        kind: blocked.kind,
        missing: [...blocked.missing],
        pendingCount: pending.length,
        sampleIds,
        setFingerprint: decision.setFingerprint,
      },
    });
  }

  result.stillPending = pending.length;
  await alertStillPending(result, now, sampleIds);
}

/**
 * The rows a human must now deal with. ERROR, aggregate, deduped on the
 * (source, code) fingerprint and suppressed while the set is unchanged — the
 * sweep runs every 60s and a stuck row would otherwise alert ~1,440 times a day
 * for nothing new.
 *
 * ⛳ ERROR, NOT WARN (2026-08-16) — AND THE REASON IS THE DIGEST, NOT THE
 * TAXONOMY. `runHealthAlertDigest` (lib/health/digest.ts) queries
 * `severity: "CRITICAL"` and `severity: "ERROR"` and NOTHING else. A WARN is
 * therefore not a notification at all: it is a row in `SystemAlert` that
 * somebody has to open an admin page and go looking for. This alert's own
 * message says a premium row was CHARGED its PREMIUM_POST credits, was NOT
 * refunded, and needs a hand-refund if it is cancelled — money moved backwards
 * and nobody was told.
 *
 * ⚠️ Raising the severity does NOT raise the volume. The rate limiter here is
 * `shouldSuppressUnchangedSetAlert` (the paragraph above), which collapses an
 * unchanged set regardless of severity; and the digest re-notifies an ongoing
 * ERROR at most once per DIGEST_RENOTIFY_MS. Severity was never what kept the
 * 60s tick quiet. Its neighbour SHEET_HANDOFF_SWEEP_BLOCKED has been
 * ERROR/CRITICAL all along for the same class of problem.
 */
async function alertStillPending(
  result: HandoffRecoveryResult,
  now: number,
  knownSample?: string[],
): Promise<void> {
  if (result.stillPending === 0) {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
      code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    });
    return;
  }

  const sampleIds =
    knownSample ??
    sampleIdsOf(
      await prisma.scheduledPost.findMany({
        where: strandedWhereAt(now),
        orderBy: { scheduledAt: "asc" },
        take: ALERT_SAMPLE_IDS,
        select: { id: true },
      }),
    );

  const decision = await shouldSuppressUnchangedSetAlert({
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
    code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    ids: [...sampleIds, `count:${result.stillPending}`],
    now,
  });
  if (decision.suppress) return;

  console.warn(
    `[sheet-handoff-recovery] ${result.stillPending} scheduled post(s) are still ` +
      `SHEET_PENDING — handed off to the staff Sheet but NOT confirmed written. ` +
      `They will NOT auto-publish and no human has been shown them. ` +
      `Sample (${sampleIds.length} of ${result.stillPending}): ${sampleIds.join(", ")}` +
      (result.stillPending > sampleIds.length
        ? ` (+${result.stillPending - sampleIds.length} more)`
        : ""),
  );
  await recordAlert({
    // ⛔ ERROR — see this function's docblock. WARN is invisible to the health
    // digest, and this message names un-refunded credits.
    severity: "ERROR",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
    code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    message:
      `${result.stillPending} scheduled post(s) are marked SHEET_PENDING — routed to the ` +
      `staff Sheet but never confirmed written. Each is excluded from every recovery ` +
      `sweep and blocked at the publish worker, so it will NOT auto-publish, and spec ` +
      `Q10 means the creator has not been told. Each needs a human to place it in the ` +
      `Sheet (or to cancel it). ⛔ CHECK THE STATUS FIRST: a row that is CANCELLED or ` +
      `PENDING_APPROVAL keeps this marker forever (nothing clears it) and must NOT be ` +
      `placed — the creator called it off or nobody approved it; it only needs the ` +
      `refund. ⚠️ A premium row was CHARGED its PREMIUM_POST credits ` +
      `at handoff and was NOT refunded — the row reached the rail, so this sweep is ` +
      `what delivers it (see refundUnplaceableScheduledPost). If you CANCEL one ` +
      `instead of placing it, refund those credits by hand: SCHEDULED_POST/<post id>.`,
    context: {
      count: result.stillPending,
      scanned: result.scanned,
      confirmedAlreadyWritten: result.confirmedAlreadyWritten,
      reWritten: result.reWritten,
      blockedKind: result.blocked?.kind ?? null,
      sampleIds,
      setFingerprint: decision.setFingerprint,
    },
  });
}

/**
 * ═══ THE PARTNER'S HALF OF "TELL SOMEBODY THIS DEAL WAS ARCHIVED" ══════════
 *
 * Owner, 2026-09-06: *"I mean yeah it should notify the partner if the boosted
 * campaign was archived"*.
 *
 * A `SystemAlert` reaches ADMINS. The PARTNER works from the staff handoff
 * Sheet — that is where a boosted deal's queued rows live, and it is the same
 * surface the owner complained about before (*"deleting a boosted post isnt
 * getting rid of it from the google sheet for some reaosn"*). Archiving a deal
 * touched none of it: `lib/campaign-archive.ts` writes `archivedAt`, blocks new
 * posts and pauses Drive folders, and every row already handed off stayed LIVE
 * in front of a human. The partner kept posting for a deal that had been torn
 * down. THIS SWEEP IS THE NOTIFICATION, and it is a deletion rather than a
 * message because a message a partner has to read is not what stops them.
 *
 * ═══ WHY A SWEEP AND NOT A CALL FROM `archiveCampaign` ═════════════════════
 * A Google round-trip must not sit inside — or immediately after — the archive
 * transaction: it would join a user request's latency and its failure surface,
 * and a crash between the archive write and the retraction would leave the deal
 * archived with live rows and NOTHING to re-drive them. This sweep re-derives
 * its whole work list from `Campaign.archivedAt` every tick, so every crash
 * window closes by construction:
 *
 *   · DEATH BETWEEN THE ARCHIVE WRITE AND THE RETRACTION — the next tick finds
 *     the same rows from database state and retracts them. Nothing is lost;
 *     what is spent is one tick of latency, which is named, not hidden.
 *   · TWO ARCHIVES AT ONCE — irrelevant here. The sweep reads state, not events,
 *     so N archives of the same deal produce ONE work item. It also runs inside
 *     the `scheduled-overdue-recovery` cron lock with its siblings, so two
 *     replicas never sweep concurrently.
 *   · A RETRY AFTER A PARTIAL RETRACTION — `retractHandoffSheetRowsForPost` is
 *     idempotent by design: the deleted rows are gone, so a re-run matches
 *     nothing and answers `0`. A batch that got through three of five posts
 *     finishes the other two next tick and re-does nothing.
 *   · A PARTNER MID-WRITE ON ONE OF THOSE ROWS — two guards, both already in
 *     `retractLiveRows` and deliberately reused rather than re-implemented:
 *     a row whose `post_link` is filled is SKIPPED (their answer is the only
 *     record the post went out — ⛔ never delete it), and every target row is
 *     RE-READ immediately before it is touched, so a row that moved under us
 *     fails the batch instead of deleting the wrong post's row. A failure is
 *     alerted and retried next tick.
 *
 * ⛳ ITS SIBLING SWEEP IS THE OTHER HALF OF THE SAME RULE. `pendingWhere` in
 * `recoverPendingSheetHandoffs` now excludes archived campaigns, or that sweep
 * would APPEND a torn-down deal's stranded row while this one deletes it.
 *
 * ⚠️ IT IS NOT LIMITED TO BOOSTED DEALS, AND THAT IS DELIBERATE. `publishHandoff`
 * is only ever set on the external-handoff rail, so "has a Sheet row" already
 * means "a human is holding an instruction for this". Keying off that instead of
 * `fulfilment` also keeps the sweep clear of the written-but-unapplied
 * `fulfilment` column, which would throw P2022 in every environment today.
 *
 * Makes ZERO Google calls when no archived campaign has a handed-off post —
 * which is every tick in every environment until one does.
 */
export interface ArchivedRetractionResult {
  /** Handed-off posts on archived campaigns this tick examined. */
  scanned: number;
  /** Posts whose Sheet rows were confirmed gone (deleted, or already absent). */
  retracted: number;
  /** Posts whose retraction FAILED. Their rows may still be live. */
  failed: number;
}

/**
 * Posts that may still be sitting in front of a partner. Both markers count:
 * `SHEET_WRITTEN` is a row that is definitely there, and `SHEET_PENDING` is one
 * that MAY be (a lost append response is indistinguishable from a failed one) —
 * and asking the Sheet is exactly what the retraction does, so including it
 * costs nothing and closes the ambiguity in the safe direction.
 *
 * `status` is deliberately UNFILTERED. A CANCELLED or PENDING_APPROVAL post on
 * an archived deal has the same problem — a live instruction for work nobody
 * wants — and the four ordinary exits only retract when the creator drives them.
 */
const ARCHIVED_HANDOFF_WHERE = {
  publishTransport: null,
  publishHandoff: { in: ["SHEET_PENDING", "SHEET_WRITTEN"] as PublishHandoff[] },
  campaign: { archivedAt: { not: null } },
} as const;

/**
 * Delete the staff-Sheet rows of every handed-off post whose campaign has been
 * archived. Safe on every tick and at boot; see the docblock above for the race
 * and crash properties.
 */
export async function retractArchivedCampaignHandoffs(): Promise<ArchivedRetractionResult> {
  const result: ArchivedRetractionResult = { scanned: 0, retracted: 0, failed: 0 };

  const posts = await prisma.scheduledPost.findMany({
    where: ARCHIVED_HANDOFF_WHERE,
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true, campaignId: true },
  });
  if (posts.length === 0) return result;
  result.scanned = posts.length;

  for (const post of posts) {
    const retraction = await retractHandoffSheetRowsForPost(
      post.id,
      "its UGC deal was archived",
    ).catch((err: unknown) => ({
      // The writer promises never to throw. If that stops being true, an escaped
      // exception must not kill the rest of the batch.
      ok: false as const,
      kind: "DB_UNAVAILABLE" as const,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    }));

    if (retraction.ok) {
      result.retracted += 1;
      // The row is gone (or was never there). Close any incident this post
      // opened on an earlier tick, so a later recurrence reopens fresh.
      await resolveAlert({
        source: ALERT_SOURCES.CRON_SHEET_ARCHIVED_RETRACTION,
        code: ALERT_CODES.SHEET_ARCHIVED_RETRACTION_FAILED,
        entityType: "ScheduledPost",
        entityId: post.id,
      });
      continue;
    }

    result.failed += 1;
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.CRON_SHEET_ARCHIVED_RETRACTION,
      code: ALERT_CODES.SHEET_ARCHIVED_RETRACTION_FAILED,
      entityType: "ScheduledPost",
      entityId: post.id,
      message:
        `UGC deal ${post.campaignId ?? "(none)"} is ARCHIVED but post ${post.id}'s ` +
        `staff-Sheet row could NOT be deleted (${retraction.kind}). A partner is still ` +
        `holding a live instruction for a deal that has been torn down and may publish ` +
        `it to a real audience. This sweep RETRIES every tick and this alert resolves ` +
        `itself when the delete lands — if it does not, delete the row by Post ID by hand.`,
      context: { postId: post.id, campaignId: post.campaignId, kind: retraction.kind },
    });
  }

  return result;
}
