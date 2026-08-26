/**
 * Worker-seam test: the drive-watch poller SURVIVES an owner's plan lapse (#78).
 *
 * The bug: `processDriveWatchFolder` gated the owner's plan only at watch
 * CREATION (requireSoftwareFeatureUser in the route). The poller re-checked NOTHING, so a
 * folder provisioned during a trial kept auto-importing FOREVER once the trial
 * lapsed. The fix adds a FAIL-CLOSED owner-EFFECTIVE-plan re-check at the very
 * top of processDriveWatchFolder, backed by the pure `evaluateDriveWatchPlan`
 * seam (lib/drive/plan-gate.ts).
 *
 * worker/index.ts registers BullMQ Workers at import time (top-level side
 * effects), so — following the established pattern in
 * drive-watch-archived-skip.test.ts / drive-watch-targets.test.ts — this test
 * exercises the REAL seam helper through a faithful mirror of the poller loop's
 * gate step, rather than importing the worker module. The mirror below is the
 * EXACT decision sequence wired into processDriveWatchFolder:
 *
 *     const planDecision = evaluateDriveWatchPlan(folder.user);
 *     if (!planDecision.allowed) {
 *       console.warn(`${label} ${driveWatchPlanSkipMessage(folder, planDecision)}`);
 *       return;                       // ← folder skipped, NO import
 *     }
 *     // …proceeds to Drive import…    // ← folder imported
 *
 * The test asserts EXACT side effects: which folder ids imported, which were
 * skipped, and the structured skip reason logged for each skip.
 */
import { describe, it, expect, vi } from "vitest";

import {
  evaluateDriveWatchPlan,
  driveWatchPlanSkipMessage,
  type DriveWatchPlanOwner,
} from "@/lib/drive/plan-gate";

const HOUR = 60 * 60 * 1000;
const future = () => new Date(Date.now() + 72 * HOUR);
const past = () => new Date(Date.now() - 72 * HOUR);

interface FolderRow {
  id: string;
  userId: string;
  folderName: string | null;
  folderId: string;
  user: DriveWatchPlanOwner;
}

interface TickResult {
  imported: string[];
  skipped: string[];
  logs: string[];
}

/**
 * Faithful mirror of the poller loop's per-folder gate step (see file header).
 * `onImport` stands in for the Drive-import side effect the real function runs
 * AFTER the gate — the test asserts it is invoked only for allowed owners.
 */
function runPollTick(
  folders: FolderRow[],
  warn: (msg: string) => void,
  onImport: (folderId: string) => void,
): TickResult {
  const imported: string[] = [];
  const skipped: string[] = [];
  const logs: string[] = [];
  for (const folder of folders) {
    const label = `[drive-watch] [${folder.folderName || folder.folderId || folder.id}]`;
    const decision = evaluateDriveWatchPlan(folder.user);
    if (!decision.allowed) {
      const line = `${label} ${driveWatchPlanSkipMessage(folder, decision)}`;
      warn(line);
      logs.push(line);
      skipped.push(folder.id);
      continue;
    }
    onImport(folder.id);
    imported.push(folder.id);
  }
  return { imported, skipped, logs };
}

const paidMax: DriveWatchPlanOwner = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_paid",
  trialDecisionMade: true,
};
const lapsedTrial: DriveWatchPlanOwner = {
  // The defect shape: plan stays MAX, but the trial is SPENT undecided with no
  // real sub → effective plan is FREE.
  // ⚠️ The five posts, not the past date, are what end it (owner ruling
  // 2026-08-15) — `trialEndsAt` is only the marker that a trial exists.
  plan: "MAX",
  trialEndsAt: past(),
  scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
    createdAt: new Date(2026, 0, i + 1),
  })),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};
const activeTrial: DriveWatchPlanOwner = {
  plan: "MAX",
  trialEndsAt: future(),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};

describe("drive-watch poller — survives plan lapse (#78 seam)", () => {
  // ⚠️ INVERTED TWICE, NEVER DELETED.
  //
  // 2026-08-15: the reason moved from "plan-lapsed" to "trial-not-entitled" on
  // the premise that neither `DriveWatchPlanOwner` nor `EffectivePlanUser`
  // carried a post count, so a past `trialEndsAt` could no longer end a trial
  // and the plan stayed MAX.
  //
  // 2026-08-26: THAT PREMISE IS GONE. Production's post-budget trial rides
  // inside `EFFECTIVE_PLAN_SELECT` (`creatorTrialGrantedAt` + the at-most-five
  // settled `scheduledPosts`), and this fixture supplies the five — so the
  // trial IS spent, `effectivePlan` resolves FREE, and "plan-lapsed" is once
  // again the honest reason. The SAME-tick mixed-owner behaviour this case
  // exists to prove (one owner imports, the other is skipped, in one pass) is
  // unchanged, and the ACTIVE-trial case below still pins "trial-not-entitled".
  it("skips a SPENT-trial owner's folder as plan-lapsed while importing a VALID owner's in the SAME tick", () => {
    const folders: FolderRow[] = [
      {
        id: "f-valid",
        userId: "u-valid",
        folderName: "Valid Paid MAX",
        folderId: "drive-valid",
        user: paidMax,
      },
      {
        id: "f-lapsed",
        userId: "u-lapsed",
        folderName: "Lapsed Trial",
        folderId: "drive-lapsed",
        user: lapsedTrial,
      },
    ];
    const warn = vi.fn();
    const onImport = vi.fn();
    const result = runPollTick(folders, warn, onImport);

    // EXACT side effects: only the valid folder imported; only the lapsed one skipped.
    expect(result.imported).toEqual(["f-valid"]);
    expect(result.skipped).toEqual(["f-lapsed"]);
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledWith("f-valid");

    // The skip is LOGGED with the structured reason (owner + effective plan).
    expect(warn).toHaveBeenCalledTimes(1);
    const [logged] = warn.mock.calls[0];
    expect(logged).toContain('drive-watch folder "Lapsed Trial"');
    expect(logged).toContain("row f-lapsed");
    expect(logged).toContain("user u-lapsed");
    expect(logged).toContain("effective plan FREE");
    expect(logged).toContain("[reason: plan-lapsed]");
  });

  // ⚠️ INVERTED 2026-08-26, NOT DELETED. This asserted an ACTIVE trial IMPORTS
  // ("effective PRO+"). It predates the `trial-not-entitled` rule the same
  // module now carries: a trial-funded account resolves to MAX but was never
  // entitled to Drive batch import (owner, 2026-08-14 — the trial is 5 videos
  // with auto-posting, not the full feature set). Both halves of that rule now
  // live in `evaluateDriveWatchPlan`, and the two cases in this file used to
  // contradict each other. The one that survives is the rule.
  it("pauses an ACTIVE-trial owner as trial-not-entitled (MAX, but never entitled)", () => {
    const folders: FolderRow[] = [
      {
        id: "f-trial",
        userId: "u-trial",
        folderName: "Active Trial",
        folderId: "drive-trial",
        user: activeTrial,
      },
    ];
    const warn = vi.fn();
    const onImport = vi.fn();
    const result = runPollTick(folders, warn, onImport);

    expect(result.imported).toEqual([]);
    expect(result.skipped).toEqual(["f-trial"]);
    expect(warn).toHaveBeenCalledTimes(1);
    const [logged] = warn.mock.calls[0];
    expect(logged).toContain("effective plan MAX");
    expect(logged).toContain("[reason: trial-not-entitled]");
  });

  it("fails CLOSED and logs owner-missing when the owner relation is absent", () => {
    // Defensive: a deleted owner (null relation) must skip, never import.
    const folders: FolderRow[] = [
      {
        id: "f-orphan",
        userId: "u-gone",
        folderName: "Orphaned",
        folderId: "drive-orphan",
        user: null as unknown as DriveWatchPlanOwner,
      },
      {
        id: "f-ok",
        userId: "u-ok",
        folderName: "Still Paid",
        folderId: "drive-ok",
        user: paidMax,
      },
    ];
    const warn = vi.fn();
    const onImport = vi.fn();
    const result = runPollTick(folders, warn, onImport);

    expect(result.imported).toEqual(["f-ok"]);
    expect(result.skipped).toEqual(["f-orphan"]);
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("[reason: owner-missing]");
  });

  it("skips EVERY folder when EVERY owner has lapsed (no import leaks through)", () => {
    const folders: FolderRow[] = [
      {
        id: "f1",
        userId: "u1",
        folderName: "One",
        folderId: "d1",
        user: lapsedTrial,
      },
      {
        id: "f2",
        userId: "u2",
        folderName: "Two",
        folderId: "d2",
        user: {
          plan: "FREE",
          trialEndsAt: null,
          stripeSubscriptionId: null,
          trialDecisionMade: true,
        },
      },
    ];
    const warn = vi.fn();
    const onImport = vi.fn();
    const result = runPollTick(folders, warn, onImport);

    expect(result.imported).toEqual([]);
    expect(result.skipped).toEqual(["f1", "f2"]);
    expect(onImport).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
