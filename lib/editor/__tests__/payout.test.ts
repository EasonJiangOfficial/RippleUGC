/**
 * lib/editor/__tests__/payout.test.ts
 *
 * ⚠️ NO PROVIDER IS EVER CONTACTED IN THIS FILE. `sendWisePayoutWithCredentials`
 * and `sendPayPalPayoutWithCredentials` are module-mocked, so no Wise or PayPal
 * request can leave the process even if a test misconfigures the flag.
 *
 * The property that matters most is the FLAG, and it is the one this file leads
 * with: `EDITOR_PAYOUT_ENABLED` fails CLOSED. Absent, blank, whitespace, and
 * every non-affirmative string mean REFUSE, and the refusal happens BEFORE any
 * database read — so a disabled deployment cannot even be observed doing
 * payout-shaped work.
 *
 * ⚠️ Do NOT "harmonise" that with `lib/escrow/kill-switch.ts`, which fails OPEN.
 * See the header of `../payout-flag.ts`: the escrow brake guards an established
 * running payout flow where freezing everything is worse than letting a send
 * through; this flag guards a rail that has never paid anyone, at a rate the
 * owner has not confirmed (spec Q16), with 1099 treatment undecided (spec Q13).
 * Uncertainty must resolve to REFUSE.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const db = vi.hoisted(() => ({
  // `aggregate` on both tables is the D-2 cross-rail overpay gate: an editor
  // whose earnings were already paid BY HAND (a SETTLED EditorWithdrawalRequest,
  // which leaves every underlying earning RECORDED) must not be paid a second
  // time on this rail. The gate is proven in its own file,
  // ./payout-settled-withdrawal-overpay.test.ts; here the sums are simply set
  // wide enough that every send below is within what the editor earned, so
  // these tests keep asserting exactly what they always did.
  editorEarning: { findUnique: vi.fn(), updateMany: vi.fn(), aggregate: vi.fn() },
  editorWithdrawalRequest: { aggregate: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const rails = vi.hoisted(() => ({
  wise: vi.fn(),
  paypal: vi.fn(),
}));
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayoutWithCredentials: rails.wise,
}));
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayoutWithCredentials: rails.paypal,
}));

const creds = vi.hoisted(() => ({
  wise: vi.fn(),
  paypal: vi.fn(),
  wiseMode: vi.fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: creds.wise,
  getPlatformPayPalCredentials: creds.paypal,
  getPlatformWiseEffectiveMode: creds.wiseMode,
}));
const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notification-service", () => notify);

import { sendEditorPayout } from "../payout";
import {
  isEditorPayoutEnabled,
  editorPayoutDisabledReason,
  EDITOR_PAYOUT_FLAG_ENV_VAR,
} from "../payout-flag";

const ENABLED = { EDITOR_PAYOUT_ENABLED: "true" };
const DESTINATION = {
  rail: "WISE" as const,
  email: "editor@example.com",
  name: "Ed Itor",
};

const RECORDED_EARNING = {
  id: "earn-1",
  // D-2: the overpay gate is per EDITOR, so the owning editor rides along.
  editorUserId: "ed-1",
  amountCents: 200,
  currency: "USD",
  status: "RECORDED",
  payoutProviderId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.editorEarning.findUnique.mockResolvedValue(RECORDED_EARNING);
  db.editorEarning.updateMany.mockResolvedValue({ count: 1 });
  // D-2 defaults: this editor earned exactly this one job and has never
  // withdrawn, so nothing has been parted with and the send is in bounds.
  db.editorEarning.aggregate.mockImplementation(
    async (args: { where?: { status?: unknown } }) =>
      args?.where?.status === "PAID"
        ? { _sum: { amountCents: 0 } }
        : { _sum: { amountCents: RECORDED_EARNING.amountCents } },
  );
  db.editorWithdrawalRequest.aggregate.mockResolvedValue({
    _sum: { amountCents: 0 },
  });
  creds.wise.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: 42 },
  });
  creds.wiseMode.mockReturnValue({
    requestedMode: "live",
    effectiveMode: "sandbox",
    gated: true,
  });
  creds.paypal.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "sandbox" },
  });
  rails.wise.mockResolvedValue({ ok: true, transferId: 987654 });
  rails.paypal.mockResolvedValue({ ok: true, payoutBatchId: "BATCH-1" });
});

describe("EDITOR_PAYOUT_ENABLED fails CLOSED", () => {
  it.each([
    ["absent", {}],
    ["blank", { EDITOR_PAYOUT_ENABLED: "" }],
    ["whitespace only", { EDITOR_PAYOUT_ENABLED: "   " }],
    ["the string 'false'", { EDITOR_PAYOUT_ENABLED: "false" }],
    ["the string '0'", { EDITOR_PAYOUT_ENABLED: "0" }],
    ["the string 'off'", { EDITOR_PAYOUT_ENABLED: "off" }],
    ["an unrelated value", { EDITOR_PAYOUT_ENABLED: "maybe" }],
    ["a non-string (polluted env)", { EDITOR_PAYOUT_ENABLED: 1 as never }],
  ])("blocks the send when the flag is %s", async (_label, env) => {
    const result = await sendEditorPayout("earn-1", DESTINATION, env);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("PAYOUTS_DISABLED");

    // ⛔ NO MONEY MOVED, AND NOTHING WAS EVEN READ. The flag is checked before
    // the earning lookup, so a disabled service never touches a payout row.
    expect(rails.wise).not.toHaveBeenCalled();
    expect(rails.paypal).not.toHaveBeenCalled();
    expect(db.editorEarning.findUnique).not.toHaveBeenCalled();
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("the string 'false' must never be read as truthy — the classic inversion", () => {
    // A truthiness test would ENABLE payouts for the exact value someone types
    // when they mean to turn them off.
    expect(isEditorPayoutEnabled({ EDITOR_PAYOUT_ENABLED: "false" })).toBe(false);
  });

  it.each(["1", "true", "TRUE", " yes ", "on", "Enabled"])(
    "accepts the affirmative value %j (trimmed, case-insensitive)",
    (value) => {
      expect(isEditorPayoutEnabled({ EDITOR_PAYOUT_ENABLED: value })).toBe(true);
    },
  );

  it("PRODUCTION DEFAULT: the real process.env does NOT enable payouts", () => {
    // The flag is not set anywhere in this repo. If someone adds it to a
    // committed env file or a test setup, this goes red.
    expect(isEditorPayoutEnabled()).toBe(false);
  });

  it("names the variable and its state in the refusal reason", async () => {
    const reason = editorPayoutDisabledReason({});
    expect(reason).toContain(EDITOR_PAYOUT_FLAG_ENV_VAR);
    expect(reason).toMatch(/is not set/);
    expect(reason).toMatch(/fails CLOSED/i);
    expect(editorPayoutDisabledReason({ EDITOR_PAYOUT_ENABLED: "" })).toMatch(
      /set but blank/,
    );
    expect(editorPayoutDisabledReason(ENABLED)).toBeNull();
  });
});

describe("sendEditorPayout — with the flag ON", () => {
  it("sends via Wise from RIPPLE'S OWN platform credentials and marks PAID", async () => {
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.rail).toBe("WISE");
    expect(result.providerPayoutId).toBe("987654");

    const [credentials, input] = rails.wise.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(credentials).toEqual({ token: "tok", profileId: 42, live: false });
    // Cents are the stored truth; Wise takes major units. Divide exactly once.
    expect(input.amount).toBe(2);
    expect(input.currency).toBe("USD");
    // The earning id IS the idempotency anchor — the rail derives a
    // deterministic customerTransactionId from it.
    expect(input.paymentId).toBe("earn-1");

    expect(db.editorEarning.updateMany).toHaveBeenCalledWith({
      where: { id: "earn-1", status: "RECORDED", payoutProviderId: null },
      data: {
        status: "PAID",
        payoutProviderId: "987654",
        payoutRail: "WISE",
        paidAt: expect.any(Date),
      },
    });
  });

  it("sends via PayPal when the destination says so", async () => {
    const result = await sendEditorPayout(
      "earn-1",
      { ...DESTINATION, rail: "PAYPAL" },
      ENABLED,
    );
    if (!result.ok) throw new Error("unreachable");
    expect(result.rail).toBe("PAYPAL");
    expect(result.providerPayoutId).toBe("BATCH-1");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("NEVER pays the same job twice", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...RECORDED_EARNING,
      status: "PAID",
      payoutProviderId: "987654",
    });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("ALREADY_PAID");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("refuses a FAILED row rather than retrying it in a loop", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...RECORDED_EARNING,
      status: "FAILED",
    });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_PAYABLE");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("refuses a non-positive amount before touching a provider", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...RECORDED_EARNING,
      amountCents: 0,
    });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("INVALID_AMOUNT");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("refuses when Ripple's own PLATFORM_* credentials are absent", async () => {
    creds.wise.mockReturnValueOnce({ configured: false });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("PLATFORM_CREDENTIALS_MISSING");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("marks FAILED on a DEFINITIVE provider rejection", async () => {
    rails.wise.mockResolvedValueOnce({
      ok: false,
      fundingOutcome: "REJECTED",
      error: "insufficient funds",
    });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("PROVIDER_REJECTED");
    expect(db.editorEarning.updateMany).toHaveBeenCalledWith({
      where: { id: "earn-1", status: "RECORDED" },
      data: { status: "FAILED" },
    });
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "ed-1",
        type: "EDITOR_PAYOUT_FAILED",
        dedupeKey: "editor-payout-failed:earn-1",
      }),
    );
  });

  it("writes NOTHING when the Wise funding outcome is AMBIGUOUS", async () => {
    // A transfer exists and may have been funded. FAILED would assert money did
    // not move when it may have; PAID would assert it did. Both are lies, so a
    // human reconciles instead.
    rails.wise.mockResolvedValueOnce({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      error: "timeout after transfer creation",
    });
    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("PROVIDER_UNRESOLVED");
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });
});

describe("editor pay is NOT escrow, structurally", () => {
  it("neither payout module imports anything under lib/escrow", () => {
    // Spec Q13: escrow models BRAND-FUNDED CREATOR earnings — Ripple holding a
    // third party's money, which is the CA escrow-licensing exposure behind the
    // standing PAYMENT_MODE block. Paying an editor out of Ripple's own revenue
    // is an ordinary contractor payment. Mixing them corrupts both audits.
    const root = path.resolve(__dirname, "..", "..", "..");
    // Strip block comments before matching: BOTH files discuss escrow and
    // PAYMENT_MODE at length in their headers precisely so a future reader does
    // not wire them together, and a naive text search would flag that prose as
    // the violation it warns against.
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    for (const rel of ["lib/editor/payout.ts", "lib/editor/payout-flag.ts"]) {
      const code = stripComments(fs.readFileSync(path.join(root, rel), "utf8"));
      expect(code, `${rel} must not import escrow`).not.toMatch(/lib\/escrow/);
      expect(code, `${rel} must not read PAYMENT_MODE`).not.toMatch(
        /PAYMENT_MODE/,
      );
      expect(code, `${rel} must not touch an escrow table`).not.toMatch(
        /escrowAccount|escrowLedgerEntry|escrowDeposit/i,
      );
      // Nor a Payment / PaymentTransaction row — those belong to the pay-cycle
      // and escrow domains, not to contractor pay.
      expect(code, `${rel} must not write Payment rows`).not.toMatch(
        /prisma\.payment\b|prisma\.paymentTransaction\b/,
      );
    }
  });

  it("the comment-stripper is not vacuous — it still sees a real import", () => {
    // If `stripComments` ever ate real code, every assertion above would pass
    // over an empty string. Prove it does not by checking a line that IS code.
    const root = path.resolve(__dirname, "..", "..", "..");
    const src = fs.readFileSync(path.join(root, "lib/editor/payout.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).toMatch(/from "@\/lib\/payout\/wise-payouts"/);
    expect(code).toMatch(/from "\.\/payout-flag"/);
  });
});

/**
 * ═══ THE CAS LOSER MUST NOT REPORT SUCCESS (task #156) ═════════════════════
 *
 * `sendEditorPayout` stamps PAID with
 * `updateMany({ where: { status: "RECORDED", payoutProviderId: null } })` — a
 * compare-and-set. The original code DISCARDED the returned `count` and
 * returned `ok: true` unconditionally, so a caller that lost the race told the
 * admin "paid, ref X" while the row carried ref Y. It reported a payment it
 * never recorded.
 *
 * Both branches below matter, and they are NOT the same outcome:
 *   - same reference  ⇒ our own send, deduplicated provider-side. One payment
 *                       exists and the stored provenance matches. ok:true.
 *   - different ref   ⇒ two sends exist. Ripple paid twice. Refuse loudly.
 */
describe("concurrent stamp — the losing caller tells the truth", () => {
  it("still reports success when the winner stored OUR reference", async () => {
    // Same rail ⇒ both callers derive the same deterministic client reference,
    // the provider dedupes, and exactly one payment exists.
    db.editorEarning.updateMany.mockResolvedValue({ count: 0 });
    db.editorEarning.findUnique
      .mockResolvedValueOnce(RECORDED_EARNING) // gate 2 read
      .mockResolvedValueOnce({
        status: "PAID",
        payoutProviderId: "wise-transfer-1",
        payoutRail: "WISE",
      });
    rails.wise.mockResolvedValue({ ok: true, transferId: "wise-transfer-1" });

    const res = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.providerPayoutId).toBe("wise-transfer-1");
  });

  it("REFUSES when the winner stored a DIFFERENT reference — two payments exist", async () => {
    // Reachable when two admins pick different RAILS: the provider idempotency
    // key is per-rail, so Wise and PayPal each accept the same earning.
    db.editorEarning.updateMany.mockResolvedValue({ count: 0 });
    db.editorEarning.findUnique
      .mockResolvedValueOnce(RECORDED_EARNING)
      .mockResolvedValueOnce({
        status: "PAID",
        payoutProviderId: "paypal-batch-9",
        payoutRail: "PAYPAL",
      });
    rails.wise.mockResolvedValue({ ok: true, transferId: "wise-transfer-1" });

    const res = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.refusal).toBe("CONCURRENT_SEND_MISMATCH");
      // The message must carry BOTH references or a human cannot reconcile.
      expect(res.error).toContain("paypal-batch-9");
      expect(res.error).toContain("wise-transfer-1");
      expect(res.error).toMatch(/TWO PAYMENTS MAY EXIST/);
    }
  });

  it("does not conflate the mismatch with the benign ALREADY_PAID refusal", async () => {
    // ALREADY_PAID means "refused BEFORE sending" — nothing left the building.
    // A caller that treats them alike would silently ignore a double payment.
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...RECORDED_EARNING,
      status: "PAID",
      payoutProviderId: "wise-transfer-existing",
    });

    const res = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusal).toBe("ALREADY_PAID");
    expect(rails.wise).not.toHaveBeenCalled();
  });
});
