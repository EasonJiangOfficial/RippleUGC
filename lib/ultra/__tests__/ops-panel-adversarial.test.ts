/**
 * Inc 9 (test-author, area=panel) — ADVERSARIAL derivation tests for the
 * admin "Today's operations" read model (lib/ultra/ops-panel.ts).
 *
 * Realistic multi-creator fixtures with exact expected outputs:
 *   - one fully-configured creator (VA + profile + brand campaign fully set),
 *   - one idle creator (nothing scheduled, no VA, no campaigns),
 *   - one degraded creator (VA without profile, MISSED tasks, READY folder
 *     and post interval unset).
 * Plus: warning fire-exactly-when-missing / clear-when-set flips, personal
 * (brandId null) campaign exclusion, cross-creator isolation, foreign-row
 * drop, ordering guarantees, and input immutability.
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
  type OpsCampaignInput,
} from "@/lib/ultra/ops-panel";

const C_FULL = { id: "c-full", name: "Alice Full", email: "alice@x.com" };
const C_IDLE = { id: "c-idle", name: null, email: "bob@x.com" };
const C_MISS = { id: "c-miss", name: "Cara Miss", email: "cara@x.com" };

const VA_OK = { name: "Vera", email: "vera@va.com" };
const VA_NOPROF = { name: null, email: "victor@va.com" };

function campaign(overrides: Partial<OpsCampaignInput>): OpsCampaignInput {
  return {
    id: "camp-x",
    name: "Camp X",
    userId: "c-full",
    brandId: "brand-1",
    dailyVideos: 1,
    postIntervalMin: 90,
    driveWatchFolder: {
      folderId: "f-main",
      rawFolderId: "f-raw",
      readyFolderId: "f-ready",
    },
    ...overrides,
  };
}

/** The realistic three-creator roster fixture. */
function rosterInput(): OpsPanelInput {
  return {
    creators: [C_FULL, C_IDLE, C_MISS],
    assignments: [
      { creatorUserId: "c-full", vaUserId: "va-1", va: VA_OK },
      { creatorUserId: "c-miss", vaUserId: "va-2", va: VA_NOPROF },
    ],
    // va-1 has a profile (UTC → the 2026-07-08 UTC-day tasks below all show);
    // va-2 has NO profile (falls back to UTC too).
    vaProfiles: [{ vaUserId: "va-1", timezone: "UTC" }],
    now: new Date("2026-07-08T12:00:00.000Z"),
    upcomingPosts: [
      // ASC order across the roster (route contract) — c-full's earliest
      // post is at 10:00; the 09:00 post belongs to c-miss and must NOT
      // become c-full's nextPostAt.
      {
        userId: "c-miss",
        scheduledAt: new Date("2026-07-08T09:00:00.000Z"),
        campaignId: "camp-m",
      },
      {
        userId: "c-full",
        scheduledAt: new Date("2026-07-08T10:00:00.000Z"),
        campaignId: "camp-f",
      },
      {
        userId: "c-full",
        scheduledAt: new Date("2026-07-08T18:00:00.000Z"),
        campaignId: "camp-f",
      },
    ],
    todayTasks: [
      // Deliberately unsorted: POST chip first — output must sort by
      // windowStart ASC.
      {
        kind: "POST",
        status: "PENDING",
        windowStart: new Date("2026-07-08T10:10:00.000Z"),
        scheduledPost: { userId: "c-full" },
      },
      {
        kind: "PRE",
        status: "DONE",
        windowStart: new Date("2026-07-08T09:40:00.000Z"),
        scheduledPost: { userId: "c-full" },
      },
      {
        kind: "PRE",
        status: "MISSED",
        windowStart: new Date("2026-07-08T08:40:00.000Z"),
        scheduledPost: { userId: "c-miss" },
      },
    ],
    missedCounts: [
      { userId: "c-miss", count: 2 },
      { userId: "c-full", count: 1 },
    ],
    campaigns: [
      campaign({ id: "camp-f", name: "Fully Set", userId: "c-full" }),
      campaign({
        id: "camp-m",
        name: "Degraded",
        userId: "c-miss",
        postIntervalMin: null,
        driveWatchFolder: {
          folderId: "f-main-m",
          rawFolderId: "f-raw-m",
          readyFolderId: null, // RAW alone is NOT enough
        },
      }),
    ],
  };
}

describe("buildOpsRows — realistic three-creator roster", () => {
  it("derives the exact row for the fully-configured creator (no warnings)", () => {
    const rows = buildOpsRows(rosterInput());
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      creatorId: "c-full",
      creatorName: "Alice Full",
      creatorEmail: "alice@x.com",
      nextPostAt: "2026-07-08T10:00:00.000Z", // own earliest, not roster earliest
      va: { name: "Vera", email: "vera@va.com" },
      todayTasks: [
        // sorted by windowStart ASC despite unsorted input
        {
          kind: "PRE",
          status: "DONE",
          windowStart: "2026-07-08T09:40:00.000Z",
        },
        {
          kind: "POST",
          status: "PENDING",
          windowStart: "2026-07-08T10:10:00.000Z",
        },
      ],
      missedCount: 1,
      warnings: [],
    });
  });

  it("derives the exact empty row for the idle creator (nothing scheduled)", () => {
    const rows = buildOpsRows(rosterInput());
    expect(rows[1]).toEqual({
      creatorId: "c-idle",
      creatorName: null,
      creatorEmail: "bob@x.com",
      nextPostAt: null,
      va: null,
      todayTasks: [],
      missedCount: 0,
      warnings: [WARN_NO_VA],
    });
  });

  it("derives the exact degraded row (missed count, VA-no-profile + READY + interval warnings)", () => {
    const rows = buildOpsRows(rosterInput());
    expect(rows[2]).toEqual({
      creatorId: "c-miss",
      creatorName: "Cara Miss",
      creatorEmail: "cara@x.com",
      nextPostAt: "2026-07-08T09:00:00.000Z",
      va: { name: null, email: "victor@va.com" },
      todayTasks: [
        {
          kind: "PRE",
          status: "MISSED",
          windowStart: "2026-07-08T08:40:00.000Z",
        },
      ],
      missedCount: 2,
      warnings: [
        WARN_NO_VA_PROFILE,
        warnReadyFolder("Degraded"),
        warnPostIntervalUnset("Degraded"),
      ],
    });
  });

  it("keeps rows in creators input order", () => {
    const rows = buildOpsRows(rosterInput());
    expect(rows.map((r) => r.creatorId)).toEqual(["c-full", "c-idle", "c-miss"]);
  });

  it("drops rows for foreign userIds that are not on the roster (no bleed)", () => {
    const input = rosterInput();
    const poisoned: OpsPanelInput = {
      ...input,
      upcomingPosts: [
        {
          userId: "intruder",
          scheduledAt: new Date("2026-07-08T00:30:00.000Z"),
          campaignId: null,
        },
        ...input.upcomingPosts,
      ],
      missedCounts: [...input.missedCounts, { userId: "intruder", count: 9 }],
      campaigns: [
        ...input.campaigns,
        campaign({
          id: "camp-i",
          name: "Intruder Camp",
          userId: "intruder",
          driveWatchFolder: null,
        }),
      ],
    };
    const rows = buildOpsRows(poisoned);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.creatorId)).toEqual(["c-full", "c-idle", "c-miss"]);
    // Intruder's earlier post must not become anyone's nextPostAt.
    expect(rows[0].nextPostAt).toBe("2026-07-08T10:00:00.000Z");
    // Intruder's missed task and campaign warnings never surface.
    expect(rows.map((r) => r.missedCount)).toEqual([1, 0, 2]);
    for (const row of rows) {
      expect(row.warnings).not.toContain(warnNoDriveFolder("Intruder Camp"));
    }
  });

  it("does not mutate its input (todayTasks order preserved after the sorted copy)", () => {
    const input = rosterInput();
    const originalOrder = input.todayTasks.map((t) =>
      t.windowStart.toISOString(),
    );
    buildOpsRows(input);
    expect(input.todayTasks.map((t) => t.windowStart.toISOString())).toEqual(
      originalOrder,
    );
  });
});

describe("config warnings — fire exactly when missing, clear when set", () => {
  function singleCreatorInput(
    campaigns: OpsCampaignInput[],
    withVa = true,
  ): OpsPanelInput {
    return {
      creators: [C_FULL],
      assignments: withVa
        ? [{ creatorUserId: "c-full", vaUserId: "va-1", va: VA_OK }]
        : [],
      vaProfiles: withVa ? [{ vaUserId: "va-1", timezone: "UTC" }] : [],
      now: new Date("2026-07-08T12:00:00.000Z"),
      upcomingPosts: [],
      todayTasks: [],
      missedCounts: [],
      campaigns,
    };
  }

  it("brand campaign with NO driveWatchFolder warns 'no Drive folder linked' (not READY)", () => {
    const rows = buildOpsRows(
      singleCreatorInput([
        campaign({ name: "Unlinked", driveWatchFolder: null }),
      ]),
    );
    expect(rows[0].warnings).toEqual([warnNoDriveFolder("Unlinked")]);
  });

  it("brand campaign with folder but readyFolderId null warns READY even when rawFolderId IS set", () => {
    const rows = buildOpsRows(
      singleCreatorInput([
        campaign({
          name: "HalfSet",
          driveWatchFolder: {
            folderId: "f-main",
            rawFolderId: "f-raw",
            readyFolderId: null,
          },
        }),
      ]),
    );
    expect(rows[0].warnings).toEqual([warnReadyFolder("HalfSet")]);
  });

  it("all warnings clear once READY folder + interval are configured", () => {
    const rows = buildOpsRows(
      singleCreatorInput([campaign({ name: "AllSet" })]),
    );
    expect(rows[0].warnings).toEqual([]);
  });

  it("personal campaigns (brandId null) never warn, however broken", () => {
    const rows = buildOpsRows(
      singleCreatorInput([
        campaign({
          name: "Personal",
          brandId: null,
          postIntervalMin: null,
          driveWatchFolder: null,
        }),
      ]),
    );
    expect(rows[0].warnings).toEqual([]);
  });

  it("two broken brand campaigns each contribute their own warnings", () => {
    const rows = buildOpsRows(
      singleCreatorInput([
        campaign({
          id: "camp-1",
          name: "One",
          driveWatchFolder: null,
          postIntervalMin: null,
        }),
        campaign({
          id: "camp-2",
          name: "Two",
          driveWatchFolder: {
            folderId: "f",
            rawFolderId: null,
            readyFolderId: null,
          },
        }),
      ]),
    );
    expect(rows[0].warnings).toEqual([
      warnNoDriveFolder("One"),
      warnPostIntervalUnset("One"),
      warnReadyFolder("Two"),
    ]);
  });

  it("no VA at all outranks profile checks: only WARN_NO_VA fires", () => {
    const rows = buildOpsRows(singleCreatorInput([], false));
    expect(rows[0].warnings).toEqual([WARN_NO_VA]);
  });

  it("campaign warnings are per-creator: another creator's broken campaign never leaks", () => {
    const input: OpsPanelInput = {
      creators: [C_FULL, C_MISS],
      assignments: [
        { creatorUserId: "c-full", vaUserId: "va-1", va: VA_OK },
        { creatorUserId: "c-miss", vaUserId: "va-2", va: VA_NOPROF },
      ],
      vaProfiles: [
        { vaUserId: "va-1", timezone: "UTC" },
        { vaUserId: "va-2", timezone: "UTC" },
      ],
      now: new Date("2026-07-08T12:00:00.000Z"),
      upcomingPosts: [],
      todayTasks: [],
      missedCounts: [],
      campaigns: [
        campaign({ name: "Fine", userId: "c-full" }),
        campaign({
          name: "Broken",
          userId: "c-miss",
          driveWatchFolder: null,
        }),
      ],
    };
    const rows = buildOpsRows(input);
    expect(rows[0].warnings).toEqual([]);
    expect(rows[1].warnings).toEqual([warnNoDriveFolder("Broken")]);
  });
});
