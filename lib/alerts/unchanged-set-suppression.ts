/**
 * Unchanged-set re-alert suppression.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Some alerts are recorded every cron tick even when NOTHING has changed —
 * e.g. `SCHEDULED_SHELLS_ABANDONED` (lib/posts/recover-scheduled.ts) fires a
 * WARN every ~60s the sweep runs, for the SAME unchanged set of abandoned
 * shells. Because `recordAlert` dedupes on (source, code) fingerprint, this
 * doesn't create new rows — it just bumps `occurrenceCount` forever (measured
 * in production: 1,752+ occurrences for 17 unchanged rows). That's pure noise:
 * an operator gains nothing from the 1,753rd identical WARN.
 *
 * `shouldSuppressUnchangedSetAlert` lets a caller fingerprint the SET behind
 * an alert (e.g. the sorted ids of the abandoned rows) and skip the
 * `recordAlert` call entirely when:
 *   - an OPEN incident already exists for this (source, code) fingerprint,
 *   - its last-recorded set fingerprint (persisted in `context.setFingerprint`
 *     by the caller) matches the CURRENT set, AND
 *   - the incident's `lastSeenAt` is within `heartbeatMs` of now.
 *
 * The set is re-alerted (never suppressed) the moment it CHANGES (a new
 * member appears or one clears — a genuinely new fact), or once every
 * `heartbeatMs` (default 24h) even if unchanged, so the incident never goes
 * fully silent — an operator can still see it's ongoing.
 *
 * This is READ-ONLY: it never writes to SystemAlert. The caller is
 * responsible for calling `recordAlert` with `context: { setFingerprint, ... }`
 * whenever this returns `suppress: false`, so the NEXT check has something to
 * compare against.
 *
 * Fail-open: any error reading the existing row (DB blip, timeout) never
 * suppresses — a spurious alert is far cheaper than silently losing a real
 * one.
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { computeFingerprint } from "./record";
import type { AlertCode, AlertSource } from "./registry";

/** Default re-alert cadence for an unchanged set — keeps the incident visible
 *  even with nothing new to report. */
export const DEFAULT_HEARTBEAT_MS = 24 * 60 * 60 * 1000;

/**
 * Stable fingerprint of an id set — order-independent (sorted before
 * hashing), so the same members in any read order produce the same hash.
 * Exported so callers/tests can assert the exact value.
 */
export function hashIdSet(ids: string[]): string {
  const sorted = [...ids].sort();
  return createHash("sha256").update(sorted.join(",")).digest("hex");
}

export interface UnchangedSetDecision {
  /** True iff the caller should SKIP calling recordAlert this tick. */
  suppress: boolean;
  /** The current set's fingerprint — the caller should persist this in the
   *  next recordAlert's context (`context.setFingerprint`) when NOT suppressed. */
  setFingerprint: string;
}

export interface ShouldSuppressUnchangedSetAlertOpts {
  source: AlertSource;
  code: AlertCode;
  /** The full id set the alert is currently about (order doesn't matter). */
  ids: string[];
  now?: number;
  /** Override the default 24h heartbeat cadence (tests only, normally). */
  heartbeatMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Decide whether an unchanged-set alert should be suppressed this tick. See
 * module doc for the full contract.
 */
export async function shouldSuppressUnchangedSetAlert(
  opts: ShouldSuppressUnchangedSetAlertOpts,
): Promise<UnchangedSetDecision> {
  const now = opts.now ?? Date.now();
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const setFingerprint = hashIdSet(opts.ids);

  try {
    const fingerprint = computeFingerprint(opts.source, opts.code);
    const existing = await prisma.systemAlert.findUnique({
      where: { fingerprint },
      select: { context: true, lastSeenAt: true, resolvedAt: true },
    });

    if (
      existing &&
      existing.resolvedAt === null &&
      isRecord(existing.context) &&
      existing.context.setFingerprint === setFingerprint &&
      now - existing.lastSeenAt.getTime() < heartbeatMs
    ) {
      return { suppress: true, setFingerprint };
    }
  } catch (err) {
    // Fail-open — see module doc. Never let a suppression-check failure hide
    // a real alert.
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[alerts] shouldSuppressUnchangedSetAlert read failed (${opts.source}:${opts.code}): ${msg} — proceeding without suppression`,
    );
  }

  return { suppress: false, setFingerprint };
}
