/**
 * app/api/editor/payout-account/__tests__/route.test.ts
 *
 * Owner, 2026-08-09: "have them input their paypal email though".
 *
 * The two properties this endpoint exists to hold:
 *   1. ⛔ IT WRITES THE SESSION EDITOR'S ROW AND NOBODY ELSE'S. A `userId` in
 *      the body is ignored. Accepting one would let any editor redirect any
 *      other editor's pay to their own PayPal — the single worst thing this
 *      route could do.
 *   2. ⛔ THE ADDRESS NEVER COMES BACK WHOLE. Every response carries the mask.
 *      The response-body sentinel iterates
 *      `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS` (the shared list) rather than
 *      a hand-remembered one, so a projection cannot drift past it.
 *
 * ⚠️ NO PROVIDER IS CONTACTED. This route imports no payout rail at all —
 * asserted structurally in lib/editor/__tests__/withdrawal-moves-no-money.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);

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

// Reversible fake so the round-trip is provable without a real ENCRYPTION_KEY.
vi.mock("@/lib/encrypt", () => ({
  encrypt: (plain: string) => `enc(${plain})`,
  decrypt: (cipher: string) => cipher.replace(/^enc\(|\)$/g, ""),
}));

import { GET, PUT } from "../route";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";

const asEditor = (userId = "ed_session") =>
  authMock.requireEditor.mockResolvedValue({
    userId,
    brandId: "org_a",
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  });

const asStranger = () =>
  authMock.requireEditor.mockResolvedValue({
    userId: null,
    brandId: null,
    creatorUserIds: null,
    isHeadEditor: null,
    error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
  });

function putRequest(body: unknown): Request {
  return new Request("http://localhost/api/editor/payout-account", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  asEditor();
  db.editorPayoutAccount.findUnique.mockResolvedValue(null);
  db.editorPayoutAccount.upsert.mockImplementation(
    async ({ create }: { create: Record<string, unknown> }) => ({
      payoutMethod: create.payoutMethod,
      paypalEmailMasked: create.paypalEmailMasked,
      version: create.version,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
    }),
  );
});

describe("auth", () => {
  it("GET: a non-editor is refused before any read", async () => {
    asStranger();
    const res = await GET(new NextRequest("http://localhost/api/editor/payout-account"));
    expect(res.status).toBe(403);
    expect(db.editorPayoutAccount.findUnique).not.toHaveBeenCalled();
  });

  it("PUT: a non-editor is refused before any write", async () => {
    asStranger();
    const res = await PUT(putRequest({ paypalEmail: "a@b.com" }));
    expect(res.status).toBe(403);
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });
});

describe("PUT — storing the destination", () => {
  it("stores the address for the SESSION editor", async () => {
    const res = await PUT(putRequest({ paypalEmail: "Editor@Example.com" }));
    expect(res.status).toBe(200);
    expect(db.editorPayoutAccount.upsert.mock.calls[0][0].where).toEqual({
      userId: "ed_session",
    });
    // Normalised on the way in, so the same address is one destination.
    expect(
      db.editorPayoutAccount.upsert.mock.calls[0][0].create.paypalEmailEncrypted,
    ).toBe("enc(editor@example.com)");
  });

  it("⛔ IGNORES a userId in the body — an editor cannot redirect another's pay", async () => {
    // The realistic attack: a logged-in editor POSTs somebody else's id with
    // their own PayPal address, and every future payout for that person goes to
    // them. The session id is the ONLY one this route ever uses.
    const res = await PUT(
      putRequest({
        userId: "victim_editor",
        editorUserId: "victim_editor",
        paypalEmail: "attacker@evil.example.com",
      }),
    );
    expect(res.status).toBe(200);
    const call = db.editorPayoutAccount.upsert.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "ed_session" });
    expect(call.create.userId).toBe("ed_session");
    expect(JSON.stringify(call)).not.toContain("victim_editor");
  });

  it("400s a malformed address and writes nothing", async () => {
    const res = await PUT(putRequest({ paypalEmail: "not-an-email" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.rejection).toBe("MALFORMED");
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });

  it("400s a missing address and writes nothing", async () => {
    for (const body of [{}, { paypalEmail: "" }, { paypalEmail: null }]) {
      const res = await PUT(putRequest(body));
      expect(res.status).toBe(400);
    }
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });

  it("400s a body that is not JSON at all", async () => {
    const res = await PUT(
      new Request("http://localhost/api/editor/payout-account", {
        method: "PUT",
        body: "}{",
      }),
    );
    expect(res.status).toBe(400);
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });
});

/**
 * Every KEY in a JSON body, at any depth.
 *
 * ⚠️ KEYS, NOT A SUBSTRING SEARCH. `paypalEmail` is a PREFIX of the legitimate
 * `paypalEmailMasked`, so a naive `raw.includes(field)` would fail on a body
 * that is entirely correct — and the obvious "fix" (drop the entry) would
 * silently retire the check that catches a handler adding the real address
 * under exactly that name. Comparing KEYS distinguishes the two.
 */
function bodyKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) bodyKeys(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      bodyKeys(v, out);
    }
  }
  return out;
}

describe("⛔ RESPONSE-BODY SENTINEL — the address never comes back whole", () => {
  const REAL = "editor@example.com";

  it("PUT returns the mask, never the address or the ciphertext", async () => {
    const res = await PUT(putRequest({ paypalEmail: REAL }));
    const raw = await res.text();

    expect(raw).not.toContain(REAL);
    expect(raw).not.toContain("enc(");
    // Iterate the SHARED list rather than a remembered one — that is what
    // stops a projection drifting past a sentinel that omits a key.
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key in the body`).not.toContain(
        field,
      );
    }
    expect(JSON.parse(raw).paypalEmailMasked).toBe("ed****@example.com");
  });

  it("GET returns the mask, never the address or the ciphertext", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValueOnce({
      paypalEmailMasked: "ed****@example.com",
      version: 1,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
    });
    const res = await GET(new NextRequest("http://localhost/api/editor/payout-account"));
    const raw = await res.text();

    expect(raw).not.toContain(REAL);
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key in the body`).not.toContain(
        field,
      );
    }
    const body = JSON.parse(raw);
    expect(body.configured).toBe(true);
    expect(body.paypalEmailMasked).toBe("ed****@example.com");
  });

  it("the key-walker is not vacuous — it does see the keys that ARE present", () => {
    // If `bodyKeys` returned an empty set, both sentinels above would iterate
    // a list against nothing and pass while proving nothing.
    const keys = bodyKeys({
      a: 1,
      nested: { paypalEmailEncrypted: "gcm:x" },
      list: [{ paypalEmail: "e@x.com" }],
    });
    expect([...keys]).toContain("paypalEmailEncrypted");
    expect([...keys]).toContain("paypalEmail");
    expect([...keys]).toContain("nested");
  });

  it("GET never SELECTS the ciphertext column in the first place", async () => {
    await GET(new NextRequest("http://localhost/api/editor/payout-account"));
    const select = db.editorPayoutAccount.findUnique.mock.calls[0][0].select;
    // Not selecting it is stronger than selecting-and-deleting: no variable
    // holds it for a later spread to pick up.
    expect(Object.keys(select)).not.toContain("paypalEmailEncrypted");
  });

  it("the sentinel is not vacuous — the forbidden list is non-empty", () => {
    // An empty list would make both assertions above iterate nothing and pass
    // while proving nothing at all.
    expect(EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS.length).toBeGreaterThan(0);
  });

  it("reports 'not configured' when nothing is on file", async () => {
    const res = await GET(new NextRequest("http://localhost/api/editor/payout-account"));
    const body = await res.json();
    expect(body).toEqual({
      configured: false,
      payoutMethod: "PAYPAL",
      paypalEmailMasked: null,
      version: null,
      updatedAt: null,
      // THE ONE TAX QUESTION (owner 2026-08-09), unanswered. `null` is a real
      // third state, not "absent" — a withdrawal is refused while it is null,
      // so the surface has to be able to tell "not asked" from "answered no".
      usPerson: null,
    });
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE ONE TAX QUESTION, asked AT PAYOUT-ACCOUNT SETUP (owner, 2026-08-09: "can
 * I just send them a form through ripple and they have to fill it out and
 * reupload it into ripple and we're good").
 *
 * It rides on THIS verb because the owner asks it as part of setting up where
 * an editor gets paid — and because the answer is stored ON the payout-account
 * row, so it cannot exist before that row does.
 */
describe("the tax residency answer rides with the address", () => {
  it("PUT saves BOTH when both are sent", async () => {
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    const res = await PUT(
      putRequest({ paypalEmail: "editor@example.com", usPerson: false }),
    );
    expect(res.status).toBe(200);
    expect(db.editorPayoutAccount.upsert).toHaveBeenCalled();
    expect(db.editorPayoutAccount.updateMany.mock.calls[0][0]).toEqual({
      where: { userId: "ed_session" },
      data: { usPerson: false },
    });
  });

  it("is OPTIONAL — a body with only the address is untouched behaviour", async () => {
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    const res = await PUT(putRequest({ paypalEmail: "editor@example.com" }));
    expect(res.status).toBe(200);
    expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
  });

  it("⛔ a bad residency value does NOT throw away the address that was saved", async () => {
    // Two separate facts. Losing a valid PayPal address because the second
    // field was malformed is the worse outcome, so the rejection is REPORTED.
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    const res = await PUT(
      putRequest({ paypalEmail: "editor@example.com", usPerson: "yes" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paypalEmailMasked).toBe("ed****@example.com");
    expect(body.residencyError).toMatch(/US person/i);
    // "yes" is not a boolean, so nothing was written for it.
    expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
  });

  it("⛔ IGNORES a userId in the body for the residency write too", async () => {
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
    await PUT(
      putRequest({
        userId: "victim_editor",
        paypalEmail: "editor@example.com",
        usPerson: true,
      }),
    );
    const call = db.editorPayoutAccount.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "ed_session" });
    expect(JSON.stringify(call)).not.toContain("victim_editor");
  });

  it("GET reports the answer, and `null` when it has never been asked", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValueOnce({
      paypalEmailMasked: "ed****@example.com",
      version: 1,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
      usPerson: null,
    });
    const body = await (await GET(new NextRequest("http://localhost/api/editor/payout-account"))).json();
    // A real third state, not a defaulted false: "we assumed they were
    // foreign" is not a thing a payer's file may say.
    expect(body.usPerson).toBeNull();
  });
});

describe("Wise and PayPal selection", () => {
  it.each(["WISE", "PAYPAL"])("stores %s and the explicit email only for the acting editor", async payoutMethod => {
    const response = await PUT(putRequest({payoutMethod,payoutEmail:"pay@example.com",userId:"someone-else",apiToken:"ignored"}));
    expect(response.status).toBe(200);
    expect(db.editorPayoutAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({where:{userId:"ed_session"},create:expect.objectContaining({payoutMethod,paypalEmailEncrypted:"enc(pay@example.com)"})}));
    const body = await response.json();
    expect(body.payoutMethod).toBe(payoutMethod);
    expect(JSON.stringify(body)).not.toContain("pay@example.com");
    expect(JSON.stringify(body)).not.toContain("ignored");
  });
  it.each([undefined,"","bad"])("does not substitute a login or legacy email for a missing/invalid chosen email", async payoutEmail => {
    const response = await PUT(putRequest({payoutMethod:"WISE",payoutEmail,paypalEmail:"legacy@example.com"}));
    expect(response.status).toBe(400);
    expect(db.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });
});
