/**
 * `GET|POST /api/admin/credits/[userId]` — the operator's credit surface.
 *
 * Driven against the REAL ledger (lib/credits, over the credit fake-prisma)
 * rather than a mocked adjust module, because the properties worth testing are
 * end-to-end ones: that a double POST posts ONE entry, that the balance the
 * route reports is the DERIVED one, and that a refusal writes nothing. A
 * mocked lib layer would assert only that the route calls a function.
 *
 * `requireAdmin` is the one thing mocked — it is the auth boundary, not the
 * behaviour under test.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const auth = vi.hoisted(() => ({
  userId: "admin_1" as string | null,
  forbidden: false,
}));
const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notification-service", () => notify);

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: vi.fn(async () => {
    if (auth.forbidden) {
      const { NextResponse } = await import("next/server");
      return {
        userId: null,
        error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      };
    }
    return { userId: auth.userId, error: null };
  }),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { GET, POST } from "../[userId]/route";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { deriveCreditBalance, assertCreditInvariant } from "@/lib/credits/ledger";

beforeEach(() => {
  fp.reset();
  auth.userId = "admin_1";
  auth.forbidden = false;
});

function ctx(userId: string) {
  return { params: Promise.resolve({ userId }) };
}

function req(body: unknown) {
  return new Request("http://t/api/admin/credits/u1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

function getReq() {
  return new Request("http://t/api/admin/credits/u1") as never;
}

async function seedPro(userId = "u1", credits = 90) {
  fp.seedUser({ id: userId, plan: "PRO" });
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "PRO", cycleKey: "2026-07", credits });
}

const GOOD = {
  amountCredits: 12,
  reason: "Goodwill after the double-charge",
  clientRef: "form-ref-0001",
};

describe("auth", () => {
  it("a non-admin is refused on POST, and nothing is written", async () => {
    await seedPro();
    auth.forbidden = true;

    const res = await POST(req(GOOD), ctx("u1"));
    expect(res.status).toBe(403);

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    expect((await deriveCreditBalance(accountId)).balanceCredits).toBe(90);
  });

  it("a non-admin is refused on GET", async () => {
    await seedPro();
    auth.forbidden = true;
    const res = await GET(getReq(), ctx("u1"));
    expect(res.status).toBe(403);
  });
});

describe("GET — the balance beside the ledger", () => {
  it("reports the cached and derived balances as in sync, with the entries", async () => {
    await seedPro();
    const res = await GET(getReq(), ctx("u1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.balanceCredits).toBe(90);
    expect(body.derivedBalanceCredits).toBe(90);
    expect(body.inSync).toBe(true);
    expect(body.canHoldCredits).toBe(true);
    expect(body.cannotHoldReason).toBeNull();
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].label).toBe("Monthly plan credits");
    // The bounds are echoed so the confirmation copy cannot drift from the
    // server's own thresholds.
    expect(body.confirmThresholdCredits).toBe(100);
    expect(body.maxAdjustmentCredits).toBe(5000);
  });

  it("404s for a user that does not exist", async () => {
    const res = await GET(getReq(), ctx("ghost"));
    expect(res.status).toBe(404);
  });
});

describe("POST — an audited adjustment", () => {
  it("posts one entry, attributes it to the admin, and moves the DERIVED balance by exactly the amount", async () => {
    await seedPro();

    const res = await POST(req(GOOD), ctx("u1"));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.entry.type).toBe("ADJUSTMENT");
    expect(body.entry.memo).toBe(GOOD.reason);
    expect(body.entry.createdById).toBe("admin_1");
    expect(body.balanceCredits).toBe(102);
    expect(body.duplicate).toBe(false);
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "CREDITS_ADJUSTED",
      }),
    );

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    // DERIVED, not the column the response happened to echo.
    expect((await deriveCreditBalance(accountId)).balanceCredits).toBe(102);
    await expect(assertCreditInvariant(accountId)).resolves.toBeDefined();
  });

  it("⚠️ A DOUBLE-SUBMIT POSTS ONE ENTRY — the second is a 200 replay ack", async () => {
    await seedPro();

    const first = await POST(req(GOOD), ctx("u1"));
    const second = await POST(req(GOOD), ctx("u1"));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);

    const firstBody = await first.json();
    const secondBody = await second.json();
    expect(secondBody.duplicate).toBe(true);
    expect(secondBody.entry.id).toBe(firstBody.entry.id);

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    const derived = await deriveCreditBalance(accountId);
    // 90 + 12, NOT 90 + 24.
    expect(derived.balanceCredits).toBe(102);
    // One GRANT + one ADJUSTMENT.
    expect(derived.entryCount).toBe(2);
  });

  it("refuses a missing reason", async () => {
    await seedPro();
    const res = await POST(
      req({ ...GOOD, reason: "   " }),
      ctx("u1"),
    );
    expect(res.status).toBe(400);
  });

  it("refuses a missing clientRef rather than minting one server-side", async () => {
    await seedPro();
    const res = await POST(req({ amountCredits: 5, reason: "x" }), ctx("u1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("clientRef");
  });

  it("refuses a zero amount", async () => {
    await seedPro();
    const res = await POST(req({ ...GOOD, amountCredits: 0 }), ctx("u1"));
    expect(res.status).toBe(400);
  });
});

describe("POST — bounded", () => {
  it("an over-large amount requires confirmation, and writes nothing until it is given", async () => {
    await seedPro();

    const unconfirmed = await POST(
      req({ ...GOOD, amountCredits: 10_000 / 10 }),
      ctx("u1"),
    );
    expect(unconfirmed.status).toBe(400);
    const body = await unconfirmed.json();
    expect(body.refusal).toBe("CONFIRMATION_REQUIRED");
    // The refusal states the DOLLARS, so an extra zero is visible.
    expect(body.error).toContain("$1000.00");

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    expect((await deriveCreditBalance(accountId)).balanceCredits).toBe(90);

    const confirmed = await POST(
      req({ ...GOOD, amountCredits: 1000, confirmed: true }),
      ctx("u1"),
    );
    expect(confirmed.status).toBe(201);
    expect((await deriveCreditBalance(accountId)).balanceCredits).toBe(1090);
  });

  it("refuses an amount over the hard ceiling even when confirmed", async () => {
    await seedPro();
    const res = await POST(
      req({ ...GOOD, amountCredits: 50_000, confirmed: true }),
      ctx("u1"),
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.refusal).toBe("OVER_MAX");
  });
});

describe("POST — accounts that cannot hold credits", () => {
  it.each(["LITE", "FREE"] as const)(
    "%s is refused with the reason, and no CreditAccount is created",
    async (plan) => {
      fp.seedUser({ id: "u2", plan });

      const res = await POST(
        req({ ...GOOD, clientRef: `ref-${plan}-0001` }),
        ctx("u2"),
      );
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
      expect(body.error).toContain(plan);
      expect(fp.accounts.size).toBe(0);
    },
  );

  it("⛔ INVERTED 2026-08-31 — a TRIAL-funded account CAN be adjusted", async () => {
    // This used to assert 409 ACCOUNT_CANNOT_HOLD_CREDITS with the message
    // *"wait until the trial converts"*, on the 2026-08-13 reasoning that a
    // trial was never charged and so credits put into it were unspendable. The
    // owner reversed that (*"but still issue credits"*): a trialing creator is
    // metered, IS charged for EDIT and PREMIUM_POST, and can spend whatever an
    // operator adds. The route agrees with `debitCredits` again, which is the
    // property this block has always been about — just from the other side.
    fp.seedUser({
      id: "trial_user",
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });

    const res = await POST(
      req({ ...GOOD, clientRef: "ref-trial-0001" }),
      ctx("trial_user"),
    );

    expect(res.status).toBe(201);
    expect(fp.accounts.size).toBe(1);
  });

  it("⛔ a LEGACY LITE row on a LIVE trial can be adjusted — it IS a trial", async () => {
    // A LITE row with a live `trialEndsAt` resolves to MAX, so this is not "a
    // LITE account acquiring a balance" — it is a creator on the MAX trial, who
    // is funded and spends like one. What keeps LITE safe is the ABSENCE of the
    // trial marker, asserted by the LITE/FREE case above and the lapsed case
    // below.
    fp.seedUser({
      id: "legacy_lite",
      plan: "LITE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });
    const res = await POST(
      req({ ...GOOD, clientRef: "ref-legacy-0001" }),
      ctx("legacy_lite"),
    );
    expect(res.status).toBe(201);
  });

  it("⛔ a LAPSED trial on a LITE row is STILL refused — the clock decides", async () => {
    // The other side, and the proof it is the TRIAL doing the work rather than
    // the LITE column being ignored.
    fp.seedUser({
      id: "lapsed_lite",
      plan: "LITE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() - 86_400_000),
      trialDecisionMade: false,
    });
    const res = await POST(
      req({ ...GOOD, clientRef: "ref-lapsed-0001" }),
      ctx("lapsed_lite"),
    );
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
    expect(body.error).toContain("outside the credit system");
    expect(fp.accounts.size).toBe(0);
  });

  it("the GET agrees with the POST — it OFFERS the form for a trial account", async () => {
    // One predicate, both answers. The screen and the write path must never
    // disagree; the direction they agree in is what changed.
    fp.seedUser({
      id: "trial_user",
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });
    const body = await (await GET(getReq(), ctx("trial_user"))).json();
    expect(body.canHoldCredits).toBe(true);
    // ⛔ And no trace of the retired advice to withhold a fix from a trial.
    expect(JSON.stringify(body)).not.toContain("free trial");
  });

  it("404s (fails CLOSED) for a user row that does not exist", async () => {
    const res = await POST(req(GOOD), ctx("ghost"));
    expect(res.status).toBe(404);
    expect(fp.accounts.size).toBe(0);
  });
});

describe("⚠️ POST — one form session commits at most one adjustment", () => {
  it("the same ref with a CHANGED amount is refused, naming what actually landed", async () => {
    await seedPro();

    const first = await POST(req(GOOD), ctx("u1"));
    expect(first.status).toBe(201);

    // The admin edits the number and resubmits the same form.
    const second = await POST(
      req({ ...GOOD, amountCredits: 5 }),
      ctx("u1"),
    );
    const body = await second.json();

    expect(second.status).toBe(409);
    expect(body.refusal).toBe("CLIENT_REF_ALREADY_USED");
    expect(body.error).toContain("+12");
    expect(body.error).toContain("$12.00");

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    const derived = await deriveCreditBalance(accountId);
    // 90 + 12. NOT 107, and NOT still 90 with the admin told it worked.
    expect(derived.balanceCredits).toBe(102);
    expect(derived.entryCount).toBe(2);
  });

  it("a committed-but-unacknowledged request, retried identically, returns the RECORDED amount", async () => {
    await seedPro();
    await POST(req(GOOD), ctx("u1"));

    const retry = await POST(req(GOOD), ctx("u1"));
    const body = await retry.json();

    expect(retry.status).toBe(200);
    expect(body.duplicate).toBe(true);
    // Not a bare OK: the amount that is actually on the ledger.
    expect(body.entry.amountCredits).toBe(12);

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    expect((await deriveCreditBalance(accountId)).entryCount).toBe(2);
  });

  it("a CLEAN refusal does not burn the reference — the corrected amount still posts once", async () => {
    await seedPro();
    // Over the confirm threshold: refused before anything was written.
    const refused = await POST(
      req({ ...GOOD, amountCredits: 500, clientRef: "form-ref-clean" }),
      ctx("u1"),
    );
    expect(refused.status).toBe(400);

    const corrected = await POST(
      req({ ...GOOD, amountCredits: 50, clientRef: "form-ref-clean" }),
      ctx("u1"),
    );
    expect(corrected.status).toBe(201);

    const accountId = (await getOrCreateCreditAccount("u1")).id;
    expect((await deriveCreditBalance(accountId)).balanceCredits).toBe(140);
  });
});
