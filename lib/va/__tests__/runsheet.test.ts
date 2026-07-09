/**
 * lib/va/__tests__/runsheet.test.ts — adversarial unit tests for the MONEY-FREE
 * VA posting runsheet read (`getVaRunsheet`, Increment 6 / §3 / §4a).
 *
 * FOCUS (area = runsheet-read):
 *  - IDOR: the query is DOUBLE-scoped (vaUserId AND scheduledPost.userId ∈
 *    creatorIds); an unassigned creator's task can never surface; empty
 *    creatorIds short-circuits without touching the task/assignment tables.
 *  - MONEY-FREE: even when the DB row carries pay/CPM/follower/token fields,
 *    NONE leak into a runsheet row, and the SELECT never asks for them.
 *  - Derived Chrome profile name {Student}-{Brand}, vpnRegion join, platform +
 *    @handle dedupe, PRE/POST window pass-through, status/claimed mapping.
 *  - tightSpacing: TRUE only when a DIFFERENT post's warmup opens < 15 min away
 *    (strict), FALSE at exactly 15 min, and a post's own PRE/POST pair (10 min
 *    apart) is NEVER self-flagged.
 *
 * Prisma is fully mocked (node env). The REAL tz helpers run, so day-boundary
 * and lunch instants are asserted against actual UTC math (timezone "UTC").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  vaProfile: { findUnique: vi.fn() },
  vaAssignment: { findMany: vi.fn() },
  vaWarmupTask: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getVaRunsheet } from "@/lib/va/runsheet";

const VA = "va-1";
const DAY = "2026-07-08";
const NOON = new Date(`${DAY}T12:00:00.000Z`);

/** Minutes-from-midnight (UTC) instant on the target day. */
function at(hh: number, mm = 0): Date {
  return new Date(`${DAY}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`);
}

interface TaskOpts {
  id: string;
  postId: string;
  creatorId: string;
  kind?: "PRE" | "POST";
  status?: "PENDING" | "DONE" | "MISSED";
  claimedAt?: Date | null;
  windowStart: Date;
  windowEnd: Date;
  scheduledAt?: Date;
  creatorName?: string | null;
  campaignName?: string;
  campaignColor?: string;
  brandName?: string | null;
  handles?: { platform: string; username: string }[];
  /** Extra money fields deliberately smuggled onto the row to prove leak-proofing. */
  moneyPollute?: boolean;
}

function makeTask(o: TaskOpts) {
  const campaign: Record<string, unknown> = {
    id: `camp-${o.postId}`,
    name: o.campaignName ?? "Summer Push",
    color: o.campaignColor ?? "#ff9900",
    brand: o.brandName === undefined ? { brandName: "NutriCo" } : o.brandName === null ? null : { brandName: o.brandName },
  };
  if (o.moneyPollute) {
    campaign.cpm = 4200;
    campaign.payPerPost = 999;
    campaign.stripePriceId = "price_evil";
  }
  const targets = (o.handles ?? [{ platform: "INSTAGRAM", username: "jake.ig" }]).map(
    (h) => ({
      connectedAccount: o.moneyPollute
        ? { platform: h.platform, username: h.username, followers: 123456, accessToken: "tok_secret" }
        : { platform: h.platform, username: h.username },
    }),
  );
  return {
    id: o.id,
    kind: o.kind ?? "PRE",
    status: o.status ?? "PENDING",
    claimedAt: o.claimedAt ?? null,
    windowStart: o.windowStart,
    windowEnd: o.windowEnd,
    scheduledPost: {
      id: o.postId,
      scheduledAt: o.scheduledAt ?? o.windowEnd,
      userId: o.creatorId,
      user: { id: o.creatorId, name: o.creatorName === undefined ? "Jake Paul" : o.creatorName },
      campaign,
      targets,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.vaProfile.findUnique.mockResolvedValue({
    timezone: "UTC",
    workingHours: null,
  });
  mockPrisma.vaAssignment.findMany.mockResolvedValue([]);
  mockPrisma.vaWarmupTask.findMany.mockResolvedValue([]);
});

describe("getVaRunsheet — IDOR / scoping", () => {
  it("double-scopes the task query to vaUserId AND scheduledPost.userId ∈ creatorIds, ordered by windowStart", async () => {
    await getVaRunsheet(VA, ["cA", "cB"], NOON);

    expect(mockPrisma.vaWarmupTask.findMany).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.vaWarmupTask.findMany.mock.calls[0][0];
    expect(arg.where.vaUserId).toBe(VA);
    // Double-scope (IDOR) AND dead-post exclusion in ONE relation filter:
    // creatorIds membership PLUS status notIn the shared
    // NON_PUBLISHABLE_WARMUP_POST_STATUSES.
    expect(arg.where.scheduledPost).toEqual({
      userId: { in: ["cA", "cB"] },
      status: { notIn: ["CANCELLED", "REJECTED", "FAILED"] },
    });
    // Local-day window (UTC tz → UTC midnight boundaries).
    expect(arg.where.windowStart.gte.toISOString()).toBe("2026-07-08T00:00:00.000Z");
    expect(arg.where.windowStart.lt.toISOString()).toBe("2026-07-09T00:00:00.000Z");
    expect(arg.orderBy).toEqual([{ windowStart: "asc" }]);
  });

  it("EXCLUDES dead-post warmup tasks (CANCELLED/REJECTED/FAILED) — a post that will never publish has no runsheet work (CS1)", async () => {
    // The query filter is what enforces this (the DB applies notIn); assert the
    // exact excluded-status set lands on the relation filter, matching the
    // missed-sweep's shared NON_PUBLISHABLE_WARMUP_POST_STATUSES so the two read
    // paths never drift.
    await getVaRunsheet(VA, ["cA"], NOON);
    const arg = mockPrisma.vaWarmupTask.findMany.mock.calls[0][0];
    expect(arg.where.scheduledPost.status).toEqual({
      notIn: ["CANCELLED", "REJECTED", "FAILED"],
    });
    // An ACTIVE post's warmup is NOT excluded — the filter is notIn, not a hard
    // status equality, so SCHEDULED/PUBLISHED/etc. still surface.
    expect(arg.where.scheduledPost.status.notIn).not.toContain("SCHEDULED");
    expect(arg.where.scheduledPost.status.notIn).not.toContain("PUBLISHED");
  });

  it("empty creatorIds short-circuits: no task/assignment queries, empty rows, but day meta intact", async () => {
    const sheet = await getVaRunsheet(VA, [], NOON);

    expect(sheet.rows).toEqual([]);
    expect(sheet.dayStart).toBe("2026-07-08T00:00:00.000Z");
    expect(sheet.timezone).toBe("UTC");
    expect(mockPrisma.vaWarmupTask.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.vaAssignment.findMany).not.toHaveBeenCalled();
  });

  it("scopes the vpn-region assignment lookup to the acting VA and creatorIds only", async () => {
    await getVaRunsheet(VA, ["cA", "cB"], NOON);
    expect(mockPrisma.vaAssignment.findMany).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.vaAssignment.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ vaUserId: VA, creatorUserId: { in: ["cA", "cB"] } });
  });
});

describe("getVaRunsheet — MONEY-FREE", () => {
  it("never leaks pay/CPM/follower/token fields into a row, and the SELECT never requests them", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([
      { creatorUserId: "cA", vpnRegion: "us-west" },
    ]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({
        id: "t1",
        postId: "p1",
        creatorId: "cA",
        windowStart: at(15, 0),
        windowEnd: at(15, 10),
        moneyPollute: true,
      }),
    ]);

    const sheet = await getVaRunsheet(VA, ["cA"], NOON);
    expect(sheet.rows).toHaveLength(1);
    const row = sheet.rows[0];

    // Exact row key set — no extra money keys smuggle through the mapping.
    expect(new Set(Object.keys(row))).toEqual(
      new Set([
        "taskId",
        "kind",
        "status",
        "claimed",
        "windowStart",
        "windowEnd",
        "postId",
        "scheduledAt",
        "creator",
        "campaign",
        "chromeProfileName",
        "vpnRegion",
        "platformHandles",
        "tightSpacing",
      ]),
    );
    expect(new Set(Object.keys(row.campaign))).toEqual(
      new Set(["id", "name", "color", "brandName"]),
    );
    expect(row.platformHandles[0]).toEqual({ platform: "INSTAGRAM", handle: "jake.ig" });
    // Deep serialization must not contain any money/secret token anywhere.
    const blob = JSON.stringify(sheet).toLowerCase();
    for (const forbidden of ["cpm", "payperpost", "stripe", "follower", "accesstoken", "tok_secret"]) {
      expect(blob).not.toContain(forbidden);
    }
    // The SELECT itself must not ask for money/token columns.
    const selBlob = JSON.stringify(
      mockPrisma.vaWarmupTask.findMany.mock.calls[0][0].select,
    ).toLowerCase();
    for (const forbidden of ["cpm", "pay", "stripe", "follower", "token", "price"]) {
      expect(selBlob).not.toContain(forbidden);
    }
  });
});

describe("getVaRunsheet — row projection", () => {
  it("maps windows, status, claimed, derived Chrome profile, vpnRegion, and deduped handles", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([
      { creatorUserId: "cA", vpnRegion: "eu-central" },
    ]);
    // PRE window = [scheduledAt-10, scheduledAt]; POST = [scheduledAt, scheduledAt+5].
    const scheduledAt = at(15, 0);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({
        id: "t-pre",
        postId: "p1",
        creatorId: "cA",
        kind: "PRE",
        status: "DONE",
        claimedAt: at(14, 52),
        windowStart: at(14, 50),
        windowEnd: at(15, 0),
        scheduledAt,
        creatorName: "Jake Paul",
        brandName: "NutriCo",
        handles: [
          { platform: "INSTAGRAM", username: "jake.ig" },
          { platform: "TIKTOK", username: "jake.tt" },
          { platform: "INSTAGRAM", username: "jake.ig" }, // dup → deduped
          { platform: "YOUTUBE", username: "jake.yt" }, // non IG/TT → dropped
        ],
      }),
    ]);

    const sheet = await getVaRunsheet(VA, ["cA"], NOON);
    const row = sheet.rows[0];

    expect(row.taskId).toBe("t-pre");
    expect(row.kind).toBe("PRE");
    expect(row.status).toBe("DONE");
    expect(row.claimed).toBe(true);
    expect(row.windowStart).toBe("2026-07-08T14:50:00.000Z");
    expect(row.windowEnd).toBe("2026-07-08T15:00:00.000Z");
    expect(row.scheduledAt).toBe("2026-07-08T15:00:00.000Z");
    expect(row.postId).toBe("p1");
    expect(row.creator).toEqual({ id: "cA", name: "Jake Paul" });
    expect(row.campaign.color).toBe("#ff9900");
    expect(row.campaign.brandName).toBe("NutriCo");
    expect(row.chromeProfileName).toBe("Jake-NutriCo");
    expect(row.vpnRegion).toBe("eu-central");
    expect(row.platformHandles).toEqual([
      { platform: "INSTAGRAM", handle: "jake.ig" },
      { platform: "TIKTOK", handle: "jake.tt" },
    ]);
  });

  it("PENDING task is claimed=true when claimedAt is set (claim leaves status PENDING)", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: "us-west" }]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({
        id: "t-claim",
        postId: "p1",
        creatorId: "cA",
        status: "PENDING",
        claimedAt: at(15, 1),
        windowStart: at(15, 0),
        windowEnd: at(15, 5),
      }),
    ]);
    const row = (await getVaRunsheet(VA, ["cA"], NOON)).rows[0];
    expect(row.status).toBe("PENDING");
    expect(row.claimed).toBe(true);
  });

  it("MISSED status passes through and unclaimed → claimed=false", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: null }]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({
        id: "t-miss",
        postId: "p1",
        creatorId: "cA",
        status: "MISSED",
        claimedAt: null,
        windowStart: at(9, 0),
        windowEnd: at(9, 10),
      }),
    ]);
    const row = (await getVaRunsheet(VA, ["cA"], NOON)).rows[0];
    expect(row.status).toBe("MISSED");
    expect(row.claimed).toBe(false);
    expect(row.vpnRegion).toBeNull();
  });

  it("falls back to campaign name for {Brand} and 'Student' when the creator has no name", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: "us-west" }]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({
        id: "t-fb",
        postId: "p1",
        creatorId: "cA",
        creatorName: null,
        brandName: null, // no brand → campaign name is the {Brand}
        campaignName: "GlowSkin",
        windowStart: at(11, 0),
        windowEnd: at(11, 10),
      }),
    ]);
    const row = (await getVaRunsheet(VA, ["cA"], NOON)).rows[0];
    expect(row.creator.name).toBeNull();
    // No creator name → the profile label falls back to the @handle (more
    // identifying than the generic "Student"); Codex Inc-6 MEDIUM handle-fallback.
    expect(row.chromeProfileName).toBe("Jakeig-GlowSkin");
    expect(row.campaign.brandName).toBeNull();
    expect(row.campaign.name).toBe("GlowSkin");
  });

  it("vpnRegion is null when the creator has no assignment row (defensive join)", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([]); // no assignment for cA
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({ id: "t9", postId: "p9", creatorId: "cA", windowStart: at(13, 0), windowEnd: at(13, 10) }),
    ]);
    const row = (await getVaRunsheet(VA, ["cA"], NOON)).rows[0];
    expect(row.vpnRegion).toBeNull();
  });
});

describe("getVaRunsheet — tightSpacing", () => {
  it("TRUE when two DIFFERENT posts' warmup windows open < 15 min apart (8 min)", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: "us-west" }]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({ id: "a", postId: "pA", creatorId: "cA", windowStart: at(8, 0), windowEnd: at(8, 10) }),
      makeTask({ id: "b", postId: "pB", creatorId: "cA", windowStart: at(8, 8), windowEnd: at(8, 18) }),
    ]);
    const rows = (await getVaRunsheet(VA, ["cA"], NOON)).rows;
    const byId = new Map(rows.map((r) => [r.taskId, r]));
    expect(byId.get("a")!.tightSpacing).toBe(true);
    expect(byId.get("b")!.tightSpacing).toBe(true);
  });

  it("FALSE at exactly 15 min apart (strict < boundary)", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: "us-west" }]);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({ id: "a", postId: "pA", creatorId: "cA", windowStart: at(8, 0), windowEnd: at(8, 10) }),
      makeTask({ id: "b", postId: "pB", creatorId: "cA", windowStart: at(8, 15), windowEnd: at(8, 25) }),
    ]);
    const rows = (await getVaRunsheet(VA, ["cA"], NOON)).rows;
    const byId = new Map(rows.map((r) => [r.taskId, r]));
    expect(byId.get("a")!.tightSpacing).toBe(false);
    expect(byId.get("b")!.tightSpacing).toBe(false);
  });

  it("a post's OWN PRE/POST pair (10 min apart, isolated) is NEVER self-flagged", async () => {
    mockPrisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: "cA", vpnRegion: "us-west" }]);
    const sched = at(10, 10);
    mockPrisma.vaWarmupTask.findMany.mockResolvedValue([
      makeTask({ id: "pre", postId: "pE", creatorId: "cA", kind: "PRE", windowStart: at(10, 0), windowEnd: at(10, 10), scheduledAt: sched }),
      makeTask({ id: "post", postId: "pE", creatorId: "cA", kind: "POST", windowStart: at(10, 10), windowEnd: at(10, 15), scheduledAt: sched }),
    ]);
    const rows = (await getVaRunsheet(VA, ["cA"], NOON)).rows;
    const byId = new Map(rows.map((r) => [r.taskId, r]));
    // Same post → the postId guard excludes the pair from the < 15 min check.
    expect(byId.get("pre")!.tightSpacing).toBe(false);
    expect(byId.get("post")!.tightSpacing).toBe(false);
  });
});

describe("getVaRunsheet — lunch divider", () => {
  it("projects workingHours breaks into UTC instants on the target day", async () => {
    mockPrisma.vaProfile.findUnique.mockResolvedValue({
      timezone: "UTC",
      workingHours: { breaks: [{ start: "12:00", end: "13:00" }, { start: "bad", end: "x" }] },
    });
    const sheet = await getVaRunsheet(VA, [], NOON);
    // Malformed break dropped; valid one → UTC instants.
    expect(sheet.lunch).toEqual([
      { start: "2026-07-08T12:00:00.000Z", end: "2026-07-08T13:00:00.000Z" },
    ]);
  });
});
