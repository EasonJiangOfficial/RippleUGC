/**
 * `postToUserChannel` — THE MEMBER-VISIBLE DISCORD ROOM.
 *
 * Owner, 2026-08-27: *"when the editor hits request _____ it should ping me in
 * their discord chanel and show their paypal email to pay them out"*. This
 * module is the "their channel" half of the SPLIT that answers it: the PayPal
 * address stays in the owner-only channel (lib/discord/owner-alert.ts, guard
 * untouched); a NON-PII nudge lands here, where `/paid` already works.
 *
 * The two properties that make the split safe are pinned below: ambiguity
 * REFUSES, and a missing channel is a skip rather than a guess.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  postChannelMessage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { discordMemberProvision: { findMany: h.findMany } },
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
});

afterEach(() => {
  process.env = { ...saved };
});

describe("postToUserChannel", () => {
  it("posts into the editor's SUPPORT channel, never the editing thread", async () => {
    h.findMany.mockResolvedValue([{ supportChannelId: "999" }]);
    const res = await postToUserChannel("editor-1", "hello", "req-1");
    expect(res).toEqual({ sent: true, channelId: "999" });
    // Money is support, not the edit thread — the query itself says so.
    expect(h.findMany.mock.calls[0][0].where).toMatchObject({
      userId: "editor-1",
      supportChannelId: { not: null },
    });
    expect(h.postChannelMessage).toHaveBeenCalledWith(
      "bot-token",
      "999",
      "hello",
      [], // no mention ids — nobody gets pinged in a member's own room
      "req-1",
    );
  });

  it("REFUSES on ambiguity rather than posting into an arbitrary room", async () => {
    h.findMany.mockResolvedValue([
      { supportChannelId: "111" },
      { supportChannelId: "222" },
    ]);
    expect((await postToUserChannel("editor-1", "hello")).sent).toBe(false);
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
    expect(body).toContain("/paid");
  });

  it("⛔ carries no PayPal address and no email — this room is member-visible", () => {
    expect(body).not.toContain("@");
    expect(body.toLowerCase()).not.toContain("paypal");
  });
});
