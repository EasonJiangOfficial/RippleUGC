/**
 * `postToUserChannel` — THE MEMBER-VISIBLE DISCORD ROOM.
 *
 * Owner, 2026-08-27: *"when the editor hits request _____ it should ping me in
 * their discord chanel and show their paypal email to pay them out"*. This
 * module is the "their channel" half of the SPLIT that answers it: the PayPal
 * address stays in the owner-only channel (lib/discord/owner-alert.ts, guard
 * untouched); a NON-PII nudge lands here, where `/paid` already works.
 *
 * ═══ WHICH OF THE TWO ROOMS — SUPERSEDED 2026-08-28 ════════════════════════
 * This file used to pin *"money is support, not the edit thread"* for
 * EVERYBODY. Owner, 2026-08-28, verbatim: *"the request shoudlve been put in
 * the edintg one, it shouldnt of created a support one"*. A Ripple editor is
 * now provisioned with the EDITING channel only (`channelPlanFor`,
 * ../provisioning.ts), so the old rule would resolve an editor to a room that
 * no longer exists for them.
 *
 *   · A RIPPLE EDITOR  → their EDITING channel.
 *   · EVERYBODY ELSE   → their SUPPORT channel. The 2026-08-26 rule, intact.
 *
 * ⚠️ AND THE CHOICE IS MADE BY WHO THEY ARE, NEVER BY WHICH COLUMN IS SET.
 * Every editor provisioned before the ruling still HAS a stray support
 * channel, so a "whichever exists" rule would keep posting their money into
 * the support room for exactly the accounts that reported the bug. Pinned
 * below by an editor whose row holds BOTH.
 *
 * The three properties that make the split safe are pinned below and none of
 * them moved: ambiguity REFUSES, a missing channel is a skip rather than a
 * guess, and a lookup failure fails closed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  editorSeat: vi.fn(),
  postChannelMessage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    discordMemberProvision: { findMany: h.findMany },
    // The ONE definition of "is this an editor": a BrandTeamMember seat whose
    // role is in EDITOR_STAFF_ROLES. Same predicate as the sweep's
    // `loadRippleEditorsByDiscordId` and the link callback's `provisionNow`.
    brandTeamMember: { findFirst: h.editorSeat },
  },
}));
vi.mock("@/lib/discord/rest", () => ({ postChannelMessage: h.postChannelMessage }));

import { postToUserChannel } from "@/lib/discord/user-channel";
import { buildEditorChannelWithdrawalNudge } from "@/lib/editor/withdrawal-notify";

const saved = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = "123456789012345678";
  h.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "m1" } });
  // Default: NOT an editor. Each editor test opts in explicitly.
  h.editorSeat.mockResolvedValue(null);
});

afterEach(() => {
  process.env = { ...saved };
});

describe("postToUserChannel", () => {
  it("a CREATOR still resolves to their SUPPORT channel", async () => {
    // ⚠️ UNCHANGED BY THE 2026-08-28 RULING. A creator keeps BOTH rooms — the
    // support chat with the Ripple team and the editing chat with their editor
    // — and money is still support for them.
    h.editorSeat.mockResolvedValue(null);
    h.findMany.mockResolvedValue([{ supportChannelId: "999" }]);
    const res = await postToUserChannel("creator-1", "hello", "req-1");
    expect(res).toEqual({ sent: true, channelId: "999" });

    // The QUERY itself says which room, so this cannot pass by accident.
    expect(h.findMany.mock.calls[0][0].where).toMatchObject({
      userId: "creator-1",
      supportChannelId: { not: null },
    });
    expect(h.findMany.mock.calls[0][0].where).not.toHaveProperty("editingChannelId");
    expect(h.postChannelMessage).toHaveBeenCalledWith(
      "bot-token",
      "999",
      "hello",
      [], // no mention ids — nobody gets pinged in a member's own room
      "req-1",
    );
  });

  it("a RIPPLE EDITOR resolves to their EDITING channel", async () => {
    // Owner, 2026-08-28: *"the request shoudlve been put in the edintg one"*.
    h.editorSeat.mockResolvedValue({ id: "seat_1" });
    h.findMany.mockResolvedValue([{ editingChannelId: "777" }]);
    const res = await postToUserChannel("editor-1", "hello", "req-1");
    expect(res).toEqual({ sent: true, channelId: "777" });

    expect(h.findMany.mock.calls[0][0].where).toMatchObject({
      userId: "editor-1",
      editingChannelId: { not: null },
    });
    expect(h.findMany.mock.calls[0][0].where).not.toHaveProperty("supportChannelId");
  });

  it("⛔ an editor who has BOTH rooms STILL resolves to the EDITING one", async () => {
    // ⚠️ THE REGRESSION THIS EXISTS TO STOP. Every editor provisioned before
    // the ruling — the owner's own account among them — kept the stray support
    // channel, and nothing deletes it. A "whichever one exists" rule would go
    // on posting their money into the support room for exactly the accounts
    // that reported the bug. The choice is made by WHO THEY ARE.
    h.editorSeat.mockResolvedValue({ id: "seat_1" });
    // The row holds both; only the editing column is ever selected.
    h.findMany.mockResolvedValue([
      { editingChannelId: "777", supportChannelId: "999" },
    ]);
    const res = await postToUserChannel("editor-1", "hello");

    expect(res).toEqual({ sent: true, channelId: "777" });
    expect(h.postChannelMessage.mock.calls[0][1]).toBe("777");
    expect(h.findMany.mock.calls[0][0].where).toMatchObject({
      editingChannelId: { not: null },
    });
  });

  it("degrades to SUPPORT — never to a guess — when the editor lookup fails", async () => {
    // The pre-ruling behaviour. It can only send a member's notice to that
    // member's OTHER OWN room, never to a stranger's, so failing this way is
    // safe and it self-heals on the next request.
    h.editorSeat.mockRejectedValue(new Error("db down"));
    h.findMany.mockResolvedValue([{ supportChannelId: "999" }]);
    const res = await postToUserChannel("editor-1", "hello");
    expect(res).toEqual({ sent: true, channelId: "999" });
    expect(h.findMany.mock.calls[0][0].where).toMatchObject({
      supportChannelId: { not: null },
    });
  });

  it("REFUSES on ambiguity rather than posting into an arbitrary room", async () => {
    // ⛔ UNTOUCHED BY THE 2026-08-28 RULING. Taking the first row of an
    // ambiguous answer posts one person's money into another person's room.
    h.findMany.mockResolvedValue([
      { supportChannelId: "111" },
      { supportChannelId: "222" },
    ]);
    const res = await postToUserChannel("creator-1", "hello");
    expect(res).toMatchObject({ sent: false, reason: "AMBIGUOUS" });
    expect(h.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REFUSES on ambiguity for an EDITOR too — the new column is not a loophole", async () => {
    h.editorSeat.mockResolvedValue({ id: "seat_1" });
    h.findMany.mockResolvedValue([
      { editingChannelId: "111" },
      { editingChannelId: "222" },
    ]);
    const res = await postToUserChannel("editor-1", "hello");
    expect(res).toMatchObject({ sent: false, reason: "AMBIGUOUS" });
    expect(h.postChannelMessage).not.toHaveBeenCalled();
  });

  it("skips (never guesses) when the sweep has not provisioned a channel yet", async () => {
    h.findMany.mockResolvedValue([]);
    const res = await postToUserChannel("editor-1", "hello");
    expect(res).toMatchObject({ sent: false, reason: "NO_CHANNEL" });
    expect(h.postChannelMessage).not.toHaveBeenCalled();
  });

  it("fails CLOSED when the lookup itself fails", async () => {
    h.findMany.mockRejectedValue(new Error("db down"));
    const res = await postToUserChannel("editor-1", "hello");
    expect(res).toMatchObject({ sent: false, reason: "LOOKUP_FAILED" });
    expect(h.postChannelMessage).not.toHaveBeenCalled();
  });

  it("does nothing when Discord is not configured", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    expect((await postToUserChannel("editor-1", "hello")).sent).toBe(false);
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it("clamps the nonce to Discord's 25 characters", async () => {
    h.findMany.mockResolvedValue([{ supportChannelId: "999" }]);
    await postToUserChannel("editor-1", "hello", "x".repeat(40));
    expect(h.postChannelMessage.mock.calls[0][4]).toHaveLength(25);
  });
});

describe("the editor-channel nudge carries NO PII", () => {
  const body = buildEditorChannelWithdrawalNudge({
    amountCredits: "42.00",
    requestId: "req-abc123",
  });

  it("names the amount and the request so /paid can settle it here", () => {
    expect(body).toContain("$42.00");
    expect(body).toContain("req-abc123");
    // ⛔ The editor's nudge must NOT tell them to run `/paid` — it is
    // owner-only (lib/discord/commands/paid.ts refuses anybody else), so the
    // old copy instructed an editor to do something they would be refused, in
    // the one room where they are waiting to be paid. Owner, 2026-08-28:
    // *"dont incoude the instruction to use the slash paid command"*.
    expect(body).not.toContain("/paid");
    expect(body).toContain("You will get a message here once it has been sent");
  });

  it("⛔ carries no PayPal address and no email — this room is member-visible", () => {
    expect(body).not.toContain("@");
    expect(body.toLowerCase()).not.toContain("paypal");
  });
});
