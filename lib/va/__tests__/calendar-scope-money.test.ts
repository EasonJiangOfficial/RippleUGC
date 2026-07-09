/**
 * lib/va/__tests__/calendar-scope-money.test.ts — ADVERSARIAL end-to-end tests
 * for the VA calendar feed (Increment 7 / §4b), area = ics-scope-money.
 *
 * Unlike calendar.test.ts (which MOCKS `resolveVaCreatorIds` + `getVaWarmupEvents`
 * and therefore never exercises the real IDOR guard), this file mocks ONLY the
 * Prisma client (plus the next-auth import chain that `lib/va/auth` pulls in) and
 * runs the REAL `resolveVaCreatorIds` + REAL `getVaWarmupEvents` +
 * `buildWarmupIcs`. The mocked `vaWarmupTask.findMany` faithfully honors the
 * WHERE clause (vaUserId + scheduledPost.userId ∈ creatorIds + rolling window),
 * so a scope bug in `buildWarmupIcs` produces an OBSERVABLY wrong feed.
 *
 * COVERAGE:
 *  - IDOR: VA-A's feed contains ONLY VA-A-assigned, in-org, in-window warmups.
 *    A task mis-stamped to VA-A but owned by an UNASSIGNED creator (cB) is
 *    excluded by the creatorId scope; another VA's task is excluded by vaUserId;
 *    an out-of-window task is excluded by the rolling window.
 *  - null (→ 404) for a non-VA vs. a VALID EMPTY calendar for a VA with zero
 *    assignments — the two must NOT collapse to the same behavior.
 *  - MONEY-FREE: even when the DB row carries cpm/payPerPost/stripe/follower/
 *    accessToken, NONE leak into the ICS, and there is no "$".
 *  - RFC 5545: balanced VCALENDAR/VEVENT, required props, per-post span
 *    [min windowStart, max windowEnd], stable per-post UID (re-subscribe updates).
 *  - Escaping: a comma/semicolon/newline in vpnRegion or a handle is escaped so
 *    the DESCRIPTION stays ONE logical line (no VEVENT corruption).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  brandTeamMember: { findFirst: vi.fn() },
  vaAssignment: { findMany: vi.fn() },
  vaWarmupTask: { findMany: vi.fn() },
  vaProfile: { findUnique: vi.fn() },
}));

// Real `resolveVaCreatorIds` (lib/va/auth) only touches Prisma; stub the
// session import chain it pulls in at module load so the REAL resolver runs.
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: vi.fn(),
}));

import { buildWarmupIcs } from "@/lib/va/calendar";

// ---------------------------------------------------------------------------
// Test data model + Prisma fakes that ENFORCE the scope (so a bug is visible).
// ---------------------------------------------------------------------------

interface Membership {
  userId: string;
  role: string;
  brandId: string;
}
interface Assignment {
  vaUserId: string;
  creatorUserId: string;
  vpnRegion: string | null;
}
interface SeedTask {
  vaUserId: string;
  id: string;
  postId: string;
  creatorId: string;
  kind?: "PRE" | "POST";
  windowStart: Date;
  windowEnd: Date;
  scheduledAt?: Date;
  creatorName?: string | null;
  brandName?: string | null;
  handles?: { platform: string; username: string }[];
  /** Smuggle money/secret columns onto the returned row to prove leak-proofing. */
  money?: boolean;
}

/** A fixed instant inside 2026-07-08 (UTC), so the 14-day window is deterministic. */
const FROM = new Date("2026-07-08T12:00:00.000Z");
/** Any instant in the rolling window [2026-07-08T00:00Z, 2026-07-22T00:00Z). */
function inWindow(iso: string): Date {
  return new Date(iso);
}

/** Build the nested row shape `loadWarmupRows` selects (plus money pollution). */
function taskRow(t: SeedTask) {
  const campaign: Record<string, unknown> = {
    id: `camp-${t.postId}`,
    name: "Summer Push",
    color: "#ff9900",
    brand: { brandName: t.brandName ?? "NutriCo" },
  };
  if (t.money) {
    campaign.cpm = 4200;
    campaign.payPerPost = 999;
    campaign.stripePriceId = "price_evil";
  }
  const targets = (t.handles ?? [{ platform: "INSTAGRAM", username: "jake.eats" }]).map(
    (h) => ({
      connectedAccount: t.money
        ? {
            platform: h.platform,
            username: h.username,
            followers: 123456,
            accessToken: "tok_secret",
          }
        : { platform: h.platform, username: h.username },
    }),
  );
  return {
    id: t.id,
    kind: t.kind ?? "PRE",
    status: "PENDING",
    claimedAt: null,
    windowStart: t.windowStart,
    windowEnd: t.windowEnd,
    scheduledPost: {
      id: t.postId,
      scheduledAt: t.scheduledAt ?? t.windowEnd,
      userId: t.creatorId,
      user: { id: t.creatorId, name: t.creatorName === undefined ? "Jake" : t.creatorName },
      campaign,
      targets,
    },
  };
}

interface WhereArg {
  where: {
    vaUserId?: string;
    role?: string;
    userId?: string;
    creator?: unknown;
    creatorUserId?: { in: string[] };
    scheduledPost?: { userId: { in: string[] } };
    windowStart?: { gte: Date; lt: Date };
  };
}

/** Wire the Prisma fakes to a seeded world so the scope is really enforced. */
function seed(world: {
  memberships: Membership[];
  assignments: Assignment[];
  tasks: SeedTask[];
}): void {
  mockPrisma.brandTeamMember.findFirst.mockImplementation(async (arg: WhereArg) => {
    const m = world.memberships.find(
      (x) => x.userId === arg.where.userId && x.role === arg.where.role,
    );
    return m ? { brandId: m.brandId } : null;
  });

  mockPrisma.vaAssignment.findMany.mockImplementation(async (arg: WhereArg) => {
    // Resolver call carries a `creator` membership filter; vpn lookup carries
    // an explicit `creatorUserId: { in }`.
    if (arg.where.creator !== undefined) {
      return world.assignments
        .filter((a) => a.vaUserId === arg.where.vaUserId)
        .map((a) => ({ creatorUserId: a.creatorUserId }));
    }
    const ids = arg.where.creatorUserId?.in ?? [];
    return world.assignments
      .filter((a) => a.vaUserId === arg.where.vaUserId && ids.includes(a.creatorUserId))
      .map((a) => ({ creatorUserId: a.creatorUserId, vpnRegion: a.vpnRegion }));
  });

  mockPrisma.vaProfile.findUnique.mockResolvedValue({ timezone: "UTC" });

  mockPrisma.vaWarmupTask.findMany.mockImplementation(async (arg: WhereArg) => {
    const w = arg.where;
    const allow = new Set(w.scheduledPost?.userId.in ?? []);
    return world.tasks
      .filter(
        (t) =>
          t.vaUserId === w.vaUserId &&
          allow.has(t.creatorId) &&
          w.windowStart !== undefined &&
          t.windowStart >= w.windowStart.gte &&
          t.windowStart < w.windowStart.lt,
      )
      .map(taskRow);
  });
}

/** Unfold (RFC 5545 §3.1) then split into logical content lines. */
function contentLines(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split(/\r\n/);
}
function props(ics: string, name: string): string[] {
  return contentLines(ics).filter((l) => l.startsWith(`${name}:`));
}

const VA_A = "va-a";
const ORG_1 = "org-1";

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// IDOR — the crux.
// ---------------------------------------------------------------------------
describe("buildWarmupIcs — IDOR scoping (real resolver + real runsheet read)", () => {
  it("feeds ONLY VA-A's assigned, in-org, in-window warmups; excludes unassigned/other-VA/out-of-window", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [{ vaUserId: VA_A, creatorUserId: "cA", vpnRegion: "US-West" }],
      tasks: [
        // (1) legitimately VA-A's assigned creator, in window → INCLUDED.
        {
          vaUserId: VA_A,
          id: "t-ok",
          postId: "postA",
          creatorId: "cA",
          windowStart: inWindow("2026-07-10T18:50:00.000Z"),
          windowEnd: inWindow("2026-07-10T18:55:00.000Z"),
        },
        // (2) mis-stamped to VA-A but owned by an UNASSIGNED creator cB →
        // excluded by the scheduledPost.userId ∈ creatorIds scope ONLY.
        {
          vaUserId: VA_A,
          id: "t-leak",
          postId: "postB-leak",
          creatorId: "cB",
          windowStart: inWindow("2026-07-11T10:00:00.000Z"),
          windowEnd: inWindow("2026-07-11T10:05:00.000Z"),
        },
        // (3) another VA's task on cA → excluded by the vaUserId scope.
        {
          vaUserId: "va-b",
          id: "t-vb",
          postId: "postVB",
          creatorId: "cA",
          windowStart: inWindow("2026-07-11T11:00:00.000Z"),
          windowEnd: inWindow("2026-07-11T11:05:00.000Z"),
        },
        // (4) VA-A's cA but OUTSIDE the 14-day window → excluded by window.
        {
          vaUserId: VA_A,
          id: "t-future",
          postId: "postFuture",
          creatorId: "cA",
          windowStart: inWindow("2026-08-20T10:00:00.000Z"),
          windowEnd: inWindow("2026-08-20T10:05:00.000Z"),
        },
      ],
    });

    const ics = await buildWarmupIcs({ vaUserId: VA_A, from: FROM });
    expect(ics).not.toBeNull();
    const text = ics as string;

    // EXACTLY one event survives the triple guard.
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text).toContain("UID:postA@rippleugc.com");
    // The three leak vectors are NOWHERE in the feed.
    expect(text).not.toContain("postB-leak");
    expect(text).not.toContain("postVB");
    expect(text).not.toContain("postFuture");
    expect(text).not.toContain("cB");
  });

  it("passes the resolver-scoped creatorIds (not the raw request) into the task query", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [{ vaUserId: VA_A, creatorUserId: "cA", vpnRegion: null }],
      tasks: [],
    });

    await buildWarmupIcs({ vaUserId: VA_A, from: FROM });

    // Resolver double-scope: assigned-to-VA AND member of the VA's org.
    const resolverCall = mockPrisma.vaAssignment.findMany.mock.calls.find(
      (c) => (c[0] as WhereArg).where.creator !== undefined,
    );
    expect(resolverCall).toBeDefined();
    expect((resolverCall![0] as WhereArg).where.vaUserId).toBe(VA_A);
    expect((resolverCall![0] as WhereArg).where.creator).toEqual({
      creatorMemberships: { some: { brandId: ORG_1 } },
    });

    // Task query is scoped to vaUserId + ONLY the resolved creatorIds + window.
    expect(mockPrisma.vaWarmupTask.findMany).toHaveBeenCalledTimes(1);
    const taskWhere = (mockPrisma.vaWarmupTask.findMany.mock.calls[0][0] as WhereArg)
      .where;
    expect(taskWhere.vaUserId).toBe(VA_A);
    // Double-scope (IDOR) AND dead-post exclusion — the calendar feed shares
    // loadWarmupRows with the runsheet, so CANCELLED/REJECTED/FAILED posts drop
    // out of the ICS feed too.
    expect(taskWhere.scheduledPost).toEqual({
      userId: { in: ["cA"] },
      status: { notIn: ["CANCELLED", "REJECTED", "FAILED"] },
    });
    expect(taskWhere.windowStart!.gte.toISOString()).toBe("2026-07-08T00:00:00.000Z");
    expect(taskWhere.windowStart!.lt.toISOString()).toBe("2026-07-22T00:00:00.000Z");

    // The membership lookup only accepts a VA-role seat.
    const memberWhere = mockPrisma.brandTeamMember.findFirst.mock.calls[0][0].where;
    expect(memberWhere.role).toBe("VA");
    expect(memberWhere.userId).toBe(VA_A);
  });
});

// ---------------------------------------------------------------------------
// null (404) vs. valid-empty — must not collapse.
// ---------------------------------------------------------------------------
describe("buildWarmupIcs — not-a-VA vs. empty-scope", () => {
  it("returns null for a non-VA (→ route 404), never touching the task table", async () => {
    seed({ memberships: [], assignments: [], tasks: [] });
    const ics = await buildWarmupIcs({ vaUserId: "stranger", from: FROM });
    expect(ics).toBeNull();
    expect(mockPrisma.vaWarmupTask.findMany).not.toHaveBeenCalled();
  });

  it("returns a VALID EMPTY calendar (NOT null, NOT an error) for a VA with zero assignments", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [],
      tasks: [],
    });
    const ics = await buildWarmupIcs({ vaUserId: VA_A, from: FROM });
    expect(ics).not.toBeNull();
    const text = ics as string;
    expect(text).toContain("BEGIN:VCALENDAR");
    expect(text.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
    expect(text).not.toContain("BEGIN:VEVENT");
    // Empty creatorIds short-circuits BEFORE hitting the task table (IDOR guard).
    expect(mockPrisma.vaWarmupTask.findMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// MONEY-FREE — end-to-end through the real select/projection.
// ---------------------------------------------------------------------------
describe("buildWarmupIcs — money-free", () => {
  it("leaks NO pay/cpm/stripe/follower/token field and no '$' even when the DB row carries them", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [{ vaUserId: VA_A, creatorUserId: "cA", vpnRegion: "US-West" }],
      tasks: [
        {
          vaUserId: VA_A,
          id: "t1",
          postId: "postA",
          creatorId: "cA",
          windowStart: inWindow("2026-07-10T18:50:00.000Z"),
          windowEnd: inWindow("2026-07-10T18:55:00.000Z"),
          money: true,
        },
      ],
    });

    const text = (await buildWarmupIcs({ vaUserId: VA_A, from: FROM })) as string;
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text).not.toContain("$");
    const lower = text.toLowerCase();
    for (const forbidden of [
      "cpm",
      "payperpost",
      "stripe",
      "price_evil",
      "follower",
      "accesstoken",
      "tok_secret",
    ]) {
      expect(lower).not.toContain(forbidden);
    }
  });
});

// ---------------------------------------------------------------------------
// RFC 5545 structure + per-post grouping + stable UID.
// ---------------------------------------------------------------------------
describe("buildWarmupIcs — RFC 5545 structure", () => {
  it("groups a post's PRE+POST into ONE VEVENT spanning [min start, max end] with the full prop set", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [{ vaUserId: VA_A, creatorUserId: "cA", vpnRegion: "US-West" }],
      tasks: [
        {
          vaUserId: VA_A,
          id: "pre",
          postId: "postA",
          creatorId: "cA",
          kind: "PRE",
          windowStart: inWindow("2026-07-10T18:50:00.000Z"),
          windowEnd: inWindow("2026-07-10T18:55:00.000Z"),
        },
        {
          vaUserId: VA_A,
          id: "post",
          postId: "postA",
          creatorId: "cA",
          kind: "POST",
          windowStart: inWindow("2026-07-10T19:00:00.000Z"),
          windowEnd: inWindow("2026-07-10T19:05:00.000Z"),
        },
      ],
    });

    const text = (await buildWarmupIcs({ vaUserId: VA_A, from: FROM })) as string;

    // Balanced envelope, single VEVENT for the single post.
    expect(props(text, "BEGIN").filter((l) => l === "BEGIN:VCALENDAR")).toHaveLength(1);
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text.match(/END:VEVENT/g)).toHaveLength(1);
    expect(text).toContain("VERSION:2.0");
    expect(text).toContain("PRODID:-//RippleUGC//VA Warmup//EN");
    expect(text).toContain("CALSCALE:GREGORIAN");

    // Span = earliest PRE start → latest POST end.
    expect(props(text, "DTSTART")).toEqual(["DTSTART:20260710T185000Z"]);
    expect(props(text, "DTEND")).toEqual(["DTEND:20260710T190500Z"]);
    // One stable UID per post (not per task) → re-subscribe UPDATES.
    expect(props(text, "UID")).toEqual(["UID:postA@rippleugc.com"]);
    expect(props(text, "SUMMARY")).toEqual(["SUMMARY:Warmup Jake-NutriCo"]);
    expect(props(text, "DTSTAMP")).toHaveLength(1);
    expect(props(text, "DESCRIPTION")).toHaveLength(1);
  });

  it("emits one chronologically-sorted VEVENT per post and a STABLE UID across rebuilds", async () => {
    const world = {
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [{ vaUserId: VA_A, creatorUserId: "cA", vpnRegion: "US-West" }],
      tasks: [
        {
          vaUserId: VA_A,
          id: "late",
          postId: "postLate",
          creatorId: "cA",
          windowStart: inWindow("2026-07-12T20:00:00.000Z"),
          windowEnd: inWindow("2026-07-12T20:05:00.000Z"),
        },
        {
          vaUserId: VA_A,
          id: "early",
          postId: "postEarly",
          creatorId: "cA",
          windowStart: inWindow("2026-07-09T08:00:00.000Z"),
          windowEnd: inWindow("2026-07-09T08:05:00.000Z"),
        },
      ],
    };
    seed(world);
    const first = (await buildWarmupIcs({ vaUserId: VA_A, from: FROM })) as string;
    seed(world);
    const second = (await buildWarmupIcs({ vaUserId: VA_A, from: FROM })) as string;

    expect(props(first, "UID")).toEqual([
      "UID:postEarly@rippleugc.com",
      "UID:postLate@rippleugc.com",
    ]);
    // Deterministic UIDs across a re-subscribe (DTSTAMP may differ; UID must not).
    expect(props(second, "UID")).toEqual(props(first, "UID"));
    // Chronological: the early post's VEVENT precedes the late one's.
    expect(first.indexOf("postEarly")).toBeLessThan(first.indexOf("postLate"));
  });
});

// ---------------------------------------------------------------------------
// ICS TEXT escaping through the full pipeline.
// ---------------------------------------------------------------------------
describe("buildWarmupIcs — TEXT escaping keeps DESCRIPTION one logical line", () => {
  it("escapes comma/semicolon/newline in vpnRegion and a handle (no VEVENT corruption)", async () => {
    seed({
      memberships: [{ userId: VA_A, role: "VA", brandId: ORG_1 }],
      assignments: [
        // Special chars that MUST be escaped, including a raw newline.
        { vaUserId: VA_A, creatorUserId: "cA", vpnRegion: "US, West; zone\nX" },
      ],
      tasks: [
        {
          vaUserId: VA_A,
          id: "t1",
          postId: "postA",
          creatorId: "cA",
          windowStart: inWindow("2026-07-10T18:50:00.000Z"),
          windowEnd: inWindow("2026-07-10T18:55:00.000Z"),
          handles: [{ platform: "INSTAGRAM", username: "jake,eats" }],
        },
      ],
    });

    const text = (await buildWarmupIcs({ vaUserId: VA_A, from: FROM })) as string;

    // The newline did NOT split the value: exactly ONE DESCRIPTION line remains
    // after unfolding — proving the '\n' was escaped, not emitted as a real CRLF.
    const desc = props(text, "DESCRIPTION");
    expect(desc).toHaveLength(1);
    const value = desc[0].slice("DESCRIPTION:".length);
    // Escaped forms present; raw specials absent.
    expect(value).toContain("US\\, West\\; zone\\nX");
    expect(value).toContain("@jake\\,eats");
    expect(value).not.toContain("\n"); // no literal newline survived
    // And the calendar stays structurally sane: one VEVENT, balanced.
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text.match(/END:VEVENT/g)).toHaveLength(1);
  });
});
