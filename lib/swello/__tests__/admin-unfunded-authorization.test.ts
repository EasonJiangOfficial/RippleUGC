/**
 * A FULL admin's boosted post goes out through Swello with NO charge (owner
 * 2026-10-12: "make it so admin accounts get unlimited credits").
 *
 * The REAL credit engine runs here: debit (check 0a, `isCreditExempt`), refund,
 * kill switch and ledger, over the credit fake. The REAL authorization, claim
 * validation and both cancellation paths run against an in-memory Swello
 * store. Only the source snapshot, the journal's mapping locks and the provider
 * body validator are stubbed: they are not what decides who pays.
 *
 * The claims, each written so that removing the behaviour fails a test:
 *   1. An exempt admin authorizes an UNFUNDED stamp (required 0, no account),
 *      claims it and cancels it. No ledger row, no account.
 *   2. A MAX creator, a SCOPED admin and a REVIEWER are charged as before.
 *   3. An unfunded stamp has authority only while the user is exempt NOW
 *      (claim-time recheck), and only with the explicit exempt marker.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  db: null as unknown,
  source: null as any,
  posts: new Map<string, any>(),
  ops: [] as any[],
  targets: [] as any[],
  leases: [] as string[],
}));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_t, prop) => (s.db as Record<string, unknown>)[prop as string] }),
}));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("../client", () => ({ validateSwelloScheduleInput: (value: unknown) => value, SwelloClient: class {} }));
vi.mock("../remote-edit", () => ({ isSettledSwelloEdit: () => false }));
vi.mock("../schedule-snapshot", () => ({
  SWELLO_SOURCE_KIND: "ripple-swello-source-v2",
  SwelloScheduleRefusal: class extends Error {},
  buildSwelloScheduleSnapshotInTx: async () => s.source,
}));
// The deal stamp is covered by authorization-facebook-follow.test.ts; these sources carry their own choice.
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
vi.mock("@/lib/scheduling/hooks", () => ({
  PREMIUM_POST_CREDITS: 0.5,
  SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST",
  premiumPostChargeState: async (_userId: string, postId: string) => ({ idempotencyKey: `charge:${postId}` }),
}));
vi.mock("../operation-journal", async (importOriginal) => {
  const real = await importOriginal<typeof import("../operation-journal")>();
  return {
    ...real,
    prepareSwelloOperationInTx: async (_tx: unknown, input: any) => {
      const target = s.source.targets.find((t: any) => t.accountMappingId === input.accountMappingId);
      const requestBody = JSON.parse(JSON.stringify(input.requestBody));
      const op = {
        id: `op-${input.accountMappingId}`, scheduledPostId: input.scheduledPostId, accountMappingId: input.accountMappingId,
        remoteAccountId: target.remoteAccountId, action: "SCHEDULE", revision: input.revision, state: "INTENT", version: 1,
        firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, remoteContentId: null, remotePostId: null,
        remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
        receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, clientReference: `ref-${input.accountMappingId}`,
        requestBody, requestHash: createHash("sha256").update(real.canonicalSwelloRequest(requestBody)).digest("hex"),
        authorizationSnapshot: null,
      };
      s.ops.push(op);
      return op;
    },
    // The lease primitive is the journal's; what is under test is the locked
    // proof that runs BEFORE it (validateSwelloScheduleClaimInTx).
    claimSwelloOperationInTx: async (_tx: unknown, id: string, _userId: string, now: Date) => {
      const op = s.ops.find(o => o.id === id);
      Object.assign(op, { state: "ATTEMPTING", firstAttemptAt: now, attemptToken: `lease-${id}`, leaseExpiresAt: new Date(+now + 30_000), version: op.version + 1 });
      s.leases.push(id);
      return op;
    },
  };
});

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { debitCredits } from "@/lib/credits/debit";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { canonicalSwelloRequest } from "../operation-journal";
import { authorizeSwelloSchedule, parseSwelloScheduleAuthorization } from "../authorization";
import { claimAuthorizedSwelloSchedule } from "../authorized-claim";
import { cancelPristineSwelloPost, finalizeRemoteSwelloCancellation } from "../remote-cancellation";

const POST = "post_1";
const CAMPAIGN = "campaign_1";
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const bump = (row: any, data: any) => {
  for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && "increment" in (value as object) ? row[key] + (value as any).increment : value;
  return row;
};

const fp = createFakePrisma();
const db: any = {
  ...fp.client,
  $queryRaw: async () => [],
  $transaction: (fn: (tx: unknown) => unknown) => fp.client.$transaction(() => fn(db) as Promise<unknown>),
  scheduledPost: {
    findUnique: async ({ where }: any) => s.posts.get(where.id) ?? null,
    findUniqueOrThrow: async ({ where }: any) => s.posts.get(where.id),
    update: async ({ where, data }: any) => bump(s.posts.get(where.id), data),
  },
  campaign: {
    findUnique: async () => ({ userId: s.source.userId }),
    findUniqueOrThrow: async () => ({ defaultHashtags: "" }),
  },
  editRequest: { findMany: async () => [], findUnique: async () => null },
  postEditAsset: { count: async () => 0 },
  postTarget: {
    findMany: async () => s.targets,
    updateMany: async ({ data }: any) => { s.targets.forEach(t => bump(t, data)); return { count: s.targets.length }; },
    update: async ({ where, data }: any) => bump(s.targets.find(t => t.id === where.id), data),
    count: async () => s.targets.filter(t => t.status !== "CANCELLED").length,
  },
  swelloOperation: {
    findMany: async ({ where }: any) => s.ops.filter(o => o.scheduledPostId === where.scheduledPostId).sort((a, b) => (a.id < b.id ? -1 : 1)),
    findUnique: async ({ where }: any) => s.ops.find(o => o.id === where.id) ?? null,
    update: async ({ where, data }: any) => bump(s.ops.find(o => o.id === where.id), data),
    create: async ({ data }: any) => { const row = { id: `retired_${s.ops.length}`, version: 0, firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, authorizationSnapshot: null, ...data }; s.ops.push(row); return row; },
    updateMany: async ({ where, data }: any) => {
      const rows = s.ops.filter(o => where.id.in.includes(o.id) && o.state === where.state && o.authorizationSnapshot === null);
      // Postgres stores JSON: every row gets its own round-tripped copy.
      rows.forEach(o => { o.authorizationSnapshot = JSON.parse(JSON.stringify(data.authorizationSnapshot)); });
      return { count: rows.length };
    },
  },
  swelloAccountMapping: {
    findUnique: async ({ where }: any) => {
      const t = s.source.targets.find((t: any) => t.accountMappingId === where.id);
      return t && {
        creatorMappingId: "creator_map", remoteAccountId: t.remoteAccountId, platform: t.platform, connectedAccountId: t.connectedAccountId,
        creatorMapping: { creatorUserId: s.source.userId, campaignId: CAMPAIGN },
        connectedAccount: { userId: s.source.userId, campaignId: CAMPAIGN, platform: t.platform, provider: "PARTNER", providerAccountId: String(t.remoteAccountId) },
      };
    },
  },
};
s.db = db;

function boostedPost(userId: string, platforms: string[]) {
  s.source = {
    kind: "ripple-swello-source-v2", userId, scheduledPostId: POST, campaignId: CAMPAIGN,
    scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), description: "caption", hashtags: "", effectivePlan: "MAX",
    video: { id: "video", storagePath: "synthetic.mp4", sizeBytes: "100", mimeType: "video/mp4" },
    targets: platforms.map((platform, i) => ({
      targetId: `target_${i}`, connectedAccountId: `connected_${i}`, accountMappingId: `mapping_${i}`, remoteAccountId: 100 + i, platform,
      ...(platform === "INSTAGRAM" ? { facebookCrosspost: true } : {}),
    })),
  };
  s.posts.set(POST, {
    id: POST, userId, campaignId: CAMPAIGN, status: "SCHEDULED", publishTransport: null, publishJobId: null, publishHandoff: null,
    videoId: "video", batchEditRequestId: null, video: { id: "video", userId, storagePath: "synthetic.mp4", sizeBytes: BigInt(100), mimeType: "video/mp4" },
  });
  s.targets = s.source.targets.map((t: any) => ({ id: t.targetId, scheduledPostId: POST, connectedAccountId: t.connectedAccountId, status: "SCHEDULED", publishedAt: null, providerPostId: null, platformPostId: null }));
}

const authorize = (userId: string) => authorizeSwelloSchedule({ userId, scheduledPostId: POST, revision: 1, transport: "SWELLO" });
const claimAll = async (userId: string) => { for (const op of [...s.ops]) expect(await claimAuthorizedSwelloSchedule(op.id, userId)).not.toBeNull(); };
const stampCredit = () => s.ops[0].authorizationSnapshot.credit;
const ledger = (type?: string) => [...fp.ledgerEntries.values()].filter(e => !type || e.type === type);
const balance = async (userId: string) => (await fp.client.creditAccount.findUnique({ where: { userId } }))?.balanceCredits.toNumber();
async function fund(userId: string, credits: number) {
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "MAX", cycleKey: "2026-10", credits });
}
/** Provider accepted every target, then confirmed each cancellation. */
async function cancelRemotely(userId: string) {
  const now = new Date();
  for (const [i, op] of [...s.ops].entries()) {
    Object.assign(op, { state: "RECEIPT_CONFIRMED", remoteContentId: 900 + i, remotePostId: `remote_${i}`, receiptConfirmedAt: now, leaseExpiresAt: null });
    const platform = s.source.targets.find((t: any) => t.accountMappingId === op.accountMappingId).platform;
    const requestBody = { scheduleOperationId: op.id, remoteContentId: op.remoteContentId, remotePostId: op.remotePostId, platform: platform.toLowerCase() };
    s.ops.push({ ...op, id: `zcancel-${op.id}`, action: "CANCEL", state: "CANCEL_OBSERVED", receiptConfirmedAt: null, requestBody, requestHash: hash(requestBody), authorizationSnapshot: { kind: "swello-cancel-proof-v1", outcome: "CANCELLED", remoteContentId: op.remoteContentId, remotePostId: op.remotePostId, remoteStatus: "cancelled" } });
  }
  for (const op of s.ops.filter(o => o.action === "CANCEL")) {
    expect(await finalizeRemoteSwelloCancellation({ userId, scheduledPostId: POST }, op.id)).toMatchObject({ status: "CANCEL_CONFIRMED" });
  }
}

beforeEach(() => {
  fp.reset();
  s.posts.clear(); s.ops = []; s.targets = []; s.leases = [];
});

const PLATFORM_SETS = [["INSTAGRAM"], ["TIKTOK"], ["YOUTUBE"], ["INSTAGRAM", "TIKTOK", "YOUTUBE"]].map(p => [p.join("+"), p] as const);

describe("a FULL admin's boosted post: authorized, claimed and cancelled with no ledger row", () => {
  it.each(PLATFORM_SETS)("%s: unfunded stamp, every target claimed, remote cancel refunds nothing", async (_label, platforms) => {
    fp.seedUser({ id: "admin", plan: "FREE", adminRole: "ADMIN" });
    boostedPost("admin", platforms);

    expect(await authorize("admin")).toMatchObject({ replayed: false });
    expect(s.ops).toHaveLength(platforms.length);
    expect(stampCredit()).toEqual({ exempt: true, required: 0, charged: 0, refunded: 0 });
    expect(parseSwelloScheduleAuthorization(s.ops[0].authorizationSnapshot)).not.toBeNull();
    expect(await authorize("admin")).toMatchObject({ replayed: true });

    await claimAll("admin");
    expect(s.leases).toHaveLength(platforms.length);

    await cancelRemotely("admin");
    expect(s.targets.every(t => t.status === "CANCELLED")).toBe(true);
    expect(s.posts.get(POST)).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO" });
    expect(ledger()).toHaveLength(0);
    expect(fp.accounts.size).toBe(0);
  });

  it("an unclaimed post cancels before any attempt, refunds nothing, and replays as a duplicate", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    boostedPost("admin", ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    await authorize("admin");

    expect(await cancelPristineSwelloPost({ userId: "admin", scheduledPostId: POST })).toEqual({ cancelled: true, cancelledCount: 3, duplicate: false, refundedCredits: 0 });
    expect(await cancelPristineSwelloPost({ userId: "admin", scheduledPostId: POST })).toMatchObject({ duplicate: true, refundedCredits: 0 });
    expect(s.posts.get(POST)).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO" });
    expect(ledger()).toHaveLength(0);
  });

  it("an admin who holds a funded account is still not charged, and the stamp binds no account", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    await fund("admin", 50);
    boostedPost("admin", ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);

    await authorize("admin");
    expect(stampCredit()).toEqual({ exempt: true, required: 0, charged: 0, refunded: 0 });
    await claimAll("admin");
    await cancelRemotely("admin");

    expect(ledger("DEBIT")).toHaveLength(0);
    expect(ledger("REFUND")).toHaveLength(0);
    expect(await balance("admin")).toBe(50);
  });
});

describe("everyone else is charged exactly as before", () => {
  const PAYERS = [
    ["a MAX creator", { id: "payer", plan: "MAX" }],
    ["a SCOPED admin", { id: "payer", plan: "MAX", adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] }],
    ["a REVIEWER", { id: "payer", plan: "MAX", adminRole: "REVIEWER" }],
  ] as const;

  it.each(PAYERS)("%s: funded stamp, IG+Facebook, TikTok and YouTube debited 2, refunded 2 on cancel", async (_label, user) => {
    fp.seedUser({ ...user, adminCapabilities: "adminCapabilities" in user ? [...user.adminCapabilities] : undefined });
    await fund("payer", 50);
    boostedPost("payer", ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);

    await authorize("payer");
    const credit = stampCredit();
    expect(credit).toMatchObject({ required: 2, charged: 2, refunded: 0, billing: { targetCredits: { mapping_0: 1, mapping_1: 0.5, mapping_2: 0.5 } } });
    expect(credit.accountId).toBe([...fp.accounts.values()][0].id);
    expect(credit).not.toHaveProperty("exempt");
    expect(ledger("DEBIT")).toHaveLength(1);
    expect(await balance("payer")).toBe(48);

    await claimAll("payer");
    await cancelRemotely("payer");
    expect(await balance("payer")).toBe(50);
  });

  it.each(PAYERS)("%s with no credit account is refused before any operation", async (_label, user) => {
    fp.seedUser({ ...user, adminCapabilities: "adminCapabilities" in user ? [...user.adminCapabilities] : undefined });
    boostedPost("payer", ["INSTAGRAM"]);
    await expect(authorize("payer")).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    expect(s.ops).toHaveLength(0);
    expect(fp.accounts.size).toBe(0);
  });

  it("a non-exempt user whose debit is NOT metered is refused, not waved through unfunded", async () => {
    fp.seedUser({ id: "lite", plan: "LITE" });
    await getOrCreateCreditAccount("lite");
    boostedPost("lite", ["TIKTOK"]);
    s.source.effectivePlan = "LITE";
    await expect(authorize("lite")).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    expect(s.ops).toHaveLength(0);
  });
});

describe("an unfunded stamp has authority only for a user who is exempt NOW, and only with the marker", () => {
  async function demotedAdminGroup() {
    fp.seedUser({ id: "user", plan: "MAX", adminRole: "ADMIN" });
    boostedPost("user", ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    await authorize("user");
    fp.users.get("user")!.adminRole = "USER";
  }

  it("a user who is not exempt at claim time cannot dispatch an exempt stamp (demoted, or a forged marker)", async () => {
    await demotedAdminGroup();
    for (const op of s.ops) await expect(claimAuthorizedSwelloSchedule(op.id, "user")).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(s.leases).toHaveLength(0);
    // Re-authorizing replays nothing either: no account and no exemption.
    await expect(authorize("user")).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    // With an account, the replay reaches the stamp's binding and refuses there.
    await getOrCreateCreditAccount("user");
    await expect(authorize("user")).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    // Cancellation checks identity, not entitlement: nothing to refund, still cancellable.
    expect(await cancelPristineSwelloPost({ userId: "user", scheduledPostId: POST })).toMatchObject({ cancelled: true, refundedCredits: 0 });
    expect(ledger()).toHaveLength(0);
  });

  it.each([true, false])("a non-exempt user forging required 0 WITHOUT the marker is refused at claim (has account: %s)", async withAccount => {
    await demotedAdminGroup();
    const account = withAccount ? await getOrCreateCreditAccount("user") : null;
    for (const op of s.ops) op.authorizationSnapshot.credit = { ...(account ? { accountId: account.id } : {}), required: 0, charged: 0, refunded: 0 };
    expect(parseSwelloScheduleAuthorization(s.ops[0].authorizationSnapshot)).toBeNull();
    for (const op of s.ops) await expect(claimAuthorizedSwelloSchedule(op.id, "user")).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
    expect(s.leases).toHaveLength(0);
  });

  it.each([
    ["an account on an exempt stamp", { exempt: true, accountId: "credit", required: 0, charged: 0, refunded: 0 }],
    ["a positive requirement on an exempt stamp", { exempt: true, required: 0.5, charged: 0.5, refunded: 0 }],
    ["billing on an exempt stamp", { exempt: true, required: 0, charged: 0, refunded: 0, billing: { version: 1, rateVersion: 3, targetCredits: {} } }],
    ["a false marker", { exempt: false, accountId: "credit", required: 0, charged: 0, refunded: 0 }],
  ])("the parser refuses %s", async (_label, credit) => {
    await demotedAdminGroup();
    expect(parseSwelloScheduleAuthorization({ ...s.ops[0].authorizationSnapshot, credit })).toBeNull();
  });
});

describe("a post PARTLY funded before its owner became a full admin", () => {
  /** 0.5 taken for ONE platform as a MAX creator; the post now has two. */
  async function partlyFundedPost(promote: boolean) {
    fp.seedUser({ id: "user", plan: "MAX" });
    await fund("user", 50);
    const debit = await debitCredits({ userId: "user", plan: "MAX", action: "PREMIUM_POST", unitCount: 1, refType: "SCHEDULED_POST", refId: POST, idempotencyKey: "first-platform", memo: "one platform" });
    expect(debit).toMatchObject({ ok: true, metered: true });
    expect(await balance("user")).toBe(49.5);
    if (promote) fp.users.get("user")!.adminRole = "ADMIN";
    boostedPost("user", ["TIKTOK", "YOUTUBE"]);
  }

  it("authorizes with no further charge, keeps the 0.5 recorded, and a pristine cancel refunds exactly 0.5", async () => {
    await partlyFundedPost(true);
    expect(await authorize("user")).toMatchObject({ replayed: false });
    const account = [...fp.accounts.values()][0];
    expect(stampCredit()).toEqual({ exempt: true, accountId: account.id, required: 0.5, charged: 0.5, refunded: 0 });
    expect(parseSwelloScheduleAuthorization(s.ops[0].authorizationSnapshot)).not.toBeNull();
    expect(ledger("DEBIT")).toHaveLength(1);
    expect(await balance("user")).toBe(49.5);
    expect(await authorize("user")).toMatchObject({ replayed: true });

    expect(await cancelPristineSwelloPost({ userId: "user", scheduledPostId: POST })).toEqual({ cancelled: true, cancelledCount: 2, duplicate: false, refundedCredits: 0.5 });
    expect(await cancelPristineSwelloPost({ userId: "user", scheduledPostId: POST })).toMatchObject({ duplicate: true, refundedCredits: 0 });
    expect(await balance("user")).toBe(50);
  });

  it("claims every target, and remote cancellation refunds exactly 0.5 in total", async () => {
    await partlyFundedPost(true);
    await authorize("user");
    await claimAll("user");
    expect(s.leases).toHaveLength(2);
    await cancelRemotely("user");
    // One refund row: the 0.5 sits on the first target, the second holds 0.
    expect(ledger("REFUND")).toHaveLength(1);
    expect(await balance("user")).toBe(50);
    expect(s.posts.get(POST)).toMatchObject({ status: "CANCELLED" });
  });

  it("a NON-exempt user with the same partial funding is still refused FUNDING_CHANGED", async () => {
    await partlyFundedPost(false);
    await expect(authorize("user")).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(s.ops).toHaveLength(0);
    expect(await balance("user")).toBe(49.5);
  });

  it("an exempt stamp that holds credits must bind an account, and binds only its own", async () => {
    await partlyFundedPost(true);
    await authorize("user");
    const stamp = s.ops[0].authorizationSnapshot;
    expect(parseSwelloScheduleAuthorization({ ...stamp, credit: { ...stamp.credit, accountId: undefined } })).toBeNull();
    for (const op of s.ops) op.authorizationSnapshot.credit.accountId = "someone-else";
    for (const op of s.ops) await expect(claimAuthorizedSwelloSchedule(op.id, "user")).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
  });
});
