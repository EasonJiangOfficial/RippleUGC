import { expect, it, vi } from "vitest";
/**
 * ⛳ WHAT A RECONCILED RECEIPT CARRIES, AND WHAT ITS ABSENCES MEAN.
 *
 * A receipt minted by a reconciler had no `remoteScheduledFor` and no
 * `receiptObservedAt` — a combination that had never existed before, produced
 * by accident rather than by a rule. It is now a rule, and both halves are
 * pinned here:
 *  · the two columns stay absent. `remoteScheduledFor` has exactly one honest
 *    source, the schedule RESPONSE's own `scheduled_for` (types.ts:96-111); the
 *    all-status feed row does not promise that field (types.ts:41-67), so
 *    writing anything there would be inventing a provider promise.
 *    `receiptObservedAt` means "a live acceptance envelope was seen at POST
 *    time" and a reconciled receipt never saw one.
 *  · the provenance is instead POSITIVE: `observationPath` stamps the
 *    diagnostic-only `syncReason`, so "which receipts did we never see live?"
 *    is a query and not an inference from two nulls.
 *
 * Against the pre-fix journal the provenance case fails: the parameter did not
 * exist and nothing was written.
 */
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { confirmSwelloScheduleReceiptInTx, SwelloJournalRefusal } from "../operation-journal";

const now = new Date("2026-09-10T12:00:00Z");
const pending = { id: "op", action: "SCHEDULE", firstAttemptAt: new Date(+now - 60_000), state: "RECEIPT_PENDING", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3" };
const proof = { operationId: "op", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3" };
const fake = () => {
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...pending, ...data }));
  return { update, tx: { $queryRaw: vi.fn(), swelloOperation: { findUniqueOrThrow: vi.fn(async () => pending), update } } };
};

it("records the observation path that minted the receipt", async () => {
  const { update, tx } = fake();
  await confirmSwelloScheduleReceiptInTx(tx as never, { ...proof, observationPath: "RECEIPT_RECONCILED_REFERENCE" }, now);
  expect(update).toHaveBeenCalledWith({ where: { id: "op" }, data: { state: "RECEIPT_CONFIRMED", remoteContentId: 2, remotePostId: "instagram_3", receiptConfirmedAt: now, syncReason: "RECEIPT_RECONCILED_REFERENCE", version: { increment: 1 } } });
});

it("never writes the two columns whose absence is the rule", async () => {
  const { update, tx } = fake();
  await confirmSwelloScheduleReceiptInTx(tx as never, { ...proof, observationPath: "RECEIPT_RECONCILED_KNOWN_ID" }, now);
  const [[call]] = update.mock.calls;
  expect(Object.keys(call.data)).not.toContain("remoteScheduledFor");
  expect(Object.keys(call.data)).not.toContain("receiptObservedAt");
});

it("refuses an observation path outside the closed vocabulary, before any read", async () => {
  const { update, tx } = fake();
  await expect(confirmSwelloScheduleReceiptInTx(tx as never, { ...proof, observationPath: "INVENTED" as never }, now)).rejects.toBeInstanceOf(SwelloJournalRefusal);
  expect(tx.swelloOperation.findUniqueOrThrow).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it("still confirms without a path, so the live-dispatch shape is unchanged", async () => {
  const { update, tx } = fake();
  await confirmSwelloScheduleReceiptInTx(tx as never, proof, now);
  expect(Object.keys(update.mock.calls[0][0].data)).not.toContain("syncReason");
});
