/**
 * lib/messaging/__tests__/approve-sheet-handoff.test.ts
 *
 * ⛳ D2, BYPASS SITE 4 of 4 — the brand-approve path against the V2 destination
 * seam (spec Q4).
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * `handleApprovalDecision`'s APPROVED branch minted a `publish-post` job for
 * every approved post and never asked `resolvePublishDestination`. So a PRO/MAX
 * post that Q4 routes to the staff Sheet auto-published the instant a brand
 * clicked Approve — and the worker's `publishHandoff` lock could not save it,
 * because this path never wrote `publishHandoff` at all.
 *
 * The LITE cases below are as load-bearing as the PRO ones: the fix must be a
 * no-op for every plan Q4 does not name, and for every videoless row.
 *
 * ⚠️ NO LIVE GOOGLE CALL. The Sheet writer module is mocked outright.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  users: new Map<string, any>(),
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const publishEvent = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
const sheetWrite = vi.hoisted(() =>
  vi.fn(async (_id: string) => ({ ok: true, updatedRange: "Scheduled!A7:J7" })),
);
const chargeMock = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const selectSwello = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: selectSwello }));
// lib/swello/ready-post is unreachable from live code (__tests__/boosted-retired-guard.test.ts), so it needs no mock.

vi.mock("@/lib/prisma", () => {
  const matchWhere = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]) => {
      if (k === "scheduledPost") {
        const parent = store.posts.get(row.scheduledPostId);
        return Boolean(parent) && matchWhere(parent, v);
      }
      if (k === "plannedEditRequests") {
        const statuses = (v as any).none.status.in;
        return !(row.plannedEditRequests ?? []).some((request: any) => statuses.includes(request.status));
      }
      if (k === "batchEditRequest") {
        const statuses = (v as any).isNot.status.in;
        return !row.batchEditRequest || !statuses.includes(row.batchEditRequest.status);
      }
      return row[k] === v;
    });
  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const p of store.posts.values()) {
          if (matchWhere(p, where)) {
            Object.assign(p, data);
            count++;
          }
        }
        return { count };
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: any) => store.users.get(where.id) ?? null),
    },
    postTarget: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const t of store.targets) {
          if (matchWhere(t, where)) {
            Object.assign(t, data);
            count++;
          }
        }
        return { count };
      }),
    },
    approvalRecord: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // ⬅️ 2026-08-12: `camp-1` (every `seedHeldPost` fixture's campaign) is
    // BOOSTED — premium posting requires one, and `seedHeldPost` opts in
    // (`premiumRail: true`) precisely so the handoff behaviour under test is
    // reachable. `resolvePublishDestination`'s `loadCampaignBoosted` fallback
    // reads this by id.
    campaign: {
      findUnique: vi.fn(async ({ where }: any) =>
        where?.id === "camp-1" ? { fulfilment: "BOOSTED" } : null,
      ),
      findFirst: vi.fn(async () => null),
    },
    video: { findUnique: vi.fn(async () => null) },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    // ⬅️ 2026-08-12: an OPTED-IN approval now takes the row lock and commits the
    // per-platform charge together with the claim, so the charge is priced from
    // a `PostTarget` count fenced to the delivery rather than from an unfenced
    // read a concurrent retarget can move. The double runs the callback inline
    // against this same store — there is no rollback here, which is exactly why
    // "a refusal leaves the post held" is asserted on the ORDER (the charge runs
    // before the claim) and not on the transaction's unwinding.
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => publishEvent(...a),
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: async () => ({ outboxId: "ob-1", deduped: false }),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: (id: string) => sheetWrite(id),
}));
// ⛳ THE CHARGE SEAM, and ONLY it. `lib/scheduling/__tests__/credit-charge.test.ts`
// already proves what this function does with an intent against the real credit
// engine; what is unproven — and what the money bug was — is whether THIS path
// hands it one at all. So the seam is spied, everything else in the module stays
// real, and the assertions below are about the call and its intent.
vi.mock("@/lib/scheduling/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/hooks")>();
  return { ...actual, recordScheduledPostPublishable: chargeMock };
});

import { handleApprovalDecision } from "@/lib/messaging";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

const CREATOR = "creator-1";
const PAID = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
} as const;
const LITE = { ...PAID, plan: "LITE" } as const;

const ORIGINAL_ENV = { ...process.env };

function configureSheet(): void {
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "csec";
  process.env.HANDOFF_SHEET_REFRESH_TOKEN = "rt";
  process.env.HANDOFF_SHEET_ID = "sid";
}

function seedHeldPost(id: string, extra: Record<string, unknown> = {}): void {
  store.posts.set(id, {
    publishTransport: null,
    id,
    userId: CREATOR,
    status: "PENDING_APPROVAL",
    // ⬅️ 2026-10-16 (B1): 4h, not 1h. A boosted release under the 3-hour lead
    // is now refused before the claim (see the B1 block at the end); these
    // cases are about the rail and the charge, so they use a time Swello takes.
    scheduledAt: new Date(Date.now() + 4 * 60 * 60_000),
    campaignId: "camp-1",
    videoId: "vid-1",
    publishJobId: null,
    publishHandoff: null,
    publishHandoffAt: null,
    plannedEditRequests: [],
    batchEditRequest: null,
    // ⬅️ 2026-08-08: the rail is a per-post CHOICE persisted on the ROW, and
    // brand approval re-resolves the destination FROM the row (it holds no
    // ScheduleIntent). A held post that never opted in takes the free API rail,
    // so this fixture opts in — which is precisely the property the approval
    // path must not lose.
    premiumRail: true,
    rejectionReason: null,
    description: "caption",
    user: { email: "creator@example.com" },
    campaign: { name: "Summer" },
    targets: [{ connectedAccount: { platform: "TIKTOK" } }],
    ...extra,
  });
  store.targets.push({ id: `${id}-t1`, scheduledPostId: id, status: "PENDING_APPROVAL" });
}

beforeEach(() => {
  delete process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED;
  selectSwello.mockReset();
  selectSwello.mockImplementation(async (_tx, { scheduledPostId }) => {
    const row = store.posts.get(scheduledPostId);
    if (!row?.premiumRail || row.publishHandoff || row.publishJobId) return false;
    row.publishTransport = "SWELLO_PENDING";
    return true;
  });
  store.posts.clear();
  store.targets.length = 0;
  store.users.clear();
  queueAdd.mockClear();
  publishEvent.mockClear();
  sheetWrite.mockClear();
  chargeMock.mockClear();
  chargeMock.mockResolvedValue(undefined);
  sheetWrite.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});


// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE CHARGE FOLLOWS THE RAIL (Codex HIGH, 2026-08)
//
// A held post is not billed at creation any more — it has no rail yet, and
// `resolvePublishDestination` says so by returning PUBLISH_QUEUE for every
// `willPublish: false` intent. This is the path that gives it one, so this is
// the path that has to bill it. If it does not, a PRO/MAX post reaches the
// partner's Sheet for free.
// ═══════════════════════════════════════════════════════════════════════════
describe("brand approve — the post is charged for the rail this approval chooses", () => {
  beforeEach(configureSheet);



  it("a REJECT charges nothing — the post never gets a rail", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-c3");

    await handleApprovalDecision("post-c3", null, "REJECTED", "brand-1", "Acme");

    expect(chargeMock).not.toHaveBeenCalled();
  });
});

describe("brand approve — everything Q4 does NOT name is byte-identical", () => {
  it("LITE still auto-publishes through the queue with a minted job id", async () => {
    configureSheet();
    store.users.set(CREATOR, LITE);
    seedHeldPost("post-l1", { premiumRail: false });

    const res = await handleApprovalDecision("post-l1", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(sheetWrite).not.toHaveBeenCalled();
    const row = store.posts.get("post-l1");
    expect(row.publishHandoff).toBeNull();
    expect(typeof row.publishJobId).toBe("string");
  });


  it("a VIDEOLESS held row is never routed (nothing to hand a human)", async () => {
    configureSheet();
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-v1", { videoId: null });

    const result = await handleApprovalDecision("post-v1", null, "APPROVED", "brand-1", "Acme");

    expect(result.success).toBe(false);
    expect(store.posts.get("post-v1").status).toBe("PENDING_APPROVAL");
    expect(sheetWrite).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("REJECTED never touches the seam at all", async () => {
    configureSheet();
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-x1");

    await handleApprovalDecision("post-x1", null, "REJECTED", "brand-1", "Acme");

    expect(sheetWrite).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
    expect(store.posts.get("post-x1").status).toBe("REJECTED");
  });

});

// ═══ B1 (owner, 2026-10-16: "I already approved it but it went back into this
// state") ═══════════════════════════════════════════════════════════════════
// A boosted approval under the 3-hour lead reported success, then Swello
// authorization refused LEAD_TIME and the sweep FAILED the post. It is now
// refused BEFORE the claim and the post stays held.
describe("B1: a boosted approval that cannot reach Swello in time is refused before the claim", () => {
  beforeEach(configureSheet);
  it("still approves a free (API-rail) post due soon: the rule is the boosted one", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("b1-free", { premiumRail: false, scheduledAt: new Date(Date.now() + 60 * 60_000) });
    expect((await handleApprovalDecision("b1-free", null, "APPROVED", "brand-1", "Acme")).success).toBe(true);
  });
});

// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". A stored boosted
// (premiumRail) held post is never released: not to Swello, not to the Sheet,
// and never onto the creator's own accounts. These replace the "new Boosted
// posts select Swello" and boosted-charge tests above.
describe("boosted posting has ended — a held boosted-rail post is not released", () => {
  it("refuses the approval, charges nothing, selects nothing, enqueues nothing", async () => {
    configureSheet();
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-b1");

    expect(await handleApprovalDecision("post-b1", null, "APPROVED", "brand-1", "Acme")).toEqual({ success: false, error: "Boosted posting has ended" });

    const row = store.posts.get("post-b1");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishTransport).toBeNull();
    for (const fn of [chargeMock, selectSwello, queueAdd, sheetWrite]) expect(fn).not.toHaveBeenCalled();
  });
  // Review F8 (2026-10-22): the refusal keyed on `videoId && premiumRail`, so a
  // held post whose only Boosted mark is a target's explicit Swello intent went
  // through the bare claim and got a publish job onto the normal rail.
  it.each([
    ["swelloUseAccountDefaults true", { swelloUseAccountDefaults: true, igFacebookCrosspost: null }],
    ["igFacebookCrosspost false", { swelloUseAccountDefaults: null, igFacebookCrosspost: false }],
  ])("refuses an intent-only held post too (%s), and enqueues nothing", async (_label, intent) => {
    configureSheet();
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-intent", { premiumRail: false, targets: [{ ...intent, connectedAccount: { platform: "INSTAGRAM" } }] });

    expect(await handleApprovalDecision("post-intent", null, "APPROVED", "brand-1", "Acme")).toEqual({ success: false, error: "Boosted posting has ended" });

    const row = store.posts.get("post-intent");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishJobId).toBeNull();
    for (const fn of [chargeMock, selectSwello, queueAdd, sheetWrite]) expect(fn).not.toHaveBeenCalled();
  });
});
