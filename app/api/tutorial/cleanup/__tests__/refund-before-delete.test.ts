/**
 * `POST /api/tutorial/cleanup` — REFUND A PAID ROW BEFORE DELETING IT
 * (2026-08-14 — MONEY, the second half of the "[Tutorial] " door fix).
 *
 * ═══ THE FINDING ════════════════════════════════════════════════════════════
 * This janitor is LEGACY: the old simulated demo tour that seeded fake
 * "[Tutorial] " rows is gone (`app/onboarding/page.tsx` fires this route
 * fire-and-forget on finish, purely to clean up leftovers from accounts that
 * were mid-demo when the tour was removed — see the route's own docblock).
 * Nothing in this codebase mints a NEW "[Tutorial] " row today.
 *
 * That does not make a paid tutorial row impossible: `POST /api/posts` had a
 * door with zero tutorial awareness (see
 * `../../posts/__tests__/tutorial-prefix-post-door.test.ts`, fixed
 * alongside this one) and a row created before that fix, or by any future
 * door this file's own header warns might exist, can carry
 * `premiumRail: true` and a real PREMIUM_POST debit. This janitor deleted
 * such a row OUTRIGHT — `scheduledPost.deleteMany` on the `tutorialPosts`
 * set, no refund anywhere in the file — converting "charged, no rail" into
 * "charged, then deleted, no refund". Same money, a third door.
 *
 * ═══ THE FIX ════════════════════════════════════════════════════════════════
 * Before deleting each tutorial `ScheduledPost`, the route now asks the SAME
 * NET ledger predicate the PATCH charge gate and receipt use
 * (`premiumPostChargeState`, `lib/scheduling/hooks.ts` — Σ DEBIT − Σ REFUND,
 * never a "was a key claimed" check) and, if paid, refunds through the
 * existing `refundCredits` seam (bounded by Σ DEBIT for the `(SCHEDULED_POST,
 * postId)` reference, so a retry of this idempotent route can never
 * double-refund) before the row is removed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const sessionMock = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: sessionMock.requireSession }));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { SCHEDULED_POST_REF_TYPE, scheduledPostChargeKey } from "@/lib/scheduling/hooks";

const fp = createFakePrisma();

const USER_ID = "creator-1";
const PAID_POST_ID = "post-paid-tutorial";
const UNPAID_POST_ID = "post-unpaid-tutorial";

const posts = new Map<string, { id: string; premiumRail: boolean }>();

const scheduledPost = {
  findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
    posts.has(where.id) ? { userId: USER_ID, publishTransport: null } : null),
  findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    // The route makes ONE `scheduledPost.findMany` call: the candidate lookup
    // (`description: { startsWith }` OR `videoId: { in: tutorialVideoIds }`).
    // We seed zero fake videos, so only the description arm can match here and
    // returning every seeded row is exact, not a shortcut.
    //
    // Each row carries the fields the route's live/in-flight guard reads. They
    // describe an UNSETTLED, un-published tutorial row — which is the case this
    // file is about (the money path), and the only case the janitor may delete
    // at all. The refusal cases live in
    // `__tests__/u04-trial-meter-reset-by-deletion.test.ts` and
    // `./in-flight-publication.test.ts`.
    void where;
    return [...posts.keys()].map((id) => ({
      id,
      videoId: null,
      status: "PENDING_APPROVAL",
      description: "[Tutorial] seeded demo row",
    }));
  }),
  deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
    for (const id of where.id.in) posts.delete(id);
    return { count: where.id.in.length };
  }),
};
const connectedAccount = { findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 0 })) };
const video = { findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 0 })) };
const platformPost = { deleteMany: vi.fn(async () => ({ count: 0 })) };
/** No target ever reached a platform in this fixture — see `scheduledPost.findMany`. */
const postTarget = { findMany: vi.fn(async () => []) };
const userUpdate = vi.fn(async () => ({}));

// `any`: merges the cleanup route's hand-rolled model surface with the
// credit engine's fake delegates; `$transaction`'s callback (opened by
// `refundCredits`, not by this route directly) needs the SAME merged object,
// which TS cannot infer without an explicit, accepted escape hatch. Every
// real assertion below reads through `fp.client`, which stays fully typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let merged: any;
merged = {
  scheduledPost,
  connectedAccount,
  video,
  platformPost,
  postTarget,
  // `findUnique` is the REAL fake (reads `premiumPostChargeState`'s
  // fail-closed "not paid unless a User row exists AND is credit-metered"
  // branch — nothing is seeded via `fp.seedUser` in this file, so it
  // correctly answers `null` for every test here); `update` is this route's
  // own onboarding-flag write.
  get user() {
    return { findUnique: fp.client.user.findUnique, update: userUpdate };
  },
  get creditAccount() {
    return fp.client.creditAccount;
  },
  get creditLedgerEntry() {
    return fp.client.creditLedgerEntry;
  },
  get creditCycleEvent() {
    return fp.client.creditCycleEvent;
  },
  get creditKillSwitch() {
    return fp.client.creditKillSwitch;
  },
  async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    return fp.client.$transaction(() => fn(merged));
  },
};
holder.current = merged;

import { POST } from "@/app/api/tutorial/cleanup/route";

// `postHandler` ignores its arguments entirely (it reads only the session),
// but `routeHandler`'s exported type still requires a `Request` — this is
// never read.
const callCleanup = () =>
  POST(new NextRequest("http://localhost/api/tutorial/cleanup", { method: "POST" }));

/** Seed a PAID tutorial post: one real PREMIUM_POST DEBIT already on the ledger. */
async function seedPaidTutorialPost(postId: string, credits = 1) {
  // The DEBIT is seeded directly (never through `debitCreditsInTx`), so the
  // account's stored `balanceCredits` has to reflect it explicitly — this
  // fake does not derive the balance FROM the ledger, it is a maintained
  // field, exactly like the real `CreditAccount` row.
  const acct = await fp.client.creditAccount.create({
    data: { userId: USER_ID, balanceCredits: 10 - credits },
  });
  await fp.client.creditLedgerEntry.create({
    data: {
      creditAccountId: acct.id,
      userId: USER_ID,
      type: "DEBIT",
      amountCredits: -credits,
      balanceAfterCredits: 10 - credits,
      planAmountCredits: 0,
      rateVersion: 1,
      action: "PREMIUM_POST",
      unitCount: credits,
      cycleKey: null,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: postId,
      idempotencyKey: scheduledPostChargeKey(postId),
      memo: "seed: premium post charge",
      createdById: null,
    },
  });
  return acct.id;
}

const balance = async () => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

const netLedgerPosition = async (postId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
  if (!acct) return 0;
  const entries = await fp.client.creditLedgerEntry.findMany({
    where: { creditAccountId: acct.id, refType: SCHEDULED_POST_REF_TYPE, refId: postId },
  });
  const debit = -entries
    .filter((e) => e.type === "DEBIT")
    .reduce((n, e) => n + e.amountCredits.toNumber(), 0);
  const refund = entries
    .filter((e) => e.type === "REFUND")
    .reduce((n, e) => n + e.amountCredits.toNumber(), 0);
  return debit - refund + 0;
};

beforeEach(() => {
  vi.clearAllMocks();
  fp.reset();
  posts.clear();
  sessionMock.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a PAID tutorial row is refunded, NOT deleted for free", () => {
  it("RED (pre-fix) / GREEN (post-fix): the ledger nets to ZERO before the row is deleted", async () => {
    posts.set(PAID_POST_ID, { id: PAID_POST_ID, premiumRail: true });
    await seedPaidTutorialPost(PAID_POST_ID, 1);
    expect(await balance()).toBe(9);
    // ⛳ THE MONEY CLAIM: pre-fix the post is charged 1, the row is deleted,
    // and NOTHING is refunded — netLedgerPosition stays 1 forever (the
    // creator paid for a post that no longer exists). Post-fix the refund
    // fires before the delete and the position returns to zero.
    expect(await netLedgerPosition(PAID_POST_ID)).toBe(1);

    const res = await callCleanup();
    expect(res.status).toBe(200);

    // The row is gone either way — cleanup's job.
    expect(posts.has(PAID_POST_ID)).toBe(false);

    // The NET ledger position, not a status code: the whole point of this
    // guard is that a deleted row must never leave the creator net-charged.
    expect(await netLedgerPosition(PAID_POST_ID)).toBe(0);
    expect(await balance()).toBe(10);
  });

  it("a retry (the route is documented idempotent) never double-refunds", async () => {
    posts.set(PAID_POST_ID, { id: PAID_POST_ID, premiumRail: true });
    await seedPaidTutorialPost(PAID_POST_ID, 1);

    await callCleanup();
    // Second call: the row is already gone, so the tutorial-posts query
    // returns nothing new — but even a direct re-entry against the same
    // postId (a future caller, a race) must not refund twice: the refund is
    // bounded by Σ DEBIT for the reference.
    const res2 = await callCleanup();
    expect(res2.status).toBe(200);
    expect(await balance()).toBe(10);
    expect(await netLedgerPosition(PAID_POST_ID)).toBe(0);
  });
});

describe("an UNPAID tutorial row costs nothing extra", () => {
  it("no CreditAccount at all — the janitor does not mint one", async () => {
    posts.set(UNPAID_POST_ID, { id: UNPAID_POST_ID, premiumRail: false });
    const res = await callCleanup();
    expect(res.status).toBe(200);
    expect(posts.has(UNPAID_POST_ID)).toBe(false);
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
    expect(acct).toBeNull();
  });
});
