/**
 * Tests for the daily creator-trend evaluation cron body (§9.3):
 *   - idempotent same-UTC-day re-runs (second run = zero writes),
 *   - org-level fail-soft (one org's failure never blocks the rest; a
 *     SystemAlert is filed under cron/creator-trend-alerts),
 *   - lens scoping: the BRAND lens pins `campaign: { brandId }` (the
 *     cross-brand leak guard) + `markedIrrelevantAt: null`; the COMMUNITY
 *     lens scans ALL member content with neither filter,
 *   - the money-free invariant: the PlatformPost select carries ONLY
 *     metrics and grouping edges — never a pay-snapshot column.
 *
 * Unlike worker/index.ts (top-level side effects), creator-trend-alerts.ts is
 * a clean module — it is imported directly with prisma + recordAlert mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  brandTeamMember: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
  creatorTrendAlert: {
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

const mockEnqueueEmail = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ outboxId: "ob-1", deduped: false }),
);
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: mockEnqueueEmail,
  // Real implementation (trim + lowercase) — the fan-out keys its
  // per-recipient messageKeys and its dedupe set on it.
  normaliseEmail: (email: string) => email.trim().toLowerCase(),
}));

const mockReadHeartbeat = vi.hoisted(() => vi.fn());
vi.mock("@/lib/worker-heartbeat", () => ({ readHeartbeat: mockReadHeartbeat }));

import {
  evaluateAllCreatorTrends,
  shouldRunAfterViewSync,
  shouldRunCreatorTrendAlerts,
} from "@/worker/creator-trend-alerts";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";
import * as trendEvaluator from "@/lib/alerts/creator-trends/evaluate";

const NOW = new Date("2026-06-10T05:30:00.000Z");

/** postedAt helper — `daysAgo` UTC days back, mid-day. */
function at(daysAgo: number): Date {
  return new Date(utcDaysAgo(daysAgo, NOW).getTime() + 10 * 60 * 60 * 1000);
}

/**
 * Fixture: one org, two creators.
 *  - creator-a: prior-7d 50 views → recent-7d 100 views ⇒ MOMENTUM_SURGE only.
 *  - creator-b: 6 lifetime videos, last post 40d ago ⇒ GOING_DORMANT only.
 */
function stubOrg(orgType: "BRAND" | "COMMUNITY") {
  mockPrisma.user.findMany.mockResolvedValue([{ id: "org-1", orgType }]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    { id: "acc-a", userId: "creator-a" },
    { id: "acc-b", userId: "creator-b" },
  ]);
  const posts = [videoRow("post-prior", 8, 50), videoRow("post-recent", 1, 100)];
  mockPrisma.platformPost.findMany.mockImplementation((args) =>
    Promise.resolve(args.select.mediaType ? posts : lifetimeRows()),
  );
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([
    { platformPostId: "post-prior", views: 50 },
  ]);
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
}

function videoRow(id: string, daysAgo: number, views: number, over: Record<string, unknown> = {}) {
  return {
    id,
    connectedAccountId: "acc-a",
    connectedAccount: { userId: "creator-a", campaignId: null },
    platform: "TIKTOK",
    platformPostId: id,
    permalinkUrl: null,
    mediaType: "VIDEO",
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: at(daysAgo),
    ...over,
  };
}

function lifetimeRow(account: string, platformPostId: string, postedAt: Date, over: Record<string, unknown> = {}) {
  return {
    id: `life-${account}-${platformPostId}`, connectedAccountId: account, platform: "TIKTOK",
    platformPostId, permalinkUrl: null, unifiedVideoLink: null, scheduledPostTarget: null,
    facebookCrosspostTarget: null, postedAt, ...over,
  };
}

function lifetimeRows() {
  return [
    ...Array.from({ length: 3 }, (_, i) => lifetimeRow("acc-a", `a-${i}`, at(1))),
    ...Array.from({ length: 6 }, (_, i) => lifetimeRow("acc-b", `b-${i}`, at(40))),
  ];
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  // vi.clearAllMocks() clears call history but does NOT drain queued *Once
  // values. A digest/fan-out test whose creator-name lookup never runs (an
  // all-cooldown re-run, or every recipient opted out) leaves an unconsumed
  // `user.findMany.mockResolvedValueOnce([creator-a, creator-b])` in the
  // queue; under a shuffled run order that stale Once would then fire as the
  // NEXT test's orgs query, surfacing the two creator rows as PHANTOM ORGS
  // (summary.orgs=2). Fully reset user.findMany so its once-queue can never
  // leak across tests — every test re-stubs it before use.
  mockPrisma.user.findMany.mockReset();
  mockPrisma.platformPost.findMany.mockReset();
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);
  mockPrisma.creatorTrendAlert.create.mockResolvedValue({});
  // The executor's guarded update matches nothing on a fresh store, so the
  // first run falls through to create per candidate.
  mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
  // Digest team fan-out: default to no team members (org-account-only).
  mockPrisma.brandTeamMember.findMany.mockResolvedValue([]);
});

describe("evaluateAllCreatorTrends · fixture evaluation", () => {
  it("writes exactly the fired alerts (surge for A, dormant for B)", async () => {
    stubOrg("BRAND");
    const summary = await evaluateAllCreatorTrends(NOW);

    expect(summary.orgs).toBe(1);
    expect(summary.creators).toBe(2);
    expect(summary.upserted).toBe(2);
    expect(summary.errors).toBe(0);

    const types = mockPrisma.creatorTrendAlert.create.mock.calls.map(
      (c) => c[0].data.alertType + ":" + c[0].data.creatorId,
    );
    expect(types).toContain("MOMENTUM_SURGE:creator-a");
    expect(types).toContain("GOING_DORMANT:creator-b");
    expect(types).toHaveLength(2);
  });

  it("re-running within the same UTC day performs ZERO additional writes", async () => {
    stubOrg("BRAND");
    await evaluateAllCreatorTrends(NOW);
    const firstRunCreates = mockPrisma.creatorTrendAlert.create.mock.calls.map(
      (c) => c[0],
    );
    expect(firstRunCreates).toHaveLength(2);
    const firstRunUpdateCalls =
      mockPrisma.creatorTrendAlert.updateMany.mock.calls.length;

    // Second run sees the rows the first run wrote (cooldowns now in the future).
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue(
      firstRunCreates.map((u, i) => ({
        id: `row-${i}`,
        creatorId: u.data.creatorId,
        alertType: u.data.alertType,
        period: u.data.period,
        cooldownUntil: u.data.cooldownUntil,
        dismissedAt: null,
      })),
    );
    const second = await evaluateAllCreatorTrends(NOW);

    expect(second.upserted).toBe(0);
    expect(second.skippedInCooldown).toBe(2);
    // No new writes of any kind — the stored row set is unchanged.
    expect(mockPrisma.creatorTrendAlert.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenCalledTimes(
      firstRunUpdateCalls,
    );
  });
});

describe("evaluateAllCreatorTrends · lens scoping", () => {
  // `id` is post IDENTITY (money-free) — required so BREAKOUT_POST can key
  // each breakout post's alert row separately. Still no pay-snapshot column.
  const MONEY_FREE_SELECT_KEYS = [
    "id", "connectedAccountId", "connectedAccount", "platformPostId", "platform",
    "permalinkUrl", "mediaType", "unifiedVideoLink", "scheduledPostTarget",
    "facebookCrosspostTarget", "viewCount", "likeCount", "commentCount",
    "shareCount", "savedCount", "postedAt",
  ].sort();

  it("BRAND lens pins campaign.brandId AND markedIrrelevantAt: null", async () => {
    stubOrg("BRAND");
    await evaluateAllCreatorTrends(NOW);

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount.campaign).toEqual({ brandId: "org-1" });
    expect(arg.where.markedIrrelevantAt).toBeNull();
    // Account universe + lifetime counts carry the same lens.
    const accountsArg = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(accountsArg.where.campaign).toEqual({ brandId: "org-1" });
    const lifetimeArg = mockPrisma.platformPost.findMany.mock.calls[1][0];
    expect(lifetimeArg.where.markedIrrelevantAt).toBeNull();
  });

  it("COMMUNITY lens scans ALL member content (no campaign scope, keeps marked-irrelevant)", async () => {
    stubOrg("COMMUNITY");
    await evaluateAllCreatorTrends(NOW);

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount).not.toHaveProperty("campaign");
    expect(arg.where).not.toHaveProperty("markedIrrelevantAt");
    const accountsArg = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(accountsArg.where).not.toHaveProperty("campaign");
    const lifetimeArg = mockPrisma.platformPost.findMany.mock.calls[1][0];
    expect(lifetimeArg.where).not.toHaveProperty("markedIrrelevantAt");
  });

  it("selects ONLY money-free columns on both lenses (no pay snapshots)", async () => {
    for (const lens of ["BRAND", "COMMUNITY"] as const) {
      vi.clearAllMocks();
      mockPrisma.creatorTrendAlert.create.mockResolvedValue({});
      mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.brandTeamMember.findMany.mockResolvedValue([]);
      stubOrg(lens);
      await evaluateAllCreatorTrends(NOW);

      const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
      expect(Object.keys(arg.select).sort()).toEqual(MONEY_FREE_SELECT_KEYS);
      expect(arg.select.connectedAccount).toEqual({
        select: { userId: true, campaignId: true },
      });
    }
  });

  it("evaluates the windowed scan from utcDaysAgo(34)", async () => {
    stubOrg("BRAND");
    await evaluateAllCreatorTrends(NOW);
    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt).toEqual({ gte: utcDaysAgo(34, NOW) });
  });
});

describe("evaluateAllCreatorTrends · fail-soft", () => {
  it("a failing org never blocks the rest; a SystemAlert is filed", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "org-bad", orgType: "BRAND" },
      { id: "org-good", orgType: "BRAND" },
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc-a", userId: "creator-a" },
    ]);
    // org-bad's scan throws; org-good's scan and lifetime read succeed.
    mockPrisma.platformPost.findMany
      .mockImplementation(() => Promise.resolve(lifetimeRows()))
      .mockRejectedValueOnce(new Error("scan exploded"))
      .mockResolvedValueOnce([
        videoRow("post-prior", 8, 50), videoRow("post-recent", 1, 100),
      ]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([
      { platformPostId: "post-prior", views: 50 },
    ]);
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);

    const summary = await evaluateAllCreatorTrends(NOW);

    expect(summary.errors).toBe(1);
    expect(summary.upserted).toBe(1); // org-good's surge still landed
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "ERROR",
      source: "cron/creator-trend-alerts",
      code: "WORKER_UNHANDLED_ERROR",
    });
    expect(mockRecordAlert.mock.calls[0][0].message).toContain("org-bad");
  });

  it("an org with no members performs no post scans", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "org-empty", orgType: "BRAND" },
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const summary = await evaluateAllCreatorTrends(NOW);
    expect(summary).toMatchObject({ orgs: 1, creators: 0, upserted: 0, errors: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.create).not.toHaveBeenCalled();
  });
});

describe("evaluateAllCreatorTrends · org digest email", () => {
  /**
   * stubOrg + an org row WITH email/name (digest opt-in by default), and a
   * creator-names lookup.
   */
  function stubOrgWithEmail(
    orgType: "BRAND" | "COMMUNITY",
    emailOnCreatorAlerts = true,
  ) {
    stubOrg(orgType);
    // FULL reset of SHARED mocks before queuing: vi.clearAllMocks() does NOT
    // drain once-value queues, so an unconsumed Once from a prior test (a
    // digest that never ran) would leak into this test's orgs query as
    // phantom orgs.
    mockEnqueueEmail.mockReset();
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
    mockPrisma.user.findMany.mockReset();
    // user.findMany is called twice: (1) the orgs query, (2) the digest's
    // creator-name lookup.
    mockPrisma.user.findMany
      .mockResolvedValue([])
      .mockResolvedValueOnce([
        {
          id: "org-1",
          orgType,
          email: "owner@acme.com",
          name: "Acme",
          emailOnCreatorAlerts,
        },
      ])
      .mockResolvedValueOnce([
        { id: "creator-a", name: "Alice", email: "a@x.com" },
        { id: "creator-b", name: null, email: "b@x.com" },
      ]);
  }

  it("enqueues ONE digest to the org email listing the fired alerts", async () => {
    stubOrgWithEmail("BRAND");
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.to).toBe("owner@acme.com");
    expect(arg.messageKey).toBe(
      "creator-trend-digest:org-1:2026-06-10:owner@acme.com",
    );
    expect(arg.subject).toContain("2 creator alerts");
    // Surge (Alice) is a win; dormant (creator-b, name-falls-back-to-email)
    // needs attention; the CTA links to the BRAND alerts page.
    expect(arg.html).toContain("Alice");
    expect(arg.html).toContain("b@x.com");
    expect(arg.html).toContain("/brand/alerts");
  });

  it("links the COMMUNITY alerts page on the community lens", async () => {
    stubOrgWithEmail("COMMUNITY");
    await evaluateAllCreatorTrends(NOW);
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    expect(mockEnqueueEmail.mock.calls[0][0].html).toContain(
      "/community/alerts",
    );
  });

  it("sends NOTHING when no alerts fired (cooldown-skipped re-run)", async () => {
    stubOrgWithEmail("BRAND");
    // Every candidate's row is inside cooldown → zero writes → zero fired.
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
      {
        id: "row-a",
        creatorId: "creator-a",
        alertType: "MOMENTUM_SURGE",
        period: "7d",
        cooldownUntil: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        dismissedAt: null,
      },
      {
        id: "row-b",
        creatorId: "creator-b",
        alertType: "GOING_DORMANT",
        period: "30d",
        cooldownUntil: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        dismissedAt: null,
      },
    ]);

    const summary = await evaluateAllCreatorTrends(NOW);
    expect(summary.upserted).toBe(0);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("digest failure is fail-soft — alerts still persist, run completes", async () => {
    stubOrgWithEmail("BRAND");
    mockEnqueueEmail.mockRejectedValue(new Error("smtp down"));

    const summary = await evaluateAllCreatorTrends(NOW);
    expect(summary.upserted).toBe(2); // both alerts landed despite the email
    expect(summary.errors).toBe(0); // email is best-effort, not an eval error
  });
});

describe("evaluateAllCreatorTrends · digest TEAM fan-out", () => {
  /** Same fixture as the digest block, factored for the fan-out cases. */
  function stubFanout(
    orgType: "BRAND" | "COMMUNITY",
    {
      orgOptedIn = true,
      teamEmails = [] as string[],
    }: { orgOptedIn?: boolean; teamEmails?: string[] } = {},
  ) {
    stubOrg(orgType);
    mockEnqueueEmail.mockReset();
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
    mockPrisma.user.findMany.mockReset();
    mockPrisma.user.findMany
      .mockResolvedValue([])
      .mockResolvedValueOnce([
        {
          id: "org-1",
          orgType,
          email: "owner@acme.com",
          name: "Acme",
          emailOnCreatorAlerts: orgOptedIn,
        },
      ])
      .mockResolvedValueOnce([
        { id: "creator-a", name: "Alice", email: "a@x.com" },
        { id: "creator-b", name: null, email: "b@x.com" },
      ]);
    // The DB applies { emailOnCreatorAlerts: true } in the where clause, so
    // the mock returns only the OPTED-IN members (the toggled-off one never
    // loads). The where-clause pin is asserted separately below.
    mockPrisma.brandTeamMember.findMany.mockResolvedValue(
      teamEmails.map((email) => ({ user: { email } })),
    );
  }

  it("fans out to the org account + every OPTED-IN member with per-recipient keys (owner + 2 members, one toggled off → exactly 2 enqueues)", async () => {
    // Two members exist; one has emailOnCreatorAlerts=false, so the filtered
    // query returns only coach-1. Owner is opted in → 2 recipients total.
    stubFanout("BRAND", { teamEmails: ["Coach-1@Team.com"] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    const args = mockEnqueueEmail.mock.calls.map((c) => c[0]);
    expect(args.map((a) => a.to)).toEqual([
      "owner@acme.com",
      "Coach-1@Team.com",
    ]);
    // Per-recipient messageKeys on the NORMALISED email — each recipient
    // dedupes independently per UTC day.
    expect(args.map((a) => a.messageKey)).toEqual([
      "creator-trend-digest:org-1:2026-06-10:owner@acme.com",
      "creator-trend-digest:org-1:2026-06-10:coach-1@team.com",
    ]);
    // Same fired-alerts content for every recipient.
    expect(args[1].subject).toBe(args[0].subject);
    expect(args[1].html).toBe(args[0].html);
  });

  it("pins the member query to THIS org and the opt-in toggle (a member of another org can never be included)", async () => {
    stubFanout("BRAND", { teamEmails: ["coach@team.com"] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockPrisma.brandTeamMember.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.brandTeamMember.findMany.mock.calls[0][0]).toEqual({
      where: { brandId: "org-1", emailOnCreatorAlerts: true },
      select: { user: { select: { email: true } } },
    });
  });

  it("skips the org account email when User.emailOnCreatorAlerts is off (members still get theirs)", async () => {
    stubFanout("BRAND", { orgOptedIn: false, teamEmails: ["coach@team.com"] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    expect(mockEnqueueEmail.mock.calls[0][0].to).toBe("coach@team.com");
    expect(mockEnqueueEmail.mock.calls[0][0].messageKey).toBe(
      "creator-trend-digest:org-1:2026-06-10:coach@team.com",
    );
  });

  it("fans out for orgType COMMUNITY too (BrandTeamMember is keyed on the community id)", async () => {
    stubFanout("COMMUNITY", { teamEmails: ["leader@club.com"] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    const args = mockEnqueueEmail.mock.calls.map((c) => c[0]);
    expect(args.map((a) => a.to)).toEqual(["owner@acme.com", "leader@club.com"]);
    for (const a of args) expect(a.html).toContain("/community/alerts");
  });

  it("dedupes a member who shares the org email (case-insensitive)", async () => {
    stubFanout("BRAND", { teamEmails: ["Owner@Acme.com"] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    expect(mockEnqueueEmail.mock.calls[0][0].to).toBe("owner@acme.com");
  });

  it("one rejecting recipient never blocks the others (per-recipient fail-soft) nor the cron", async () => {
    stubFanout("BRAND", { teamEmails: ["coach@team.com"] });
    mockEnqueueEmail
      .mockRejectedValueOnce(new Error("outbox insert exploded"))
      .mockResolvedValueOnce({ outboxId: "ob-2", deduped: false });

    const summary = await evaluateAllCreatorTrends(NOW);

    // Both recipients were ATTEMPTED — the second still landed.
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    expect(mockEnqueueEmail.mock.calls[1][0].to).toBe("coach@team.com");
    // And the run itself is untouched: alerts persisted, no eval errors.
    expect(summary.upserted).toBe(2);
    expect(summary.errors).toBe(0);
  });

  it("skips ALL digest work (creator-name lookup included) when every recipient is opted out", async () => {
    stubFanout("BRAND", { orgOptedIn: false, teamEmails: [] });
    await evaluateAllCreatorTrends(NOW);

    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // user.findMany ran ONCE (the orgs query) — no creator-name lookup.
    expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(1);
  });
});

describe("evaluateAllCreatorTrends · alertsEnabled master toggle (org selection)", () => {
  /**
   * A FAITHFUL mock of the orgs query — actually filters a fixture list by
   * the `where` clause the way Postgres/Prisma would, instead of ignoring
   * `where` and returning a fixed row (as stubOrg/stubFanout above do). This
   * is what proves the EFFECT of `alertsEnabled: true` in the where clause,
   * not just that the where clause has the right shape.
   */
  function stubFaithfulOrgsQuery(
    orgs: Array<{
      id: string;
      orgType: "BRAND" | "COMMUNITY";
      email: string;
      name: string;
      emailOnCreatorAlerts: boolean;
      alertsEnabled: boolean;
    }>,
  ) {
    mockPrisma.user.findMany.mockImplementation((args: unknown) => {
      const where = (args as { where?: Record<string, unknown> } | undefined)
        ?.where;
      // The orgs query (role: "BRAND", alertsEnabled: true) vs. the digest's
      // creator-name lookup (id: { in: [...] }) — branch on shape so this one
      // mock implementation can safely serve BOTH call sites.
      if (where && "role" in where) {
        return Promise.resolve(
          orgs.filter(
            (o) => o.orgType /* role BRAND-row check is implicit in fixture */,
          ).filter((o) => where.alertsEnabled !== true || o.alertsEnabled === true),
        );
      }
      return Promise.resolve([]); // no digest fan-out in this describe block
    });
  }

  it("EXCLUDES an alertsEnabled:false org entirely — never queries its members (so its digest/Discord-ping can never fire)", async () => {
    stubFaithfulOrgsQuery([
      {
        id: "org-enabled",
        orgType: "BRAND",
        email: "owner@enabled.com",
        name: "Enabled Co",
        emailOnCreatorAlerts: true,
        alertsEnabled: true,
      },
      {
        id: "org-disabled",
        orgType: "BRAND",
        email: "owner@disabled.com",
        name: "Disabled Co",
        emailOnCreatorAlerts: true,
        alertsEnabled: false,
      },
    ]);
    // Both orgs would otherwise have no members (fast early-return) — the
    // point of this test is that org-disabled's membership query never runs
    // AT ALL, not what it would have returned.
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const summary = await evaluateAllCreatorTrends(NOW);

    // Only the enabled org was selected.
    expect(summary.orgs).toBe(1);
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "org-enabled" } }),
    );
    // MUTATION-CATCHING: if the `alertsEnabled: true` filter were dropped
    // from the where clause, the faithful mock would return BOTH orgs and
    // this call (and therefore any digest/ping downstream of it) WOULD fire
    // for org-disabled.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "org-disabled" } }),
    );
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("passes alertsEnabled: true in the orgs query where clause", async () => {
    stubFaithfulOrgsQuery([
      {
        id: "org-enabled",
        orgType: "BRAND",
        email: "owner@enabled.com",
        name: "Enabled Co",
        emailOnCreatorAlerts: true,
        alertsEnabled: true,
      },
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    await evaluateAllCreatorTrends(NOW);

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ role: "BRAND", alertsEnabled: true }),
      }),
    );
  });
});

describe("shouldRunCreatorTrendAlerts", () => {
  it("waits for the sync, runs once today, and falls back at 14 UTC", () => {
    const yesterday = "2026-11-04T08:00:00Z";
    const today = "2026-11-05T09:00:00Z";
    expect(shouldRunCreatorTrendAlerts({
      now: new Date("2026-11-05T08:15:00Z"), ownLastOkAt: yesterday, viewSyncLastRunAt: yesterday,
    })).toBe(false);
    expect(shouldRunCreatorTrendAlerts({
      now: new Date("2026-11-05T09:15:00Z"), ownLastOkAt: yesterday, viewSyncLastRunAt: today,
    })).toBe(true);
    expect(shouldRunCreatorTrendAlerts({
      now: new Date("2026-11-05T10:15:00Z"), ownLastOkAt: "2026-11-05T09:16:00Z", viewSyncLastRunAt: today,
    })).toBe(false);
    expect(shouldRunCreatorTrendAlerts({
      now: new Date("2026-11-05T14:15:00Z"), ownLastOkAt: yesterday, viewSyncLastRunAt: yesterday,
    })).toBe(true);
    expect(shouldRunCreatorTrendAlerts({
      now: new Date("2026-11-05T14:15:00Z"), ownLastOkAt: today, viewSyncLastRunAt: null,
    })).toBe(false);
  });

  it("handles missing, invalid and future heartbeats across the UTC day boundary", () => {
    const now = new Date("2026-11-05T08:15:00Z");
    for (const value of [null, "invalid", "2026-11-06T00:00:00Z", "2026-11-05T09:00:00Z"]) {
      expect(shouldRunCreatorTrendAlerts({ now, ownLastOkAt: null, viewSyncLastRunAt: value })).toBe(false);
    }
    expect(shouldRunCreatorTrendAlerts({ now, ownLastOkAt: "2026-11-04T23:59:59Z", viewSyncLastRunAt: "2026-11-05T00:00:00Z" })).toBe(true);
  });
});

describe("shouldRunAfterViewSync", () => {
  const now = new Date("2026-11-05T09:30:00Z");
  function stubHeartbeats(own: object | null, viewSync: object | null) {
    mockReadHeartbeat.mockReset();
    mockReadHeartbeat.mockImplementation((service: string) =>
      Promise.resolve(service === "auto-refresh-views" ? viewSync : own),
    );
  }

  it("runs the email cron after today's sync and reads its OWN heartbeat", async () => {
    stubHeartbeats(null, { status: "ok", lastRunAt: "2026-11-05T08:40:00Z", message: "5 users, 9 posts synced, 0 errors" });
    expect(await shouldRunAfterViewSync("creator-performance-emails", now)).toBe(true);
    expect(mockReadHeartbeat.mock.calls.map((c) => c[0]).sort())
      .toEqual(["auto-refresh-views", "creator-performance-emails"]);
  });

  it("skips after an ok run today, but retries after a thrown (error) run", async () => {
    const sync = { status: "ok", lastRunAt: "2026-11-05T08:40:00Z", message: "done" };
    stubHeartbeats({ status: "ok", lastRunAt: "2026-11-05T08:45:00Z" }, sync);
    expect(await shouldRunAfterViewSync("creator-trend-alerts", now)).toBe(false);
    stubHeartbeats({ status: "error", lastRunAt: "2026-11-05T08:45:00Z" }, sync);
    expect(await shouldRunAfterViewSync("creator-trend-alerts", now)).toBe(true);
  });

  it("does not count a settings-load failure as today's sync (an errored completed pass still counts)", async () => {
    stubHeartbeats(null, { status: "error", lastRunAt: "2026-11-05T08:40:00Z", message: "settings-load-failed: db down" });
    expect(await shouldRunAfterViewSync("creator-trend-alerts", now)).toBe(false);
    stubHeartbeats(null, { status: "error", lastRunAt: "2026-11-05T08:40:00Z", message: "Completed with errors: 5 users, 9 posts synced, 2 errors" });
    expect(await shouldRunAfterViewSync("creator-trend-alerts", now)).toBe(true);
  });
});

describe("video identity and same-age views", () => {
  function stubVideos(posts: ReturnType<typeof videoRow>[], snapshots: { platformPostId: string; views: number }[] = [], lifetime = lifetimeRows()) {
    stubOrg("COMMUNITY");
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "creator-a" }]);
    mockPrisma.platformPost.findMany.mockImplementation((args) =>
      Promise.resolve(args.select.mediaType ? posts : lifetime),
    );
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue(snapshots);
  }

  function firedTypes() {
    return mockPrisma.creatorTrendAlert.create.mock.calls.map(c => c[0].data.alertType);
  }

  it("treats IG 100 + TikTok 900 + FB 2000 as one 2000-view video, below a 3x breakout", async () => {
    const baseline = Array.from({ length: 5 }, (_, i) => videoRow(`baseline-${i}`, 20, 1000));
    const shared = { unifiedVideoLink: { unifiedVideoId: "one-video" } };
    const aggregate = vi.spyOn(trendEvaluator, "computeCreatorAggregates");
    stubVideos([
      ...baseline,
      videoRow("ig", 1, 100, { ...shared, platform: "INSTAGRAM" }),
      videoRow("tt", 1, 900, shared),
      videoRow("fb", 1, 2000, { ...shared, platform: "FACEBOOK" }),
    ], [], [
      ...lifetimeRows(),
      lifetimeRow("acc-a", "extra-1", at(1)),
      lifetimeRow("acc-a", "extra-2", at(1)),
    ]);
    await evaluateAllCreatorTrends(NOW);
    expect(aggregate.mock.calls[0][1]).toHaveLength(6);
    expect(aggregate.mock.calls[0][1].find(p => p.postId === "fb")).toMatchObject({
      viewCount: 2000, postedAt: at(1),
    });
    expect(firedTypes()).not.toContain("BREAKOUT_POST");
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.mediaType.in).toEqual(["VIDEO", "REELS", "REEL"]);
  });

  it("counts twin account copies of one TikTok post once and ignores non-video rows", async () => {
    stubVideos([
      videoRow("prior", 8, 1000),
      videoRow("twin-a", 1, 1000, { platformPostId: "same-tiktok" }),
      videoRow("twin-b", 1, 2000, { platformPostId: "same-tiktok", connectedAccountId: "acc-twin" }),
      videoRow("image", 1, 100000, { mediaType: "IMAGE" }),
    ], [{ platformPostId: "prior", views: 1000 }]);
    await evaluateAllCreatorTrends(NOW);
    const surge = mockPrisma.creatorTrendAlert.create.mock.calls.find(c => c[0].data.alertType === "MOMENTUM_SURGE");
    expect(surge?.[0].data.context).toMatchObject({ recentViews: 2000, priorViews: 1000 });
    expect(firedTypes()).not.toContain("BREAKOUT_POST");
  });

  it("uses the best prior copy snapshot (30000), not today's lifetime 60000", async () => {
    const shared = { unifiedVideoLink: { unifiedVideoId: "prior-video" } };
    stubVideos([
      videoRow("prior-tt", 8, 50000, shared),
      videoRow("prior-fb", 8, 60000, { ...shared, platform: "FACEBOOK" }),
      videoRow("recent", 1, 28000),
    ], [{ platformPostId: "prior-tt", views: 20000 }, { platformPostId: "prior-fb", views: 30000 }]);
    await evaluateAllCreatorTrends(NOW);
    expect(firedTypes()).not.toContain("MOMENTUM_DECLINE");
    expect(firedTypes()).not.toContain("AVG_VIEWS_DECLINE");
    expect(mockPrisma.postViewSnapshot.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.postViewSnapshot.findMany.mock.calls[0][0]).toEqual({
      where: {
        platformPostId: { in: ["prior-fb", "prior-tt"] },
        // Bounded: the in-memory distinct never reads a post's whole history.
        capturedAt: { gte: new Date(NOW.getTime() - 15 * 86400000), lte: new Date(NOW.getTime() - 7 * 86400000) },
      },
      orderBy: [{ platformPostId: "asc" }, { capturedAt: "desc" }],
      distinct: ["platformPostId"], select: { platformPostId: true, views: true },
    });
  });

  it("dismisses recovered cadence and dormancy rows through the guarded write", async () => {
    stubVideos([videoRow("recent", 1, 100)]);
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
      { id: "cadence", creatorId: "creator-a", alertType: "CADENCE_COLLAPSE", period: "7d", cooldownUntil: at(-1), dismissedAt: null },
      { id: "dormant", creatorId: "creator-a", alertType: "GOING_DORMANT", period: "30d", cooldownUntil: at(-1), dismissedAt: null },
      { id: "dismissed", creatorId: "creator-a", alertType: "CADENCE_COLLAPSE", period: "7d", cooldownUntil: at(-1), dismissedAt: at(1) },
    ]);
    await evaluateAllCreatorTrends(NOW);
    // cooldownUntil = now too, so a real relapse inside the old cooldown fires.
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["cadence", "dormant"] }, brandId: "org-1", dismissedAt: null },
      data: { dismissedAt: NOW, cooldownUntil: NOW },
    });
  });

  it("never reads a creator with no live account in the lens as recovered", async () => {
    stubVideos([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]); // all disconnected / off the deal
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
      { id: "dormant", creatorId: "creator-a", alertType: "GOING_DORMANT", period: "30d", cooldownUntil: at(-1), dismissedAt: null },
      { id: "cadence", creatorId: "creator-a", alertType: "CADENCE_COLLAPSE", period: "7d", cooldownUntil: at(-1), dismissedAt: null },
    ]);
    await evaluateAllCreatorTrends(NOW);
    expect(mockPrisma.creatorTrendAlert.updateMany.mock.calls.some((c) => c[0].where.id)).toBe(false);
  });

  it("keeps ONE breakout alert when the video's best copy flips (IG -> TikTok)", async () => {
    const baseline = Array.from({ length: 10 }, (_, i) => videoRow(`base-${i}`, 10 + i, 200));
    const shared = { scheduledPostTarget: { scheduledPostId: "sp-1" } };
    // Yesterday's run keyed the alert on the Instagram copy; today TikTok leads.
    stubVideos([
      ...baseline,
      videoRow("ig", 1, 3100, { ...shared, platform: "INSTAGRAM", platformPostId: "ig-1" }),
      videoRow("tt", 1, 5000, shared),
    ], [], Array.from({ length: 12 }, (_, i) => lifetimeRow("acc-a", `life-${i}`, at(1))));
    const existing = (cooldownUntil: Date) => [{
      id: "breakout-ig", creatorId: "creator-a", alertType: "BREAKOUT_POST", period: "7d#ig",
      cooldownUntil, dismissedAt: null, createdAt: NOW,
    }];
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue(existing(at(-3)));
    await evaluateAllCreatorTrends(NOW);
    expect(firedTypes()).not.toContain("BREAKOUT_POST");

    // Out of cooldown: the re-fire updates the SAME row (its period kept).
    mockPrisma.creatorTrendAlert.create.mockClear();
    mockPrisma.creatorTrendAlert.updateMany.mockClear();
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue(existing(at(2)));
    await evaluateAllCreatorTrends(NOW);
    const breakoutUpdate = mockPrisma.creatorTrendAlert.updateMany.mock.calls
      .find((c) => c[0].where.alertType === "BREAKOUT_POST");
    expect(breakoutUpdate?.[0].where.period).toBe("7d#ig");
    // Its guard matched nothing (a racing dismiss): no second row is created.
    expect(firedTypes()).not.toContain("BREAKOUT_POST");
  });

  it("dismisses pre-cutover per-row breakouts keyed on a non-representative copy", async () => {
    const shared = { scheduledPostTarget: { scheduledPostId: "sp-1" } };
    stubVideos([
      videoRow("ig", 9, 3000, { ...shared, platform: "INSTAGRAM", platformPostId: "ig-1" }),
      videoRow("fb", 9, 800, { ...shared, platform: "FACEBOOK", platformPostId: "fb-1" }),
    ]);
    const before = new Date("2026-11-04T05:30:00Z");
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
      { id: "fb-copy", creatorId: "creator-a", alertType: "BREAKOUT_POST", period: "7d#fb", cooldownUntil: at(-3), dismissedAt: null, createdAt: before },
      { id: "ig-rep", creatorId: "creator-a", alertType: "BREAKOUT_POST", period: "7d#ig", cooldownUntil: at(-3), dismissedAt: null, createdAt: before },
    ]);
    await evaluateAllCreatorTrends(NOW);
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["fb-copy"] }, brandId: "org-1", dismissedAt: null },
      data: { dismissedAt: NOW },
    });
  });

  it("counts lifetime videos distinctly across platforms and twin accounts", async () => {
    stubOrg("COMMUNITY");
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "creator-a" }]);
    // 2 videos x 3 platforms, joined ONLY by their scheduled post (no unified
    // link): 6 rows, 2 videos, under the >= 5 lifetime guard.
    const copies = Array.from({ length: 6 }, (_, i) => lifetimeRow("acc-a", `copy-${i}`, at(40), {
      platform: ["TIKTOK", "INSTAGRAM", "FACEBOOK"][i % 3],
      scheduledPostTarget: { scheduledPostId: `sp-${i < 3 ? 1 : 2}` },
    }));
    mockPrisma.platformPost.findMany.mockImplementation(args => Promise.resolve(args.select.mediaType ? [] : copies));
    await evaluateAllCreatorTrends(NOW);
    expect(firedTypes()).not.toContain("GOING_DORMANT");
    expect(mockPrisma.platformPost.findMany.mock.calls[1][0].where.mediaType.in).toEqual(["VIDEO", "REELS", "REEL"]);
  });
});

it("does not clear cadence alerts for a creator whose evaluation fails", async () => {
  stubOrg("COMMUNITY");
  vi.spyOn(trendEvaluator, "evaluateCreatorTrends").mockImplementationOnce(() => { throw new Error("bad creator"); });
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
    { id: "cadence", creatorId: "creator-a", alertType: "CADENCE_COLLAPSE", period: "7d", cooldownUntil: at(-1), dismissedAt: null },
  ]);
  const summary = await evaluateAllCreatorTrends(NOW);
  expect(summary.errors).toBe(1);
  expect(mockPrisma.creatorTrendAlert.updateMany.mock.calls.some(c => c[0].where.id)).toBe(false);
});
