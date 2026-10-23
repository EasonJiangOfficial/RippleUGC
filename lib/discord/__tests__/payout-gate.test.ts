/**
 * lib/discord/__tests__/payout-gate.test.ts
 *
 * Owner, 2026-08-14: *"only if theyre on the discord they should be able to be
 * paid out"*.
 *
 * ═══ THE TWO PROPERTIES, IN ORDER OF HOW BADLY THEY FAIL ═══════════════════
 * 1. FAIL CLOSED. `allowed` is true for exactly ONE input — an affirmative
 *    membership. Every other answer, including every kind of failure, refuses.
 *    A gate that opens because Discord had a bad minute is not a gate.
 * 2. NEVER ACCUSE. On a MONEY screen, "you are not in our Discord" told to an
 *    editor who IS in it — because our bot token is unset, or Discord 500'd —
 *    is a false accusation attached to their pay. `userActionable` separates
 *    "you can fix this" from "we could not check", and the copy has to match.
 *
 * ⚠️ NO NETWORK. `./membership` is faked; the transport is never reached.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const membership = vi.hoisted(() => ({ checkDiscordMembershipForUser: vi.fn() }));
vi.mock("../membership", () => membership);

import {
  assertEditorPayoutAllowed,
  toEditorPayoutGate,
} from "../payout-gate";
import type { MembershipReason } from "../membership";

/** Every reason the membership check can produce. Kept exhaustive on purpose. */
const ALL_REASONS: MembershipReason[] = [
  "member",
  "not_linked",
  "not_in_guild",
  "not_configured",
  "bot_misconfigured",
  "rate_limited",
  "unreachable",
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fail closed", () => {
  it("opens for EXACTLY ONE input — a confirmed membership", () => {
    for (const reason of ALL_REASONS) {
      const gate = toEditorPayoutGate({ member: reason === "member", reason });
      expect(gate.allowed, reason).toBe(reason === "member");
    }
  });

  it("refuses `member: true` with a non-member reason — both must agree", () => {
    // Defence against a future caller hand-building a check object. The truthy
    // flag alone is not enough to open a money gate.
    expect(toEditorPayoutGate({ member: true, reason: "unreachable" }).allowed).toBe(
      false,
    );
  });

  it("an UNEXPECTED THROW closes the gate rather than 500-ing the screen", async () => {
    membership.checkDiscordMembershipForUser.mockRejectedValue(new Error("boom"));
    const gate = await assertEditorPayoutAllowed("ed_1");
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe("unreachable");
    // An editor staring at a 500 on the page holding their money is the second
    // worst outcome after paying the wrong person.
    // Sentence-cased when the em dash was removed from this copy (2026-08-14),
    // so match case-insensitively rather than pinning the capital.
    expect(gate.message.toLowerCase()).toContain("your balance is untouched");
  });
});

describe("⚠️ 'you have not joined' vs 'we could not check'", () => {
  it("blames nobody, and always says SOMETHING", () => {
    for (const reason of ALL_REASONS) {
      const gate = toEditorPayoutGate({ member: reason === "member", reason });
      expect(gate.message.length, reason).toBeGreaterThan(20);
      expect(gate.joinUrl, reason).toMatch(/^https:\/\/discord\.gg\//);
      expect(gate.actionLabel.length, reason).toBeGreaterThan(0);
    }
  });

  it("marks ONLY the two the editor can actually fix as actionable", () => {
    const actionable = ALL_REASONS.filter(
      (reason) =>
        toEditorPayoutGate({ member: reason === "member", reason }).userActionable,
    );
    // Linking and joining are things an editor does. A bad bot token, a 429 and
    // an outage are not — offering them a "Join" button would be a lie about
    // what is wrong.
    expect(actionable).toEqual(["not_linked", "not_in_guild"]);
  });

  it("an operator failure NEVER reads as a failure by the editor", () => {
    for (const reason of ["not_configured", "bot_misconfigured", "rate_limited", "unreachable"] as const) {
      const { message } = toEditorPayoutGate({ member: false, reason });
      expect(message, reason).not.toMatch(/you (are not|haven't|have not|did not)/i);
      // And every one of them reassures about the money, because that is the
      // thing the editor is actually worried about on this screen.
      expect(message.toLowerCase(), reason).toContain("balance");
    }
  });

  it("the 'not configured' copy is the honest one the auto-edit gate already uses", () => {
    const { message, userActionable } = toEditorPayoutGate({
      member: false,
      reason: "not_configured",
    });
    expect(message).toContain("temporarily unavailable");
    expect(message).toContain("Nothing you did");
    expect(userActionable).toBe(false);
  });

  it("a genuine non-member IS told to join, plainly", () => {
    const gate = toEditorPayoutGate({ member: false, reason: "not_in_guild" });
    expect(gate.message).toContain("Join the Ripple Discord");
    expect(gate.actionLabel).toBe("Join the Discord");
    expect(gate.userActionable).toBe(true);
  });
});

describe("it reuses the ONE membership check", () => {
  it("asks `checkDiscordMembershipForUser` and nothing else", async () => {
    membership.checkDiscordMembershipForUser.mockResolvedValue({
      member: true,
      reason: "member",
    });
    const gate = await assertEditorPayoutAllowed("ed_1");
    expect(gate.allowed).toBe(true);
    expect(membership.checkDiscordMembershipForUser).toHaveBeenCalledWith("ed_1");
    expect(membership.checkDiscordMembershipForUser).toHaveBeenCalledTimes(1);
  });
});
