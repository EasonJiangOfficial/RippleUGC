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
const submitSwello = vi.hoisted(() => vi.fn());
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: selectSwello }));
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: submitSwello }));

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
  selectSwello.mockReset(); submitSwello.mockReset();
  selectSwello.mockImplementation(async (_tx, { scheduledPostId }) => {
    const row = store.posts.get(scheduledPostId);
    if (!row?.premiumRail || row.publishHandoff || row.publishJobId) return false;
    row.publishTransport = "SWELLO_PENDING";
    return true;
  });
  submitSwello.mockResolvedValue({ status: "DISABLED" });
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

describe("brand approve — new Boosted posts select Swello", () => {
  beforeEach(configureSheet);

  it.each([false, true, "disabled"])("selected approval never falls back when dispatch state=%s", async (throws) => {
    process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED = throws === "disabled" ? "false" : "true";
    store.users.set(CREATOR, PAID); seedHeldPost("swello-held");
    if (throws === "disabled") store.posts.get("swello-held")!.targets = [{ swelloUseAccountDefaults: true, connectedAccount: { platform: "TIKTOK" } }];
    selectSwello.mockImplementation(async () => {
      const row = store.posts.get("swello-held")!;
      expect(row.status).toBe("SCHEDULED");
      expect(row.publishJobId).toBeNull(); expect(row.publishHandoff).toBeNull();
      row.publishTransport = "SWELLO_PENDING"; return true;
    });
    submitSwello.mockImplementation(async () => {
      expect(store.targets[0].status).toBe("SCHEDULED");
      if (throws === true) throw new Error("synthetic persistence failure");
      return { status: "BLOCKED", reason: "UNSUPPORTED_PLATFORM" };
    });
    expect((await handleApprovalDecision("swello-held", null, "APPROVED", "brand-1", "Acme")).success).toBe(true);
    expect(submitSwello).toHaveBeenCalledOnce();
    if (throws === "disabled") expect(chargeMock).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled(); expect(sheetWrite).not.toHaveBeenCalled();
    expect(store.posts.get("swello-held")!.publishTransport).toBe("SWELLO_PENDING");
    expect(publishEvent).toHaveBeenCalled();
  });

  it("selects Swello without writing a Sheet row or native queue job", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-1");

    const res = await handleApprovalDecision("post-1", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    // THE decisive assertion. A publish job is what makes a post publishable.
    expect(queueAdd).not.toHaveBeenCalled();

    const row = store.posts.get("post-1");
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishHandoff).toBeNull();
    expect(row.publishTransport).toBe("SWELLO_PENDING");
    expect(row.publishHandoffAt).toBeNull();
    expect(row.publishJobId).toBeNull();
    expect(sheetWrite).not.toHaveBeenCalled();
  });

  it("claims the approved video before selecting Swello in the same transaction", async () => {
    // The claim is the only atomic moment here. If the marker were a second
    // write, the row would be observable as (SCHEDULED, no rail) in between, and
    // `recoverOverdueScheduledPosts` re-enqueues exactly that shape within ~2min.
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-2");

    await handleApprovalDecision("post-2", null, "APPROVED", "brand-1", "Acme");

    const { prisma } = await import("@/lib/prisma");
    const claim = (prisma.scheduledPost.updateMany as any).mock.calls
      .map((c: any[]) => c[0])
      .find((a: any) => a.where?.id === "post-2");
    // `videoId` joined the claim's precondition 2026-08-13 (U07): the claim now
    // also stamps `reviewDecidedVideoId`, and pinning the cut is what makes that
    // stamp provably the video the brand decided on. Still an exact match —
    // the point of this assertion is that the claim is ONE statement.
    expect(claim.where).toEqual({
      id: "post-2",
      publishTransport: null,
      status: "PENDING_APPROVAL",
      videoId: "vid-1",
      creativePhase: undefined,
      editedVideoId: undefined,
      editClaimDueAt: undefined,
      editDeliveryDueAt: undefined,
      plannedEditRequests: { none: { status: { in: ["AVAILABLE", "CLAIMED"] } } },
      batchEditRequest: { isNot: { status: { in: ["AVAILABLE", "CLAIMED"] } } },
    });
    expect(claim.data).toMatchObject({
      status: "SCHEDULED",
      reviewDecidedVideoId: "vid-1",
    });
  });

  it("still promotes the targets and emits the SCHEDULED event", async () => {
    // The approval DID happen. Only the rail changed.
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-3");

    await handleApprovalDecision("post-3", null, "APPROVED", "brand-1", "Acme");

    expect(store.targets[0].status).toBe("SCHEDULED");
    expect(publishEvent).toHaveBeenCalledWith("post-3", { status: "SCHEDULED" });
  });

  it("does not call an unavailable Sheet writer for new Boosted approval", async () => {
    // ⛔ The opposite of the queue arm's rollback, on purpose. Re-holding would
    // let a re-approve append a SECOND Sheet row (a failed append is not proof
    // nothing was appended), and a human would post the video twice. The row
    // stays SHEET_PENDING for the handoff recovery sweep.
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-4");
    sheetWrite.mockResolvedValue({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed",
    } as never);

    const res = await handleApprovalDecision("post-4", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    const row = store.posts.get("post-4");
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishHandoff).toBeNull();
    expect(row.publishTransport).toBe("SWELLO_PENDING");
    expect(row.publishJobId).toBeNull();
    expect(queueAdd).not.toHaveBeenCalled();
  });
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

  it("defers new Boosted debit to Swello authorization", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-c1");

    const res = await handleApprovalDecision("post-c1", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    expect(chargeMock).not.toHaveBeenCalled();
    expect(submitSwello).toHaveBeenCalledWith({ userId: CREATOR, scheduledPostId: "post-c1" });
    // ⛳ THE DESTINATION IS HANDED TO THE CHARGE, NOT RE-DERIVED BY IT. This
    // approval resolved EXTERNAL_SHEET; the seam is told that verdict rather
    // than reading `Campaign.fulfilment` a second time and possibly disagreeing
    // with the rail the post was just put on.
    expect(store.posts.get("post-c1").publishTransport).toBe("SWELLO_PENDING");
  });

  it("never enters the old credit hook when new Boosted authorization owns debit", async () => {
    const { ScheduleCreditsRefusedError } = await import("@/lib/scheduling/hooks");
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-c2");
    chargeMock.mockRejectedValueOnce(
      new ScheduleCreditsRefusedError({
        reason: "INSUFFICIENT_CREDITS",
        requiredCredits: 2,
        balanceCredits: 0,
        shortfallCredits: 2,
        userId: CREATOR,
        origin: "CREATOR_API",
        message: "Not enough credits for the premium rail.",
      }),
    );

    const res = await handleApprovalDecision("post-c2", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    expect(chargeMock).not.toHaveBeenCalled();
    expect(submitSwello).toHaveBeenCalled();
    // Nothing moved: no Sheet row, no job, still decidable.
    const row = store.posts.get("post-c2");
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishHandoff).toBeNull();
    expect(row.publishJobId).toBeNull();
    expect(sheetWrite).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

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

  it("keeps Swello ownership when the Sheet is unconfigured", async () => {
    // The gate is the deliberate fail-closed: until an operator provisions the
    // Sheet, routing here would strand every PRO/MAX approval in a queue that
    // does not exist.
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-g1");

    await handleApprovalDecision("post-g1", null, "APPROVED", "brand-1", "Acme");

    expect(queueAdd).not.toHaveBeenCalled();
    expect(sheetWrite).not.toHaveBeenCalled();
    expect(store.posts.get("post-g1").publishTransport).toBe("SWELLO_PENDING");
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

  it("⛳ a LOSING premium approval does not commit its charge", async () => {
    // Codex stop-gate, 2026-08-13. The charge runs INSIDE the claim
    // transaction, and `updateMany` matching zero rows is NOT an error — so
    // before this fix the transaction COMMITTED the debit and then answered
    // "already SCHEDULED". The creator paid for a post nobody released.
    // Reachable by a concurrent approval that won the FOR UPDATE lock, or by
    // any approval arriving for a post that had already left PENDING_APPROVAL.
    //
    // ⚠️ WHAT THIS CAN AND CANNOT ASSERT. The rollback itself is Postgres's
    // job and this suite's `$transaction` double is `async (fn) => fn(prisma)`
    // — it models no rollback, so asserting "the debit was undone" here would
    // be asserting the double, not the code. What IS the code's contract, and
    // what actually triggers the rollback, is that the callback REJECTS rather
    // than returning a zero count. That is what this pins.
    // The post READS as pending — it passes every pre-flight guard — and only
    // the claim loses. That is the actual race: another approval commits
    // between this request's read and its claim. Seeding a non-pending row
    // instead would never reach the charge at all and would prove nothing.
    store.users.set(CREATOR, PAID);
    seedHeldPost("post-lost-race");
    const { prisma } = await import("@/lib/prisma");
    (prisma.$transaction as any).mockClear();
    chargeMock.mockClear();
    const realUpdateMany = prisma.scheduledPost.updateMany as any;
    (prisma.scheduledPost.updateMany as any) = vi.fn(async (args: any) =>
      args?.where?.id === "post-lost-race" && args?.where?.status === "PENDING_APPROVAL"
        ? { count: 0 } // somebody else got there first
        : realUpdateMany(args),
    );

    const res = await handleApprovalDecision(
      "post-lost-race",
      null,
      "APPROVED",
      "brand-1",
      "Acme",
    );

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/already/i);

    // The charge seam was entered (it precedes the claim) ...
    expect(chargeMock).not.toHaveBeenCalled();
    // ... and the transaction it ran in rejected, which is what makes the
    // debit roll back in Postgres instead of committing beside a lost claim.
    const txResult = (prisma.$transaction as any).mock.results.at(-1);
    await expect(txResult.value).rejects.toThrow(/approval claim lost/i);

    (prisma.scheduledPost.updateMany as any) = realUpdateMany;
  });
});

// ═══ B1 (owner, 2026-10-16: "I already approved it but it went back into this
// state") ═══════════════════════════════════════════════════════════════════
// A boosted approval under the 3-hour lead reported success, then Swello
// authorization refused LEAD_TIME and the sweep FAILED the post. It is now
// refused BEFORE the claim and the post stays held.
describe("B1: a boosted approval that cannot reach Swello in time is refused before the claim", () => {
  beforeEach(configureSheet);
  it.each([
    ["past its slot (would be re-timed to now + 5 min)", -60 * 60_000],
    ["under 3 hours away", 60 * 60_000],
  ])("refuses a premium held post %s", async (_label, offset) => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("b1", { scheduledAt: new Date(Date.now() + offset) });
    const res = await handleApprovalDecision("b1", null, "APPROVED", "brand-1", "Acme");
    expect(res).toMatchObject({ success: false, code: "BOOSTED_MIN_LEAD_TIME", earliestAt: expect.any(String) });
    expect(res.error).toMatch(/3 hours/);
    const row = store.posts.get("b1")!;
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishTransport).toBeNull();
    expect(selectSwello).not.toHaveBeenCalled();
    expect(submitSwello).not.toHaveBeenCalled();
    expect(chargeMock).not.toHaveBeenCalled();
  });
  it("the review link's 30-minute floor is judged the same way", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("b1-link", { scheduledAt: new Date(Date.now() + 10 * 60_000) });
    expect(await handleApprovalDecision("b1-link", null, "APPROVED", "PUBLIC_LINK", "Reviewer", undefined, { viaPublicLink: true })).toMatchObject({ success: false, code: "BOOSTED_MIN_LEAD_TIME" });
  });
  it("still approves a free (API-rail) post due soon: the rule is the boosted one", async () => {
    store.users.set(CREATOR, PAID);
    seedHeldPost("b1-free", { premiumRail: false, scheduledAt: new Date(Date.now() + 60 * 60_000) });
    expect((await handleApprovalDecision("b1-free", null, "APPROVED", "brand-1", "Acme")).success).toBe(true);
  });
  it("returns the Swello submit outcome to the door (B8)", async () => {
    store.users.set(CREATOR, PAID); seedHeldPost("b8");
    submitSwello.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
    expect(await handleApprovalDecision("b8", null, "APPROVED", "brand-1", "Acme")).toMatchObject({ success: true, swello: "RECEIPT_PENDING" });
  });
});
