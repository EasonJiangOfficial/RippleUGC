/**
 * discord-notifications-08 — the creator is told their private channels
 * "failed" and the Ripple team has to look at it, while the sweep is quietly
 * retrying them every ten minutes and will succeed on its own.
 *
 * `provisionMemberChannels` un-parks a row on sight when the recorded failure
 * was GUILD-WIDE (lib/discord/provisioning.ts:803-816):
 *
 *     // See `isGuildWideFailureKind`: a row parked on a 401/403 is un-parked
 *     // the moment we look at it, so fixing the bot's guild permissions is all
 *     // the operator has to do.
 *     if (row.failedAttempts >= MAX_PROVISION_ATTEMPTS &&
 *         !isGuildWideFailureKind(failureKindOf(row.lastError))) { …skip… }
 *
 * That invariant is written out at :102-165 and was added after a real
 * incident: "13 of 13 members parked at exactly 5 attempts on `forbidden`".
 *
 * `resolveCreatorChannelState` never got the second half of the predicate
 * (lib/discord/creator-join-gate.ts:335-337):
 *
 *     // Parked. `provisionMemberChannels` skips a row past this ceiling, so it
 *     // will NOT self-heal on the next tick and telling the creator to wait
 *     // would be a lie.
 *     if (row.failedAttempts >= MAX_PROVISION_ATTEMPTS) return "failed";
 *
 * The comment is the older reading of the code it cites. `failedAttempts` is
 * only reset inside the success path, so between the bot's permission being
 * restored and the next SUCCESSFUL tick — and for the entire duration of any
 * ongoing guild-wide outage, during which the sweep is retrying every tick —
 * the creator reads a terminal, escalate-to-support message about a state that
 * is actively self-healing.
 *
 * WHAT THE USER IS TOLD (lib/discord/creator-join-gate.ts:198-199, verbatim):
 *   "We couldn't open your private channels. Discord kept refusing, so the
 *    Ripple team has to look at it. Nothing is wrong with your account."
 * Correct copy for this row is the `pending` sentence: "We're opening your
 * private channels now. They usually appear within about ten minutes."
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs — the row is seeded in the state the
 * incident produced: five `forbidden` attempts, no channels):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-08-join-gate-says-failed-while-the-sweep-retries.test.ts
 *
 * Invariant broken: "the done-condition is derived from this, never restated"
 * (lib/discord/provisioning.ts:320-323) — applied here to the PARKED condition,
 * which the gate restates without the guild-wide exemption the sweep applies.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  failureKindOf,
  isGuildWideFailureKind,
} from "@/lib/discord/provisioning";
import { resolveCreatorChannelState } from "@/lib/discord/creator-join-gate";

const SNOWFLAKE = "900000000000008001";
const GUILD = process.env.DISCORD_COMMUNITY_GUILD_ID ?? "900000000000000010";
// The exact string `recordFailure` writes: "<kind>: [HTTP <status>] <message>".
const LAST_ERROR = "forbidden: [HTTP 403] Missing Permissions";

async function wipe() {
  await prisma.discordMemberProvision.deleteMany({
    where: { guildId: GUILD, discordUserId: SNOWFLAKE },
  });
}

beforeAll(async () => {
  await wipe();
  // The owner-observed incident, one row of it: parked at exactly 5 attempts on
  // a guild-wide `forbidden`, with neither channel created.
  await prisma.discordMemberProvision.create({
    data: {
      guildId: GUILD,
      discordUserId: SNOWFLAKE,
      failedAttempts: 5,
      lastError: LAST_ERROR,
      lastSeenAt: new Date(),
    },
  });
});

afterAll(wipe);

describe("discord-notifications-08 — the parked-row copy", () => {
  it("does not tell the creator it failed while the sweep still retries", async () => {
    // The sweep's own reading of this row: guild-wide, therefore un-parked and
    // retried on the very next tick.
    expect(isGuildWideFailureKind(failureKindOf(LAST_ERROR))).toBe(true);

    // Keep the gate's `sweepIsLive` branch honest: the row was touched just now.
    const state = await resolveCreatorChannelState(SNOWFLAKE);

    // The finding: the two disagree about the same row.
    expect(state).toBe("pending");
  });
});
