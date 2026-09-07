import { describe, expect, it } from "vitest";
import { batchPostingCredits } from "../batch-credit-quote";
const input = {
  rows: [{ ref: "a", campaignId: "boost" }, { ref: "b", campaignId: "normal" }, { ref: "c", campaignId: null }],
  campaigns: [{ id: "boost", fulfilment: "BOOSTED" }, { id: "normal", fulfilment: "NORMAL" }],
  platformCount: 3, unitCredits: 0.5,
};
describe("batch posting quote", () => {
  it("prices only live boosted rows in a mixed batch", () => {
    expect(batchPostingCredits(input)).toEqual({ boostedRows: 1, normalRows: 2, credits: 1.5 });
  });
  it("reprices rate, targets and retry subset without charging successful rows twice", () => {
    expect(batchPostingCredits({ ...input, platformCount: 2, unitCredits: 7, only: ["a"] }).credits).toBe(14);
    expect(batchPostingCredits({ ...input, only: ["b"] }).credits).toBe(0);
    expect(batchPostingCredits({ ...input, only: [] }).credits).toBe(0);
  });
  it("keeps an unknown boosted quote unknown and normal posts free", () => {
    expect(batchPostingCredits({ ...input, unitCredits: null }).credits).toBeNull();
    expect(batchPostingCredits({ ...input, unitCredits: null, only: ["b", "c"] }).credits).toBe(0);
    expect(batchPostingCredits({ ...input, platformCount: 0 }).credits).toBe(0);
  });
});
