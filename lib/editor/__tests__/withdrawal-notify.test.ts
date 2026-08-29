/**
 * lib/editor/__tests__/withdrawal-notify.test.ts
 *
 * THE SEND HALF of the owner's notification. Owner, 2026-08-09: "dont make it
 * automatically then just have it send a notification to my email".
 *
 * ⚠️ NO PROVIDER IS CONTACTED. `enqueueEmail` is module-mocked, so nothing can
 * reach Resend/SES even if a test misconfigures something — and the real
 * implementation only writes an `EmailOutbox` row anyway (the worker drains it).
 * No new mail path is introduced; that is asserted structurally below.
 *
 * The four properties:
 *   1. the owner is emailed EXACTLY ONCE PER REQUEST (the messageKey is keyed
 *      on the request id, so a retry dedupes);
 *   2. recipients come from `adminRecipients()` and NOWHERE ELSE — this is the
 *      one email carrying an editor's real PayPal address;
 *   3. a failure is REPORTED, never thrown: the withdrawal row is already
 *      committed and rolling it back would be worse;
 *   4. nothing is LOGGED that contains the address.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const outboxMock = vi.hoisted(() => ({ enqueueEmail: vi.fn() }));
vi.mock("@/lib/email/outbox", () => outboxMock);

const recipientsMock = vi.hoisted(() => ({ adminRecipients: vi.fn() }));
vi.mock("@/lib/admin-recipients", () => recipientsMock);

const inAppMock = vi.hoisted(() => ({ notifyAdminsInApp: vi.fn() }));
vi.mock("@/lib/notify-admins", () => inAppMock);

const notificationServiceMock = vi.hoisted(() => ({ createNotification: vi.fn() }));
vi.mock("@/lib/notification-service", () => notificationServiceMock);

vi.mock("@/lib/encrypt", () => ({
  encrypt: (plain: string) => `enc(${plain})`,
  decrypt: (cipher: string) => {
    if (!cipher.startsWith("enc(")) throw new Error("bad ciphertext");
    return cipher.replace(/^enc\(|\)$/g, "");
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

/**
 * ⚠️ THE DISCORD PING (owner 2026-08-14). Faked at the MODULE boundary, so this
 * suite cannot reach Discord even by accident, and so the assertions below are
 * about WHEN and WITH WHAT it is called — the destination rules themselves are
 * `lib/discord/__tests__/owner-alert.test.ts`.
 */
type PingResult =
  | { sent: true; channelId: string }
  | { sent: false; reason: string; detail: string };
const discordMock = vi.hoisted(() => ({
  pingOwnerAboutWithdrawal: vi.fn(
    async (_alert: {
      requestId: string;
      editorName: string | null;
      editorEmail: string;
      paypalEmail: string;
      amountCents: number;
      amountCredits: string;
    }): Promise<PingResult> => ({ sent: true, channelId: "111111111111111111" }),
  ),
}));
vi.mock("@/lib/discord/owner-alert", () => discordMock);

// The editor's OWN channel — the non-PII nudge. Mocked because the real module
// reaches Discord; `prisma` is `{}` here, so an unmocked call is not a test of
// anything. Defaults to SENT so the pre-existing assertions stay about the
// owner ping.
const userChannelMock = vi.hoisted(() => ({
  postToUserChannel: vi.fn(
    async (): Promise<
      { sent: true; channelId: string } | { sent: false; reason: string }
    > => ({ sent: true, channelId: "222222222222222222" }),
  ),
}));
vi.mock("@/lib/discord/user-channel", () => userChannelMock);

import {
  notifyOwnerOfWithdrawalRequest,
  notifyEditorWithdrawalOutcome,
} from "../withdrawal-notify";

const INPUT = {
  requestId: "wr_1",
  editorUserId: "ed_1",
  editorName: "Ed Itor",
  editorEmail: "ed@example.com",
  amountCents: 1050,
  requestedAt: new Date("2026-08-09T14:00:00Z"),
  paypalEmailCiphertext: "enc(ed.itor@paypal.example.com)",
};

beforeEach(() => {
  vi.clearAllMocks();
  recipientsMock.adminRecipients.mockResolvedValue(["owner@rippleugc.com"]);
  outboxMock.enqueueEmail.mockResolvedValue({ outboxId: "ob_1", deduped: false });
  inAppMock.notifyAdminsInApp.mockResolvedValue(undefined);
  userChannelMock.postToUserChannel.mockResolvedValue({
    sent: true,
    channelId: "222222222222222222",
  });
  notificationServiceMock.createNotification.mockResolvedValue({
    ok: true,
    notificationId: "n_1",
  });
});

describe("the owner is told", () => {
  it("enqueues one email per configured admin recipient", async () => {
    recipientsMock.adminRecipients.mockResolvedValueOnce([
      "owner@rippleugc.com",
      "ops@rippleugc.com",
    ]);
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(true);
    expect(result.recipientCount).toBe(2);
    expect(outboxMock.enqueueEmail).toHaveBeenCalledTimes(2);
  });

  it("uses the EXISTING outbox — no provider is called from here", async () => {
    await notifyOwnerOfWithdrawalRequest(INPUT);
    const call = outboxMock.enqueueEmail.mock.calls[0][0];
    expect(call.to).toBe("owner@rippleugc.com");
    expect(call.subject).toContain("$10.50");
    expect(call.html).toContain("ed.itor@paypal.example.com");
  });

  it("keys the messageKey on the REQUEST — a retry can never email twice", async () => {
    // `enqueueEmail` is idempotent on messageKey. Keyed on the request id, two
    // replicas racing (or a retried handler) produce ONE email for one ask.
    await notifyOwnerOfWithdrawalRequest(INPUT);
    const key = outboxMock.enqueueEmail.mock.calls[0][0].messageKey;
    expect(key).toBe("editor-withdrawal-request:wr_1:owner@rippleugc.com");
    // The per-recipient suffix is what keeps dedupe correct across several
    // admins — one shared key would deliver to only the first.
    expect(key.endsWith("owner@rippleugc.com")).toBe(true);
  });

  it("raises the in-app notification too, dedupe-keyed on the request", async () => {
    await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(inAppMock.notifyAdminsInApp).toHaveBeenCalledTimes(1);
    const arg = inAppMock.notifyAdminsInApp.mock.calls[0][0];
    expect(arg.type).toBe("EDITOR_WITHDRAWAL_REQUESTED");
    expect(arg.dedupeKey).toBe("editor-withdrawal-request:wr_1");
    expect(arg.linkUrl).toBe("/admin?tab=editors");
    // Both units, again — the credits/dollars confusion is a live hazard.
    expect(arg.body).toContain("$10.50");
    expect(arg.body).toContain("10.50 credits");
  });

  it("⛔ the IN-APP notification carries NO address at all, masked or not", async () => {
    // An in-app notification is read on whatever screen happens to be open.
    await notifyOwnerOfWithdrawalRequest(INPUT);
    const arg = inAppMock.notifyAdminsInApp.mock.calls[0][0];
    expect(JSON.stringify(arg)).not.toContain("ed.itor@paypal.example.com");
    expect(JSON.stringify(arg)).not.toContain("enc(");
  });
});

describe("recipients come from adminRecipients() and nowhere else", () => {
  it("skips the email entirely when no recipient resolves — never a fallback inbox", async () => {
    // `adminRecipients()` returns [] rather than falling back to CONTACT_EMAIL
    // precisely so an internal alert cannot bleed to a public address. This is
    // the one email carrying an editor's real PayPal address, so honouring
    // that empty list matters more here than anywhere.
    recipientsMock.adminRecipients.mockResolvedValueOnce([]);
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("NO_RECIPIENTS");
    expect(outboxMock.enqueueEmail).not.toHaveBeenCalled();
    // The in-app notification IS still raised — it is the fallback signal.
    expect(inAppMock.notifyAdminsInApp).toHaveBeenCalled();
  });

  it("degrades to 'not notified' when the recipient lookup throws", async () => {
    recipientsMock.adminRecipients.mockRejectedValueOnce(new Error("db down"));
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("NO_RECIPIENTS");
  });
});

describe("failure is REPORTED, never thrown", () => {
  it("does not throw when the outbox insert fails for every recipient", async () => {
    // The withdrawal row is already committed. Throwing would 500 an editor
    // whose request succeeded; they would click again, hit the
    // one-open-at-a-time index, and be told they already have the request they
    // were just told had failed.
    outboxMock.enqueueEmail.mockRejectedValue(new Error("outbox down"));
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("ENQUEUE_FAILED");
  });

  it("one bad recipient does not stop the others", async () => {
    recipientsMock.adminRecipients.mockResolvedValueOnce(["a@x.com", "b@x.com"]);
    outboxMock.enqueueEmail
      .mockRejectedValueOnce(new Error("bad address"))
      .mockResolvedValueOnce({ outboxId: "ob_2", deduped: false });
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(true);
    expect(result.recipientCount).toBe(1);
  });

  it("reports DESTINATION_UNREADABLE rather than emailing a broken address", async () => {
    // ENCRYPTION_KEY rotated, or the row is corrupt. Emailing the owner "pay
    // this person at <undefined>" would be worse than not emailing at all.
    const result = await notifyOwnerOfWithdrawalRequest({
      ...INPUT,
      paypalEmailCiphertext: "not-a-ciphertext",
    });
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("DESTINATION_UNREADABLE");
    expect(outboxMock.enqueueEmail).not.toHaveBeenCalled();
  });
});

describe("⛔ nothing logs the address", () => {
  it("the decrypt-failure log names no ciphertext and no address", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await notifyOwnerOfWithdrawalRequest({
      ...INPUT,
      paypalEmailCiphertext: "not-a-ciphertext",
    });
    const logged = spy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("not-a-ciphertext");
    expect(logged).toContain("wr_1"); // the request id IS safe and useful
    spy.mockRestore();
  });

  it("the enqueue-failure log carries no subject, body or address", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    outboxMock.enqueueEmail.mockRejectedValue(new Error("outbox down"));
    await notifyOwnerOfWithdrawalRequest(INPUT);
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("ed.itor@paypal.example.com");
    expect(logged).not.toContain("enc(");
    spy.mockRestore();
  });

  it("no console.log/warn/info anywhere in the module's source", () => {
    // A log line is the leak that survives longest. The module may `console.
    // error` a redacted message; it may not casually print.
    const root = path.resolve(__dirname, "..", "..", "..");
    const code = fs
      .readFileSync(path.join(root, "lib/editor/withdrawal-notify.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/console\.(log|warn|info|debug)\(/);
    // Non-vacuity: the stripper still sees real code, including the one
    // permitted (redacted) error path.
    expect(code).toMatch(/console\.error\(/);
    expect(code).toMatch(/from "@\/lib\/email\/outbox"/);
  });
});

describe("no second mail path was introduced", () => {
  it("the module reaches a provider only through enqueueEmail", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    const code = fs
      .readFileSync(path.join(root, "lib/editor/withdrawal-notify.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    // The one-email-path principle: no Resend/SES/nodemailer import, no direct
    // send helper, no second transport.
    expect(code).not.toMatch(/resend|nodemailer|@aws-sdk|direct-send/i);
    expect(code).not.toMatch(/lib\/email\/providers/);
    expect(code).toMatch(/enqueueEmail/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE DISCORD PING — owner 2026-08-14: *"when the editor hits the request
 * button it should ping me in the discord, their paypal email, and how much I
 * owe them"*.
 *
 * Three properties: it carries the three facts, it fires EXACTLY ONCE per
 * request, and it neither blocks nor is blocked by the email.
 */
describe("the Discord ping to the owner", () => {
  beforeEach(() => {
    discordMock.pingOwnerAboutWithdrawal.mockResolvedValue({
      sent: true,
      channelId: "111111111111111111",
    });
  });

  it("fires EXACTLY ONCE per request, with the address and the amount", async () => {
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);

    expect(discordMock.pingOwnerAboutWithdrawal).toHaveBeenCalledTimes(1);
    const arg = discordMock.pingOwnerAboutWithdrawal.mock.calls[0][0];
    expect(arg.requestId).toBe(INPUT.requestId);
    // ⚠️ THE AMOUNT COMES OFF THE ROW, NOT FROM A FRESH BALANCE READ. The ping,
    // the email and the record therefore cannot disagree about what was asked.
    expect(arg.amountCents).toBe(INPUT.amountCents);
    expect(arg.amountCredits).toBe("10.50");
    // The decrypted address — the thing the owner types into PayPal.
    expect(arg.paypalEmail).toBe("ed.itor@paypal.example.com");
    expect(result.discordPinged).toBe(true);
  });

  it("the request id is the idempotency key, so a retry is the SAME ping", async () => {
    await notifyOwnerOfWithdrawalRequest(INPUT);
    await notifyOwnerOfWithdrawalRequest(INPUT);
    const [a, b] = discordMock.pingOwnerAboutWithdrawal.mock.calls;
    // Same key both times — `owner-alert` sends it to Discord as an
    // `enforce_nonce` nonce, so the second is rejected there rather than
    // becoming a second message about the same money.
    expect(a[0].requestId).toBe(b[0].requestId);
  });

  it("a FAILED ping does not stop the email, and is REPORTED not swallowed", async () => {
    discordMock.pingOwnerAboutWithdrawal.mockResolvedValue({
      sent: false,
      reason: "NO_OWNER_CHANNEL",
      detail: "DISCORD_OWNER_ALERT_CHANNEL_ID is unset or is not a snowflake.",
    });
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);

    // The email still went out — two independent paths to the same owner.
    expect(result.notified).toBe(true);
    expect(outboxMock.enqueueEmail).toHaveBeenCalled();
    // …and the miss is visible rather than silent.
    expect(result.discordPinged).toBe(false);
    expect(result.discordReason).toBe("NO_OWNER_CHANNEL");
  });

  it("no recipients configured does not stop the PING either", async () => {
    recipientsMock.adminRecipients.mockResolvedValue([]);
    const result = await notifyOwnerOfWithdrawalRequest(INPUT);
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("NO_RECIPIENTS");
    // The owner may still be reachable in Discord. Neither channel is allowed
    // to suppress the other.
    expect(discordMock.pingOwnerAboutWithdrawal).toHaveBeenCalledTimes(1);
    expect(result.discordPinged).toBe(true);
  });

  it("⛔ DISCORD ENTIRELY UNCONFIGURED: the EMAIL FALLBACK carries the request", async () => {
    // Owner, 2026-08-28: *"when an editor requests money it should be requested
    // in the discord not email"*. The email was KEPT as a fallback rather than
    // removed, and this is why: on a deployment with no bot token BOTH Discord
    // paths refuse, and without the email a legitimate request would be
    // silently unseen by anyone. A notification is not allowed to be the only
    // copy of a money request.
    discordMock.pingOwnerAboutWithdrawal.mockResolvedValue({
      sent: false,
      reason: "NOT_CONFIGURED",
      detail: "No Discord bot token is configured on this deployment.",
    });
    userChannelMock.postToUserChannel.mockResolvedValue({
      sent: false,
      reason: "NOT_CONFIGURED",
    });

    const result = await notifyOwnerOfWithdrawalRequest(INPUT);

    // It RESOLVES — a notification failure must never throw back into the
    // route and roll back (or 500) a request that is already committed.
    expect(result.notified).toBe(true);
    expect(outboxMock.enqueueEmail).toHaveBeenCalled();
    // …and both misses are reported, not swallowed.
    expect(result.discordPinged).toBe(false);
    expect(result.discordReason).toBe("NOT_CONFIGURED");
    expect(result.editorChannelPinged).toBe(false);
  });

  it("BOTH transports down: the call still RESOLVES and reports both misses", async () => {
    // The withdrawal ROW is already committed before this function runs. A
    // dead Discord AND a dead outbox together must still not throw back into
    // the route — a notification failure may never roll back or 500 a request
    // the editor has already made.
    discordMock.pingOwnerAboutWithdrawal.mockResolvedValue({
      sent: false,
      reason: "SEND_FAILED",
      detail: "discord 503",
    });
    userChannelMock.postToUserChannel.mockResolvedValue({
      sent: false,
      reason: "SEND_FAILED",
    });
    outboxMock.enqueueEmail.mockRejectedValue(new Error("outbox down"));

    const result = await notifyOwnerOfWithdrawalRequest(INPUT);

    expect(result.notified).toBe(false);
    expect(result.reason).toBe("ENQUEUE_FAILED");
    expect(result.discordPinged).toBe(false);
    expect(result.editorChannelPinged).toBe(false);
    // The in-app admin row is the third, cheapest path and it still went up —
    // it is the only copy left when both transports are down.
    expect(inAppMock.notifyAdminsInApp).toHaveBeenCalledTimes(1);
  });

  it("an UNREADABLE destination pings nothing — there is nothing to pay to", async () => {
    const result = await notifyOwnerOfWithdrawalRequest({
      ...INPUT,
      paypalEmailCiphertext: "not-decryptable",
    });
    expect(result.reason).toBe("DESTINATION_UNREADABLE");
    expect(result.discordPinged).toBe(false);
    expect(discordMock.pingOwnerAboutWithdrawal).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE OTHER HALF — telling the EDITOR their withdrawal was settled or
 * cancelled. Called from `app/api/admin/editor-withdrawals/route.ts` after a
 * successful settle/cancel, never from `lib/editor/withdrawal.ts` itself.
 */
describe("telling the editor their withdrawal settled or was cancelled", () => {
  const OUTCOME_INPUT = {
    requestId: "wr_1",
    editorUserId: "ed_1",
    editorName: "Ed Itor",
    editorEmail: "ed@example.com",
    amountCents: 1050,
  };

  it("SETTLE notifies EXACTLY ONCE — one in-app row, one email", async () => {
    const result = await notifyEditorWithdrawalOutcome({
      ...OUTCOME_INPUT,
      outcome: "SETTLED",
      cancelReason: null,
    });
    expect(result.notified).toBe(true);
    expect(notificationServiceMock.createNotification).toHaveBeenCalledTimes(1);
    expect(outboxMock.enqueueEmail).toHaveBeenCalledTimes(1);

    const inApp = notificationServiceMock.createNotification.mock.calls[0][0];
    expect(inApp.userId).toBe("ed_1");
    expect(inApp.dedupeKey).toBe("editor-withdrawal-settled:wr_1");
    // The dedicated template below owns the email, not the generic notifier.
    expect(inApp.skipEmail).toBe(true);

    const email = outboxMock.enqueueEmail.mock.calls[0][0];
    expect(email.to).toBe("ed@example.com");
    expect(email.messageKey).toBe("editor-withdrawal-settled:wr_1:ed@example.com");
    expect(email.subject.toLowerCase()).toContain("paid");
    expect(email.html).toContain("10.50");
  });

  it("CANCEL notifies EXACTLY ONCE and carries the reason", async () => {
    const result = await notifyEditorWithdrawalOutcome({
      ...OUTCOME_INPUT,
      outcome: "CANCELLED",
      cancelReason: "duplicate request",
    });
    expect(result.notified).toBe(true);
    expect(notificationServiceMock.createNotification).toHaveBeenCalledTimes(1);
    expect(outboxMock.enqueueEmail).toHaveBeenCalledTimes(1);

    const inApp = notificationServiceMock.createNotification.mock.calls[0][0];
    expect(inApp.dedupeKey).toBe("editor-withdrawal-cancelled:wr_1");
    expect(inApp.body).toContain("duplicate request");

    const email = outboxMock.enqueueEmail.mock.calls[0][0];
    expect(email.messageKey).toBe(
      "editor-withdrawal-cancelled:wr_1:ed@example.com",
    );
    expect(email.subject.toLowerCase()).toContain("cancelled");
    expect(email.html).toContain("duplicate request");
  });

  it("⛔ COPY HONESTY — settled copy never implies an automated or in-flight payment", async () => {
    await notifyEditorWithdrawalOutcome({
      ...OUTCOME_INPUT,
      outcome: "SETTLED",
      cancelReason: null,
    });
    const email = outboxMock.enqueueEmail.mock.calls[0][0];
    expect(email.html).not.toMatch(/processing|on its way|will arrive|ETA/i);
  });

  it("a NOTIFIER FAILURE never throws — the admin's settle/cancel already committed", async () => {
    outboxMock.enqueueEmail.mockRejectedValue(new Error("outbox down"));
    notificationServiceMock.createNotification.mockRejectedValue(
      new Error("db down"),
    );
    const result = await notifyEditorWithdrawalOutcome({
      ...OUTCOME_INPUT,
      outcome: "SETTLED",
      cancelReason: null,
    });
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("ENQUEUE_FAILED");
  });

  it("reports NO_EMAIL rather than enqueuing to a blank address", async () => {
    const result = await notifyEditorWithdrawalOutcome({
      ...OUTCOME_INPUT,
      editorEmail: "",
      outcome: "SETTLED",
      cancelReason: null,
    });
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("NO_EMAIL");
    expect(outboxMock.enqueueEmail).not.toHaveBeenCalled();
  });
});
