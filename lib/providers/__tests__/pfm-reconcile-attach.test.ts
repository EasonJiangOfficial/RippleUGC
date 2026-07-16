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
    // C3 (round 2) backward-compat: case (c) must NOT gain `reason:
    // "slot_occupied"` — the account IS actively bound to "other-camp", so
    // it must keep rendering the ORIGINAL "already connected to" copy
    // (parseBoundElsewhere defaults a missing reason to "bound_elsewhere").
    expect(result.boundElsewhere[0]).not.toHaveProperty("reason", "slot_occupied");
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

describe("reconcilePfmAccounts — R3: reconnect into an OCCUPIED slot", () => {
  // THE BUG: a soft-disconnected row reconnecting to a campaign whose
  // platform slot is already held by a DIFFERENT live account used to fall
  // into the plain `canAttach = false` branch, which left `attachCampaignData`
  // empty — so the upsert's `update` spread nothing for campaignId while
  // still unconditionally clearing `disconnectedAt`. The row reactivated on
  // its STALE pre-disconnect campaignId with zero signal to the user. The fix
  // reactivates the row ORPHANED (campaignId: null) and reports a
  // boundElsewhere outcome naming the REQUESTED campaign.
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  /** Same as seedSingleIg, but the one-per-platform conflict check finds a
   * DIFFERENT live account already occupying the requested campaign's slot. */
  function seedSingleIgWithSlotConflict(
    existing: Record<string, unknown> | null,
  ) {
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
    // A DIFFERENT account (not `existing`) already holds the slot.
    mockFindFirst.mockResolvedValue({ id: "slot-holder-1" });
    mockUpsert.mockImplementation(async (args) => ({
      id: existing ? (existing.id as string) : "local-new",
      platform: "INSTAGRAM",
      username: "creator",
      campaignId: args.update?.campaignId ?? args.create?.campaignId ?? null,
    }));
    // The guarded atomic claim (race fix) is the FIRST updateMany call in the
    // R3 branch; the disconnect-healing updateMany after the loop is the
    // second. Default to the WINNER path (claim → count 1) so the single-caller
    // R3 assertions still see the outcome pushed; the healing call (and any
    // loser-path claim) resolves to count 0.
    mockUpdateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
  }

  it("reactivates the row ORPHANED (campaignId: null) instead of its stale campaignId, and reports boundElsewhere", async () => {
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp", // the row's OLD campaign before it went stale
      disconnectedAt: new Date("2026-07-01T00:00:00Z"),
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    const result = await runReconcile({
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });

    const update = mockUpsert.mock.calls[0][0].update;
    // The whole fix: campaignId is explicitly nulled (orphaned), never left
    // as the stale "stale-camp" value, and never silently attached to the
    // occupied "camp-requested" slot either.
    expect(update).toMatchObject({ campaignId: null, disconnectedAt: null });
    // C3 (round 2): this outcome MUST carry reason: "slot_occupied", not the
    // bound_elsewhere default — the account isn't bound to "camp-requested"
    // (it was just orphaned), so the bound_elsewhere "already connected to
    // <campaign>" copy would misleadingly describe THIS campaign as the one
    // holding the account.
    expect(result.boundElsewhere).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-requested",
        campaignName: "New Campaign",
        reason: "slot_occupied",
      },
    ]);
    // Name lookup scoped to the caller, same as the (c) actively-bound-
    // elsewhere path — never leaks another tenant's campaign name.
    expect(mockCampaignFindFirst).toHaveBeenCalledWith({
      where: { id: "camp-requested", userId: "user-1" },
      select: { name: true },
    });
  });

  it("C3 mutation smoke: dropping `reason: \"slot_occupied\"` from the push would collapse it into the bound_elsewhere default — this assertion catches that regression", async () => {
    // Documents the exact regression a careless revert of the C3 field would
    // produce: without the explicit `reason` key, a naive client-side
    // fallback (`reason ?? "bound_elsewhere"`) would render the MISLEADING
    // "already connected to <this campaign>" copy for an account that isn't
    // bound to it at all.
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date("2026-07-01T00:00:00Z"),
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    const result = await runReconcile({
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });

    expect(result.boundElsewhere[0]).toHaveProperty("reason", "slot_occupied");
    expect(result.boundElsewhere[0].reason).not.toBe("bound_elsewhere");
  });

  it("never touches the slot-holder account (no accidental slot steal — the isJustConnected path is locked)", async () => {
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date(),
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    // The mocked prisma object exposes NO `connectedAccount.update` (only
    // upsert/findUnique/findFirst/updateMany) — the isJustConnected branch is
    // the ONLY code path that calls `prisma.connectedAccount.update` to move
    // a slot-holder off its campaign. `existing` is non-null here, so
    // isJustConnected is false and that branch must never run. If a future
    // edit mistakenly routed the new soft-disconnected+conflict branch
    // through the slot-steal path instead of orphaning the RECONNECTING row,
    // this call would throw "update is not a function" instead of resolving.
    await expect(
      runReconcile({
        attachCampaignId: "camp-requested",
        connectedPlatform: "INSTAGRAM",
      }),
    ).resolves.toBeDefined();

    // Exactly one write: the reconnecting row's own upsert. The slot-holder
    // is never written at all.
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(
      mockUpsert.mock.calls[0][0].where.userId_platform_platformUserId
        .platformUserId,
    ).toBe("ig-1");
  });

  it("PASSIVE reconcile stays byte-identical even with a soft-disconnected row + an occupied slot", async () => {
    // connectedPlatform: null → canAttach starts false → the ENTIRE
    // conflict-check block (including the new R3 branch) never runs. No
    // campaignId write, no disconnectedAt clear tied to an attach decision,
    // no boundElsewhere outcome, no campaign name lookup.
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date(),
    });

    const result = await runReconcile({
      attachCampaignId: null,
      connectedPlatform: null,
    });

    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([]);
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
  });

  it("mutation smoke: reverting the R3 fix (empty attachCampaignData) would leave the STALE campaignId — this test's `campaignId: null` assertion catches it", async () => {
    // This test exists purely to document the exact failure mode the fix
    // above prevents, independent of the primary assertion test: if
    // attachCampaignData stayed `{}` in the new branch (the pre-fix
    // behavior), `update` would have NO campaignId key at all, and the
    // upsert's mocked return would keep the stale value via
    // `args.update?.campaignId ?? args.create?.campaignId ?? null` →
    // resolving to `null` in THIS MOCK (since neither branch supplies one) —
    // but in production Prisma, an update with no campaignId key leaves the
    // COLUMN UNCHANGED (the stale value persists in the DB). The `toMatchObject`
    // assertion above (`campaignId: null` present as an explicit KEY, not
    // merely absent) is what distinguishes "explicitly orphaned" from
    // "untouched" — `toHaveProperty` confirms the key exists.
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date(),
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    await runReconcile({
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });

    expect(mockUpsert.mock.calls[0][0].update).toHaveProperty("campaignId", null);
  });

  it("claims the orphan transition with a guarded updateMany asserting the EXACT pre-state (id + user + still-disconnected + stale campaignId)", async () => {
    // The atomicity primitive: the disconnected→orphaned flip is a single
    // updateMany whose WHERE can match for at most one concurrent caller. A
    // revert to the old read-then-write (findFirst → upsert) would NOT issue
    // this guarded claim — this call-shape assertion is the mutation smoke for
    // Finding 2's race fix.
    seedSingleIgWithSlotConflict({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date("2026-07-01T00:00:00Z"),
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    await runReconcile({
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "local-1",
        userId: "user-1",
        disconnectedAt: { not: null },
        campaignId: "stale-camp",
      },
      data: { campaignId: null, disconnectedAt: null },
    });
  });

  it("RACE: two concurrent reconciles claim once — exactly ONE slot_occupied outcome; the loser reports nothing and does no name lookup", async () => {
    // Both callers (the campaign page's mount reconcile + the connect poll's
    // attach reconcile) observe the SAME soft-disconnected row + occupied slot
    // — the real race window. The guarded claim resolves count:1 for the first
    // (winner) and count:0 for the second (loser). Only the winner reports.
    mockAxiosGet.mockResolvedValue({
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
    mockFindUnique.mockResolvedValue({
      id: "local-1",
      campaignId: "stale-camp",
      disconnectedAt: new Date("2026-07-01T00:00:00Z"),
    });
    mockFindFirst.mockResolvedValue({ id: "slot-holder-1" });
    mockUpsert.mockImplementation(async (args) => ({
      id: "local-1",
      platform: "INSTAGRAM",
      username: "creator",
      campaignId: args.update?.campaignId ?? args.create?.campaignId ?? null,
    }));
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });
    // 1st updateMany (winner's claim) → count 1; EVERY later updateMany
    // (winner's healing, loser's claim, loser's healing) → count 0.
    mockUpdateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValue({ count: 0 });

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    const winner = await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });
    const nameLookupsAfterWinner = mockCampaignFindFirst.mock.calls.length;
    const loser = await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: "camp-requested",
      connectedPlatform: "INSTAGRAM",
    });

    // Winner: exactly ONE slot_occupied outcome.
    expect(winner.boundElsewhere).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-requested",
        campaignName: "New Campaign",
        reason: "slot_occupied",
      },
    ]);
    // Loser: lost the atomic claim → reports NOTHING new (the winner already
    // orphaned + reported the row).
    expect(loser.boundElsewhere).toEqual([]);
    // The campaign-name lookup is gated behind count===1, so the loser did
    // ZERO name lookups — the only one was the winner's.
    expect(nameLookupsAfterWinner).toBe(1);
    expect(mockCampaignFindFirst.mock.calls.length).toBe(nameLookupsAfterWinner);
  });
});
