/**
 * A NULL boosted Instagram target follows the UGC deal until it is sent. The
 * deal value is stamped ONCE, inside authorizeSwelloSchedule's transaction:
 * after the first snapshot (which takes the locks) and the funding read, only
 * for a first authorization of an unfunded post, then the snapshot is rebuilt
 * so the stamp, the price and the request body are one decision.
 *
 * Mocked like authorization-billing.test.ts. The snapshot reads `f.facebook`,
 * which only the inherit mock writes, so a body or a price that does not come
 * from the rebuilt source fails here.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const f = vi.hoisted(() => ({
  facebook: undefined as boolean | undefined, funding: 0, charged: 0, transport: "SWELLO_PENDING" as string | null, exempt: false,
  operations: [] as any[], stamp: undefined as any,
  debit: vi.fn(), snapshot: vi.fn(), inherit: vi.fn(), totals: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findUnique: async () => ({ userId: "user", video: { id: "video", storagePath: "synthetic.mp4", mimeType: "video/mp4", userId: "user", sizeBytes: BigInt(100) } }) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn({
    $queryRaw: async () => [],
    scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: f.transport }), update: async ({ data }: any) => { f.transport = data.publishTransport; } },
    campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) },
    creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ id: "credit", status: "ACTIVE" }) },
    swelloOperation: { findMany: async () => f.operations, updateMany: async ({ data }: any) => { f.stamp = data.authorizationSnapshot; f.operations.forEach(op => { op.authorizationSnapshot = f.stamp; }); return { count: f.operations.length }; } },
  }),
} }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: (...args: unknown[]) => f.totals(...args) }));
vi.mock("@/lib/credits/debit", () => ({ debitCreditsInTx: (...args: unknown[]) => f.debit(...args), isCreditExempt: async () => f.exempt }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST", premiumPostChargeState: async () => ({ idempotencyKey: "stable-charge" }) }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("../client", () => ({ validateSwelloScheduleInput: (value: unknown) => value }));
vi.mock("../operation-journal", () => ({ canonicalSwelloRequest: JSON.stringify, prepareSwelloOperationInTx: async (_tx: unknown, input: any) => {
  const op = { id: `op-${input.accountMappingId}`, accountMappingId: input.accountMappingId, remoteAccountId: input.accountMappingId === "ig" ? 1 : 2, action: "SCHEDULE", revision: 1, state: "INTENT", firstAttemptAt: null, requestBody: input.requestBody, requestHash: createHash("sha256").update(JSON.stringify(input.requestBody)).digest("hex") };
  f.operations.push(op); return op;
} }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: (...args: unknown[]) => f.snapshot(...args) }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: (...args: unknown[]) => f.inherit(...args) }));
import { authorizeSwelloSchedule, parseSwelloScheduleAuthorization } from "../authorization";

const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();
// The snapshot shape: a NULL Instagram target carries no facebookCrosspost key.
const source = () => ({ kind: "ripple-swello-source-v2", campaignId: "campaign", scheduledAt, description: "caption", hashtags: "", effectivePlan: "MAX", video: { id: "video", storagePath: "synthetic.mp4", sizeBytes: "100", mimeType: "video/mp4" }, targets: [
  { targetId: "ig", connectedAccountId: "ig", accountMappingId: "ig", remoteAccountId: 1, platform: "INSTAGRAM", ...(f.facebook !== undefined ? { facebookCrosspost: f.facebook } : {}) },
  { targetId: "tt", connectedAccountId: "tt", accountMappingId: "tt", remoteAccountId: 2, platform: "TIKTOK", swelloUseAccountDefaults: true },
] });
const run = () => authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision: 1, transport: "SWELLO" });
const order = (mock: { mock: { invocationCallOrder: number[] } }) => mock.mock.invocationCallOrder;

beforeEach(() => {
  f.facebook = undefined; f.funding = f.charged = 0; f.transport = "SWELLO_PENDING"; f.operations = []; f.stamp = undefined; f.exempt = false;
  f.snapshot.mockReset().mockImplementation(async () => source());
  f.totals.mockReset().mockImplementation(async () => ({ chargedCredits: f.charged, alreadyRefundedCredits: f.charged - f.funding, refundableCredits: f.funding }));
  // Deal ON and the Page linked: inherit stamps the NULL Instagram target true.
  f.inherit.mockReset().mockImplementation(async () => { if (f.facebook !== undefined) return 0; f.facebook = true; return 1; });
  f.debit.mockReset().mockImplementation(async (_tx, input) => { f.funding = input.unitCount * 0.5; f.charged += f.funding; return { ok: true, metered: true }; });
});

it("stamps once, AFTER the first snapshot and the funding read, then rebuilds the snapshot before billing", async () => {
  await run();
  expect(f.inherit).toHaveBeenCalledOnce();
  expect(f.inherit).toHaveBeenCalledWith(expect.anything(), { scheduledPostId: "post", userId: "user", createdPost: true });
  expect(f.snapshot).toHaveBeenCalledTimes(2);
  const [stampAt] = order(f.inherit);
  expect(order(f.snapshot)[0]).toBeLessThan(stampAt);
  expect(order(f.totals)[0]).toBeLessThan(stampAt);
  expect(order(f.snapshot)[1]).toBeGreaterThan(stampAt);
  expect(order(f.debit)[0]).toBeGreaterThan(order(f.snapshot)[1]);
  // Both builds ran in the same transaction client.
  expect(f.snapshot.mock.calls[1][0]).toBe(f.snapshot.mock.calls[0][0]);
  expect(f.inherit.mock.calls[0][0]).toBe(f.snapshot.mock.calls[0][0]);
});

it("a stamped NULL Instagram target with deal ON and the Page linked bills 2 platforms and sends facebook_crosspost true", async () => {
  await run();
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unitCount: 3 }));
  expect(f.operations.find(op => op.accountMappingId === "ig").requestBody).toMatchObject({ accounts: [1], facebook_crosspost: true });
  expect(f.stamp.credit).toMatchObject({ required: 1.5, billing: { targetCredits: { ig: 1, tt: 0.5 } } });
  expect(f.stamp.source.targets[0]).toMatchObject({ facebookCrosspost: true });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
});

it("a deal-OFF (or unlinked) stamp of false sends facebook_crosspost false and bills Instagram once", async () => {
  f.inherit.mockImplementation(async () => { if (f.facebook !== undefined) return 0; f.facebook = false; return 1; });
  await run();
  expect(f.operations.find(op => op.accountMappingId === "ig").requestBody).toMatchObject({ facebook_crosspost: false });
  expect(f.stamp.credit).toMatchObject({ required: 1, billing: { targetCredits: { ig: 0.5, tt: 0.5 } } });
});

it("inherit returning 0 means one snapshot build, and the target stays Instagram-only", async () => {
  f.inherit.mockResolvedValue(0);
  await run();
  expect(f.inherit).toHaveBeenCalledOnce();
  expect(f.snapshot).toHaveBeenCalledOnce();
  expect(f.operations.find(op => op.accountMappingId === "ig").requestBody).not.toHaveProperty("facebook_crosspost");
  expect(f.stamp.credit.required).toBe(1);
});

// The exempt case is the one where only `!prior.length` stops a replay stamp:
// an unfunded post's refundableCredits stays 0 after authorization.
it.each([{ exempt: false }, { exempt: true }])("a replay (exempt $exempt) does not call inherit, and keeps the authorized hash", async ({ exempt }) => {
  f.exempt = exempt;
  expect(await run()).toMatchObject({ replayed: false });
  expect(f.inherit).toHaveBeenCalledOnce();
  expect(f.stamp.credit.required).toBe(exempt ? 0 : 1.5);
  f.inherit.mockClear(); f.snapshot.mockClear();
  // A replay that stamped would rebuild on a changed source; this one must not.
  f.inherit.mockImplementation(async () => { f.facebook = false; return 1; });
  expect(await run()).toMatchObject({ replayed: true });
  expect(f.inherit).not.toHaveBeenCalled();
  expect(f.snapshot).toHaveBeenCalledOnce();
  expect(f.debit).toHaveBeenCalledTimes(exempt ? 0 : 1);
});

it("a pre-funded legacy post (refundableCredits > 0) is never stamped, and required = 0.5 x targets", async () => {
  f.funding = f.charged = 1;
  await run();
  expect(f.inherit).not.toHaveBeenCalled();
  expect(f.snapshot).toHaveBeenCalledOnce();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 0.5 * 2, charged: 1, refunded: 0 });
  expect(f.operations.find(op => op.accountMappingId === "ig").requestBody).not.toHaveProperty("facebook_crosspost");
});

it("a refused debit after the stamp prepares no operation (the real transaction rolls the stamp back)", async () => {
  f.debit.mockResolvedValue({ ok: false });
  await expect(run()).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
  expect(f.inherit).toHaveBeenCalledOnce();
  expect(f.operations).toHaveLength(0);
});
