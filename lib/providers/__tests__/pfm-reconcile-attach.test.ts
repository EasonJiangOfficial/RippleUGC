/**
 * The centralized campaign-attach safety line (decideCampaignAttach) and its
 * wiring into reconcilePfmAccounts.
 *
 * THE BUG THIS LOCKS DOWN: the reconciler was adopt-only (attach only when
 * campaignId == null), so a reconnect of a PRE-EXISTING soft-disconnected row
 * reactivated on its STALE campaign and attached to NOTHING for the requested
 * one — the campaign's completion predicate never flipped and the connect card
 * looped forever. Now a soft-disconnected reconnect re-points to the requested
 * campaign, an actively-bound-elsewhere row is REPORTED (never moved), and a
 * passive reconcile still writes no campaignId at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockAfter = vi.fn();

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
}));
vi.mock("next/server", () => ({
  after: (...args: unknown[]) => mockAfter(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      upsert: (...args: unknown[]) => mockUpsert(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
    campaign: {
      findFirst: (...args: unknown[]) => mockCampaignFindFirst(...args),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `encrypted:${v}` }));
vi.mock("@/lib/queue", () => ({
  matchJobId: (u: string) => `match:${u}`,
  matchQueue: { add: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));

const ORIGINAL_ENV = process.env;

/** One INSTAGRAM account from PFM, with an existing local row of the given shape. */
function seedSingleIg(existing: Record<string, unknown> | null) {
  mockAxiosGet.mockResolvedValueOnce({
    data: {
      data: [
        {
          id: "sa_ig",
          platform: "instagram",
          username: "creator",
          user_id: "ig-1",
          status: "connected",
        },
      ],
    },
  });
  mockFindUnique.mockResolvedValue(existing);
  mockFindFirst.mockResolvedValue(null); // no one-per-platform conflict
  mockUpsert.mockImplementation(async (args) => ({
    id: existing ? (existing.id as string) : "local-new",
    platform: "INSTAGRAM",
    username: "creator",
    campaignId: args.update?.campaignId ?? args.create?.campaignId ?? null,
  }));
  mockUpdateMany.mockResolvedValue({ count: 0 });
}

async function runReconcile(args: {
  attachCampaignId: string | null;
  connectedPlatform: "INSTAGRAM" | null;
}) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId: args.attachCampaignId,
    connectedPlatform: args.connectedPlatform,
  });
}

describe("decideCampaignAttach (pure)", () => {
  it("attaches a null (brand-new) row", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    expect(decideCampaignAttach(null, "camp-1")).toEqual({ action: "attach" });
  });

  it("(a) attaches an orphaned row (campaignId null)", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    expect(
      decideCampaignAttach({ campaignId: null, disconnectedAt: null }, "camp-1"),
    ).toEqual({ action: "attach" });
  });

  it("(b) attaches a soft-disconnected row even with a stale campaignId", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    expect(
      decideCampaignAttach(
        { campaignId: "stale-camp", disconnectedAt: new Date() },
        "camp-1",
      ),
    ).toEqual({ action: "attach" });
  });

  it("(d) no-ops a row already on the requested campaign", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    expect(
      decideCampaignAttach(
        { campaignId: "camp-1", disconnectedAt: null },
        "camp-1",
      ),
    ).toEqual({ action: "noop" });
  });

  it("(c) reports an actively-bound-elsewhere row without moving it", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    expect(
      decideCampaignAttach(
        { campaignId: "other-camp", disconnectedAt: null },
        "camp-1",
      ),
    ).toEqual({ action: "bound_elsewhere", currentCampaignId: "other-camp" });
  });
});

describe("reconcilePfmAccounts — attach integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("(a) orphaned existing row → update writes the requested campaignId", async () => {
    seedSingleIg({ id: "local-1", campaignId: null, disconnectedAt: null });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
    });
    expect(mockUpsert.mock.calls[0][0].update).toMatchObject({
      campaignId: "camp-1",
    });
    expect(result.boundElsewhere).toEqual([]);
  });

  it("(b) soft-disconnected + stale campaign → reactivates and RE-POINTS to requested", async () => {
    seedSingleIg({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date("2026-07-01T00:00:00Z"),
    });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
    });
    // The whole fix: a soft-disconnected reconnect moves to the requested
    // campaign (adopt-only used to leave the stale campaignId → attach nothing).
    expect(mockUpsert.mock.calls[0][0].update).toMatchObject({
      campaignId: "camp-1",
      disconnectedAt: null,
    });
    expect(result.boundElsewhere).toEqual([]);
    // No campaign-name lookup needed for an attach.
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
  });

  it("(c) actively bound elsewhere → NO campaignId write + bound_elsewhere outcome", async () => {
    seedSingleIg({
      id: "local-1",
      campaignId: "other-camp",
      disconnectedAt: null,
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "Growth Push" });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
    });
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([
      { platform: "INSTAGRAM", campaignId: "other-camp", campaignName: "Growth Push" },
    ]);
    // The name lookup must be scoped to the caller — an id pointing at another
    // tenant's campaign must never resolve a name.
    expect(mockCampaignFindFirst).toHaveBeenCalledWith({
      where: { id: "other-camp", userId: "user-1" },
      select: { name: true },
    });
  });

  it("(d) already on the requested campaign → no campaignId write, no outcome", async () => {
    seedSingleIg({ id: "local-1", campaignId: "camp-1", disconnectedAt: null });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
    });
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([]);
  });

  it("passive reconcile (no attach params) writes NO campaignId and reports nothing", async () => {
    // Even for a soft-disconnected row that WOULD attach under an explicit
    // connect: passive mode (connectedPlatform null) must never write campaignId.
    seedSingleIg({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date(),
    });
    const result = await runReconcile({
      attachCampaignId: null,
      connectedPlatform: null,
    });
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    expect(mockUpsert.mock.calls[0][0].create).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([]);
  });
});
