/**
 * app/api/editor/withdrawals/__tests__/route.test.ts
 *
 * Owner, 2026-08-09: "dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though" —
 * plus, from earlier the same day, "minimum threshold is 10 credits".
 *
 * What this file pins:
 *   - ⛔ POST MOVES NO MONEY. It inserts a row and enqueues an email. The
 *     payout rail is not mocked here because it is NOT IMPORTED — asserted
 *     structurally in lib/editor/__tests__/withdrawal-moves-no-money.test.ts.
 *   - the OWNER IS EMAILED, exactly once, with the request id as the dedupe key.
 *   - the amount is NEVER a client input: a body asking for a different figure
 *     (or a different editor) changes nothing.
 *   - the address never comes back whole.
 *   - the rate limit is consulted BEFORE anything is written.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);

const rateLimitMock = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => rateLimitMock);

const withdrawalMock = vi.hoisted(() => ({
  getEditorWithdrawalSummary: vi.fn(),
  requestEditorWithdrawal: vi.fn(),
  /**
   * ⚠️ THE REAL MAPPING, not a bare `vi.fn()`. The owner reads "Pending"/"Paid"
   * while the database still stores REQUESTED/SETTLED (owner 2026-08-14), and
   * the reason the label is derived server-side at all is so this route and
   * `/api/admin/editor-withdrawals` cannot call one row two things. A stub
   * returning `undefined` would let exactly that drift through a green suite.
   */
  editorWithdrawalStatusLabel: vi.fn(
    (status: string) =>
      ({ REQUESTED: "Pending", SETTLED: "Paid", CANCELLED: "Cancelled" })[status] ??
      status,
  ),
}));
vi.mock("@/lib/editor/withdrawal", () => withdrawalMock);

const notifyMock = vi.hoisted(() => ({ notifyOwnerOfWithdrawalRequest: vi.fn() }));
vi.mock("@/lib/editor/withdrawal-notify", () => notifyMock);

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { GET, POST } from "../route";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";

const SUMMARY = {
  recordedCents: 1400,
  committedCents: 0,
  availableCents: 1400,
  availableCredits: "14.00",
  minimumCents: 1000,
  shortfallCents: 0,
  canRequest: true,
  hasDestination: true,
  paypalEmailMasked: "ed****@example.com",
  // ⚠️ THE TAX GATE, SATISFIED BY DEFAULT (owner 2026-08-09). It is a NEW
  // blocker sitting in front of every pre-existing assertion in this file;
  // defaulting it to "missing" would silently turn all of them into tests of
  // the blocked state. It gets its own describe block below.
  usPerson: false,
  hasTaxForm: true,
  taxFormLabel: "W-8BEN",
  taxFormFiledAt: new Date("2026-08-10T09:00:00Z"),
  // ⚠️ THE DISCORD GATE, OPEN BY DEFAULT (owner 2026-08-14) — same argument as
  // the tax gate above: a new blocker in front of every pre-existing assertion
  // here, so defaulting it CLOSED would silently turn them all into tests of
  // the blocked state. It has its own describe block below.
  discord: {
    allowed: true,
    reason: "member",
    message: "You're in the Ripple Discord, so withdrawals are open to you.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Open Discord",
    userActionable: false,
  },
  openRequest: null,
  // ⚠️ EVERY test in this file drives `summaryBody()`, which now maps
  // `summary.history` unconditionally — an omitted field here would crash
  // every one of them, not just the ones about history.
  history: [],
};

const REQUEST_VIEW = {
  id: "wr_1",
  amountCents: 1400,
  amountCredits: "14.00",
  status: "REQUESTED",
  paypalEmailMasked: "ed****@example.com",
  requestedAt: new Date("2026-08-09T12:00:00Z"),
  settledAt: null,
  cancelledAt: null,
};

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

function postRequest(body?: unknown): Request {
  return new Request("http://localhost/api/editor/withdrawals", {
    method: "POST",
    body: body === undefined ? null : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  asEditor();
  rateLimitMock.checkRateLimit.mockResolvedValue({
    allowed: true,
    remaining: 4,
    retryAfterSec: 0,
  });
  withdrawalMock.getEditorWithdrawalSummary.mockResolvedValue(SUMMARY);
  withdrawalMock.requestEditorWithdrawal.mockResolvedValue({
    ok: true,
    request: REQUEST_VIEW,
    ownerNotificationCiphertext: "gcm:cipher",
  });
  notifyMock.notifyOwnerOfWithdrawalRequest.mockResolvedValue({
    notified: true,
    recipientCount: 1,
  });
  db.user.findUnique.mockResolvedValue({
    name: "Ed Itor",
    email: "ed@example.com",
  });
});

describe("auth", () => {
  it("GET: a non-editor is refused before any read", async () => {
    asStranger();
    const res = await GET(new NextRequest("http://localhost/api/editor/withdrawals"));
    expect(res.status).toBe(403);
    expect(withdrawalMock.getEditorWithdrawalSummary).not.toHaveBeenCalled();
  });

  it("POST: a non-editor is refused before the rate limit, the row or the email", async () => {
    asStranger();
    const res = await POST(postRequest());
    expect(res.status).toBe(403);
    expect(rateLimitMock.checkRateLimit).not.toHaveBeenCalled();
    expect(withdrawalMock.requestEditorWithdrawal).not.toHaveBeenCalled();
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
  });

  it("acts for the SESSION editor, never a body-supplied one", async () => {
    // The realistic attack: withdraw somebody else's balance. There is no path
    // for it — the only id the route ever passes is the session's.
    await POST(postRequest({ editorUserId: "victim", userId: "victim" }));
    // ⚠️ THE FIRST ARGUMENT IS THE WHOLE POINT. Since 2026-08-14 the body CAN
    // carry an amount, so this asserts the id positionally rather than
    // asserting the call took one argument: WHO is paid still comes only from
    // the session, and `editorUserId` / `userId` in the body are read by
    // nothing.
    expect(withdrawalMock.requestEditorWithdrawal.mock.calls[0][0]).toBe(
      "ed_session",
    );
    expect(withdrawalMock.requestEditorWithdrawal.mock.calls[0][1]).toEqual({
      amountCredits: null,
    });
  });
});

describe("GET — the balance and the shortfall", () => {
  it("reports what is available, the minimum, and how far short they are", async () => {
    withdrawalMock.getEditorWithdrawalSummary.mockResolvedValueOnce({
      ...SUMMARY,
      availableCents: 700,
      availableCredits: "7.00",
      shortfallCents: 300,
      canRequest: false,
    });
    const body = await (await GET(new NextRequest("http://localhost/api/editor/withdrawals"))).json();
    expect(body.availableCents).toBe(700);
    expect(body.availableCredits).toBe("7.00");
    expect(body.minimumCents).toBe(1000);
    expect(body.shortfallCents).toBe(300);
    expect(body.canRequest).toBe(false);
  });

  it("shows the MASKED destination and never the real one", async () => {
    const raw = await (await GET(new NextRequest("http://localhost/api/editor/withdrawals"))).text();
    expect(raw).toContain("ed****@example.com");
    expect(raw).not.toContain("gcm:cipher");
  });

  it("serialises `history`, statusLabel included, cancelReason only on the cancelled row", async () => {
    withdrawalMock.getEditorWithdrawalSummary.mockResolvedValueOnce({
      ...SUMMARY,
      history: [
        {
          id: "wr_2",
          amountCents: 1000,
          amountCredits: "10.00",
          status: "SETTLED",
          paypalEmailMasked: "ed****@example.com",
          requestedAt: new Date("2026-08-05T00:00:00Z"),
          settledAt: new Date("2026-08-06T00:00:00Z"),
          cancelledAt: null,
          cancelReason: null,
        },
        {
          id: "wr_1",
          amountCents: 500,
          amountCredits: "5.00",
          status: "CANCELLED",
          paypalEmailMasked: "ed****@example.com",
          requestedAt: new Date("2026-08-01T00:00:00Z"),
          settledAt: null,
          cancelledAt: new Date("2026-08-02T00:00:00Z"),
          cancelReason: "duplicate request",
        },
      ],
    });
    const body = await (
      await GET(new NextRequest("http://localhost/api/editor/withdrawals"))
    ).json();
    expect(body.history).toHaveLength(2);
    expect(body.history[0].statusLabel).toBe("Paid");
    expect(body.history[0].cancelReason).toBeNull();
    expect(body.history[1].statusLabel).toBe("Cancelled");
    expect(body.history[1].cancelReason).toBe("duplicate request");
  });
});

describe("POST — raising the ask", () => {
  it("creates the request and returns 201 with BOTH units", async () => {
    const res = await POST(postRequest());
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.request.id).toBe("wr_1");
    expect(body.request.amountCents).toBe(1400);
    // Credits AND cents, always. The confusion between the two units is a live
    // hazard on this feature.
    expect(body.request.amountCredits).toBe("14.00");
  });

  /**
   * ⚠️ THIS TEST CHANGED MEANING ON 2026-08-14, AND THE OLD MEANING IS WORTH
   * WRITING DOWN. It used to assert that the amount was NOT a client input at
   * all — the route read no body and always committed the whole balance. The
   * owner then asked for the opposite: *"also allow them to choose the amount
   * the editor can withdrawl"*.
   *
   * So the amount IS now a client input, and the property that replaces "it is
   * ignored" is "it is FORWARDED VERBATIM and validated on the server". The
   * route must not clamp it, must not round it, and must not decide it is
   * fine — `requestEditorWithdrawal` re-reads the balance and re-checks the
   * floor, the ceiling and the precision. A route that pre-clamped would hide
   * the refusal message that tells the editor what was actually wrong.
   */
  it("FORWARDS the client amount verbatim — it never clamps or rounds it", async () => {
    await POST(postRequest({ amountCredits: "999999.00" }));
    expect(withdrawalMock.requestEditorWithdrawal).toHaveBeenCalledWith(
      "ed_session",
      { amountCredits: "999999.00" },
    );
    expect(withdrawalMock.requestEditorWithdrawal).toHaveBeenCalledTimes(1);
  });

  it("REFUSES a JSON number instead of coercing it — floats are not laundered", async () => {
    // `JSON.parse('{"amountCredits":10.005}')` has ALREADY produced a float by
    // the time the handler sees it, so `String(raw)` would be laundering a
    // number the editor never typed. The empty string reaches the parser, which
    // answers with the real reason.
    await POST(postRequest({ amountCredits: 10.005 }));
    expect(withdrawalMock.requestEditorWithdrawal).toHaveBeenCalledWith(
      "ed_session",
      { amountCredits: "" },
    );
  });

  it("serialises the STATUS LABEL the editor reads, not just the stored value", async () => {
    // Owner 2026-08-14: a pending request reads "Pending". The word is derived
    // HERE, by the same helper the admin queue uses, so the editor's card
    // cannot drift from the owner's list — and so lib/editor/withdrawal.ts
    // (which imports prisma) never has to be imported by a browser bundle.
    const body = await (await POST(postRequest())).json();
    expect(body.request.status).toBe("REQUESTED");
    expect(body.request.statusLabel).toBe("Pending");
  });

  it("works with NO body at all — that still means the WHOLE balance", async () => {
    const res = await POST(postRequest());
    expect(res.status).toBe(201);
    // `null`, not a number: the lib reads that as "the whole available
    // balance", which is exactly what this endpoint did before the input
    // existed. Every older client keeps working unchanged.
    expect(withdrawalMock.requestEditorWithdrawal).toHaveBeenCalledWith(
      "ed_session",
      { amountCredits: null },
    );
  });

  it("EMAILS THE OWNER, with the id and the ciphertext the lib handed back", async () => {
    await POST(postRequest());
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).toHaveBeenCalledTimes(1);
    const arg = notifyMock.notifyOwnerOfWithdrawalRequest.mock.calls[0][0];
    expect(arg.requestId).toBe("wr_1");
    expect(arg.amountCents).toBe(1400);
    expect(arg.editorEmail).toBe("ed@example.com");
    expect(arg.editorName).toBe("Ed Itor");
    // The ciphertext goes to the NOTIFIER, which is the one component allowed
    // to decrypt it, and never to the browser (asserted below).
    expect(arg.paypalEmailCiphertext).toBe("gcm:cipher");
  });

  it("reports when the owner could NOT be emailed rather than hiding it", async () => {
    // The row is already committed; failing the response would tell the editor
    // their request failed when it did not, and their retry would collide with
    // the one-open-at-a-time index. So the outcome is REPORTED.
    notifyMock.notifyOwnerOfWithdrawalRequest.mockResolvedValueOnce({
      notified: false,
      recipientCount: 0,
      reason: "NO_RECIPIENTS",
    });
    const res = await POST(postRequest());
    expect(res.status).toBe(201);
    expect((await res.json()).ownerNotified).toBe(false);
  });

  it("still succeeds when the editor's own name/email lookup fails", async () => {
    db.user.findUnique.mockRejectedValueOnce(new Error("db blip"));
    const res = await POST(postRequest());
    expect(res.status).toBe(201);
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).toHaveBeenCalled();
  });
});

describe("POST — the refusals", () => {
  it("400s BELOW_MINIMUM and NAMES the shortfall, and never emails", async () => {
    withdrawalMock.requestEditorWithdrawal.mockResolvedValueOnce({
      ok: false,
      refusal: "BELOW_MINIMUM",
      error:
        "You need 10.00 credits ($10.00) to withdraw. You have 7.00 — 3.00 more to go.",
      summary: { ...SUMMARY, availableCents: 700, shortfallCents: 300, canRequest: false },
    });
    const res = await POST(postRequest());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.refusal).toBe("BELOW_MINIMUM");
    expect(body.error).toContain("3.00");
    expect(body.shortfallCents).toBe(300);
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
  });

  it("400s NO_DESTINATION and never emails", async () => {
    withdrawalMock.requestEditorWithdrawal.mockResolvedValueOnce({
      ok: false,
      refusal: "NO_DESTINATION",
      error: "Add your PayPal email before requesting a withdrawal",
      summary: { ...SUMMARY, hasDestination: false, canRequest: false },
    });
    const res = await POST(postRequest());
    expect(res.status).toBe(400);
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
  });

  it("409s ALREADY_OPEN — and CRUCIALLY does not email the owner a second time", async () => {
    // This is the whole point of the one-open-at-a-time index: the loser of a
    // double-click must not produce a second notification, or the owner pays
    // the same money twice by hand.
    withdrawalMock.requestEditorWithdrawal.mockResolvedValueOnce({
      ok: false,
      refusal: "ALREADY_OPEN",
      error: "You already have a withdrawal request waiting to be paid.",
      summary: SUMMARY,
    });
    const res = await POST(postRequest());
    expect(res.status).toBe(409);
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
  });
});

describe("the rate limit", () => {
  it("is consulted BEFORE any row is created", async () => {
    rateLimitMock.checkRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      retryAfterSec: 900,
    });
    const res = await POST(postRequest());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("900");
    // Nothing written, nobody emailed.
    expect(withdrawalMock.requestEditorWithdrawal).not.toHaveBeenCalled();
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
  });

  it("is keyed PER EDITOR, so one editor cannot lock out another", async () => {
    await POST(postRequest());
    expect(rateLimitMock.checkRateLimit.mock.calls[0][0]).toBe(
      "editor-withdrawal:ed_session",
    );
  });

  it("does NOT fail closed — a Redis outage must not stop an editor being paid", async () => {
    // `checkRateLimit` is called WITHOUT `failClosed`, so its own catch returns
    // allowed:true. That is the right asymmetry here: nothing behind this
    // endpoint is irreversible (a row and an email), and the real money guards
    // — the one-open-request unique index and the derived balance — are
    // elsewhere and fail closed on their own.
    await POST(postRequest());
    const opts = rateLimitMock.checkRateLimit.mock.calls[0][1];
    expect(opts.failClosed).toBeUndefined();
    // Non-vacuity: a limit really is configured.
    expect(opts.maxRequests).toBeGreaterThan(0);
    expect(opts.windowSec).toBeGreaterThan(0);
  });
});

describe("⛔ RESPONSE-BODY SENTINEL — no address, no ciphertext, ever", () => {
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

  it("the 201 body carries the mask and nothing more", async () => {
    const raw = await (await POST(postRequest())).text();
    expect(raw).not.toContain("gcm:cipher");
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key in the body`).not.toContain(
        field,
      );
    }
    expect(JSON.parse(raw).request.paypalEmailMasked).toBe("ed****@example.com");
    // Non-vacuity: the walker really did see the body's keys.
    expect([...keys]).toContain("paypalEmailMasked");
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ THE TAX GATE ON THE WIRE. Owner, 2026-08-09: "can I just send them a form
 * through ripple and they have to fill it out and reupload it into ripple and
 * we're good".
 *
 * The refusal reuses the EXISTING shape — `{ error, refusal, ...summary }` with
 * a 400 — rather than inventing a second one, because a surface that has to
 * branch on two different refusal encodings will get one of them wrong.
 */
describe("the tax certificate gate", () => {
  it("GET reports PRESENCE ONLY — which form, when, and never the document", async () => {
    const body = await (await GET(new NextRequest("http://localhost/api/editor/withdrawals"))).json();
    expect(body.hasTaxForm).toBe(true);
    expect(body.taxFormLabel).toBe("W-8BEN");
    expect(body.usPerson).toBe(false);
    expect(body.taxFormFiledAt).toBe("2026-08-10T09:00:00.000Z");
    // No key, no URL, no bytes — the editor already has the file they sent.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("editor-tax-forms");
    expect(raw).not.toContain("downloadUrl");
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(Object.keys(body), field).not.toContain(field);
    }
  });

  it("distinguishes 'not asked yet' from 'answered but no form'", async () => {
    // The surface has to render two different next actions, and it gets that
    // from these two fields — NOT from a second refusal code.
    withdrawalMock.getEditorWithdrawalSummary.mockResolvedValueOnce({
      ...SUMMARY,
      usPerson: null,
      hasTaxForm: false,
      taxFormLabel: null,
      taxFormFiledAt: null,
      canRequest: false,
    });
    const body = await (await GET(new NextRequest("http://localhost/api/editor/withdrawals"))).json();
    expect(body.usPerson).toBeNull();
    expect(body.hasTaxForm).toBe(false);
  });

  it("POST refuses with 400 + NO_TAX_FORM, in the SAME shape as the floor", async () => {
    withdrawalMock.requestEditorWithdrawal.mockResolvedValue({
      ok: false,
      refusal: "NO_TAX_FORM",
      error: "Send back your signed W-8BEN before requesting a withdrawal.",
      summary: { ...SUMMARY, hasTaxForm: false, canRequest: false },
    });
    const res = await POST(postRequest());
    // 400, like NO_DESTINATION and BELOW_MINIMUM: something the editor can fix.
    // NOT 409 — that is reserved for "you already asked", a state conflict.
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.refusal).toBe("NO_TAX_FORM");
    expect(body.error).toContain("W-8BEN");
    // The summary rides along, exactly as the other refusals do.
    expect(body.hasTaxForm).toBe(false);
    expect(body.availableCents).toBe(1400);
  });

  it("⛔ a refused request emails NOBODY and returns no ciphertext", async () => {
    withdrawalMock.requestEditorWithdrawal.mockResolvedValue({
      ok: false,
      refusal: "NO_TAX_FORM",
      error: "Send back your signed W-8BEN.",
      summary: { ...SUMMARY, hasTaxForm: false, canRequest: false },
    });
    const res = await POST(postRequest());
    const raw = await res.text();
    expect(notifyMock.notifyOwnerOfWithdrawalRequest).not.toHaveBeenCalled();
    expect(raw).not.toContain("gcm:cipher");
  });
});
