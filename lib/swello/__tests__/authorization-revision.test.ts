/**
 * A NEW authorization revision over a dead schedule (spec §2.4, B2): the
 * reschedule after a deadline cancel or a refusal re-schedules with Swello.
 * The dead revision's credits were refunded by retireDeadSwelloGroupInTx, so
 * revision 2 is charged afresh, and the post keeps its SWELLO owner.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const f = vi.hoisted(() => ({ source: {} as any, funding: 0, charged: 0, transport: null as string | null, operations: [] as any[], debit: vi.fn(), stamp: undefined as any, transportWrites: [] as Array<string | null> }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findUnique: async () => ({ userId: "user", video: { ...f.source.video, userId: "user", sizeBytes: BigInt(100) } }) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn({
    $queryRaw: async () => [],
    scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: f.transport }), update: async ({ data }: any) => { f.transport = data.publishTransport; f.transportWrites.push(data.publishTransport); } },
    campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) },
    creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ id: "credit", status: "ACTIVE" }) },
    swelloOperation: { findMany: async () => f.operations, updateMany: async ({ where, data }: any) => { f.stamp = data.authorizationSnapshot; const fresh = f.operations.filter(op => where.id.in.includes(op.id)); fresh.forEach(op => { op.authorizationSnapshot = f.stamp; }); return { count: fresh.length }; } },
  }),
} }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: async () => ({ chargedCredits: f.charged, alreadyRefundedCredits: f.charged - f.funding, refundableCredits: f.funding }) }));
vi.mock("@/lib/credits/debit", () => ({ debitCreditsInTx: (...args: unknown[]) => f.debit(...args), isCreditExempt: async () => false }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST", premiumPostChargeState: async () => ({ idempotencyKey: "charge@r0.5" }) }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("../client", () => ({ validateSwelloScheduleInput: (value: unknown) => value }));
vi.mock("../operation-journal", () => ({ canonicalSwelloRequest: JSON.stringify, prepareSwelloOperationInTx: async (_tx: unknown, input: any) => {
  const target = f.source.targets.find((t: any) => t.accountMappingId === input.accountMappingId);
  const op = { id: `op-${input.revision}-${input.accountMappingId}`, accountMappingId: input.accountMappingId, remoteAccountId: target.remoteAccountId, action: "SCHEDULE", revision: input.revision, state: "INTENT", firstAttemptAt: null, remoteContentId: null, remotePostId: null, requestBody: input.requestBody, requestHash: createHash("sha256").update(JSON.stringify(input.requestBody)).digest("hex") };
  f.operations.push(op); return op;
} }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: async () => f.source }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
import { authorizeSwelloSchedule } from "../authorization";
const run = (revision: number) => authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision, transport: "SWELLO" });
const deadRefused = { id: "op-1-ig", action: "SCHEDULE", revision: 1, state: "REFUSED", accountMappingId: "ig", remoteContentId: null, remotePostId: null, requestBody: {} };
const cancelledAtSwello = [
  { id: "op-1-ig", action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", accountMappingId: "ig", remoteContentId: 7, remotePostId: "p7", requestBody: {} },
  { id: "c-1-ig", action: "CANCEL", revision: 1, state: "CANCEL_CONFIRMED", accountMappingId: "ig", remoteContentId: 7, remotePostId: "p7", requestBody: { scheduleOperationId: "op-1-ig" } },
];
beforeEach(() => {
  f.funding = f.charged = 0; f.transport = null; f.operations = []; f.stamp = undefined; f.transportWrites = [];
  f.source = { kind: "ripple-swello-source-v2", campaignId: "campaign", scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), description: "caption", hashtags: "", effectivePlan: "MAX", video: { id: "video", storagePath: "synthetic.mp4", sizeBytes: "100", mimeType: "video/mp4" }, targets: [
    { targetId: "ig", connectedAccountId: "ig", accountMappingId: "ig", remoteAccountId: 1, platform: "INSTAGRAM", facebookCrosspost: false },
  ] };
  f.debit.mockReset().mockImplementation(async (_tx, input) => { f.funding = input.unitCount * 0.5; f.charged += f.funding; return { ok: true, metered: true }; });
});

it.each([
  ["refused with nothing at Swello", [deadRefused]],
  ["cancelled at Swello for no approval", cancelledAtSwello],
])("authorizes revision 2 over a schedule %s, recharging under the SWELLO owner", async (_label, older) => {
  // The dead revision's 0.5 was charged and refunded (retireDeadSwelloGroupInTx).
  f.charged = 0.5; f.funding = 0; f.transport = "SWELLO"; f.operations = older.map(op => ({ ...op }));
  const result = await run(2);
  expect(result).toMatchObject({ replayed: false, operationIds: ["op-2-ig"] });
  expect(f.debit).toHaveBeenCalledOnce();
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ idempotencyKey: "charge@r0.5" }));
  expect(f.stamp).toMatchObject({ revision: 2, credit: { required: 0.5, charged: 1, refunded: 0.5 } });
  // The marker is released inside the transaction for the debit, then SWELLO.
  expect(f.transportWrites).toEqual([null, "SWELLO"]);
  // Replaying the same revision is idempotent: no second debit.
  expect(await run(2)).toMatchObject({ replayed: true });
  expect(f.debit).toHaveBeenCalledOnce();
});

it("refuses a new revision over a LIVE schedule (no second remote publication)", async () => {
  f.transport = "SWELLO"; f.charged = f.funding = 0.5;
  f.operations = [{ ...cancelledAtSwello[0] }];
  await expect(run(2)).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  expect(f.debit).not.toHaveBeenCalled();
});

it("refuses revision 2 with no older schedule, and revision 1 on a post Swello already owns", async () => {
  f.transport = "SWELLO";
  await expect(run(2)).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  await expect(run(1)).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  expect(f.debit).not.toHaveBeenCalled();
});

it("refuses to replay a group that already carries a cancellation", async () => {
  await run(1);
  f.operations.push({ id: "c-1-ig", action: "CANCEL", revision: 1, state: "INTENT", accountMappingId: "ig", requestBody: { scheduleOperationId: "op-1-ig" } });
  await expect(run(1)).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
});
