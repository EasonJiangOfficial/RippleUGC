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

vi.mock("@/lib/encrypt", () => ({
  encrypt: (plain: string) => `enc(${plain})`,
  decrypt: (cipher: string) => {
    if (!cipher.startsWith("enc(")) throw new Error("bad ciphertext");
    return cipher.replace(/^enc\(|\)$/g, "");
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { notifyOwnerOfWithdrawalRequest } from "../withdrawal-notify";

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
