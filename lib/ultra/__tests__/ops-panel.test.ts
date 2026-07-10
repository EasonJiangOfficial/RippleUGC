/**
 * Inc 9 — pure derivation tests for the admin "Today's operations" read model.
 * No prisma mocks: buildOpsRows is prisma-free by design so every warning /
 * grouping / counting edge case is asserted on realistic inputs with exact
 * expected outputs (never "does not throw").
 */
import { describe, it, expect } from "vitest";
import {
  buildOpsRows,
  warnNoDriveFolder,
  warnPostIntervalUnset,
  warnReadyFolder,
  WARN_NO_VA,
  WARN_NO_VA_PROFILE,
  type OpsPanelInput,
} from "@/lib/ultra/ops-panel";

const CREATOR_A = { id: "creator-a", name: "Alice", email: "alice@x.com" };
const CREATOR_B = { id: "creator-b", name: null, email: "bob@x.com" };

const VA_1 = { name: "Vera", email: "vera@va.com" };

// A fixed "now" so the default (UTC-fallback) window is the 2026-07-08 UTC day —
// every task fixture below uses 2026-07-08 windowStart values.
const NOW = new Date("2026-07-08T12:00:00.000Z");

function baseInput(overrides: Partial<OpsPanelInput> = {}): OpsPanelInput {
  return {
    creators: [CREATOR_A],
    assignments: [],
    vaProfiles: [],
    now: NOW,
    upcomingPosts: [],
    todayTasks: [],
    missedCounts: [],
    campaigns: [],
    ...overrides,
  };
}

function campaign(
  overrides: Partial<OpsPanelInput["campaigns"][number]> = {},
): OpsPanelInput["campaigns"][number] {
  return {
    id: "camp-1",
    name: "Brand Push",
    userId: CREATOR_A.id,
    brandId: "brand-1",
    dailyVideos: 2,
    postIntervalMin: 120,
    driveWatchFolder: {
      folderId: "folder-main",
      rawFolderId: "folder-raw",
      readyFolderId: "folder-ready",
    },
    ...overrides,
  };
}

describe("buildOpsRows — VA warnings", () => {
  it("warns 'No VA assigned' when the creator has no assignment row", () => {
    const rows = buildOpsRows(baseInput());
    expect(rows).toHaveLength(1);
    expect(rows[0].va).toBeNull();
    expect(rows[0].warnings).toEqual([WARN_NO_VA]);
  });

  it("warns 'VA has no shift profile' when assigned but VaProfile is missing (Inc-5 Codex CRITICAL: dispatch holds+alerts without it)", () => {
    const rows = buildOpsRows(
      baseInput({
        assignments: [
          { creatorUserId: CREATOR_A.id, vaUserId: "va-1", va: VA_1 },
        ],
        vaProfiles: [], // profile missing
      }),
    );
    expect(rows[0].va).toEqual({ name: "Vera", email: "vera@va.com" });
    expect(rows[0].warnings).toEqual([WARN_NO_VA_PROFILE]);
    // NOT both — assignment exists, so "No VA assigned" must not appear.
    expect(rows[0].warnings).not.toContain(WARN_NO_VA);
  });

  it("emits no VA warning when the assigned VA has a profile", () => {
    const rows = buildOpsRows(
      baseInput({
        assignments: [
          { creatorUserId: CREATOR_A.id, vaUserId: "va-1", va: VA_1 },
        ],
        vaProfiles: [{ vaUserId: "va-1", timezone: "UTC" }],
      }),
    );
    expect(rows[0].warnings).toEqual([]);
  });

  it("a profile on a DIFFERENT VA does not satisfy the check", () => {
    const rows = buildOpsRows(
      baseInput({
        assignments: [
          { creatorUserId: CREATOR_A.id, vaUserId: "va-1", va: VA_1 },
        ],
        vaProfiles: [{ vaUserId: "va-other", timezone: "UTC" }],
      }),
    );
    expect(rows[0].warnings).toEqual([WARN_NO_VA_PROFILE]);
  });
});

describe("buildOpsRows — campaign config warnings", () => {
  const withVa = {
    assignments: [{ creatorUserId: CREATOR_A.id, vaUserId: "va-1", va: VA_1 }],
    vaProfiles: [{ vaUserId: "va-1", timezone: "UTC" }],
  };

  it("warns 'READY folder not configured' when the folder exists but readyFolderId is null (holds every Ultra import)", () => {
    const rows = buildOpsRows(
      baseInput({
        ...withVa,
        campaigns: [
          campaign({
            driveWatchFolder: {
              folderId: "folder-main",
              rawFolderId: null,
              readyFolderId: null,
            },
          }),
        ],
      }),
    );
    expect(rows[0].warnings).toEqual([warnReadyFolder("Brand Push")]);
  });

  it("warns 'no Drive folder linked' when the campaign has no watch folder at all", () => {
    const rows = buildOpsRows(
      baseInput({
        ...withVa,
        campaigns: [campaign({ driveWatchFolder: null })],
      }),
    );
    expect(rows[0].warnings).toEqual([warnNoDriveFolder("Brand Push")]);
  });

  it("warns 'post interval unset' only when postIntervalMin is null (default 120 is fine)", () => {
    const rows = buildOpsRows(
      baseInput({
        ...withVa,
        campaigns: [campaign({ postIntervalMin: null })],
      }),
    );
    expect(rows[0].warnings).toEqual([warnPostIntervalUnset("Brand Push")]);

    const okRows = buildOpsRows(
      baseInput({ ...withVa, campaigns: [campaign({ postIntervalMin: 120 })] }),
    );
    expect(okRows[0].warnings).toEqual([]);
  });

  it("stacks folder + cadence warnings for the same campaign", () => {
    const rows = buildOpsRows(
      baseInput({
        ...withVa,
        campaigns: [
          campaign({ driveWatchFolder: null, postIntervalMin: null }),
        ],
      }),
    );
    expect(rows[0].warnings).toEqual([
      warnNoDriveFolder("Brand Push"),
      warnPostIntervalUnset("Brand Push"),
    ]);
  });

  it("ignores personal campaigns (brandId null) — two-folder flow is brand-only", () => {
    const rows = buildOpsRows(
      baseInput({
        ...withVa,
        campaigns: [
          campaign({
            brandId: null,
            driveWatchFolder: null,
            postIntervalMin: null,
          }),
        ],
      }),
    );
    expect(rows[0].warnings).toEqual([]);
  });

  it("no campaigns at all → no campaign warnings (only the VA-level ones)", () => {
    const rows = buildOpsRows(baseInput({ campaigns: [] }));
    expect(rows[0].warnings).toEqual([WARN_NO_VA]);
  });

  it("does not leak campaign warnings across creators", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [CREATOR_A, CREATOR_B],
        campaigns: [
          campaign({ userId: CREATOR_B.id, driveWatchFolder: null }),
        ],
      }),
    );
    const rowA = rows.find((r) => r.creatorId === CREATOR_A.id)!;
    const rowB = rows.find((r) => r.creatorId === CREATOR_B.id)!;
    expect(rowA.warnings).toEqual([WARN_NO_VA]);
    expect(rowB.warnings).toEqual([WARN_NO_VA, warnNoDriveFolder("Brand Push")]);
  });
});

describe("buildOpsRows — next post / today tasks / missed count", () => {
  it("picks the FIRST upcoming post per creator (input is ASC) and null when none", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [CREATOR_A, CREATOR_B],
        upcomingPosts: [
          {
            userId: CREATOR_A.id,
            scheduledAt: new Date("2026-07-08T15:00:00.000Z"),
            campaignId: "camp-1",
          },
          {
            userId: CREATOR_A.id,
            scheduledAt: new Date("2026-07-08T18:00:00.000Z"),
            campaignId: "camp-1",
          },
        ],
      }),
    );
    expect(rows[0].nextPostAt).toBe("2026-07-08T15:00:00.000Z");
    expect(rows[1].nextPostAt).toBeNull();
  });

  it("maps today's tasks to chips sorted by windowStart and scoped per creator", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [CREATOR_A, CREATOR_B],
        todayTasks: [
          {
            kind: "POST",
            status: "PENDING",
            windowStart: new Date("2026-07-08T15:00:00.000Z"),
            scheduledPost: { userId: CREATOR_A.id },
          },
          {
            kind: "PRE",
            status: "DONE",
            windowStart: new Date("2026-07-08T14:50:00.000Z"),
            scheduledPost: { userId: CREATOR_A.id },
          },
          {
            kind: "PRE",
            status: "MISSED",
            windowStart: new Date("2026-07-08T09:50:00.000Z"),
            scheduledPost: { userId: CREATOR_B.id },
          },
        ],
      }),
    );
    expect(rows[0].todayTasks).toEqual([
      { kind: "PRE", status: "DONE", windowStart: "2026-07-08T14:50:00.000Z" },
      { kind: "POST", status: "PENDING", windowStart: "2026-07-08T15:00:00.000Z" },
    ]);
    expect(rows[1].todayTasks).toEqual([
      { kind: "PRE", status: "MISSED", windowStart: "2026-07-08T09:50:00.000Z" },
    ]);
  });

  it("maps the DB-counted MISSED totals per creator — other creators' counts are excluded", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [CREATOR_A, CREATOR_B],
        missedCounts: [
          { userId: CREATOR_A.id, count: 2 },
          { userId: CREATOR_B.id, count: 1 },
        ],
      }),
    );
    expect(rows.find((r) => r.creatorId === CREATOR_A.id)!.missedCount).toBe(2);
    expect(rows.find((r) => r.creatorId === CREATOR_B.id)!.missedCount).toBe(1);
  });

  it("defaults missedCount to 0 for a creator with no count entry", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [CREATOR_A, CREATOR_B],
        missedCounts: [{ userId: CREATOR_A.id, count: 5 }],
      }),
    );
    expect(rows.find((r) => r.creatorId === CREATOR_B.id)!.missedCount).toBe(0);
  });

  it("returns an empty list for an empty roster and does not invent rows", () => {
    const rows = buildOpsRows(
      baseInput({
        creators: [],
        missedCounts: [{ userId: "ghost", count: 7 }],
      }),
    );
    expect(rows).toEqual([]);
  });

  it("does not mutate its inputs (todayTasks sort works on a copy)", () => {
    const tasks = [
      {
        kind: "POST",
        status: "PENDING",
        windowStart: new Date("2026-07-08T15:00:00.000Z"),
        scheduledPost: { userId: CREATOR_A.id },
      },
      {
        kind: "PRE",
        status: "DONE",
        windowStart: new Date("2026-07-08T14:50:00.000Z"),
        scheduledPost: { userId: CREATOR_A.id },
      },
    ];
    const input = baseInput({ todayTasks: tasks });
    buildOpsRows(input);
    expect(tasks[0].kind).toBe("POST"); // original order untouched
    expect(input.todayTasks).toBe(tasks);
  });
});

describe("buildOpsRows — per-VA local-day windowing (F1)", () => {
  // now = 02:00 UTC on 2026-07-08. In Asia/Tokyo (UTC+9) that is 11:00 on
  // 2026-07-08, whose LOCAL day is [2026-07-07T15:00Z, 2026-07-08T15:00Z) — a
  // window that straddles UTC midnight. The two tasks below sit on OPPOSITE
  // sides of that straddle, so UTC-day logic and Tokyo-day logic disagree on
  // BOTH of them, proving the clamp is the VA's local day, not the UTC day.
  const NOW_0200Z = new Date("2026-07-08T02:00:00.000Z");
  // 2026-07-07T20:00Z = 2026-07-08T05:00 JST → the VA's today (early morning),
  // but UTC-2026-07-07 → a naive UTC-day panel would WRONGLY drop it.
  const TASK_TOKYO_MORNING = {
    kind: "PRE" as const,
    status: "DONE" as const,
    windowStart: new Date("2026-07-07T20:00:00.000Z"),
    scheduledPost: { userId: CREATOR_A.id },
  };
  // 2026-07-08T18:00Z = 2026-07-09T03:00 JST → the VA's TOMORROW, but
  // UTC-2026-07-08 → a naive UTC-day panel would WRONGLY show it as "today".
  const TASK_UTC_TODAY = {
    kind: "POST" as const,
    status: "PENDING" as const,
    windowStart: new Date("2026-07-08T18:00:00.000Z"),
    scheduledPost: { userId: CREATOR_A.id },
  };
  const assignA = [
    { creatorUserId: CREATOR_A.id, vaUserId: "va-1", va: VA_1 },
  ];

  it("a Tokyo VA whose window crosses UTC midnight sees today's task, not yesterday's/tomorrow's", () => {
    const rows = buildOpsRows(
      baseInput({
        now: NOW_0200Z,
        assignments: assignA,
        vaProfiles: [{ vaUserId: "va-1", timezone: "Asia/Tokyo" }],
        todayTasks: [TASK_UTC_TODAY, TASK_TOKYO_MORNING],
      }),
    );
    // Only the Tokyo-local-today task survives — the 18:00Z task is the VA's
    // tomorrow and is clamped out.
    expect(rows[0].todayTasks).toEqual([
      { kind: "PRE", status: "DONE", windowStart: "2026-07-07T20:00:00.000Z" },
    ]);
  });

  it("a UTC VA is unchanged: the UTC-day task shows, the pre-midnight one is excluded", () => {
    const rows = buildOpsRows(
      baseInput({
        now: NOW_0200Z,
        assignments: assignA,
        vaProfiles: [{ vaUserId: "va-1", timezone: "UTC" }],
        todayTasks: [TASK_UTC_TODAY, TASK_TOKYO_MORNING],
      }),
    );
    // Mirror image of the Tokyo case: UTC day [2026-07-08T00:00Z, +24h).
    expect(rows[0].todayTasks).toEqual([
      { kind: "POST", status: "PENDING", windowStart: "2026-07-08T18:00:00.000Z" },
    ]);
  });

  it("a VA with no profile falls back to the UTC day (and still warns)", () => {
    const rows = buildOpsRows(
      baseInput({
        now: NOW_0200Z,
        assignments: assignA,
        vaProfiles: [], // assigned, but the VA has no VaProfile → UTC fallback
        todayTasks: [TASK_UTC_TODAY, TASK_TOKYO_MORNING],
      }),
    );
    expect(rows[0].todayTasks).toEqual([
      { kind: "POST", status: "PENDING", windowStart: "2026-07-08T18:00:00.000Z" },
    ]);
    expect(rows[0].warnings).toEqual([WARN_NO_VA_PROFILE]);
  });

  it("MISSED totals are byte-identical regardless of the VA timezone (windowing never touches them)", () => {
    const tokyo = buildOpsRows(
      baseInput({
        now: NOW_0200Z,
        assignments: assignA,
        vaProfiles: [{ vaUserId: "va-1", timezone: "Asia/Tokyo" }],
        todayTasks: [TASK_UTC_TODAY, TASK_TOKYO_MORNING],
        missedCounts: [{ userId: CREATOR_A.id, count: 7 }],
      }),
    );
    const utc = buildOpsRows(
      baseInput({
        now: NOW_0200Z,
        assignments: assignA,
        vaProfiles: [{ vaUserId: "va-1", timezone: "UTC" }],
        todayTasks: [TASK_UTC_TODAY, TASK_TOKYO_MORNING],
        missedCounts: [{ userId: CREATOR_A.id, count: 7 }],
      }),
    );
    // Same all-time MISSED count even though the two zones clamp DIFFERENT
    // today-task sets (Tokyo shows the 20:00Z task, UTC shows the 18:00Z task).
    expect(tokyo[0].missedCount).toBe(7);
    expect(utc[0].missedCount).toBe(7);
    expect(tokyo[0].todayTasks).not.toEqual(utc[0].todayTasks);
  });
});
