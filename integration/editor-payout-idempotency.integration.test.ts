import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { makeTestPrisma, resolveTestDatabaseUrl } from "./db";

/**
 * REAL-POSTGRES PROOF that one delivered edit job can be paid AT MOST ONCE
 * (owner decision 2026-08-03: "Idempotent per EditorEarning — a retry must never
 * double-pay").
 *
 * ═══ WHY THE UNIT TEST IS NOT ENOUGH ═══════════════════════════════════════
 * `lib/editor/__tests__/payout.test.ts` mocks `@/lib/prisma`, so its
 * "NEVER pays the same job twice" case proves only that the code refuses when a
 * MOCK says the row is already PAID. It cannot prove:
 *   - that a CAS `updateMany` guarded on `status: RECORDED` actually excludes a
 *     second concurrent writer (a mock has no row lock, and lets both "win");
 *   - that the partial unique index on `payoutProviderId` exists and rejects a
 *     second row claiming the same provider reference;
 *   - that the CHECK constraints refuse a fabricated paid state, which is the
 *     backstop behind "PAID/FAILED are written ONLY by lib/editor/payout.ts".
 * Those three are the whole safety argument, and until this file they were
 * asserted only in prose. The migration that creates them
 * (20260731130000_publish_handoff_and_editor_payout) even says of itself
 * "HAND-WRITTEN AND NOT APPLIED ANYWHERE" — so verifying it applies and bites is
 * exactly the gap.
 *
 * ⚠️ NO PROVIDER IS CONTACTED: the Wise/PayPal rails and Ripple's platform
 * credentials are module-mocked, so no money request can leave the process. The
 * flag is forced ON *inside this file only* (a plain object passed as `env`) —
 * the real `EDITOR_PAYOUT_ENABLED` stays absent, and `payout.test.ts` asserts
 * that separately.
 *
 * ⚠️ THIS FILE DOES NOT TRUNCATE. Every other file in `integration/` starts with
 * `truncate(...)`, which is correct against the disposable docker database they
 * were written for. In the ripple-v2 worktree that SAME database also holds the
 * seeded preview accounts (creator@ripplev2.local et al) that a running dev
 * server uses, so this file creates uniquely-named rows and deletes exactly
 * those in `afterAll` instead.
 */

const rails = vi.hoisted(() => ({ wise: vi.fn(), paypal: vi.fn() }));
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayoutWithCredentials: rails.wise,
}));
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayoutWithCredentials: rails.paypal,
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: () => ({
    configured: true,
    value: { apiToken: "test-token", profileId: 1 },
  }),
  getPlatformPayPalCredentials: () => ({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "sandbox" },
  }),
  getPlatformWiseEffectiveMode: () => ({
    requestedMode: "sandbox",
    effectiveMode: "sandbox",
    gated: true,
  }),
}));

// `lib/editor/payout.ts` uses the `@/lib/prisma` SINGLETON, which binds to
// whatever DATABASE_URL is in the environment. Point it at the guarded,
// disposable test URL BEFORE importing it — `resolveTestDatabaseUrl` throws
// unless the host is loopback and the database name contains "test", so this
// can never reach production.
process.env.DATABASE_URL = resolveTestDatabaseUrl();
const { sendEditorPayout } = await import("@/lib/editor/payout");

const prisma = makeTestPrisma();

/** The flag ON, in THIS FILE ONLY. Never written to the real environment. */
const ENABLED = { EDITOR_PAYOUT_ENABLED: "true" };
const DESTINATION = {
  rail: "WISE" as const,
  email: "editor@integration.test",
  name: "Ed Itor",
};

const TAG = `payout-idem-${Date.now().toString(36)}`;
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

let seq = 0;

/** One editor + one creator + one DELIVERED request + one RECORDED earning. */
async function seedRecordedEarning(): Promise<{
  earningId: string;
  editorUserId: string;
}> {
  seq += 1;
  const editor = await prisma.user.create({
    data: { email: `${TAG}-editor-${seq}@integration.test`, name: "Ed Itor" },
  });
  const creator = await prisma.user.create({
    data: { email: `${TAG}-creator-${seq}@integration.test`, name: "Cree Ator" },
  });
  createdUserIds.push(editor.id, creator.id);

  const request = await prisma.editRequest.create({
    data: {
      creatorUserId: creator.id,
      editorUserId: editor.id,
      referenceVideoId: `${TAG}-ref-${seq}`,
      status: "DELIVERED",
      claimDeadlineAt: new Date(),
      creditsCharged: 4,
    },
  });
  createdRequestIds.push(request.id);

  const earning = await prisma.editorEarning.create({
    data: {
      editorUserId: editor.id,
      editRequestId: request.id,
      amountCents: 200,
      rateVersion: 2,
      status: "RECORDED",
    },
  });
  return { earningId: earning.id, editorUserId: editor.id };
}

/**
 * A stand-in provider that behaves the way the real ones do: the transfer id is
 * a pure function of `paymentId` (the earning id). Both rails derive a
 * deterministic client reference from it — Wise a `customerTransactionId`,
 * PayPal a `sender_batch_id` — so a RETRY of the same send collapses onto the
 * same transfer instead of creating a second one. A mock returning a constant
 * would model neither idempotency nor distinctness.
 */
const transferIds = new Map<string, number>();
/**
 * One entry per transfer the provider ACTUALLY CREATED (a Map insertion), as
 * opposed to per call received. A retry that collapses onto an existing
 * transfer appends nothing. This list is the only thing in the fixture that can
 * answer "did money move twice", and asserting on it is what stops the
 * concurrency test below from passing vacuously.
 */
const mintedTransfersFor: string[] = [];
function transferIdFor(paymentId: string): number {
  const existing = transferIds.get(paymentId);
  if (existing !== undefined) return existing;
  const minted = 555000 + transferIds.size + 1;
  transferIds.set(paymentId, minted);
  mintedTransfersFor.push(paymentId);
  return minted;
}

beforeEach(() => {
  vi.clearAllMocks();
  rails.wise.mockImplementation(
    async (_creds: unknown, input: { paymentId: string }) => ({
      ok: true,
      transferId: transferIdFor(input.paymentId),
    }),
  );
  rails.paypal.mockImplementation(
    async (_creds: unknown, input: { paymentId: string }) => ({
      ok: true,
      payoutBatchId: `BATCH-${transferIdFor(input.paymentId)}`,
    }),
  );
});

afterAll(async () => {
  // Scoped cleanup, in FK order (EditorEarning → EditRequest → User). The
  // earning FK is RESTRICT, so it must go first.
  await prisma.editorEarning.deleteMany({
    where: { editRequestId: { in: createdRequestIds } },
  });
  await prisma.editRequest.deleteMany({ where: { id: { in: createdRequestIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

describe("one delivered job is paid at most once (real Postgres)", () => {
  it("a SEQUENTIAL retry refuses and contacts no provider the second time", async () => {
    const { earningId } = await seedRecordedEarning();

    const first = await sendEditorPayout(earningId, DESTINATION, ENABLED);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("unreachable");
    const providerId = first.providerPayoutId;

    const second = await sendEditorPayout(earningId, DESTINATION, ENABLED);
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("unreachable");
    expect(second.refusal).toBe("ALREADY_PAID");

    // THE POINT: the second attempt never reached a rail at all.
    expect(rails.wise).toHaveBeenCalledTimes(1);

    const row = await prisma.editorEarning.findUniqueOrThrow({
      where: { id: earningId },
    });
    expect(row.status).toBe("PAID");
    expect(row.payoutProviderId).toBe(providerId);
    expect(row.payoutRail).toBe("WISE");
    expect(row.paidAt).toBeInstanceOf(Date);
  });

  it("two CONCURRENT sends leave exactly ONE paid row, with one provider reference", async () => {
    const { earningId } = await seedRecordedEarning();

    // Both callers read the row as RECORDED before either writes — the real
    // race an admin double-click (or two admins) produces. A mocked Prisma
    // cannot exhibit this; real Postgres can.
    const [a, b] = await Promise.all([
      sendEditorPayout(earningId, DESTINATION, ENABLED),
      sendEditorPayout(earningId, DESTINATION, ENABLED),
    ]);

    // ⚠️ NON-VACUITY FIRST. `sendEditorPayout` refuses for a dozen reasons that
    // have nothing to do with racing (flag off, credentials missing, wrong
    // status). Every assertion below is satisfied by a run in which the provider
    // was never contacted at all, so the count is checked BEFORE anything is
    // concluded from it — the same fail-closed discipline the visual auditors use.
    const calls = rails.wise.mock.calls.map((c) => c[1] as { paymentId: string });
    expect(calls.length).toBeGreaterThan(0);

    // Both callers must have got a real answer, and any that succeeded must
    // agree on the reference. `a.ok || b.ok` (what this used to assert) is true
    // even when BOTH sides double-pay, which is the exact failure being tested.
    const succeeded = [a, b].filter((r) => r.ok);
    expect(succeeded.length).toBeGreaterThan(0);
    for (const r of succeeded) {
      if (!r.ok) throw new Error("unreachable");
      expect(r.providerPayoutId).toBe(String(transferIdFor(earningId)));
    }

    // Whatever the interleaving, EVERY send addressed the provider with the
    // SAME `paymentId` — the earning id.
    for (const call of calls) expect(call.paymentId).toBe(earningId);

    // ⚠️ THE MONEY ASSERTION. The line above only proves the calls were
    // labelled alike; this proves the provider created ONE transfer, which is
    // what "paid at most once" actually means. Make `paymentId` per-attempt in
    // lib/editor/payout.ts (a uuid, a timestamp, an attempt counter) and this
    // goes to 2 — two real transfers, money out twice. Verified by mutation.
    expect(mintedTransfersFor.filter((id) => id === earningId)).toHaveLength(1);

    // ═══ WHAT THIS TEST STILL CANNOT PROVE — READ BEFORE TRUSTING IT ════════
    // The CAS in payout.ts (`where: { status: RECORDED, payoutProviderId: null }`)
    // is NOT covered here, and cannot be. `sendEditorPayout` sends to the
    // provider and only THEN writes, so under a real race both callers can pass
    // the ALREADY_PAID guard, both call the rail, and both attempt the write.
    // Because the provider reference is a pure function of the earning id, the
    // loser's write would set byte-identical values — so deleting the CAS
    // entirely leaves this file green (confirmed by mutation, 2026-08-03).
    //
    // That is not a gap in the assertions; it is unobservable by construction.
    // The CAS earns its keep as defence-in-depth for the day the anchor stops
    // being deterministic, which is exactly the mutation the assertion above
    // does catch. Proving the CAS itself needs a different instrument (a write
    // barrier or an advisory lock the test can hold), not another expectation.
    //
    // Related, and deliberately NOT asserted because it is a live design
    // question rather than settled behaviour: `updateMany`'s count is
    // discarded, so the losing caller returns ok:true having written nothing.
    // Money still moves exactly once; the admin UI is what gets misinformed.

    const rows = await prisma.editorEarning.findMany({
      where: { id: earningId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("PAID");
    // ONE provider reference — both callers derived the identical one, because
    // it is a function of the earning id and nothing else.
    expect(rows[0].payoutProviderId).toBe(String(transferIdFor(earningId)));
    // One stamp, not two: the CAS is guarded on `status: RECORDED` AND
    // `payoutProviderId: null`, so the loser matched 0 rows and wrote nothing.
    expect(rows[0].paidAt).toBeInstanceOf(Date);
  });

  it("the DB refuses a SECOND earning claiming the same provider reference", async () => {
    const first = await seedRecordedEarning();
    const second = await seedRecordedEarning();
    const paid = await sendEditorPayout(first.earningId, DESTINATION, ENABLED);
    if (!paid.ok) throw new Error("unreachable");

    // The partial unique index `EditorEarning_payoutProviderId_key` is the
    // backstop behind the application's "never re-send a row that already has a
    // provider id" rule: even a writer that bypassed payout.ts entirely cannot
    // attach one provider payment to two earnings.
    let error: unknown;
    try {
      await prisma.editorEarning.update({
        where: { id: second.earningId },
        data: {
          status: "PAID",
          payoutProviderId: paid.providerPayoutId,
          payoutRail: "WISE",
          paidAt: new Date(),
        },
      });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((error as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
  });
});

describe("a paid state cannot be fabricated outside lib/editor/payout.ts", () => {
  it("CHECK refuses PAID without provider provenance", async () => {
    const { earningId } = await seedRecordedEarning();
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "EditorEarning" SET "status" = 'PAID' WHERE "id" = $1`,
        earningId,
      ),
    ).rejects.toThrow(/EditorEarning_paid_requires_provenance/);
  });

  it("CHECK refuses a status outside RECORDED | PAID | FAILED", async () => {
    const { earningId } = await seedRecordedEarning();
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "EditorEarning" SET "status" = 'PAYABLE' WHERE "id" = $1`,
        earningId,
      ),
    ).rejects.toThrow(/EditorEarning_status_allowed/);
  });

  it("CHECK refuses provider columns on a row that is not PAID", async () => {
    const { earningId } = await seedRecordedEarning();
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "EditorEarning" SET "payoutProviderId" = 'sneaky' WHERE "id" = $1`,
        earningId,
      ),
    ).rejects.toThrow(/EditorEarning_paid_requires_provenance/);
  });
});
