/**
 * Staleness auto-resolve for SystemAlert rows.
 *
 * THE PROBLEM. `recordAlert` opens a row and only a human (or a purpose-built
 * recovery hook like `checkHeartbeatStaleness`'s) ever closes it. Everything
 * else accumulates forever, so the admin feed fills with incidents that ended
 * weeks ago and the live ones stop standing out. The 2026-07-26 sweep found 64
 * open rows representing 28 distinct problems, several long dead — e.g.
 * `worker/inspiration-ask` still showing "You've hit your weekly limit ·
 * resets Jul 15" thirteen days after that limit reset.
 *
 * NOTE that that motivating example is deliberately NOT covered by the rules
 * below. `worker/inspiration-ask/WORKER_JOB_FAILED` only re-runs when a user
 * asks a question, so its silence measures demand, not health — exactly the
 * "nothing re-runs it" case described under WHY THAT IS SAFE. It is quoted here
 * because it shows what the stale-row problem looks like, not because this
 * sweep closes it; closing it needs a quota-aware clear condition (read the
 * current quota, resolve iff it has reset), which is a different mechanism and
 * belongs with the code that owns the quota. Grouping (the admin panel change)
 * is what stops rows like it from crowding the feed in the meantime.
 *
 * THE RULE. An open alert is auto-resolved when BOTH hold:
 *
 *   1. Its (source, code) has an explicit rule below. There is NO global
 *      default — an alert class is ineligible until someone writes down why
 *      quiet demonstrably means cleared for that class.
 *   2. It has been completely quiet (`lastSeenAt`) for that rule's quiet
 *      period.
 *
 * plus a hard backstop: CRITICAL rows are NEVER auto-resolved, whatever the
 * rules say. A CRITICAL is the one row the owner must see even if it is stale.
 *
 * WHY THAT IS SAFE. "Quiet" only means "cleared" for a condition that is
 * CONTINUOUSLY RE-TESTED. A client crash is re-tested by every page view of
 * every user; a stalled-job event is re-tested every time the queue drains.
 * For those, N days of silence is N days of the system actively failing to
 * reproduce the fault. It is NOT safe for a condition nothing re-runs: e.g.
 * `worker/match-videos/WORKER_JOB_FAILED` ("Invalid
 * prisma.platformPostHash.findMany() invocation") has been quiet for 8 days
 * purely because that code path has not executed — the bug is still there, so
 * that class deliberately has no rule and stays open until someone fixes it.
 * Auto-resolving a still-broken thing is far worse than leaving a stale row.
 *
 * REOPENING IS AUTOMATIC AND IMMEDIATE. `recordAlert`'s ON CONFLICT clause
 * clears `resolvedAt`, increments `reopenCount`, and clears `lastDigestedAt`
 * whenever a resolved fingerprint fires again — so an auto-resolved row that
 * recurs comes back as a fresh, re-notified incident on the very next
 * occurrence. Auto-resolving therefore costs nothing but the stale row; it
 * cannot suppress a recurrence. `lib/alerts/__tests__/auto-resolve.test.ts`
 * asserts that round trip end to end.
 *
 * `resolvedBy` is stamped with AUTO_RESOLVE_RESOLVED_BY so the admin feed can
 * always tell a machine-closed row from a human-closed one.
 */
import { prisma } from "@/lib/prisma";
import { ALERT_CODES, ALERT_SOURCES, type AlertCode, type AlertSource } from "./registry";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Audit label written to `resolvedBy` for every machine-closed stale row. */
export const AUTO_RESOLVE_RESOLVED_BY = "auto/stale";

/**
 * Severities that may never be auto-resolved regardless of the rules below.
 * A CRITICAL row is the escalation surface of last resort; the only thing that
 * should close one is a human or a purpose-built recovery hook that knows the
 * condition actually cleared.
 */
const NEVER_AUTO_RESOLVE_SEVERITIES = ["CRITICAL"] as const;

export interface AutoResolveRule {
  /** Registry source this applies to, or "*" for every source using `code`. */
  source: AlertSource | "*";
  code: AlertCode;
  /** How long the row must have been completely quiet before it is closed. */
  quietMs: number;
  /** Why quiet demonstrably means cleared for THIS class. Required. */
  reason: string;
}

/**
 * The opt-in list. Keyed on (source, code) rather than code alone, because the
 * same code means different things under different sources — see the
 * WORKER_JOB_FAILED discussion in the module header.
 */
export const AUTO_RESOLVE_RULES: readonly AutoResolveRule[] = [
  // ── Client-side errors ────────────────────────────────────────────────────
  // Re-tested by every page view of every user, continuously, at production
  // traffic volume. Ten days of that with zero recurrence is overwhelming
  // evidence the crash is gone (usually because a deploy fixed it). If it is
  // not gone, the next user to hit it reopens the row within seconds.
  {
    source: ALERT_SOURCES.CLIENT_RENDER,
    code: ALERT_CODES.CLIENT_RENDER_CRASH,
    quietMs: 10 * DAY_MS,
    reason: "Every page view re-tests the render path; 10 quiet days = fixed.",
  },
  {
    source: ALERT_SOURCES.CLIENT_RUNTIME,
    code: ALERT_CODES.CLIENT_UNHANDLED_ERROR,
    quietMs: 10 * DAY_MS,
    reason: "Every page view re-tests the runtime; 10 quiet days = fixed.",
  },
  {
    source: ALERT_SOURCES.CLIENT_RUNTIME,
    code: ALERT_CODES.CLIENT_UNHANDLED_REJECTION,
    quietMs: 10 * DAY_MS,
    reason: "Every page view re-tests the runtime; 10 quiet days = fixed.",
  },
  {
    source: ALERT_SOURCES.CLIENT_RUNTIME,
    code: ALERT_CODES.CLIENT_CHUNK_LOAD_ERROR,
    quietMs: 10 * DAY_MS,
    reason:
      "Names one superseded deploy's chunk hash; that URL is unreachable after the next deploy, so it is self-healing by construction.",
  },

  // ── Stalled BullMQ jobs ───────────────────────────────────────────────────
  // A `stalled` event is transient: BullMQ re-queues the job and the queue
  // re-tests the condition on every subsequent drain. Fourteen quiet days is
  // thousands of clean runs. A worker that is fully DOWN (and so cannot emit
  // a stalled event at all) is covered by a different alert entirely —
  // checkHeartbeatStaleness files a CRITICAL HEARTBEAT_MISSED — so closing a
  // stale WORKER_STALLED cannot hide a dead worker.
  {
    source: "*",
    code: ALERT_CODES.WORKER_STALLED,
    quietMs: 14 * DAY_MS,
    reason:
      "Transient re-queue event, re-tested every queue drain; a fully-dead worker surfaces as HEARTBEAT_MISSED instead.",
  },
];

export interface AutoResolveResult {
  /** Rows closed this run, in total. */
  resolved: number;
  /** Per-rule breakdown, for the cron heartbeat / tests. */
  byRule: Array<{ source: string; code: string; resolved: number }>;
}

/**
 * Close every open alert whose class has a rule and whose quiet period has
 * elapsed. Idempotent — a second run in the same minute resolves nothing,
 * because the first run's rows are no longer open.
 *
 * Never throws: alert hygiene must not be able to fail the cron that also
 * prunes the table.
 */
export async function runStaleAlertAutoResolve(
  now: Date = new Date(),
): Promise<AutoResolveResult> {
  const byRule: AutoResolveResult["byRule"] = [];
  let resolved = 0;

  for (const rule of AUTO_RESOLVE_RULES) {
    const cutoff = new Date(now.getTime() - rule.quietMs);
    try {
      const res = await prisma.systemAlert.updateMany({
        where: {
          ...(rule.source === "*" ? {} : { source: rule.source }),
          code: rule.code,
          resolvedAt: null,
          lastSeenAt: { lt: cutoff },
          severity: { notIn: [...NEVER_AUTO_RESOLVE_SEVERITIES] },
        },
        data: { resolvedAt: now, resolvedBy: AUTO_RESOLVE_RESOLVED_BY },
      });
      resolved += res.count;
      if (res.count > 0) {
        byRule.push({ source: rule.source, code: rule.code, resolved: res.count });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(
        `[alerts] auto-resolve failed for ${rule.source}:${rule.code}: ${errMsg}`,
      );
    }
  }

  return { resolved, byRule };
}
