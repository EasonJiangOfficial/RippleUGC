/**
 * GET /api/posts — the raw `reviewPublicId` must NEVER ride the planner list.
 *
 * The planner list is the single most-requested post endpoint: every board
 * load, every poll, every tab focus. It fetches with `include:` (the FULL
 * ScheduledPost row, no `select`) and serializes `{ ...post }`, so every column
 * the schema gains rides along automatically.
 *
 * That was inert while `reviewPublicId` was null on every row. Auto-minting on
 * attach (this branch) populates it, which turns each planner load into a
 * broadcast of live 32-hex capability URLs — a token that, on its own, approves
 * a post and publishes irreversibly to a real social account.
 *
 * Worse under VIEW-AS: this route runs on `resolveActingUserId`, so an org
 * leader viewing member M would receive M's live approve-capable tokens. The
 * token model hands a capability to the link's RECIPIENT (the brand contact the
 * creator chose to send it to); an impersonating leader was never that party.
 *
 * The fix is structural, not an ordering coincidence: spread
 * `REVIEW_LINK_RAW_COLUMNS` last so the columns are blanked whatever the fetch
 * shape returns. The derived, gated `reviewLink` surface (`lib/review-link/
 * surface.ts`) remains the only way a URL reaches a client — and only for an
 * ACTIVE link, on the post-detail GET.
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
    // The account-wide kill switch, read once per list to derive `reviewLink`.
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
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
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

function req() {
  return new NextRequest("http://localhost/api/posts");
}

/**
 * A row exactly as `include:` (no `select`) hands it back: every scalar column
 * on ScheduledPost, link columns included. Auto-minting means an attached video
 * now implies a live token, so this is the ORDINARY row, not an exotic one.
 */
function rowWithLiveLink() {
  return {
    id: "post-with-link",
    userId: MEMBER,
    campaignId: "campA",
    status: "PENDING_APPROVAL",
    trendingFormatId: null,
    videoId: "vid-1",
    autoFeedbackOverride: null,
    reviewPublicId: LIVE_TOKEN,
    reviewLinkCreatedAt: new Date("2026-07-20T00:00:00.000Z"),
    reviewLinkExpiresAt: new Date("2026-08-20T00:00:00.000Z"),
    reviewLinkRevokedAt: null,
    reviewLinkVideoId: "vid-1",
    video: { id: "vid-1", filename: "cut.mp4", thumbnailPath: "t.jpg" },
    targets: [], plannedEditRequests: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.trendingFormat.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([
    { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  ]);
  setPlannerRows([rowWithLiveLink()]);
  mocks.prisma.user.findUnique.mockResolvedValue({ reviewLinksDisabled: false });
});

describe("GET /api/posts — raw review-link columns never reach the wire", () => {
  it("strips the bearer token from a SELF session", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;

    // The row is still listed — this is a stripping fix, not a hiding fix.
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe("post-with-link");
    expect(body[0].reviewPublicId).toBeUndefined();
  });

  it("strips the bearer token under VIEW-AS — a leader never receives the member's capability", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = (await res.json()) as Array<Record<string, unknown>>;

    expect(body).toHaveLength(1);
    expect(body[0].reviewPublicId).toBeUndefined();
    // Substring check on the WHOLE payload: catches the token surfacing under
    // any other key (a nested include, a future derived field) too.
    expect(JSON.stringify(body)).not.toContain(LIVE_TOKEN);
  });

  it("blanks EVERY raw link column, by exact key — matching the brand route's contract", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const [post] = (await res.json()) as Array<Record<string, unknown>>;

    // JSON drops `undefined`, so an absent KEY is the assertion — a route that
    // strips only `reviewPublicId` and leaves the audit columns still fails.
    for (const key of [
      "reviewPublicId",
      "reviewLinkCreatedAt",
      "reviewLinkExpiresAt",
      "reviewLinkRevokedAt",
      "reviewLinkVideoId",
    ]) {
      expect(Object.keys(post)).not.toContain(key);
    }
  });
});
