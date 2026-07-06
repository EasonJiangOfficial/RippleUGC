import { describe, it, expect } from "vitest";
import { creativePhaseForPublishOutcome } from "@/lib/planner/publish-creative-phase";

describe("creativePhaseForPublishOutcome", () => {
  it("maps full publish to POSTED", () => {
    expect(creativePhaseForPublishOutcome("PUBLISHED")).toBe("POSTED");
  });

  it("maps partial publish to ERROR", () => {
    expect(creativePhaseForPublishOutcome("PARTIALLY_PUBLISHED")).toBe("ERROR");
  });

  it("leaves failed/cancelled untouched", () => {
    expect(creativePhaseForPublishOutcome("FAILED")).toBeUndefined();
    expect(creativePhaseForPublishOutcome("CANCELLED")).toBeUndefined();
  });
});
