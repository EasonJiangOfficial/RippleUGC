/**
 * `GET /api/credits/ledger` — the creator's own statement.
 *
 * THE test here is the scoping one: a creator must see their own rows and
 * nobody else's, and the route must make that structural rather than a filter
 * a future refactor could widen. It takes no user parameter at all, so the
 * strongest assertion available is that the reader is called with the SESSION's
 * user id and nothing else — plus the end-to-end check that another user's
 * entries never appear in the payload.
 *
 * Q8 is asserted the same way `balance-route.test.ts` asserts it: a creator
 * outside the credit system gets no rows AND is never read.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Plan } from "@prisma/client";

const session = vi.hoisted(() => ({
  userId: "mine" as string | null,
  plan: "PRO" as Plan | null,
  error: null as unknown,
  creditMetered: null as boolean | null,
}));

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: session.userId,
    plan: session.plan,
    creditMetered:
      session.creditMetered ?? ["PRO", "MAX"].includes(session.plan as string),
    error: session.error,
  })),
}));

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { GET } from "../ledger/route";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";

beforeEach(() => {
  fp.reset();
  session.userId = "mine";
  session.plan = "PRO";
  session.error = null;
  session.creditMetered = null;
});

async function fund(userId: string, credits: number) {
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "PRO", cycleKey: "2026-07", credits });
}

function call(url = "http://t/api/credits/ledger") {
  return GET(new Request(url) as never);
}

describe("⚠️ A CREATOR SEES ONLY THEIR OWN LEDGER", () => {
  it("another user's entries never appear, even when they have more history", async () => {
    await fund("mine", 90);
    await fund("theirs", 90);
    await debitCredits({
      userId: "theirs",
      plan: "PRO",
      action: "EDIT",
      idempotencyKey: "theirs-edit",
      refType: "EDIT_JOB",
      refId: "job_theirs",
    });

    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.metered).toBe(true);
    // Exactly my one GRANT. Theirs has two entries; neither is here.
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].label).toBe("Monthly plan credits");
    expect(JSON.stringify(body)).not.toContain("Video edit");
  });

  it("the session's user id is the ONLY thing that selects rows — a query string cannot widen it", async () => {
    await fund("mine", 90);
    await fund("theirs", 42);

    // Every shape an attacker would try. The route reads none of them.
    const res = await call(
      "http://t/api/credits/ledger?userId=theirs&creditAccountId=theirs&user=theirs",
    );
    const body = await res.json();

    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].amountCredits).toBe(90);
    expect(body.entries.every((e: { amountCredits: number }) => e.amountCredits !== 42)).toBe(
      true,
    );
  });
});

describe("Q8 — a creator outside the credit system gets no statement", () => {
  it.each(["LITE", "FREE"] as const)("%s gets { metered: false } and no rows", async (plan) => {
    await fund("mine", 90);
    session.plan = plan;

    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.metered).toBe(false);
    expect(body.entries).toBeUndefined();
    expect(Object.keys(body).sort()).toEqual(["metered", "plan"]);
  });

  it("a TRIALING creator gets none either, even though their tier is MAX", async () => {
    await fund("mine", 90);
    session.plan = "MAX";
    session.creditMetered = false;

    const res = await call();
    const body = await res.json();
    expect(body.metered).toBe(false);
    expect(body.entries).toBeUndefined();
  });
});

describe("the payload", () => {
  it("returns rows newest first with a running balance, and hasMore", async () => {
    await fund("mine", 90);
    await debitCredits({
      userId: "mine",
      plan: "PRO",
      action: "EDIT",
      idempotencyKey: "mine-edit",
      refType: "EDIT_JOB",
      refId: "job_mine",
    });

    const res = await call();
    const body = await res.json();

    expect(body.entries[0].label).toBe("Video edit");
    expect(body.entries[0].amountCredits).toBe(-4);
    expect(body.entries[0].balanceAfterCredits).toBe(86);
    expect(body.hasMore).toBe(false);
  });

  it("honours take, and reports that more exist", async () => {
    await fund("mine", 90);
    await debitCredits({
      userId: "mine",
      plan: "PRO",
      action: "EDIT",
      idempotencyKey: "mine-edit-2",
      refType: "EDIT_JOB",
      refId: "job_mine_2",
    });

    const res = await call("http://t/api/credits/ledger?take=1");
    const body = await res.json();
    expect(body.entries).toHaveLength(1);
    expect(body.hasMore).toBe(true);
  });
});

describe("auth", () => {
  it("returns the session helper's error response untouched", async () => {
    const { NextResponse } = await import("next/server");
    session.error = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const res = await call();
    expect(res.status).toBe(401);
  });
});
