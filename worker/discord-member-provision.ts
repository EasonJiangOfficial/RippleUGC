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

export type { ProvisionSummary };

/**
 * One reconciliation tick. Never throws — the cron wrapper treats a rejection
 * as a worker alert, and a Discord outage is not worth an alert storm every
 * ten minutes when the summary already says what happened.
 */
export async function runDiscordMemberProvisioningSweep(
  now: Date = new Date(),
): Promise<ProvisionSummary> {
  try {
    return await runDiscordMemberProvisioning(now);
  } catch (err) {
    return {
      seen: 0,
      provisioned: 0,
      alreadyProvisioned: 0,
      failed: 0,
      departed: 0,
      stoppedReason: `sweep threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
