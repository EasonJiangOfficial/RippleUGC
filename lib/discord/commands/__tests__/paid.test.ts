/**
 * lib/discord/commands/__tests__/paid.test.ts
 *
 * ⛔ THE COMMAND THAT SETTLES MONEY, RUN IN THE EDITOR'S OWN CHANNEL.
 *
 * Owner, 2026-08-14: *"when they hit request turn it to pending until I've done
 * a slash paid command in the discord channel with the editor"*, and *"/paid is
 * only for the ripple ugc discord server"*.
 *
 * ═══ THE ONE TEST THAT MATTERS MOST ════════════════════════════════════════
 * `/paid` is typed IN THE EDITOR'S OWN PRIVATE CHANNEL. The editor is in that
 * channel. They can see the command and they can type it. If authorisation came
 * from the channel — or from anything short of Ripple admin — an editor would
 * mark their own withdrawal paid, permanently, because SETTLED stays subtracted
 * from the balance forever and the "correction" is a human moving real money.
 *
 * Everything else here is scoping: the wrong guild, an unmapped channel, an
 * ambiguous channel, and a second invocation.
 *
 * ⚠️ NO NETWORK, NO DISCORD. Prisma and the settle function are both faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  discordMemberProvision: { findMany: vi.fn() },
  editorWithdrawalRequest: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

/**
 * ⚠️ THE SETTLE FUNCTION IS FAKED, NOT REIMPLEMENTED. The property this suite
 * asserts is that `/paid` CALLS the one shared transition — the same one
 * `app/api/admin/editor-withdrawals` calls — never that it performs its own.
 * Its money semantics are tested in `lib/editor/__tests__/withdrawal.test.ts`.
 */
const withdrawal = vi.hoisted(() => ({
  settleEditorWithdrawalRequest: vi.fn(),
  editorWithdrawalStatusLabel: vi.fn(
    (status: string) =>
      ({ REQUESTED: "Pending", SETTLED: "Paid", CANCELLED: "Cancelled" })[status] ??
      status,
  ),
  EDITOR_WITHDRAWAL_OPEN_STATUS: "REQUESTED",
}));
vi.mock("@/lib/editor/withdrawal", () => withdrawal);
const notify = vi.hoisted(() => ({
  notifyEditorWithdrawalOutcome: vi.fn(async () => ({ notified: true })),
}));
vi.mock("@/lib/editor/withdrawal-notify", () => notify);

import { handlePaid } from "../paid";
import { PAID_COMMAND_NAME, REFERENCE_OPTION } from "../definitions";
import { handleDiscordCommand } from "../handle";

/** The Ripple UGC server (coordinator, 2026-08-14). */
const RIPPLE_GUILD = "1521288715736055808";
const OTHER_GUILD = "999999999999999999";
const EDITOR_CHANNEL = "222222222222222222";
const OWNER_SNOWFLAKE = "333333333333333333";
const EDITOR_SNOWFLAKE = "444444444444444444";

function interaction(over: Record<string, unknown> = {}) {
  return {
    type: 2,
    data: { name: PAID_COMMAND_NAME, options: [] },
    member: { user: { id: OWNER_SNOWFLAKE, username: "owner" } },
    guild_id: RIPPLE_GUILD,
    channel_id: EDITOR_CHANNEL,
    ...over,
  };
}

/** Read the reply text out of an ephemeral InteractionResponse. */
function text(res: { data?: Record<string, unknown> }): string {
  return String(res.data?.content ?? "");
}

const SAVED: Record<string, string | undefined> = {};
const KEYS = ["DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID"] as const;

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of KEYS) SAVED[k] = process.env[k];
  process.env.DISCORD_BOT_TOKEN = "bot-tok";
  process.env.DISCORD_COMMUNITY_GUILD_ID = RIPPLE_GUILD;

  // The default world: the OWNER runs it, in a mapped editor channel, with one
  // pending request. Each test below breaks exactly one of those.
  db.user.findUnique.mockResolvedValue({ id: "owner_1", adminRole: "ADMIN" });
  db.discordMemberProvision.findMany.mockResolvedValue([{ userId: "ed_1" }]);
  db.editorWithdrawalRequest.findFirst.mockResolvedValue({
    id: "wr_1",
    amountCents: 1500,
  });
  withdrawal.settleEditorWithdrawalRequest.mockResolvedValue({
    ok: true,
    request: {
      id: "wr_1",
      editorUserId: "ed_1",
      amountCents: 1500,
      amountCredits: "15.00",
      status: "SETTLED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-14T10:00:00Z"),
      settledAt: new Date("2026-08-14T12:00:00Z"),
      cancelledAt: null,
    },
  });
});

afterEach(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k] as string;
  }
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the happy path", () => {
  it("settles the editor's pending request through the SHARED settle function", async () => {
    const res = await handlePaid(interaction());

    expect(withdrawal.settleEditorWithdrawalRequest).toHaveBeenCalledTimes(1);
    const [requestId, byUserId, note] =
      withdrawal.settleEditorWithdrawalRequest.mock.calls[0];
    expect(requestId).toBe("wr_1");
    // ⚠️ ATTRIBUTED TO THE RIPPLE ADMIN who ran it, not to the editor.
    expect(byUserId).toBe("owner_1");
    expect(note).toBeNull();

    expect(text(res)).toContain("Paid");
    expect(text(res)).toContain("15.00");
    expect(text(res)).toContain("ed****@example.com");
  });

  it("emails the editor when settle succeeds and they have an address", async () => {
    db.user.findUnique
      .mockResolvedValueOnce({ id: "owner_1", adminRole: "ADMIN" })
      .mockResolvedValueOnce({ name: "Ed", email: "ed@example.com" });

    await handlePaid(interaction());

    expect(notify.notifyEditorWithdrawalOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "wr_1",
        editorUserId: "ed_1",
        editorEmail: "ed@example.com",
        outcome: "SETTLED",
      }),
    );
  });

  it("says plainly that RIPPLE did not send the money", async () => {
    // Same discipline as the editor's own card: an owner who believes the
    // command sent money will not open PayPal.
    expect(text(await handlePaid(interaction()))).toContain("Ripple has not sent");
  });

  it("passes an optional reference through to the settlement note", async () => {
    await handlePaid(
      interaction({
        data: {
          name: PAID_COMMAND_NAME,
          options: [{ name: REFERENCE_OPTION, value: "PAYPAL-8891" }],
        },
      }),
    );
    expect(withdrawal.settleEditorWithdrawalRequest.mock.calls[0][2]).toBe(
      "PAYPAL-8891",
    );
  });

  it("never leaks the real PayPal address — only the mask the row carries", async () => {
    const res = await handlePaid(interaction());
    expect(text(res)).not.toMatch(/@example\.com$/);
    expect(text(res)).toContain("ed****@example.com");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ AUTHORISATION — the check the command hangs on", () => {
  it("REFUSES THE EDITOR SETTLING THEIR OWN WITHDRAWAL", async () => {
    // The realistic attack, and it needs no cleverness: the editor is already
    // sitting in this channel and can read the command off the picker.
    db.user.findUnique.mockResolvedValue({ id: "ed_1", adminRole: "USER" });
    const res = await handlePaid(
      interaction({ member: { user: { id: EDITOR_SNOWFLAKE } } }),
    );

    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
    // And it does not tell them which half to work on — see the handler.
    expect(text(res)).not.toMatch(/not an admin|link your/i);
  });

  it("*** REFUSES AN ADMIN SETTLING THEIR **OWN** WITHDRAWAL ***", async () => {
    // The test above only proves a NON-admin is refused. This is the hole that
    // leaves: adminRole is a Ripple-wide role, and an editor can hold it (staff
    // who also edit, an owner testing the editor flow, a promoted contractor).
    // Such a person, standing in their own provisioned channel, is both the
    // payer and the payee — nobody independent ever confirms the money left.
    // Four eyes is the whole control here, so the command must refuse and send
    // them to another admin.
    db.user.findUnique.mockResolvedValue({ id: "ed_1", adminRole: "ADMIN" });
    db.discordMemberProvision.findMany.mockResolvedValue([{ userId: "ed_1" }]);

    const res = await handlePaid(
      interaction({ member: { user: { id: EDITOR_SNOWFLAKE } } }),
    );

    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
    expect(text(res)).toMatch(/own/i);
  });

  it("refuses an UNLINKED Discord account", async () => {
    db.user.findUnique.mockResolvedValue(null);
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
  });

  it("re-reads adminRole from the DATABASE on every call — nothing is cached", async () => {
    await handlePaid(interaction());
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { discordUserId: OWNER_SNOWFLAKE },
      select: { id: true, adminRole: true },
    });
    // A revoked admin loses the command on their NEXT keystroke, not at the end
    // of a TTL.
    db.user.findUnique.mockResolvedValue({ id: "owner_1", adminRole: "USER" });
    await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).toHaveBeenCalledTimes(1);
  });

  it("refuses when the actor id is not a plausible snowflake", async () => {
    const res = await handlePaid(interaction({ member: { user: { id: "nope" } } }));
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ SCOPE — registration is not authorisation", () => {
  it("REFUSES an invocation from any other guild", async () => {
    // `/paid` is registered guild-scoped to Ripple only. That controls the
    // PICKER. This is what controls the EFFECT, so a mis-registration — or a
    // crafted payload — cannot settle a payout from a brand's server.
    const res = await handlePaid(interaction({ guild_id: OTHER_GUILD }));
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(text(res)).toContain("only works in the Ripple UGC server");
  });

  it("refuses a DM (no guild at all)", async () => {
    const res = await handlePaid(interaction({ guild_id: undefined }));
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Ripple UGC server");
  });

  it("FAILS CLOSED when no Ripple guild is configured at all", async () => {
    // With nothing to compare against, "is this the Ripple server?" has no
    // answer — and an unanswerable authorisation question is a no.
    delete process.env.DISCORD_COMMUNITY_GUILD_ID;
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
  });

  it("checks the guild BEFORE touching the database", async () => {
    await handlePaid(interaction({ guild_id: OTHER_GUILD }));
    expect(db.discordMemberProvision.findMany).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ WHICH EDITOR — from the channel, never from a guess", () => {
  it("REFUSES a channel that maps to no editor", async () => {
    db.discordMemberProvision.findMany.mockResolvedValue([]);
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("isn't one of the private editor channels");
    // ⛔ AND IT DOES NOT FALL BACK to "the oldest open request anywhere".
    expect(db.editorWithdrawalRequest.findFirst).not.toHaveBeenCalled();
  });

  it("REFUSES an AMBIGUOUS channel rather than picking one", async () => {
    db.discordMemberProvision.findMany.mockResolvedValue([
      { userId: "ed_1" },
      { userId: "ed_2" },
    ]);
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("More than one editor");
  });

  it("distinguishes 'our channel, unlinked member' from 'not our channel'", async () => {
    db.discordMemberProvision.findMany.mockResolvedValue([{ userId: null }]);
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("never been linked");
  });

  it("binds the channel lookup to the RIPPLE guild and BOTH channel columns", async () => {
    await handlePaid(interaction());
    const where = db.discordMemberProvision.findMany.mock.calls[0][0].where;
    expect(where.guildId).toBe(RIPPLE_GUILD);
    expect(where.OR).toEqual([
      { supportChannelId: EDITOR_CHANNEL },
      { editingChannelId: EDITOR_CHANNEL },
    ]);
  });

  it("refuses when Discord sent no channel id", async () => {
    const res = await handlePaid(interaction({ channel_id: undefined }));
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("Nothing was changed");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("running it twice is normal, not an error", () => {
  it("the SECOND run says it is already Paid and settles nothing", async () => {
    db.editorWithdrawalRequest.findFirst
      // The open-request read: nothing pending any more.
      .mockResolvedValueOnce(null)
      // The "what happened to it then?" read.
      .mockResolvedValueOnce({ status: "SETTLED", amountCents: 1500 });

    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("already");
    // ⚠️ THE OWNER'S WORD, not the stored one.
    expect(text(res)).toContain("Paid");
    expect(text(res)).not.toContain("SETTLED");
  });

  it("reports a CONCURRENT settle as 'already paid', not as a failure", async () => {
    // The admin panel won the CAS between our read and our write. Same
    // outcome, so the same message.
    withdrawal.settleEditorWithdrawalRequest.mockResolvedValue({
      ok: false,
      refusal: "NOT_OPEN",
      error: "already SETTLED",
    });
    const res = await handlePaid(interaction());
    expect(text(res)).toContain("marked that one paid");
  });

  /**
   * ⛔ THE SECOND SETTLE DOOR. `/paid` and app/api/admin/editor-withdrawals call
   * the SAME `settleEditorWithdrawalRequest`, so the settle-time ceiling
   * (BALANCE_FELL — the editor forfeited the accruals behind the request by
   * releasing the jobs) reaches this surface too. A test that covered only the
   * admin panel is exactly how this bug survived: one door fixed, one open.
   */
  it("⛔ surfaces BALANCE_FELL to the owner IN FULL — never a bare 'failed'", async () => {
    withdrawal.settleEditorWithdrawalRequest.mockResolvedValue({
      ok: false,
      refusal: "BALANCE_FELL",
      error:
        "NOT marking this paid, and DO NOT send the money. This editor asked for $14.00 but only $0.00 is still owed to them.",
    });
    const res = await handlePaid(interaction());
    // Not reported as "already paid" — nothing was paid, and the owner is about
    // to move real cash by hand on the strength of this sentence.
    expect(text(res)).not.toContain("marked that one paid");
    expect(text(res)).toContain("DO NOT send the money");
    expect(text(res)).toContain("$0.00");
  });

  it("says so plainly when the editor has never requested anything", async () => {
    db.editorWithdrawalRequest.findFirst.mockResolvedValue(null);
    const res = await handlePaid(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(text(res)).toContain("no withdrawal requests at all");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the dispatcher routes /paid to this handler", () => {
  it("reaches handlePaid without going through requireActor's weaker gate", async () => {
    // requireActor grants authority from ORG membership or a guild STAFF role,
    // both of which an editor or a brand manager can hold. Routing /paid
    // through it first would put a WEAKER gate in front of a stronger one.
    const res = await handleDiscordCommand(interaction());
    expect(withdrawal.settleEditorWithdrawalRequest).toHaveBeenCalledTimes(1);
    expect(text(res)).toContain("15.00");
  });
});
