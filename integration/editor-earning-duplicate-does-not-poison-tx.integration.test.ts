import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestPrisma } from "./db";
import { recordEditorEarningInTx } from "@/lib/editor/earnings";

/**
 * REAL-POSTGRES PROOF that a DUPLICATE editor accrual does not roll back the
 * transaction that contains it.
 *
 * ═══ THE BUG THIS PINS, AND WHY NO UNIT TEST COULD HAVE CAUGHT IT ══════════
 * `recordEditorEarningInTx` used to be:
 *
 *     try { await tx.editorEarning.create(...) }
 *     catch (err) { if (isUniqueViolation(err)) return { created: false } }
 *
 * and its docblock called that a harmless no-op. In JavaScript it is. In
 * Postgres it is not: a statement that raises inside a transaction ABORTS THE
 * WHOLE TRANSACTION, and catching the error in JS does not un-abort it. The
 * function returned cleanly, the caller carried on, and the COMMIT silently
 * discarded everything.
 *
 * Earnings mint at CLAIM (see the module header), so by delivery time the row
 * ALWAYS exists — which made EVERY marketplace delivery hit the duplicate and
 * roll its own status flip back. Reported 2026-08-27: an editor uploaded a
 * 238 MB cut twice, the creator was notified "Your edited video is ready" both
 * times (that notification is best-effort and sent OUTSIDE the transaction, so
 * it survived), and the job sat on CLAIMED forever.
 *
 * Every unit test in `lib/editor/__tests__` mocks `@/lib/prisma`. A mock has no
 * transaction and no abort semantics, so a mocked `create()` that rejects lets
 * the caught path return and the following writes "succeed". The whole defect
 * lives in the gap between those two behaviours, which is exactly the gap this
 * file exists to close. It is asserted on a REAL transaction against a REAL
 * Postgres or it is not asserted at all.
 *
 * ⚠️ DOES NOT TRUNCATE. It creates uniquely-named rows and deletes exactly
 * those, for the same reason `editor-payout-idempotency.integration.test.ts`
 * does: in this worktree the test database can sit beside a running dev
 * server's data.
 */

const prisma = makeTestPrisma();

const SUFFIX = "dup-tx-guard";
const EDITOR_ID = `usr_editor_${SUFFIX}`;
const CREATOR_ID = `usr_creator_${SUFFIX}`;
const REQUEST_ID = `er_${SUFFIX}`;

async function cleanup(): Promise<void> {
  await prisma.editorEarning.deleteMany({ where: { editRequestId: REQUEST_ID } });
  await prisma.editRequest.deleteMany({ where: { id: REQUEST_ID } });
  await prisma.user.deleteMany({ where: { id: { in: [EDITOR_ID, CREATOR_ID] } } });
}

beforeAll(async () => {
  await cleanup();
  await prisma.user.createMany({
    data: [
      { id: EDITOR_ID, email: `editor+${SUFFIX}@example.test`, name: "Dup Guard Editor" },
      { id: CREATOR_ID, email: `creator+${SUFFIX}@example.test`, name: "Dup Guard Creator" },
    ],
  });
  await prisma.editRequest.create({
    data: {
      id: REQUEST_ID,
      creatorUserId: CREATOR_ID,
      editorUserId: EDITOR_ID,
      // NOT NULL by design (Q12.3) — a request always names its reference.
      referenceVideoId: `ref_${SUFFIX}`,
      // NOT NULL and no default — every request carries its own claim window.
      claimDeadlineAt: new Date(Date.now() + 86_400_000),
      status: "CLAIMED",
      claimedAt: new Date(),
    },
  });
  // The accrual that already exists by delivery time, because pay mints at
  // CLAIM. This is the row the second call collides with.
  await recordEditorEarningInTx(prisma, {
    editorUserId: EDITOR_ID,
    editRequestId: REQUEST_ID,
  });
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("a duplicate accrual is resolved by Postgres, not by a JS catch", () => {
  it("leaves exactly one live accrual after a second attempt", async () => {
    const again = await recordEditorEarningInTx(prisma, {
      editorUserId: EDITOR_ID,
      editRequestId: REQUEST_ID,
    });
    expect(again.created).toBe(false);
    const count = await prisma.editorEarning.count({
      where: { editRequestId: REQUEST_ID, forfeitedAt: null },
    });
    expect(count).toBe(1);
  });

  it("⛔ THE REGRESSION: a write made BEFORE the duplicate still commits", async () => {
    // This is the exact shape of `deliverEditRequest`: flip the row, then
    // record the accrual, both in ONE transaction. Under the old try/catch the
    // flip was rolled back and this assertion failed with status CLAIMED.
    await prisma.editRequest.update({
      where: { id: REQUEST_ID },
      data: { status: "CLAIMED", deliveredAt: null },
    });

    const result = await prisma.$transaction(async (tx) => {
      await tx.editRequest.update({
        where: { id: REQUEST_ID },
        data: { status: "DELIVERED", deliveredAt: new Date() },
      });
      return recordEditorEarningInTx(tx, {
        editorUserId: EDITOR_ID,
        editRequestId: REQUEST_ID,
      });
    });

    expect(result.created).toBe(false);

    const row = await prisma.editRequest.findUniqueOrThrow({
      where: { id: REQUEST_ID },
      select: { status: true, deliveredAt: true },
    });
    expect(row.status).toBe("DELIVERED");
    expect(row.deliveredAt).not.toBeNull();
  });

  it("a write made AFTER the duplicate also commits", async () => {
    // The other half: the transaction must still be usable once the duplicate
    // has been absorbed. An aborted transaction refuses every later statement
    // with "current transaction is aborted", so this would throw, not fail.
    const note = `still-usable-${Date.now()}`;
    await prisma.$transaction(async (tx) => {
      await recordEditorEarningInTx(tx, {
        editorUserId: EDITOR_ID,
        editRequestId: REQUEST_ID,
      });
      await tx.editRequest.update({
        where: { id: REQUEST_ID },
        data: { notes: note },
      });
    });
    const row = await prisma.editRequest.findUniqueOrThrow({
      where: { id: REQUEST_ID },
      select: { notes: true },
    });
    expect(row.notes).toBe(note);
  });

  it("a genuinely NEW accrual is still created and still returns its id", async () => {
    // The fix must not turn every insert into a silent no-op.
    const otherRequest = `er_${SUFFIX}_second`;
    await prisma.editRequest.create({
      data: {
        id: otherRequest,
        creatorUserId: CREATOR_ID,
        editorUserId: EDITOR_ID,
        referenceVideoId: `ref_${SUFFIX}_second`,
        claimDeadlineAt: new Date(Date.now() + 86_400_000),
        status: "CLAIMED",
        claimedAt: new Date(),
      },
    });
    try {
      const fresh = await recordEditorEarningInTx(prisma, {
        editorUserId: EDITOR_ID,
        editRequestId: otherRequest,
      });
      expect(fresh.created).toBe(true);
      expect(fresh.earningId).toBeTruthy();
      expect(fresh.amountCents).toBeGreaterThan(0);
    } finally {
      await prisma.editorEarning.deleteMany({ where: { editRequestId: otherRequest } });
      await prisma.editRequest.deleteMany({ where: { id: otherRequest } });
    }
  });
});
