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
 * amount" (it does) but the ones that stop the disclosure going to the wrong
 * room.
 *
 * ⚠️ THE DESTINATION RULE CHANGED ON 2026-08-26 AND THESE TESTS CHANGED WITH IT.
 * Owner, verbatim: *"the discord channel should be the new private chanel
 * generated when the editor connects to discord"*. So:
 *
 *   1. NO OVERRIDE CONFIGURED = THE EDITOR'S OWN provisioned support channel.
 *      Their own address, in their own room. Resolved through the SHARED
 *      `resolveUserSupportChannel`, never guessed.
 *   2. ANY OTHER MEMBER CHANNEL IS STILL REFUSED, by id, whenever an override
 *      IS configured — `memberVisibleReason` was narrowed, not deleted.
 *   3. AN AMBIGUOUS RESOLUTION STILL REFUSES. Two provision rows claiming one
 *      editor = no message, because the wrong one is a stranger's room.
 *   4. THE EDITOR ROLE INSIDE DISCORD_COMMUNITY_STAFF_ROLE_IDS = REFUSED. That
 *      is the one operator setting that makes every editor's room readable by
 *      every other editor, which is what the original guard existed to stop.
 *   5. THE SEND CARRIES A NONCE DERIVED FROM THE REQUEST ID, so one request
 *      cannot become two messages — and it is DISTINCT from the amount-only
 *      nudge's nonce, because both now land in the same channel.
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
    findMany: vi.fn(
      async (_args: {
        where: unknown;
      }): Promise<{ supportChannelId: string | null }[]> => [
        { supportChannelId: "555555555555555555" },
      ],
    ),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { buildOwnerWithdrawalPing, pingOwnerAboutWithdrawal } from "../owner-alert";

const OWNER_CHANNEL = "111111111111111111";
const EDITOR_CATEGORY = "222222222222222222";
const MEMBER_CATEGORY = "333333333333333333";
const OWNER_USER = "444444444444444444";
/** What `resolveUserSupportChannel` answers for the editor below. */
const EDITOR_CHANNEL = "555555555555555555";

const ALERT = {
  requestId: "wr_abcdefghijklmnop123456",
  editorUserId: "user_editor_1",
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
  "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
  "DISCORD_EDITOR_ROLE_ID",
  "DISCORD_CREATOR_ROLE_ID",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  rest.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "msg_1" } });
  db.discordMemberProvision.findFirst.mockResolvedValue(null);
  db.discordMemberProvision.findMany.mockResolvedValue([
    { supportChannelId: EDITOR_CHANNEL },
  ]);
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = "999999999999999999";
  process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = OWNER_CHANNEL;
  process.env.DISCORD_OWNER_USER_ID = OWNER_USER;
  delete process.env.DISCORD_EDITOR_CATEGORY_ID;
  delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID;
  // A staff list of ADMIN-ONLY roles: the safe, intended configuration.
  process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = "777777777777777777";
  process.env.DISCORD_EDITOR_ROLE_ID = "888888888888888888";
  delete process.env.DISCORD_CREATOR_ROLE_ID;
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

  it("a PLACEHOLDER owner id is treated as UNSET — no broken mention, no throw", async () => {
    // ⚠️ THE REAL PRODUCTION STATE UNTIL 2026-08-28: every Discord variable
    // held an 11-character placeholder, DISCORD_OWNER_USER_ID included. It is
    // now a genuine snowflake, but the degradation has to stay pinned: a
    // non-snowflake must produce a message with NO mention rather than a
    // literal `<@PLACEHOLDER>` that Discord renders as dead text — and it must
    // never stop the ping from sending.
    process.env.DISCORD_OWNER_USER_ID = "PLACEHOLDER";
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(true);
    const [, , content, mentions] = rest.postChannelMessage.mock.calls[0];
    expect(content).not.toContain("<@");
    expect(content).not.toContain("PLACEHOLDER");
    // `allowed_mentions` is an ALLOWLIST — an unusable id must not get into it.
    expect(mentions).toEqual([]);
    // The three facts the owner needs are unaffected by a missing mention.
    expect(content).toContain("ed.itor+pay@example.com");
    expect(content).toContain("15.00");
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
  // ⚠️ RE-EXPRESSED, NOT WEAKENED. This used to assert NO_OWNER_CHANNEL and
  // "nothing is sent at all". Owner, 2026-08-26: *"the discord channel should
  // be the new private chanel generated when the editor connects to discord"*.
  // The destination without an override is now THE EDITOR'S OWN room — still a
  // named, resolved, single destination, never "the first channel we can post
  // in". The refusals below are what carried the safety and they all remain.
  it("lands in THE EDITOR'S OWN channel when no override is configured", async () => {
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(true);
    if (!res.sent) throw new Error("unreachable");
    expect(res.channelId).toBe(EDITOR_CHANNEL);

    const [, channelId, content] = rest.postChannelMessage.mock.calls[0];
    expect(channelId).toBe(EDITOR_CHANNEL);
    expect(content).toContain("ed.itor+pay@example.com");

    // Resolved FROM THE EDITOR, scoped to the guild, and only the SUPPORT
    // channel — money is support, not the edit thread.
    const where = db.discordMemberProvision.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      guildId: "999999999999999999",
      userId: ALERT.editorUserId,
      supportChannelId: { not: null },
    });
  });

  it("treats a non-snowflake override as UNSET and uses the editor's channel", async () => {
    process.env.DISCORD_OWNER_ALERT_CHANNEL_ID = "#owner-alerts";
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(true);
    // The junk id is NOT passed on to Discord — that is what this always tested.
    expect(rest.postChannelMessage.mock.calls[0][1]).toBe(EDITOR_CHANNEL);
  });

  it("still prefers an explicit override when one IS configured", async () => {
    // Nothing regresses for a deployment that does set the variable.
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(true);
    expect(rest.postChannelMessage.mock.calls[0][1]).toBe(OWNER_CHANNEL);
    expect(db.discordMemberProvision.findMany).not.toHaveBeenCalled();
  });

  it("REFUSES when the EDITOR ROLE has blanket read on every provisioned channel", async () => {
    // ⛔ THE ONE THING THAT WOULD MAKE THE OWNER'S DESIGN A LEAK. An editor
    // role inside DISCORD_COMMUNITY_STAFF_ROLE_IDS is granted a read overwrite
    // on EVERY member's channel (lib/discord/channel-plan.ts), so editor A's
    // PayPal address in editor A's room would be readable by editors B, C, D.
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = "777777777777777777,888888888888888888";
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("EDITOR_CHANNEL_NOT_PRIVATE");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REFUSES an AMBIGUOUS resolution rather than guessing a room", async () => {
    // Two provision rows claim this editor. One of them is a stranger's room.
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    db.discordMemberProvision.findMany.mockResolvedValue([
      { supportChannelId: EDITOR_CHANNEL },
      { supportChannelId: "666666666666666666" },
    ]);
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("AMBIGUOUS");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("REPORTS, never throws, when the sweep has not provisioned the editor yet", async () => {
    // A brand-new editor: the 10-minute provisioning sweep has not reached
    // them. The withdrawal row is already committed and the owner's email
    // already went out, so this is a reported skip and nothing else.
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    db.discordMemberProvision.findMany.mockResolvedValue([]);
    const res = await pingOwnerAboutWithdrawal(ALERT);

    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("NO_CHANNEL");
    expect(rest.postChannelMessage).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED when the editor-channel lookup itself fails", async () => {
    delete process.env.DISCORD_OWNER_ALERT_CHANNEL_ID;
    db.discordMemberProvision.findMany.mockRejectedValue(new Error("db down"));
    const res = await pingOwnerAboutWithdrawal(ALERT);
    expect(res.sent).toBe(false);
    if (res.sent) throw new Error("unreachable");
    expect(res.reason).toBe("LOOKUP_FAILED");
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

  it("REFUSES an OVERRIDE that is a channel WE provisioned for SOME member", async () => {
    // ⚠️ STILL REFUSED, and deliberately so: an operator-named channel that
    // turns out to be somebody's provisioned room is a stranger's room. Only
    // the channel resolved FROM THIS EDITOR is an allowed member channel.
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
  // ⚠️ RE-EXPRESSED: the nonce is now the request id plus a marker, not the
  // bare request id. This ping and the amount-only nudge (./user-channel.ts)
  // now land in the SAME channel for the same request, and Discord
  // de-duplicates by nonce PER CHANNEL — a shared nonce would silently drop
  // whichever message arrived second. It is still derived only from the request
  // id, so a genuine re-send is still rejected by Discord.
  it("sends a nonce derived from the request id, DISTINCT from the nudge's", async () => {
    await pingOwnerAboutWithdrawal(ALERT);
    const nonce = String(rest.postChannelMessage.mock.calls[0][4]);
    expect(nonce).not.toBe(ALERT.requestId);
    expect(nonce.startsWith(ALERT.requestId.slice(0, 20))).toBe(true);
    // Discord caps a nonce at 25 characters; a longer id must be clamped, not
    // sent whole (which would make Discord reject the message outright).
    expect(nonce.length).toBeLessThanOrEqual(25);

    // Deterministic: the same request always produces the same nonce.
    rest.postChannelMessage.mockClear();
    await pingOwnerAboutWithdrawal(ALERT);
    expect(rest.postChannelMessage.mock.calls[0][4]).toBe(nonce);
  });

  it("clamps an over-long request id rather than letting Discord reject it", async () => {
    await pingOwnerAboutWithdrawal({ ...ALERT, requestId: "x".repeat(40) });
    const nonce = String(rest.postChannelMessage.mock.calls[0][4]);
    expect(nonce.length).toBe(25);
    expect(nonce).toBe("x".repeat(23) + "-o");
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
