import { expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { confirmSwelloScheduleReceiptInTx } from "../operation-journal";
it("does not confirm when stopped during its final locked reread", async () => {
  let enabled = true;
  const current = { id: "op", action: "SCHEDULE", firstAttemptAt: new Date(), state: "RECEIPT_PENDING", clientReference: "ref", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3" };
  const update = vi.fn();
  const tx = { $queryRaw: vi.fn(), swelloOperation: { findUniqueOrThrow: vi.fn(async () => { enabled = false; return current; }), update } };
  expect(await confirmSwelloScheduleReceiptInTx(tx as never, { operationId: "op", clientReference: "ref", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3" }, new Date(), () => enabled)).toEqual(current);
  expect(update).not.toHaveBeenCalled();
});
