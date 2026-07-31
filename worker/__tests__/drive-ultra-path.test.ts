import { describe, it, expect } from "vitest";
import {
  getNextScheduleTime,
  getNextScheduleTimeForVA,
  slotKey,
} from "@/lib/drive/schedule-time";
import {
  DEFAULT_VA_WORKING_HOURS,
  isVaManagedDriveOwner,
  resolveDriveImportFolderId,
} from "@/lib/drive/va-working-hours";
import { shouldSkipPollForNoPublishableTargets } from "@/lib/drive/publishability-gate";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const TZ = "America/Los_Angeles";
const NOW = new Date("2026-06-15T14:00:00.000Z");

interface VaContext {
  timezone: string;
  workingHours: typeof DEFAULT_VA_WORKING_HOURS;
  vaGlobalScheduled: Date[];
  campaignOccupied: Date[];
}

function resolveDriveNextScheduleTimeMirror(args: {
  isUltra: boolean;
  vaContext: VaContext | null;
  folder: {
    customTimes: string | null;
    scheduleInterval: number | null;
    scheduleStartTime: string | null;
    timezone: string | null;
    campaign: { dailyVideos: number };
  };
  lastScheduledAt: Date;
  scheduledTodayCount: number;
  occupiedSlotKeys: Set<number>;
  now: Date;
}): Date | null {
  if (args.isUltra && args.vaContext) {
    return getNextScheduleTimeForVA({
      timezone: args.vaContext.timezone,
      workingHours: args.vaContext.workingHours,
      dailyVideos: args.folder.campaign.dailyVideos,
      now: args.now,
      vaGlobalScheduled: args.vaContext.vaGlobalScheduled,
      campaignOccupied: args.vaContext.campaignOccupied,
    });
  }
  return getNextScheduleTime(
    args.folder.customTimes,
    args.folder.scheduleInterval,
    args.folder.scheduleStartTime,
    args.lastScheduledAt,
    args.folder.campaign.dailyVideos,
    args.scheduledTodayCount,
    args.folder.timezone,
    args.now,
    args.occupiedSlotKeys,
  );
}

describe("managed-creator drive folder selection", () => {
  it("imports from readyFolderId and never rawFolderId", () => {
    const folder = {
      folderId: "main",
      readyFolderId: "ready-123",
      rawFolderId: "raw-456",
    };
    // Spec Q17: the worker's READY-import gate keys on roster MEMBERSHIP, not
    // the deleted ULTRA plan.
    expect(isVaManagedDriveOwner({ managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS })).toBe(true);
    expect(resolveDriveImportFolderId(folder, true)).toBe("ready-123");
    expect(resolveDriveImportFolderId(folder, true)).not.toBe(folder.rawFolderId);
  });
});

// ── Inc 8 fix #3: the publishability early-return must not blind the Ultra
// READY import. A no-publishable-target folder used to `return` BEFORE download
// / Video.create, so the Ultra READY file was neither imported/deduped nor
// held/alerted — invisible. Ultra now always runs the import→match→attach/hold
// path (targets are assigned later at VA approval); non-Ultra still bails.
describe("ULTRA publishability gate (fix #3)", () => {
  it("ULTRA never skips the poll on publishability — imports + holds even with zero publishable targets", () => {
    expect(
      shouldSkipPollForNoPublishableTargets({ anyPublishable: false, isUltra: true }),
    ).toBe(false);
    expect(
      shouldSkipPollForNoPublishableTargets({ anyPublishable: true, isUltra: true }),
    ).toBe(false);
  });

  it("NON-Ultra still bails when nothing is publishable (spend guardrail preserved)", () => {
    expect(
      shouldSkipPollForNoPublishableTargets({ anyPublishable: false, isUltra: false }),
    ).toBe(true);
    expect(
      shouldSkipPollForNoPublishableTargets({ anyPublishable: true, isUltra: false }),
    ).toBe(false);
  });
});

describe("ULTRA drive scheduling mirror", () => {
  const folder = {
    customTimes: null,
    scheduleInterval: 120,
    scheduleStartTime: "09:00",
    timezone: "America/New_York",
    campaign: { dailyVideos: 3 },
  };

  it("uses VA slots for ULTRA instead of creator interval mode", () => {
    const vaContext: VaContext = {
      timezone: TZ,
      workingHours: DEFAULT_VA_WORKING_HOURS,
      vaGlobalScheduled: [],
      campaignOccupied: [],
    };
    const ultraTime = resolveDriveNextScheduleTimeMirror({
      isUltra: true,
      vaContext,
      folder,
      lastScheduledAt: NOW,
      scheduledTodayCount: 1,
      occupiedSlotKeys: new Set(),
      now: NOW,
    });
    const maxTime = resolveDriveNextScheduleTimeMirror({
      isUltra: false,
      vaContext: null,
      folder,
      lastScheduledAt: NOW,
      scheduledTodayCount: 1,
      occupiedSlotKeys: new Set(),
      now: NOW,
    });
    expect(ultraTime!.toISOString()).toBe("2026-06-15T16:00:00.000Z");
    // Creator interval mode snaps to the startTime grid (09:00 + k*2h, NY):
    // the first grid slot after the 10:00 NY (=NOW) last post is 11:00 NY =
    // 15:00 UTC. (Decoupled from dailyVideos; not lastScheduledAt+interval.)
    expect(maxTime!.toISOString()).toBe("2026-06-15T15:00:00.000Z");
    // Second VA slot in the same batch must advance to 13:00 PDT
    vaContext.vaGlobalScheduled.push(ultraTime!);
    vaContext.campaignOccupied.push(ultraTime!);
    const ultraSecond = resolveDriveNextScheduleTimeMirror({
      isUltra: true,
      vaContext,
      folder,
      lastScheduledAt: NOW,
      scheduledTodayCount: 1,
      occupiedSlotKeys: new Set(),
      now: NOW,
    });
    const maxSecond = resolveDriveNextScheduleTimeMirror({
      isUltra: false,
      vaContext: null,
      folder,
      lastScheduledAt: maxTime!,
      scheduledTodayCount: 2,
      occupiedSlotKeys: new Set(),
      now: NOW,
    });
    expect(ultraSecond!.toISOString()).toBe("2026-06-15T20:00:00.000Z");
    // Creator grid continues: after the 11:00 NY (=15:00 UTC) slot, the next
    // grid slot is 13:00 NY = 17:00 UTC.
    expect(maxSecond!.toISOString()).toBe("2026-06-15T17:00:00.000Z");
  });

  it("tracks VA conflicts across a batch like the worker poll loop", () => {
    const vaContext: VaContext = {
      timezone: TZ,
      workingHours: DEFAULT_VA_WORKING_HOURS,
      vaGlobalScheduled: [],
      campaignOccupied: [],
    };
    const times: Date[] = [];
    for (let i = 0; i < 3; i++) {
      const t = resolveDriveNextScheduleTimeMirror({
        isUltra: true,
        vaContext,
        folder,
        lastScheduledAt: NOW,
        scheduledTodayCount: 0,
        occupiedSlotKeys: new Set(),
        now: NOW,
      });
      expect(t).not.toBeNull();
      times.push(t!);
      vaContext.vaGlobalScheduled.push(t!);
      vaContext.campaignOccupied.push(t!);
    }
    expect(new Set(times.map(slotKey)).size).toBe(3);
  });
});
