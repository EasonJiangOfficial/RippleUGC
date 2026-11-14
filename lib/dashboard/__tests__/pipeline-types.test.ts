import { describe, expect, it } from "vitest";
import { emptyPipelineCounts, PIPELINE_PHASES } from "../pipeline-types";

describe("pipeline counts", () => {
  it("includes every planner phase in order, with zero counts", () => {
    const counts = emptyPipelineCounts();
    expect(Object.keys(counts)).toEqual([...PIPELINE_PHASES]);
    expect(Object.values(counts)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("returns independent counts for each campaign", () => {
    const first = emptyPipelineCounts();
    first.FILMING = 4;
    expect(emptyPipelineCounts().FILMING).toBe(0);
  });
});
