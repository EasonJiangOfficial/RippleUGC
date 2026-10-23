/**
 * lib/editor/__tests__/payout-account.test.ts
 *
 * THE STORE for an editor's PayPal destination. Owner, 2026-08-09: "have them
 * input their paypal email though".
 *
 * ⚠️ NO PROVIDER IS EVER CONTACTED. This module imports no payout rail at all —
 * asserted structurally at the bottom — so there is nothing to mock away.
 * Prisma and `lib/encrypt` are module-mocked; the encrypt mock is a REVERSIBLE
 * fake (`enc(<plaintext>)`) so the round-trip is provable without needing a
 * real ENCRYPTION_KEY in the test environment.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const db = vi.hoisted(() => ({
  editorPayoutAccount: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    // The ONE tax question (owner 2026-08-09) is written with updateMany, not
    // update: a missing row is a refusal an editor can act on, not a throw.
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const crypto = vi.hoisted(() => ({
  encrypt: vi.fn((plain: string) => `enc(${plain})`),
  decrypt: vi.fn((cipher: string) => cipher.replace(/^enc\(|\)$/g, "")),
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: crypto.encrypt,
  decrypt: crypto.decrypt,
}));

import {
  getEditorPayoutAccountView,
  revealPayPalEmailForOwnerNotification,
  setEditorPayPalEmail,
  setEditorPayoutDestination,
  setEditorTaxResidency,
} from "../payout-account";

beforeEach(() => {
  vi.clearAllMocks();
  db.editorPayoutAccount.findUnique.mockResolvedValue(null);
  db.editorPayoutAccount.upsert.mockImplementation(
    async ({ create, update }: { create?: Record<string, unknown>; update?: Record<string, unknown> }) => ({
      paypalEmailMasked: (create ?? update)!.paypalEmailMasked,
      version: (create ?? update)!.version,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
    }),
  );
});

describe("setEditorPayPalEmail", () => {
  it("ENCRYPTS the address and writes the mask in the SAME statement", async () => {
    const result = await setEditorPayPalEmail("ed_1", "Editor@Example.com");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.created).toBe(true);

    // One upsert, carrying BOTH columns. This is what makes the mask a
    // trustworthy stand-in: nothing can write one without the other.
    expect(db.editorPayoutAccount.upsert).toHaveBeenCalledTimes(1);
    const call = db.editorPayoutAccount.upsert.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "ed_1" });
    expect(call.create.paypalEmailEncrypted).toBe("enc(editor@example.com)");
    expect(call.create.paypalEmailMasked).toBe("ed****@example.com");

    // ⛔ THE CIPHERTEXT IS NOT SELECTED BACK, so no caller has a variable
    // holding it that a `...spread` could pick up.
    expect(Object.keys(call.select)).not.toContain("paypalEmailEncrypted");
  });

  it("normalises before encrypting — the STORED value is lowercased", async () => {
    await setEditorPayPalEmail("ed_1", "  ED@Example.COM  ");
    expect(crypto.encrypt).toHaveBeenCalledWith("ed@example.com");
  });

  it("never returns the address or the ciphertext to the caller", async () => {
    const result = await setEditorPayPalEmail("ed_1", "editor@example.com");
    if (!result.ok) throw new Error("unreachable");
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain("editor@example.com");
    expect(serialised).not.toContain("enc(");
    expect(result.view.paypalEmailMasked).toBe("ed****@example.com");
  });

  it("BUMPS the version on replace, so a moved destination is detectable", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValueOnce({ id: "a", version: 3 });
    const result = await setEditorPayPalEmail("ed_1", "new@example.com");
    if (!result.ok) throw new Error("unreachable");
    expect(result.created).toBe(false);
    expect(
      db.editorPayoutAccount.upsert.mock.calls[0][0].update.version,
    ).toEqual({ increment: 1 });
  });

  it("REFUSES a malformed address WITHOUT writing anything", async () => {
    const result = await setEditorPayPalEmail("ed_1", "not-an-email");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.rejection).toBe("MALFORMED");
    // Nothing encrypted, nothing written — an invalid destination never lands.
    expect(crypto.encrypt).not.toHaveBeenCalled();
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });

  it("refuses a missing address without touching the database", async () => {
    for (const bad of [undefined, null, "", "   ", 42]) {
      const result = await setEditorPayPalEmail("ed_1", bad);
      expect(result.ok).toBe(false);
    }
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });

  it("writes the SESSION user's row — the id it is given, and no other", async () => {
    // The route is what guarantees this id comes from the session; this test
    // pins the contract that the store scopes by it and invents nothing.
    await setEditorPayPalEmail("ed_session", "editor@example.com");
    expect(db.editorPayoutAccount.upsert.mock.calls[0][0].where).toEqual({
      userId: "ed_session",
    });
    expect(
      db.editorPayoutAccount.upsert.mock.calls[0][0].create.userId,
    ).toBe("ed_session");
  });
});

describe("getEditorPayoutAccountView", () => {
  it("reports 'not configured' when nothing is on file", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValueOnce(null);
    const view = await getEditorPayoutAccountView("ed_1");
    expect(view).toEqual({
      configured: false,
      paypalEmailMasked: null,
      version: null,
      updatedAt: null,
      // The ONE tax question (owner 2026-08-09), unanswered. `null` is a real
      // third state — see the `usPerson` docblock — so it must be PRESENT and
      // null here, not absent.
      usPerson: null,
    });
  });

  it("NEVER SELECTS the ciphertext column", async () => {
    // Not selecting it is stronger than selecting-and-deleting: there is no
    // variable holding it at all.
    await getEditorPayoutAccountView("ed_1");
    const select = db.editorPayoutAccount.findUnique.mock.calls[0][0].select;
    expect(Object.keys(select)).not.toContain("paypalEmailEncrypted");
    expect(Object.keys(select)).toContain("paypalEmailMasked");
  });

  it("returns the MASKED address only", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValueOnce({
      paypalEmailMasked: "ed****@example.com",
      version: 2,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
    });
    const view = await getEditorPayoutAccountView("ed_1");
    expect(view.configured).toBe(true);
    expect(view.paypalEmailMasked).toBe("ed****@example.com");
    expect(JSON.stringify(view)).not.toContain("enc(");
  });
});

describe("the one plaintext exit", () => {
  it("decrypts a ciphertext it is HANDED — it cannot look one up", async () => {
    expect(revealPayPalEmailForOwnerNotification("enc(editor@example.com)")).toBe(
      "editor@example.com",
    );
    // It takes a ciphertext, not a userId, so a future caller holding only an
    // id cannot turn it into "fetch and decrypt this editor's address".
    expect(revealPayPalEmailForOwnerNotification.length).toBe(1);
  });
});

describe("the store has no money capability", () => {
  it("imports no payout rail, no escrow, and reads no PAYMENT_MODE", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    // Strip comments: the header discusses payouts and escrow at length exactly
    // so a future reader does not wire them in, and a naive text search would
    // flag that prose as the violation it warns against.
    const code = fs
      .readFileSync(path.join(root, "lib/editor/payout-account.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    expect(code).not.toMatch(/lib\/escrow/);
    expect(code).not.toMatch(/PAYMENT_MODE/);
    expect(code).not.toMatch(/sendEditorPayout/);
    expect(code).not.toMatch(/wise-payouts|paypal-payouts|platform-credentials/);
    // Non-vacuity: the stripper still sees the real imports.
    expect(code).toMatch(/from "@\/lib\/encrypt"/);
    expect(code).toMatch(/from "@\/lib\/prisma"/);
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE ONE TAX QUESTION (owner, 2026-08-09: "can I just send them a form through
 * ripple and they have to fill it out and reupload it into ripple and we're
 * good"). It lives on this row because the owner asks it at PAYOUT-ACCOUNT
 * SETUP, and because the certificate that follows from it is a fact about how
 * this person gets paid.
 */
describe("setEditorTaxResidency", () => {
  beforeEach(() => {
    db.editorPayoutAccount.updateMany = vi.fn().mockResolvedValue({ count: 1 });
    db.editorPayoutAccount.findUnique.mockResolvedValue({
      paypalEmailMasked: "ed****@example.com",
      version: 1,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
      usPerson: false,
    });
  });

  it("records the answer against the id it is given and no other", async () => {
    const result = await setEditorTaxResidency("ed_session", false);
    expect(result.ok).toBe(true);
    expect(db.editorPayoutAccount.updateMany.mock.calls[0][0]).toEqual({
      where: { userId: "ed_session" },
      data: { usPerson: false },
    });
  });

  it("⛔ REFUSES ANYTHING THAT IS NOT A REAL BOOLEAN — no coercion", async () => {
    // "false", 0 and "" are all things a form might send, and every one of them
    // coerced would record the WRONG declaration about somebody's tax status —
    // silently, on the document that certifies it.
    for (const bad of ["true", "false", "", 0, 1, null, undefined, {}, []]) {
      const result = await setEditorTaxResidency("ed_1", bad);
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.refusal).toBe("NOT_A_BOOLEAN");
    }
    expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
  });

  it("refuses cleanly when there is no payout account yet", async () => {
    // `update` would THROW here, and "you have not added a PayPal address yet"
    // is a refusal an editor can act on, not a 500.
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 0 });
    const result = await setEditorTaxResidency("ed_1", true);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_ACCOUNT");
    expect(result.error).toMatch(/payout email first/i);
  });

  it("does NOT touch the address, the mask or the version", async () => {
    // Answering a tax question must never be able to move where money goes.
    await setEditorTaxResidency("ed_1", true);
    const data = db.editorPayoutAccount.updateMany.mock.calls[0][0].data;
    expect(Object.keys(data)).toEqual(["usPerson"]);
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
    expect(crypto.encrypt).not.toHaveBeenCalled();
  });

  it("the returned view still carries only the MASK", async () => {
    const result = await setEditorTaxResidency("ed_1", false);
    if (!result.ok) throw new Error("unreachable");
    expect(result.view.paypalEmailMasked).toBe("ed****@example.com");
    expect(JSON.stringify(result)).not.toContain("enc(");
  });
});

describe("editor-selected payout method", () => {
  it.each(["WISE", "PAYPAL"])("requires an explicit valid email for %s", async method => {
    for (const invalid of [undefined, null, "", "not-an-email"]) {
      expect(await setEditorPayoutDestination("ed_session", method, invalid)).toMatchObject({ok:false});
    }
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
    expect(await setEditorPayoutDestination("ed_session", method, " Paid@Example.com ")).toMatchObject({ok:true});
    expect(db.editorPayoutAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({where:{userId:"ed_session"},create:expect.objectContaining({payoutMethod:method,paypalEmailEncrypted:"enc(paid@example.com)"}),update:expect.objectContaining({payoutMethod:method,version:{increment:1}})}));
  });
  it("rejects a provider outside Wise and PayPal without storing an email", async () => {
    expect(await setEditorPayoutDestination("ed_session", "STRIPE", "paid@example.com")).toMatchObject({ok:false,rejection:"INVALID_METHOD"});
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });
});
