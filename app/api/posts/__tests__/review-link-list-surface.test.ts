/**
 * GET /api/posts — the planner list carries the DERIVED review link.
 *
 * The owner's ruling is about rows: "the link itself should be just on all
 * posts, on all Ripple rows if a Creator has a video attached to the row". This
 * list is what draws those rows, and until now it was the one post surface that
 * shipped no link at all — the post-detail GET and the campaign GET derived
 * `reviewLink`, this one only STRIPPED the raw columns. The feature was
 * therefore invisible on exactly the screen the ruling was about.
 *
 * The two halves have to hold together, which is why they are pinned in one
 * file: the derived, ACTIVE-only URL is now present, AND the bearer token is
 * still absent (see review-link-token-leak.test.ts for the leak itself).
 *
 * VIEW-AS IS THE INTERESTING CASE. `resolveActingUserId` makes the acting user
 * the MEMBER, so every row here belongs to them while the human at the keyboard
 * is the org leader. #1111 closed that as a token leak; deriving a URL for the
 * leader would reopen it in a nicer wrapper. The ruling is about a creator
 * seeing and sharing links on their OWN rows, so impersonated reads get `null`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { plannerLegs } from "@/__tests__/helpers/planner-legs";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  createManagedUltraPost: vi.fn(),
  isVaGridManaged: vi.fn(() => false),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
// REAL: the GET's link gate reads `postNeedsApproval` (owner 2026-10-23: a
// link only while approval is on), and only POST holds a post with it.
vi.mock("@/lib/approval/gate", async (orig) => await orig());
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: vi.fn(async () => undefined),
}));

import { GET } from "@/app/api/posts/route";

/**
 * GET /api/posts issues TWO phase legs (active rows first, terminal rows with
 * the leftover budget) since 2026-08-02, so a flat `mockResolvedValue` would
 * hand the same fixture to both legs and every row would appear twice.
 * `plannerLegs` splits the fixture across the legs the way Postgres would.
 */
function setPlannerRows<T>(rows: T[]) {
  mocks.prisma.scheduledPost.findMany.mockImplementation(plannerLegs(rows));
}


const MEMBER = "member-M";
const ORG_A = "brand-A";
const LIVE_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

/** Far enough out that the surface's real clock always reads it as ACTIVE. */
const FAR_FUTURE = new Date("2099-01-01T00:00:00.000Z");

function req() {
  return new NextRequest("http://localhost/api/posts");
}

function row(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: MEMBER,
    campaignId: "campA",
    status: "PENDING_APPROVAL",
    trendingFormatId: null,
    videoId: "vid-1",
    autoFeedbackOverride: null,
    reviewPublicId: LIVE_TOKEN,
    reviewLinkCreatedAt: new Date("2026-07-20T00:00:00.000Z"),
    reviewLinkExpiresAt: FAR_FUTURE,
    reviewLinkRevokedAt: null,
    reviewLinkVideoId: "vid-1",
    video: { id: "vid-1", filename: "cut.mp4", thumbnailPath: "t.jpg" },
    targets: [], plannedEditRequests: [],
    ...over,
  };
}

function asSelf() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
}

function asLeaderViewingMember() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });
}

async function listOne(): Promise<Record<string, unknown>> {
  const res = await GET(req());
  expect(res.status).toBe(200);
  const body = (await res.json()) as Array<Record<string, unknown>>;
  expect(body).toHaveLength(1);
  return body[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.trendingFormat.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([
    {
      id: "campA",
      userId: MEMBER,
      brandId: ORG_A,
      masterCampaignId: null,
      // The brand forces approval, so its rows carry a link.
      requireApproval: true,
      approvalMode: "ON_SITE",
      brand: { orgType: "BRAND" },
    },
  ]);
  setPlannerRows([row()]);
  mocks.prisma.user.findUnique.mockResolvedValue({ reviewLinksDisabled: false });
});

describe("GET /api/posts — approval owns the link (owner 2026-10-23)", () => {
  it("a live token on a row whose brand has approval OFF ships NO link", async () => {
    asSelf();
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null, requireApproval: false, approvalMode: "NONE", brand: { orgType: "BRAND" } },
    ]);
    setPlannerRows([row({ status: "SCHEDULED", creatorRequireApproval: true })]);
    expect((await listOne()).reviewLink).toBeNull();
  });

  it("a creator's own row: no link with Require approval off, the link with it on", async () => {
    asSelf();
    setPlannerRows([row({ campaignId: null, status: "SCHEDULED", creatorRequireApproval: false })]);
    expect((await listOne()).reviewLink).toBeNull();

    setPlannerRows([row({ campaignId: null, creatorRequireApproval: true })]);
    expect(((await listOne()).reviewLink as { state?: string } | null)?.state).toBe("ACTIVE");
  });
});

describe("GET /api/posts — every row with a video carries its link", () => {
  it("emits the derived ACTIVE surface, and still no bare token", async () => {
    asSelf();
    const post = await listOne();

    expect(post.reviewLink).toEqual({
      state: "ACTIVE",
      url: expect.stringContaining(`/review/${LIVE_TOKEN}`),
      expiresAt: FAR_FUTURE.toISOString(),
    });
    // The strip is unchanged — a URL the client can copy, never a credential
    // it has to assemble.
    expect(post.reviewPublicId).toBeUndefined();
    expect(post.reviewLinkVideoId).toBeUndefined();
  });

  it("emits null for a videoless row — nothing to review, nothing to render", async () => {
    asSelf();
    setPlannerRows([
      row({ videoId: null, video: null, reviewPublicId: null }),
    ]);

    expect((await listOne()).reviewLink).toBeNull();
  });

  it("emits null when the owner's account-wide kill switch is thrown", async () => {
    asSelf();
    mocks.prisma.user.findUnique.mockResolvedValue({ reviewLinksDisabled: true });

    expect((await listOne()).reviewLink).toBeNull();
  });

  it("emits null for a per-post kill switch, without hiding the row", async () => {
    asSelf();
    setPlannerRows([
      row({ autoFeedbackOverride: false }),
    ]);

    const post = await listOne();
    expect(post.id).toBe("post-1");
    expect(post.reviewLink).toBeNull();
  });

  it("emits null under VIEW-AS — a leader is not the party the link was for", async () => {
    asLeaderViewingMember();
    const post = await listOne();

    expect(post.reviewLink).toBeNull();
    expect(post.reviewPublicId).toBeUndefined();
    // Kill-switch (`reviewLinksDisabled`) is skipped — View-as is not the
    // link's party. orgType may still be read for community personal-admit.
    for (const [args] of mocks.prisma.user.findUnique.mock.calls) {
      expect(args.select).not.toHaveProperty("reviewLinksDisabled");
    }
  });

  it("does not read the kill switch when no row has a video", async () => {
    asSelf();
    setPlannerRows([
      row({ videoId: null, video: null, reviewPublicId: null }),
    ]);

    await listOne();
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("reads the kill switch ONCE for a whole page of rows, not once per row", async () => {
    asSelf();
    setPlannerRows([
      row({ id: "p1" }),
      row({ id: "p2" }),
      row({ id: "p3" }),
    ]);

    const res = await GET(req());
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(3);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });
});
