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
// The Facebook attach plan's row read (facebookAttachPlan). Empty unless a
// fixture seeds it, so every non-Facebook case reads nothing.
const mockFindMany = vi.fn().mockResolvedValue([]);
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockAfter = vi.fn();

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  // pfm-reconcile.ts's 429-retry wrapper checks `isAxiosError` on any thrown
  // error; none of these tests reject mockAxiosGet, but the named export must
  // still exist so the module import itself doesn't resolve to undefined.
  isAxiosError: (err: unknown): boolean =>
    Boolean(err && typeof err === "object" && (err as { isAxiosError?: boolean }).isAxiosError === true),
}));
vi.mock("next/server", () => ({
  after: (...args: unknown[]) => mockAfter(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      findMany: (...args: unknown[]) => mockFindMany(...args),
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
  connectedPlatform:
    | "INSTAGRAM"
    | "TIKTOK"
    | "YOUTUBE"
    | "FACEBOOK"
    | null;
  /**
   * When supplied, the reconcile is SCOPED to these PFM account ids (the OAuth
   * callback path, #844). Omit for the UNSCOPED client poll (sync-from-pfm),
   * which iterates every PFM account and suppresses case-(c) outcomes.
   */
  providerAccountIds?: string[];
}) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId: args.attachCampaignId,
    connectedPlatform: args.connectedPlatform,
    ...(args.providerAccountIds
      ? { providerAccountIds: args.providerAccountIds }
      : {}),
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

  it("(c-scoped) actively bound elsewhere on a SCOPED reconcile (providerAccountIds) → NO campaignId write + bound_elsewhere outcome STILL emitted (#844 callback path — regression pin)", async () => {
    seedSingleIg({
      id: "local-1",
      campaignId: "other-camp",
      disconnectedAt: null,
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "Growth Push" });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
      // SCOPED: this is the just-connected identity, so the authoritative
      // "already connected to <campaign>" outcome must survive.
      providerAccountIds: ["sa_ig"],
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

  it("(c-unscoped) actively bound elsewhere on an UNSCOPED poll → NO campaignId write AND the bound_elsewhere outcome is SUPPRESSED (the scope fence — the cross-campaign connect-block bug)", async () => {
    // THE BUG: on Campaign B's page the client poll (sync-from-pfm, no
    // providerAccountIds) iterates the user's OLD account still live on
    // Campaign A. Pre-fix it decided bound_elsewhere and pushed a bogus
    // "already connected to A" outcome that broke the connect poll. The
    // account is still never MOVED, but the outcome must be gone.
    seedSingleIg({
      id: "local-1",
      campaignId: "other-camp",
      disconnectedAt: null,
    });
    mockCampaignFindFirst.mockResolvedValue({ name: "Growth Push" });
    const result = await runReconcile({
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
      // UNSCOPED — no providerAccountIds.
    });
    // Never moved off its campaign (decideCampaignAttach still says no-move)...
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    // ...and the misleading outcome is suppressed on the unscoped poll.
    expect(result.boundElsewhere).toEqual([]);
    // Suppressed BEFORE the campaign-name lookup — no wasted query either.
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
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

describe("reconcilePfmAccounts — multiple handles share one platform", () => {
  beforeEach(() => { vi.clearAllMocks(); process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" }; });
  afterEach(() => { process.env = ORIGINAL_ENV; });
  // The explicit identity is a brand-new row (the unscoped poll's pick) or the
  // account a SCOPED reconcile names. An unscoped poll can no longer re-add an
  // OLD soft-disconnected account beside the deal's current one — that is the
  // 2026-10-23 "connects to all of them" bug (pfm-reconcile-one-channel.test.ts).
  it.each([
    [null, undefined],
    [{ id: "local-1", campaignId: "stale-camp", disconnectedAt: new Date("2026-07-01") }, ["sa_ig"]],
  ])("attaches the explicit identity while retaining an existing platform account (%s)", async (existing, providerAccountIds) => {
    seedSingleIg(existing);
    mockFindFirst.mockResolvedValue({ id: "existing-handle", campaignId: "camp-requested" });
    const result = await runReconcile({ attachCampaignId: "camp-requested", connectedPlatform: "INSTAGRAM", providerAccountIds });
    const saved = mockUpsert.mock.calls[0][0];
    expect(existing ? saved.update.campaignId : saved.create.campaignId).toBe("camp-requested");
    expect(result.boundElsewhere).toEqual([]);
    // Slot occupancy never leads to detaching the old account.
    expect(mockFindFirst).not.toHaveBeenCalled();
    expect(mockUpdateMany.mock.calls.some(([arg]) => arg.data.campaignId === null)).toBe(false);
  });
  it("keeps passive sync from assigning an old or new identity", async () => {
    seedSingleIg({ id: "local-1", campaignId: "stale-camp", disconnectedAt: new Date() });
    const result = await runReconcile({ attachCampaignId: "camp-requested", connectedPlatform: null });
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([]);
  });
});

describe("reconcilePfmAccounts — SCOPE FENCE: case-(c) bound_elsewhere only on a SCOPED reconcile", () => {
  // THE BUG (user-blocking prod defect): a creator connecting a DIFFERENT
  // Facebook/Instagram account on Campaign B was blocked by "already connected
  // to Campaign A". The UNSCOPED client poll (POST /accounts/sync-from-pfm,
  // no providerAccountIds) iterates EVERY one of the user's PFM accounts, so an
  // OLD account still live on Campaign A decided decideCampaignAttach case (c)
  // = bound_elsewhere and got pushed as an outcome the campaign page rendered
  // (BoundElsewhereCard) while breaking the connect poll. The fix emits case
  // (c) ONLY when the reconcile is scoped to the just-connected identity
  // (providerAccountIds present — the OAuth callback path, #844).
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  interface PfmEntry {
    id: string;
    platform: string;
    user_id: string;
    username?: string;
  }

  /** Seed a PFM list + per-account existing rows keyed by platformUserId. */
  function seedList(
    pfm: PfmEntry[],
    existingByPid: Record<string, Record<string, unknown> | null>,
    opts: { conflict?: boolean } = {},
  ) {
    mockAxiosGet.mockResolvedValue({
      data: {
        data: pfm.map((p) => ({
          id: p.id,
          platform: p.platform,
          username: p.username ?? "creator",
          user_id: p.user_id,
          status: "connected",
        })),
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockFindUnique.mockImplementation(async (args: any) => {
      const pid = args.where.userId_platform_platformUserId.platformUserId;
      return existingByPid[pid] ?? null;
    });
    // The same rows, as the Facebook attach plan reads them.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockFindMany.mockImplementation(async (args: any) =>
      ((args.where.OR?.[0]?.platformUserId?.in ?? []) as string[])
        .filter((pid) => existingByPid[pid])
        .map((pid) => ({ platformUserId: pid, ...existingByPid[pid] })),
    );
    // One-per-platform conflict check: a DIFFERENT live account holds the slot
    // only when the fixture asks for it.
    mockFindFirst.mockResolvedValue(opts.conflict ? { id: "slot-holder" } : null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockUpsert.mockImplementation(async (args: any) => {
      const { platform, platformUserId } =
        args.where.userId_platform_platformUserId;
      return {
        id: `${platformUserId}-row`,
        platform,
        username: "creator",
        campaignId: args.update?.campaignId ?? args.create?.campaignId ?? null,
      };
    });
    mockUpdateMany.mockResolvedValue({ count: 0 });
  }

  /** The upsert call args for a given platformUserId (list-order independent). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function upsertCallFor(pid: string): any {
    return mockUpsert.mock.calls.find(
      (c) =>
        (c[0] as { where: { userId_platform_platformUserId: { platformUserId: string } } })
          .where.userId_platform_platformUserId.platformUserId === pid,
    )?.[0];
  }

  const OLD_FB_ON_A: PfmEntry = {
    id: "sa_fb_old",
    platform: "facebook",
    user_id: "fb-old",
  };
  const IG_DISTRACTOR: PfmEntry = {
    id: "sa_ig_x",
    platform: "instagram",
    user_id: "ig-x",
  };
  const oldFbBoundToA = {
    "fb-old": { id: "row-fb-old", campaignId: "camp-A", disconnectedAt: null },
  };
  const igOrphan = {
    "ig-x": { id: "row-ig-x", campaignId: null, disconnectedAt: null },
  };

  it("(a) UNSCOPED poll, OLD Facebook account live on Campaign A is FIRST in the PFM list, connecting FB on Campaign B → NO bound_elsewhere, OLD account NOT moved", async () => {
    seedList([OLD_FB_ON_A, IG_DISTRACTOR], { ...oldFbBoundToA, ...igOrphan });
    mockCampaignFindFirst.mockResolvedValue({ name: "Campaign A" });

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    expect(result.boundElsewhere).toEqual([]);
    // OLD account never moved off Campaign A (no campaignId write).
    expect(upsertCallFor("fb-old").update).not.toHaveProperty("campaignId");
    // Outcome suppressed BEFORE the campaign-name lookup.
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
  });

  it("(b) UNSCOPED poll, same but OLD Facebook account is LAST in the PFM list (order/timing independence) → NO bound_elsewhere, OLD account NOT moved", async () => {
    seedList([IG_DISTRACTOR, OLD_FB_ON_A], { ...oldFbBoundToA, ...igOrphan });
    mockCampaignFindFirst.mockResolvedValue({ name: "Campaign A" });

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    expect(result.boundElsewhere).toEqual([]);
    expect(upsertCallFor("fb-old").update).not.toHaveProperty("campaignId");
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
  });

  it("(d) UNSCOPED poll, a genuinely NEW Facebook account appears → it ATTACHES to Campaign B normally (fix must NOT suppress attach) + no bound_elsewhere", async () => {
    seedList(
      [{ id: "sa_fb_new", platform: "facebook", user_id: "fb-new" }],
      {}, // no existing row → brand-new orphan → decideCampaignAttach → attach
    );

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    // Brand-new row → the campaignId is written via the upsert's CREATE branch.
    expect(upsertCallFor("fb-new").create).toMatchObject({ campaignId: "camp-B" });
    expect(result.created).toEqual([
      { id: "fb-new-row", platform: "FACEBOOK", username: "creator" },
    ]);
    expect(result.boundElsewhere).toEqual([]);
  });

  it("(e1) UNSCOPED: an ORPHANED account still ATTACHES to the requested campaign (case (a) of decideCampaignAttach unaffected)", async () => {
    seedList(
      [{ id: "sa_fb", platform: "facebook", user_id: "fb-1" }],
      { "fb-1": { id: "row-fb", campaignId: null, disconnectedAt: null } },
    );

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    expect(upsertCallFor("fb-1").update).toMatchObject({ campaignId: "camp-B" });
    expect(result.boundElsewhere).toEqual([]);
  });

  it("(e2) UNSCOPED: a SOFT-DISCONNECTED account RE-POINTS to the requested campaign (case (b) unaffected)", async () => {
    seedList(
      [{ id: "sa_fb", platform: "facebook", user_id: "fb-1" }],
      {
        "fb-1": {
          id: "row-fb",
          campaignId: "stale-camp",
          disconnectedAt: new Date("2026-07-01T00:00:00Z"),
        },
      },
    );

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    expect(upsertCallFor("fb-1").update).toMatchObject({
      campaignId: "camp-B",
      disconnectedAt: null,
    });
    expect(result.boundElsewhere).toEqual([]);
  });

  it("(e3) UNSCOPED: an account already on the requested campaign no-ops (case (d) unaffected)", async () => {
    seedList(
      [{ id: "sa_fb", platform: "facebook", user_id: "fb-1" }],
      { "fb-1": { id: "row-fb", campaignId: "camp-B", disconnectedAt: null } },
    );

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    expect(upsertCallFor("fb-1").update).not.toHaveProperty("campaignId");
    expect(result.boundElsewhere).toEqual([]);
  });

  it("(e4) UNSCOPED: slot_occupied (soft-disconnected reconnect into an OCCUPIED slot) STILL emits its outcome — the fence is case-(c) ONLY, never slot_occupied", async () => {
    seedList(
      [{ id: "sa_fb", platform: "facebook", user_id: "fb-1" }],
      {
        "fb-1": {
          id: "row-fb",
          campaignId: "stale-camp",
          disconnectedAt: new Date("2026-07-01T00:00:00Z"),
        },
      },
      { conflict: true },
    );
    // Winner path: the guarded atomic claim (first updateMany) flips count:1 so
    // the single caller reports the outcome; the later healing call → count:0.
    mockUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockCampaignFindFirst.mockResolvedValue({ name: "New Campaign" });

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "FACEBOOK",
    });

    // Reactivated ORPHANED (campaignId null), never the stale value.
    expect(upsertCallFor("fb-1").update).toMatchObject({
      campaignId: null,
      disconnectedAt: null,
    });
    // slot_occupied is NOT scope-gated: it fires in unscoped mode too.
    expect(result.boundElsewhere).toEqual([
      {
        platform: "FACEBOOK",
        campaignId: "camp-B",
        campaignName: "New Campaign",
        reason: "slot_occupied",
      },
    ]);
  });

  it("(f) IG variant of (a): UNSCOPED poll, OLD Instagram account live on Campaign A, connecting IG on Campaign B → NO bound_elsewhere (the Instagram symptom)", async () => {
    seedList(
      [{ id: "sa_ig_old", platform: "instagram", user_id: "ig-old" }],
      {
        "ig-old": {
          id: "row-ig-old",
          campaignId: "camp-A",
          disconnectedAt: null,
        },
      },
    );
    mockCampaignFindFirst.mockResolvedValue({ name: "Campaign A" });

    const result = await runReconcile({
      attachCampaignId: "camp-B",
      connectedPlatform: "INSTAGRAM",
    });

    expect(result.boundElsewhere).toEqual([]);
    expect(upsertCallFor("ig-old").update).not.toHaveProperty("campaignId");
    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
  });

  it("(g) webhook call-site UNCHANGED: the PFM webhook uses decideCampaignAttach DIRECTLY (not reconcilePfmAccounts), and this change never touches that pure fn — its decisions are byte-identical", async () => {
    const { decideCampaignAttach } = await import("../pfm-reconcile");
    // The webhook (app/api/webhooks/post-for-me/route.ts:261) attaches ONLY on
    // action==="attach" and leaves a bound_elsewhere row untouched with no
    // client outcome channel. Since this fix is confined to the OUTCOME
    // emission inside reconcilePfmAccounts, the webhook's decision inputs are
    // unchanged. (The webhook's own behavior test — attach.test.ts:200 "does
    // NOT move an account ACTIVELY bound to a DIFFERENT campaign" — remains
    // green, unmodified.)
    expect(
      decideCampaignAttach(
        { campaignId: "other-camp", disconnectedAt: null },
        "camp-B",
      ),
    ).toEqual({ action: "bound_elsewhere", currentCampaignId: "other-camp" });
    expect(decideCampaignAttach(null, "camp-B")).toEqual({ action: "attach" });
    expect(
      decideCampaignAttach(
        { campaignId: "camp-B", disconnectedAt: null },
        "camp-B",
      ),
    ).toEqual({ action: "noop" });
    expect(
      decideCampaignAttach(
        { campaignId: "stale", disconnectedAt: new Date() },
        "camp-B",
      ),
    ).toEqual({ action: "attach" });
  });
});
