/**
 * Tests for the daily creator-trend evaluation cron body (§9.3):
 *   - idempotent same-UTC-day re-runs (second run = zero writes),
 *   - org-level fail-soft (one org's failure never blocks the rest; a
 *     SystemAlert is filed under cron/creator-trend-alerts),
 *   - lens scoping: the BRAND lens pins `campaign: { brandId }` (the
 *     cross-brand leak guard) + `markedIrrelevantAt: null`; the COMMUNITY
 *     lens scans ALL member content with neither filter,
 *   - the money-free invariant: the PlatformPost select carries ONLY
 *     id/views/likes/comments/postedAt — never a pay-snapshot column.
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
  platformPost: { findMany: vi.fn(), groupBy: vi.fn() },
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

import { evaluateAllCreatorTrends } from "@/worker/creator-trend-alerts";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";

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
  mockPrisma.platformPost.findMany.mockResolvedValue([
    {
      id: "post-prior",
      viewCount: 50,
      likeCount: 0,
      commentCount: 0,
      postedAt: at(8),
      connectedAccount: { userId: "creator-a" },
    },
    {
      id: "post-recent",
      viewCount: 100,
      likeCount: 0,
      commentCount: 0,
      postedAt: at(1),
      connectedAccount: { userId: "creator-a" },
    },
  ]);
  mockPrisma.platformPost.groupBy.mockResolvedValue([
    { connectedAccountId: "acc-a", _count: { _all: 3 }, _max: { postedAt: at(1) } },
    { connectedAccountId: "acc-b", _count: { _all: 6 }, _max: { postedAt: at(40) } },
  ]);
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
}

beforeEach(() => {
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
    "id",
    "viewCount",
    "likeCount",
    "commentCount",
    "postedAt",
    "connectedAccount",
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
    const groupByArg = mockPrisma.platformPost.groupBy.mock.calls[0][0];
    expect(groupByArg.where.markedIrrelevantAt).toBeNull();
  });

  it("COMMUNITY lens scans ALL member content (no campaign scope, keeps marked-irrelevant)", async () => {
    stubOrg("COMMUNITY");
    await evaluateAllCreatorTrends(NOW);

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount).not.toHaveProperty("campaign");
    expect(arg.where).not.toHaveProperty("markedIrrelevantAt");
    const accountsArg = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(accountsArg.where).not.toHaveProperty("campaign");
    const groupByArg = mockPrisma.platformPost.groupBy.mock.calls[0][0];
    expect(groupByArg.where).not.toHaveProperty("markedIrrelevantAt");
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
        select: { userId: true },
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
    // org-bad's scan throws; org-good's succeeds with a surge fixture.
    mockPrisma.platformPost.findMany
      .mockRejectedValueOnce(new Error("scan exploded"))
      .mockResolvedValueOnce([
        {
          id: "post-prior",
          viewCount: 50,
          likeCount: 0,
          commentCount: 0,
          postedAt: at(8),
          connectedAccount: { userId: "creator-a" },
        },
        {
          id: "post-recent",
          viewCount: 100,
          likeCount: 0,
          commentCount: 0,
          postedAt: at(1),
          connectedAccount: { userId: "creator-a" },
        },
      ]);
    mockPrisma.platformPost.groupBy.mockResolvedValue([
      { connectedAccountId: "acc-a", _count: { _all: 3 }, _max: { postedAt: at(1) } },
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
