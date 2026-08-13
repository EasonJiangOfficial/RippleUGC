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

/** Bounded id sample folded into an alert. The `count` carries the true total. */
const ALERT_SAMPLE_IDS = 20;

export interface HandoffRecoveryResult {
  /** Rows past the grace window this tick examined. */
  scanned: number;
  /** Rows whose earlier append HAD landed — marker corrected, nothing appended. */
  confirmedAlreadyWritten: number;
  /** Rows genuinely re-appended and confirmed by this sweep. */
  reWritten: number;
  /** Rows the sweep tried and could not place. Still SHEET_PENDING. */
  stillPending: number;
  /**
   * Why the sweep could not even try, when it could not. `null` on a tick that
   * ran (including one with nothing to do).
   */
  blocked: null | {
    kind: "NOT_CONFIGURED" | "AUTH" | "NOT_FOUND" | "TRANSIENT";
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
  // still pending rather than trusting this window to be exhaustive.
  const pendingWhere = {
    publishHandoff: "SHEET_PENDING" as const,
    updatedAt: { lte: cutoff },
  };

  const pending = await prisma.scheduledPost.findMany({
    where: pendingWhere,
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true, scheduledAt: true },
  });

  if (pending.length === 0) {
    // Nothing pending anywhere: close both incidents so a later recurrence
    // reopens fresh rather than deduping into a stale row.
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
      code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    });
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
      code: ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
    });
    return { ...EMPTY };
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
  // honest total. Windowed identically to the scan so a handoff legitimately in
  // flight right now is never reported as stranded.
  result.stillPending = await prisma.scheduledPost.count({ where: pendingWhere });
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
 * The rows a human must now deal with. WARN, aggregate, deduped on the
 * (source, code) fingerprint and suppressed while the set is unchanged — the
 * sweep runs every 60s and a stuck row would otherwise alert ~1,440 times a day
 * for nothing new.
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
        where: {
          publishHandoff: "SHEET_PENDING",
          updatedAt: { lte: new Date(now - HANDOFF_PENDING_GRACE_MS) },
        },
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
    severity: "WARN",
    source: ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY,
    code: ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    message:
      `${result.stillPending} scheduled post(s) are marked SHEET_PENDING — routed to the ` +
      `staff Sheet but never confirmed written. Each is excluded from every recovery ` +
      `sweep and blocked at the publish worker, so it will NOT auto-publish, and spec ` +
      `Q10 means the creator has not been told. Each needs a human to place it in the ` +
      `Sheet (or to cancel it). ⚠️ A premium row was CHARGED its PREMIUM_POST credits ` +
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
