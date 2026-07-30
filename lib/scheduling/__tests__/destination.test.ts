/**
 * lib/scheduling/__tests__/destination.test.ts
 *
 * The destination seam is INERT in this change: every plan, every origin, still
 * goes to the publish queue. This test exists so that the day someone makes
 * `resolvePublishDestination` return `EXTERNAL_SHEET`, it is a deliberate act
 * with a failing test to update — not an accident nobody notices.
 *
 * No mocks: the resolver is pure.
 */
import { describe, it, expect } from "vitest";
import { resolvePublishDestination } from "../destination";
import type { ScheduleIntent, ScheduleOrigin } from "../types";

const ORIGINS: ScheduleOrigin[] = [
  "CREATOR_API",
  "CREATOR_DRAFT",
  "DRIVE_BATCH_IMPORT",
  "DRIVE_WATCH_WORKER",
  "ULTRA_SCRIPT_DROP",
  "PLANNER_DAILY_ROWS",
  // The 7th creator (owner spec Q12.6 — "Add to Post Planner" on a delivered
  // edit request). Listed here so this file's "every origin" claim stays true.
  "EDIT_REQUEST_DELIVERY",
];

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: "user-1",
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    ...over,
  };
}

describe("resolvePublishDestination — inert until V2 wires the Sheet", () => {
  it("returns PUBLISH_QUEUE for every origin", () => {
    for (const origin of ORIGINS) {
      expect(resolvePublishDestination(intent({ origin }))).toBe("PUBLISH_QUEUE");
    }
  });

  it("returns PUBLISH_QUEUE regardless of video/target/publish shape", () => {
    for (const hasVideo of [true, false]) {
      for (const hasTargets of [true, false]) {
        for (const willPublish of [true, false]) {
          expect(
            resolvePublishDestination(intent({ hasVideo, hasTargets, willPublish })),
          ).toBe("PUBLISH_QUEUE");
        }
      }
    }
  });

  it("is pure — same intent, same answer, no side effects on the intent", () => {
    const i = intent();
    const snapshot = JSON.stringify(i);
    expect(resolvePublishDestination(i)).toBe(resolvePublishDestination(i));
    expect(JSON.stringify(i)).toBe(snapshot);
  });
});
