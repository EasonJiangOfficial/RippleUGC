import { describe, expect, it } from "vitest";
import { isApprovalVideoReady } from "../approval-ready";

describe("approval requires the finished attached cut", () => {
  it.each([
    { videoId: null },
    // Raw clips at an editor: the named job's clock is the signal (2026-10-13).
    { videoId: "raw", creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z") },
    { videoId: "raw", editedVideoId: "finished", creativePhase: "FEEDBACK" },
    { videoId: "raw", plannedEditRequests: [{ status: "AVAILABLE" }] },
    { videoId: "raw", creativePhase: "FILMING", plannedEditRequests: [{ status: "CLAIMED" }] },
    { videoId: null, plannedEditRequests: [{ status: "DELIVERED" }] },
  ])("refuses unfinished footage %j", (row) => {
    expect(isApprovalVideoReady(row)).toBe(false);
  });
  it.each([
    { videoId: "finished" },
    // A card only dragged into Editing is a label; its video is the creator's own cut.
    { videoId: "own-cut", creativePhase: "EDITING" },
    { videoId: "finished", editedVideoId: "finished", creativePhase: "FEEDBACK" },
    { videoId: "finished", plannedEditRequests: [{ status: "DELIVERED" }] },
    { videoId: "chosen-original", plannedEditRequests: [{ status: "CANCELLED" }] },
  ])("allows attached ready footage %j", (row) => {
    expect(isApprovalVideoReady(row)).toBe(true);
  });
});
