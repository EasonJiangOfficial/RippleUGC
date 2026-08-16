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
  // ⚠️ 2026-08-15: the plan stays MAX here on purpose now. `DriveWatchPlanOwner`
  // carries no post count, so a past `trialEndsAt` alone no longer demotes the
  // effective plan to FREE (the trial ends on 5 posted videos, not a date) —
  // it resolves MAX and is paused as "trial-not-entitled" instead. See the
  // updated assertion below.
  plan: "MAX",
  trialEndsAt: past(),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};
const activeTrial: DriveWatchPlanOwner = {
  plan: "MAX",
  trialEndsAt: future(),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};
const ultra: DriveWatchPlanOwner = {
  plan: "ULTRA",
  trialEndsAt: null,
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};

describe("drive-watch poller — survives plan lapse (#78 seam)", () => {
  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "skips a LAPSED owner's folder
  // while importing a VALID owner's in the SAME tick", which asserted the
  // lapsed owner's effective plan resolves to FREE (reason "plan-lapsed").
  // Owner ruling: the trial ends on 5 posted videos, not a date. Neither
  // `DriveWatchPlanOwner` nor `EffectivePlanUser` carries a post count, so a
  // past `trialEndsAt` alone can no longer end the trial — the plan stays MAX
  // and the folder is paused as "trial-not-entitled" instead. The SAME-tick
  // mixed-owner behaviour this test exists to prove (one owner imports, the
  // other is skipped, in one pass) is unchanged.
  it("skips a LAPSED owner's folder as trial-not-entitled while importing a VALID owner's in the SAME tick", () => {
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
    expect(logged).toContain("effective plan MAX");
    expect(logged).toContain("[reason: trial-not-entitled]");
  });

  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // This case used to assert "imports for an ACTIVE-trial owner and an ULTRA
  // owner (both effective PRO+)". The owner has since ruled the trial is
  // "5 videos with auto-posting, auto-warmup and auto-editing" — NOT the
  // PRO/MAX feature set — so Drive batch import (a PRO-tier FEATURE, not one
  // of those three) must no longer run for a trial-funded owner even though
  // its effective plan still reads MAX. The ULTRA owner is unaffected: it has
  // no trial (`trialEndsAt: null`) so `isTrialFunded` is false, and it keeps
  // importing exactly as before — this test now proves the split rather than
  // the parity.
  it("imports for the ULTRA owner but SKIPS the ACTIVE-trial owner as trial-not-entitled", () => {
    const folders: FolderRow[] = [
      {
        id: "f-trial",
        userId: "u-trial",
        folderName: "Active Trial",
        folderId: "drive-trial",
        user: activeTrial,
      },
      {
        id: "f-ultra",
        userId: "u-ultra",
        folderName: "Ultra Managed",
        folderId: "drive-ultra",
        user: ultra,
      },
    ];
    const warn = vi.fn();
    const onImport = vi.fn();
    const result = runPollTick(folders, warn, onImport);

    expect(result.imported).toEqual(["f-ultra"]);
    expect(result.skipped).toEqual(["f-trial"]);
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledWith("f-ultra");

    expect(warn).toHaveBeenCalledTimes(1);
    const [logged] = warn.mock.calls[0];
    expect(logged).toContain('drive-watch folder "Active Trial"');
    expect(logged).toContain("user u-trial");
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
