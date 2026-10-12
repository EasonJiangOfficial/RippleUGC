/**
 * Discord member provisioning sweep — the Railway-side clock for the
 * auto-created private support + editing channels and the creator/editor role
 * reconciler.
 *
 * ═══ WHY A SWEEP AND NOT A GATEWAY SOCKET ══════════════════════════════════
 * Discord has NO outbound webhook for "a member joined". The only push channel
 * for GUILD_MEMBER_ADD is the GATEWAY (a persistent WebSocket), which:
 *   - cannot live in a Next route at all (Vercel is serverless; the app/worker
 *     boundary is pinned by __tests__/architecture-invariants.test.ts), and
 *   - would need a new runtime dependency (discord.js / @discordjs/ws) or a
 *     hand-rolled identify/heartbeat/resume state machine, inside a process
 *     that already runs a large fleet of BullMQ workers and crons, and
 *   - is duplicated per replica: every worker replica would hold its own
 *     gateway session and receive the SAME join event, so a "create channels"
 *     handler would race with itself, and
 *   - LOSES events across a deploy — a join that happens while the worker is
 *     restarting is gone forever, with nothing to reconcile against.
 *
 * A REST reconciliation pass has none of those problems. It needs no new
 * dependency (the same `lib/messaging/http.ts` transport the existing Discord
 * messaging provider uses), it runs under the existing Redis cron lock so
 * exactly one replica works a tick, it is idempotent BY CONSTRUCTION (it asks
 * "who is missing channels?" rather than "what just happened?"), it self-heals
 * after any downtime, and it detects departures for free.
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
import { isProdLikeDiscordRuntime } from "@/lib/discord/community-config";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

export type { ProvisionSummary };

/**
 * ⛔ WITHOUT THIS THE FEATURE FAILS INVISIBLY. A revoked bot token, a missing
 * privileged intent or a mistyped guild id makes `runDiscordMemberProvisioning`
 * stop cold and return an EMPTY summary — seen/provisioned/failed/departed all
 * 0, only `stoppedReason` set. `worker/index.ts`'s cron wrapper only logs when
 * one of those COUNTS is non-zero, so the failure would never reach stdout, let
 * alone anyone's attention, while new members got no channels and the overwrite
 * repair (which shares this tick) silently stopped running too.
 *
 * Wired into the SAME alerting system every other worker sweep uses
 * (`recordAlert`/`resolveAlert`) rather than inventing a new one. Both dedupe
 * on a fingerprint of source+code and are throttled, so a persistent outage is
 * ONE open row with an occurrence count, not a row every ten minutes.
 */
const ALERT_CODE = ALERT_CODES.DISCORD_MEMBER_PROVISION_SWEEP_FAILED;

/** `stoppedReason` prefix emitted by `runDiscordMemberProvisioning` when the
 *  required env is absent. Matched as a prefix because the reason names the
 *  missing variables after it. */
const NOT_CONFIGURED_PREFIX = "not configured";

/** Operator text for a blocked free-tier or unlinked removal (Discord 401/403 on kick or its reads). */
export const FREE_TIER_KICK_BLOCKED_MESSAGE =
  "The Ripple bot cannot remove some free-tier or unlinked members from the Discord server. Two causes give this: " +
  "(1) the Ripple bot role is missing Kick Members (Server Settings > Roles), or (2) the member's highest " +
  "role sits at or above the Ripple bot role, so drag the bot role above it (and above UGC Creator).";

/** The kick note with this tick's blocked count, when the sweep reported one. */
function kickBlockedNote(count: number | undefined): string {
  return `${count !== undefined ? `${count} member(s) blocked this tick. ` : ""}${FREE_TIER_KICK_BLOCKED_MESSAGE}`;
}

/**
 * Does this stop deserve an ops alert?
 *
 * ⚠️ "NOT CONFIGURED" IS THE INTERESTING CASE AND IT CUTS BOTH WAYS.
 *   · On a laptop, in CI, and on a Vercel preview, Discord env is absent BY
 *     DESIGN. Alerting there is noise that trains everyone to ignore the alert.
 *   · In a PROD-LIKE runtime the same silence is a half-deployed feature:
 *     members are joining a real guild and nobody is provisioning them. That
 *     must be LOUD, and it is the one failure mode most likely to be shipped
 *     and then forgotten, because everything else about the deploy looks green.
 * So the runtime decides, via `isProdLikeDiscordRuntime()` — the same env
 * reading the rest of the Discord config uses, not a second idea of "is this
 * production".
 *
 * "waiting out a Discord rate limit" never alerts: the ORIGINAL 429 already
 * alerted on the tick it first hit (its own stoppedReason falls through to the
 * generic branch). Every LATER tick that finds an already-persisted deadline
 * and skips is expected backoff behaviour, not a new failure — alerting on each
 * one would be a storm, not a signal.
 */
export function shouldAlertOnStop(
  reason: string,
  prodLike: boolean = isProdLikeDiscordRuntime(),
): boolean {
  if (reason.startsWith("waiting out a Discord rate limit")) return false;
  if (reason.startsWith(NOT_CONFIGURED_PREFIX)) return prodLike;
  return true;
}

/**
 * One reconciliation tick. Never throws — the cron wrapper treats a rejection
 * as a worker alert, and a Discord outage is not worth an alert storm every
 * ten minutes when the summary already says what happened. `recordAlert` /
 * `resolveAlert` themselves never throw either, so this can only add
 * visibility, never a new way to reject.
 */
export async function runDiscordMemberProvisioningSweep(
  now: Date = new Date(),
): Promise<ProvisionSummary> {
  try {
    const summary = await runDiscordMemberProvisioning(now);
    const kickNote = summary.freeTierRevokeBlocked ? `. ${kickBlockedNote(summary.freeTierRevokeBlockedCount)}` : "";
    if (summary.stoppedReason && shouldAlertOnStop(summary.stoppedReason)) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION,
        code: ALERT_CODE,
        message: `Discord member-provisioning sweep stopped early: ${summary.stoppedReason}${kickNote}`,
        context: { seen: summary.seen, failed: summary.failed },
      });
    } else if (summary.failed > 0) {
      // ⛔ A TICK THAT FINISHED IS NOT A TICK THAT WORKED. Only `rate_limited`,
      // `unauthorized` and `forbidden` set `stoppedReason`; every other
      // per-member failure lets the loop run to the end, so the sweep returned
      // "clean" and the branch below RESOLVED the incident while members were
      // still getting nothing. Seen in production 2026-08-24: the 403 incident
      // was resolved at 00:50 with two members failing on `unavailable` in that
      // very tick, and nothing anywhere said so.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION,
        code: ALERT_CODE,
        message:
          `Discord member-provisioning sweep finished but ${summary.failed} of ` +
          `${summary.seen} member(s) failed — see DiscordMemberProvision.lastError${kickNote}`,
        context: { seen: summary.seen, failed: summary.failed },
      });
    } else if (summary.freeTierRevokeBlocked) {
      // Deduped on source+code like the branches above; a blocked kick must
      // not resolve the incident, so it sits before the resolve branch.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.DISCORD_MEMBER_PROVISION,
        code: ALERT_CODE,
        message: `Discord member removal is blocked (${summary.freeTierRevokeBlocked}). ${kickBlockedNote(summary.freeTierRevokeBlockedCount)}`,
        context: { seen: summary.seen, failed: summary.failed },
      });
    } else {
      // A clean tick (or a benign no-op) closes any previously open incident,
      // so a LATER genuine failure reopens as a fresh one instead of deduping
      // into a stale row nobody is looking at any more.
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
