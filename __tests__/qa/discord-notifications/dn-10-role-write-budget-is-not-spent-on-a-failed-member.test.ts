/**
 * discord-notifications-10 — the per-tick Discord role-write budget is not
 * spent by a member whose channel create failed, so one tick can issue role
 * writes without bound against the bucket the user-facing membership check
 * shares.
 *
 * `provisionMemberChannels` reconciles the member's ROLE first (:728-734), which
 * costs up to two Discord writes (a DELETE then a PUT, :577-614), and reports
 * the cost back to the tick as `roleWrites`. The tick accumulates it and passes
 * the remainder down as the next member's budget
 * (lib/discord/provisioning.ts:1356-1364):
 *
 *     const result = await provisionMemberChannels(
 *       …, Math.max(0, MAX_ROLE_WRITES_PER_TICK - roleWrites), capacity);
 *     roleWrites += result.roleWrites ?? 0;
 *
 * The comment above that call says the separation is load-bearing: "Role writes
 * get their own budget, spent across the whole tick rather than per member."
 *
 * The channel-create failure branch does not report it (:942-945):
 *
 *     if (!created.ok) {
 *       await recordFailure(row.id, created.failure);
 *       return { status: "failed", failure: created.failure, editorRoleGranted };
 *     }
 *
 * No `roleWrites`, so `?? 0` books the writes that already happened as zero and
 * the remaining budget stays at 50 for every member in the listing. Every other
 * exit from this function reports it — `already` (:800), the parked `skipped`
 * (:811-816), and the success tail.
 *
 * The failure kind decides whether that matters. `rate_limited`, `unauthorized`
 * and `forbidden` break the tick (:1377-1390). `unavailable` — a category at
 * Discord's 50-channel ceiling, a 5xx, a network throw, all folded into one kind
 * at lib/discord/rest.ts:229-233 — does NOT. So a guild where every create is
 * `unavailable` walks the whole listing (page cap 20, :218), spending real role
 * writes it never counts, against exactly the bucket lib/discord/membership.ts
 * :201-215 exists to protect.
 *
 * WHAT THE USER IS TOLD: once that bucket is exhausted, every membership check
 * on the token answers `rate_limited` (membership.ts:168-184), so an unrelated
 * creator opening /settings reads "Discord is rate limiting us right now…" and
 * an editor's withdrawal gate refuses. Nothing names the sweep that spent it.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping): the lane's Discord stub has one global status
 * knob, so it cannot fail a channel create while answering role writes — the
 * combination this needs. The defect is therefore asserted on the return shape
 * of the branch itself, which is what the tick's accumulator reads.
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-10-role-write-budget-is-not-spent-on-a-failed-member.test.ts
 *
 * Invariant broken: "STEADY STATE IS ZERO WRITES" for role reconciliation
 * (lib/discord/provisioning.ts:498-508) and the tick-wide role budget it is
 * bounded by.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const source = readFileSync(
  path.join(process.cwd(), "lib/discord/provisioning.ts"),
  "utf8",
);

/** The body of `provisionMemberChannels`, up to the next top-level export. */
function provisionMemberChannelsBody(): string {
  const start = source.indexOf("export async function provisionMemberChannels");
  expect(start).toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const end = rest.indexOf("\nexport ");
  return end === -1 ? rest : rest.slice(0, end);
}

describe("discord-notifications-10 — the role-write budget", () => {
  const body = provisionMemberChannelsBody();

  it("still reconciles the role before it tries to create a channel", () => {
    // Precondition: the role writes really do happen before the create loop,
    // so a create failure can strand them.
    const roleAt = body.indexOf("reconcileMemberRole");
    const createAt = body.indexOf("createGuildChannel");
    expect(roleAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(roleAt);
  });

  it("reports roleWrites on every exit that can follow a role write", () => {
    // Only the exits AFTER `reconcileMemberRole` can strand a spent write; the
    // two before it (no user id, member is a bot) genuinely cost nothing.
    const afterRole = body.slice(body.indexOf("reconcileMemberRole"));
    const exits = [...afterRole.matchAll(/return \{\s*status: "(\w+)"[\s\S]*?\};/g)].map(
      (m) => ({ status: m[1], text: m[0] }),
    );
    expect(exits.length).toBeGreaterThan(3);

    const silent = exits
      .filter((e) => !/roleWrites/.test(e.text))
      .map((e) => `${e.status}: ${e.text.replace(/\s+/g, " ").slice(0, 90)}`);

    expect(silent).toEqual([]);
  });
});
