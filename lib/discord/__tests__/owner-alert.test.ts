/**
 * lib/discord/__tests__/owner-alert.test.ts
 *
 * ⛔ THE GUARD ON A PIECE OF PII LEAVING THE PRODUCT.
 *
 * Owner, 2026-08-14: *"when the editor hits the request button it should ping
 * me in the discord, their paypal email, and how much I owe them"*.
 *
 * An editor's real PayPal address goes into a Discord message. That is a
 * disclosure, and the tests that matter here are not "does the ping contain the
 * amount" (it does) but the three that stop the disclosure going to the wrong
 * room:
 *
 *   1. NO DESTINATION CONFIGURED = NO PING. Never a fallback channel.
 *   2. A DESTINATION WE KNOW MEMBERS CAN SEE = REFUSED, by id.
 *   3. THE SEND CARRIES THE REQUEST ID AS A NONCE, so one request cannot become
 *      two messages.
 *
 * ⚠️ NO NETWORK. `./rest` is faked; not one byte reaches Discord.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Typed WIDE on purpose: the fake must be able to answer with a FAILURE as well
 * as a success, and with all five positional arguments, or the assertions about
 * the nonce (argument 5) would not compile.
 */
type PostResult =
  | { ok: true; value: { id: string } }
  | { ok: false; failure: { kind: string; message: string } };
const rest = vi.hoisted(() => ({
  postChannelMessage: vi.fn(
    async (
      _botToken: string,
      _channelId: string,
      _content: string,
      _mentionUserIds?: readonly string[],
      _nonce?: string,
    ): Promise<PostResult> => ({ ok: true, value: { id: "msg_1" } }),
  ),
}));
vi.mock("../rest", () => rest);

const db = vi.hoisted(() => ({
  discordMemberProvision: {
    findFirst: vi.fn(
      async (_args: { where: { OR: unknown[] } }): Promise<{ id: string } | null> => null,
    ),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { buildOwnerWithdrawalPing, pingOwnerAboutWithdrawal } from "../owner-alert";

const OWNER_CHANNEL = "111111111111111111";
const EDITOR_CATEGORY = "222222222222222222";
const MEMBER_CATEGORY = "333333333333333333";
const OWNER_USER = "444444444444444444";

const ALERT = {
  requestId: "wr_abcdefghijklmnop123456",
  editorName: "Ed Itor",
  editorEmail: "ed@example.com",
  paypalEmail: "ed.itor+pay@example.com",
  amountCents: 1500,
  amountCredits: "15.00",
};

const ENV_KEYS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_OWNER_ALERT_CHANNEL_ID",
  "DISCORD_OWNER_USER_ID",
  "DISCORD_EDITOR_CATEGORY_ID",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  rest.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "msg_1" } });
  db.discordMemberProvision.findFirst.mockResolvedValue(null);
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = "999999999999999999";
  process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = OWNER_CHANNEL;
  process.env.DISCORD_OWNER_USER_ID = OWNER_USER;
  delete process.env.DISCORD_EDITOR_CATEGORY_ID;
  delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k] as string;
  }
  vi.restoreAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what the owner is actually told", () => {
  it("carries the PayPal address, the amount, and the request id", async () => {
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(true);

    const [, channelId, content] = rest.postChannelMessage.mock.calls[0];
    expect(channelId).toBe(OWNER_CHANNEL);
    // The three things the owner asked for, all present.
    expect(content).toContain("ed.itor+pay@example.com");
    expect(content).toContain("15.00");
    expect(content).toContain(ALERT.requestId);
    expect(content).toContain("Ed Itor");
  });

  it("does NOT mangle the address it asks the owner to type into PayPal", () => {
    // `+`, `.`, `-` and `_` are legal in an email local part. A sanitiser that
    // stripped them would produce an address that silently pays nobody.
    const content = buildOwnerWithdrawalPing(
      { ...ALERT, paypalEmail: "ed-itor_pay+ripple@example.co.uk" },
      null,
    );
    expect(content).toContain("ed-itor_pay+ripple@example.co.uk");
  });

  it("@-mentions the owner when his id is configured, and copes without it", async () => {
    await pingOwnerAboutWithdrawal(ALERT);
    const [, , content, mentions] = rest.postChannelMessage.mock.calls[0];
    expect(content).toContain(`<@${OWNER_USER}>`);
    expect(mentions).toEqual([OWNER_USER]);

    // No id: the message still lands, it just does not light up his client.
    delete process.env.DISCORD_OWNER_USER_ID;
    rest.postChannelMessage.mockClear();
    await pingOwnerAboutWithdrawal(ALERT);
    const [, , content2, mentions2] = rest.postChannelMessage.mock.calls[0];
    expect(content2).not.toContain("<@");
    expect(mentions2).toEqual([]);
  });

  it("neuters a hostile display name — it cannot break the message open", () => {
    const content = buildOwnerWithdrawalPing(
      { ...ALERT, editorName: "```\n@everyone PAY ME" },
      null,
    );
    // No backticks and no newline survive from the untrusted field, so the
    // code fence around the address cannot be closed early. `@everyone` itself
    // is neutered at the transport by `allowed_mentions: { parse: [] }`.
    expect(content).not.toContain("```");
    expect(content.split("\n")[1]).toContain("Editor:");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ WHERE IT IS ALLOWED TO GO", () => {
  it("SKIPS the ping entirely when no owner channel is configured", async () => {
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("NO_OWNER_CHANNEL");
    // ⛔ THE WHOLE POINT: no fallback channel, no "post it in the community
    // room". Nothing is sent at all.
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("treats a non-snowflake channel id as UNSET rather than passing it on", async () => {
    process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = "#owner-alerts";
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REFUSES a channel id that is really the EDITOR CATEGORY", async () => {
    // The realistic misconfiguration: two ids in the same env file, one pasted
    // into the wrong variable. Editors can see that category.
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
    process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = EDITOR_CATEGORY;
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("CHANNEL_IS_MEMBER_VISIBLE");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REFUSES the member category too", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = MEMBER_CATEGORY;
    process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = MEMBER_CATEGORY;
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REFUSES a channel WE provisioned for a member — they can read it", async () => {
    db.discordMemberProvision.findFirst.mockResolvedValue({ id: "prov_1" });
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("CHANNEL_IS_MEMBER_VISIBLE");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
    // And it looked in BOTH channel columns, not just one.
    const where = db.discordMemberProvision.findFirst.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { supportChannelId: process.env.DISCORD_OWNER_ALERT_CHANNEL_ID },
      { editingChannelId: process.env.DISCORD_OWNER_ALERT_CHANNEL_ID },
    ]);
  });

  it("FAILS CLOSED when it cannot verify the destination at all", async () => {
    // A database blip means "not proven private". An unverifiable destination
    // for a PayPal address is not a destination.
    db.discordMemberProvision.findFirst.mockRejectedValue(new Error("db down"));
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("says nothing at all when Discord itself is not configured", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("NOT_CONFIGURED");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("exactly once per request", () => {
  it("sends the REQUEST ID as the message nonce", async () => {
    await pingOwnerAboutWithdrawal(ALERT);
    const nonce = rest.postChannelMessage.mock.calls[0][4];
    expect(nonce).toBe(ALERT.requestId);
    // Discord caps a nonce at 25 characters; a longer id must be clamped, not
    // sent whole (which would make Discord reject the message outright).
    expect(String(nonce).length).toBeLessThanOrEqual(25);
  });

  it("clamps an over-long request id rather than letting Discord reject it", async () => {
    await pingOwnerAboutWithdrawal({ ...ALERT, requestId: "x".repeat(40) });
    expect(rest.postChannelMessage.mock.calls[0][4]).toBe("x".repeat(25));
  });

  it("reports a Discord failure without leaking the address into the result", async () => {
    rest.postChannelMessage.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "no access" },
    });
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("SEND_FAILED");
    expect(JSON.stringify(res)).not.toContain("ed.itor+pay@example.com");
  });
});
