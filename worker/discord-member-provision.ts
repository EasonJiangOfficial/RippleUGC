/**
 * Discord member provisioning sweep — the Railway-side clock for the
 * auto-created private support + editing channels.
 *
 * ═══ WHY A SWEEP AND NOT A GATEWAY SOCKET ══════════════════════════════════
 * Discord has NO outbound webhook for "a member joined". The only push channel
 * for GUILD_MEMBER_ADD is the GATEWAY (a persistent WebSocket), which:
 *   - cannot live in a Next route at all (Vercel is serverless; the app/worker
 *     boundary is pinned by __tests__/architecture-invariants.test.ts), and
 *   - would need a new runtime dependency (discord.js / @discordjs/ws) or a
 *     hand-rolled identify/heartbeat/resume state machine, inside a process
 *     that already runs 19 BullMQ workers and 38 crons, and
 *   - is duplicated per replica: every worker replica would hold its own
 *     gateway session and receive the SAME join event, so a "create channels"
 *     handler would race with itself, and
 *   - LOSES events across a deploy — a join that happens while the worker is
 *     restarting is gone forever, with nothing to reconcile against.
 *
 * A REST reconciliation pass has none of those problems. It needs no new
 * dependency (plain fetch, the same transport the existing Discord messaging
 * provider uses), it runs under the existing Redis cron lock so exactly one
 * replica works a tick, it is idempotent BY CONSTRUCTION (it asks "who is
 * missing channels?" rather than "what just happened?"), it self-heals after
 * any downtime, and it detects departures for free.
 *
 * The cost, stated honestly: LATENCY. A new member waits up to one tick
 * (10 minutes) instead of ~1 second. That is the trade, and for "your private
 * channels are being set up" it is the right one. Note that the gateway route
 * would ALSO require the SERVER MEMBERS privileged intent, so the intent is not
 * a differentiator between the two designs.
 *
 * This file is ORCHESTRATION ONLY. All logic lives in lib/discord/*, which is
 * prisma + fetch and imports nothing from worker/ — the worker imports lib, lib
 * never imports worker.
 */
import {
  runDiscordMemberProvisioning,
  type ProvisionSummary,
} from "@/lib/discord/provisioning";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

export type { ProvisionSummary };

/**
 * ⛔ E-3 FIX. `git grep -c recordAlert -- lib/discord/` was zero before this.
 * A revoked (or otherwise broken) bot token made `runDiscordMemberProvisioning`
 * stop cold and return an EMPTY summary — seen/provisioned/failed/departed all
 * 0, only `stoppedReason` set — and `worker/index.ts`'s cron wrapper only
 * `console.log`s when one of those counts is non-zero. So the failure never
 * even reached stdout, let alone anyone's attention, while new creators got
 * no channels AND the E-2 overwrite-repair rotation silently stopped running
 * (it shares this same tick). This is what made E-1 and E-2 invisible.
 *
 * Wired into the SAME alerting system every other worker sweep uses
 * (`recordAlert`/`resolveAlert`, see e.g. worker/trend-ingest.ts) rather than
 * inventing a new one.
 */
const ALERT_CODE = ALERT_CODES.DISCORD_MEMBER_PROVISION_SWEEP_FAILED;

/**
 * `stoppedReason` prefixes that must NOT alert:
 *   - "not configured" — an intentionally unconfigured deployment (preview,
 *     a fresh environment with no Discord vars yet). Not a bug.
 *   - "waiting out a Discord rate limit" — the ORIGINAL 429 already alerted
 *     the tick it first hit (falls through to the generic branch below,
 *     since its stoppedReason does not start with either prefix here).
 *     Every LATER tick that finds an already-persisted deadline and skips is
 *     expected backoff behavior, not a new failure — alerting on every one
 *     of those would be a real alert storm, not a signal.
 */
function isBenignStop(reason: string): boolean {
  return (
    reason.startsWith("not configured") ||
    reason.startsWith("waiting out a Discord rate limit")
  );
}

/**
 * One reconciliation tick. Never throws — the cron wrapper treats a rejection
 * as a worker alert, and a Discord outage is not worth an alert storm every
 * ten minutes when the summary already says what happened. `recordAlert` /
 * `resolveAlert` themselves never throw either (see lib/alerts/record.ts's
 * contract), so this can only add visibility, never a new way to reject.
 */
export async function runDiscordMemberProvisioningSweep(
  now: Date = new Date(),
): Promise<ProvisionSummary> {
  try {
    const summary = await runDiscordMemberProvisioning(now);
    if (summary.stoppedReason && !isBenignStop(summary.stoppedReason)) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION,
        code: ALERT_CODE,
        message: `Discord member-provisioning sweep stopped early: ${summary.stoppedReason}`,
        context: { seen: summary.seen, failed: summary.failed },
      });
    } else {
      // A clean tick (or a benign no-op) closes any previously open
      // incident, so a LATER genuine failure reopens as a fresh one instead
      // of deduping into a stale row nobody is looking at any more.
      await resolveAlert({ source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION, code: ALERT_CODE });
    }
    return summary;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION,
      code: ALERT_CODE,
      message: `Discord member-provisioning sweep threw: ${message}`,
      error: err,
    });
    return {
      seen: 0,
      provisioned: 0,
      alreadyProvisioned: 0,
      failed: 0,
      departed: 0,
      stoppedReason: `sweep threw: ${message}`,
    };
  }
}
