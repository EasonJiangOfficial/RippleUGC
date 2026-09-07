import { describe, expect, it } from "vitest";
import { isApprovalVideoReady } from "../approval-ready";

describe("approval requires the finished attached cut", () => {
  it.each([
    { videoId: null },
    { videoId: "raw", creativePhase: "EDITING" },
    { videoId: "raw", editedVideoId: "finished", creativePhase: "FEEDBACK" },
    { videoId: "raw", plannedEditRequests: [{ status: "AVAILABLE" }] },
    { videoId: "raw", creativePhase: "FILMING", plannedEditRequests: [{ status: "CLAIMED" }] },
    { videoId: null, plannedEditRequests: [{ status: "DELIVERED" }] },
  ])("refuses unfinished footage %j", (row) => {
    expect(isApprovalVideoReady(row)).toBe(false);
  });
  it.each([
    { videoId: "finished" },
    { videoId: "finished", editedVideoId: "finished", creativePhase: "FEEDBACK" },
    { videoId: "finished", plannedEditRequests: [{ status: "DELIVERED" }] },
    { videoId: "chosen-original", plannedEditRequests: [{ status: "CANCELLED" }] },
  ])("allows attached ready footage %j", (row) => {
    expect(isApprovalVideoReady(row)).toBe(true);
  });
});
