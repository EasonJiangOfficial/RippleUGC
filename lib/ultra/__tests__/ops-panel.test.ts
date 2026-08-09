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

describe("buildOpsRows — next post + roster shape", () => {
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

  it("returns an empty list for an empty roster and does not invent rows", () => {
    const rows = buildOpsRows(baseInput({ creators: [] }));
    expect(rows).toEqual([]);
  });

  it("keeps rows in creators input order", () => {
    const rows = buildOpsRows(baseInput({ creators: [CREATOR_B, CREATOR_A] }));
    expect(rows.map((r) => r.creatorId)).toEqual([CREATOR_B.id, CREATOR_A.id]);
  });
});

/*
 * TOMBSTONE (2026-08-08) — TWO DESCRIBE BLOCKS WERE DELETED FROM THIS FILE.
 *
 *   1. "buildOpsRows — next post / today tasks / missed count" also asserted
 *      that today's `VaWarmupTask` rows mapped to per-creator chips sorted by
 *      `windowStart`, that the DB-counted all-time MISSED totals landed on the
 *      right creator (0 when absent), and that the sort did not mutate the
 *      caller's array. Its non-warmup cases survive above.
 *
 *   2. "buildOpsRows — per-VA local-day windowing (F1)" proved the whole
 *      timezone clamp: a Tokyo VA (UTC+9) whose local day straddles UTC
 *      midnight saw the 2026-07-07T20:00Z task and NOT the 2026-07-08T18:00Z
 *      one, a UTC VA saw the mirror image, a VA with no profile fell back to the
 *      UTC day, and MISSED totals were byte-identical across zones.
 *
 * BOTH existed only to place WARMUP chips on the right day. The in-app warmup
 * product was deleted (see lib/posts/warmup-gate.ts), taking `todayTasks`,
 * `missedCounts`, `OpsWarmupChip` and `localDayWindow` with it — the panel is no
 * longer day-windowed at all, so there is nothing left for these to assert.
 *
 * ⚠️ IF A DAY-WINDOWED FIELD IS EVER ADDED BACK TO THIS PANEL, RESTORE BLOCK 2.
 * The Tokyo-straddles-UTC-midnight case is the one that catches a naive
 * `utcStartOfDay` implementation, and it was written because the panel shipped
 * with exactly that bug.
 */
