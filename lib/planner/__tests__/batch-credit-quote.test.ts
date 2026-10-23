import { describe, expect, it } from "vitest";
import { batchPostingCredits } from "../batch-credit-quote";
const input = {
  rows: [{ ref: "a", campaignId: "boost" }, { ref: "b", campaignId: "normal" }, { ref: "c", campaignId: null }],
  campaigns: [{ id: "boost", fulfilment: "BOOSTED" }, { id: "normal", fulfilment: "NORMAL" }],
  platformCount: 3, unitCredits: 0.5,
};
// SPEC CHANGE 2026-10-21. Owner: "disable the credits system except for
// editing" and "for posting boosted posting no longer exists". These cases
// used to price live boosted rows at unitCredits per platform. A batch's
// posting quote is now 0 for every row, even a (pre-migration) BOOSTED one.
describe("batch posting quote", () => {
  it("prices no row in a mixed batch — posting is free and no row is boosted", () => {
    expect(batchPostingCredits(input)).toEqual({ boostedRows: 0, normalRows: 3, credits: 0 });
  });
  it("stays 0 whatever rate, target count or retry subset arrives", () => {
    expect(batchPostingCredits({ ...input, platformCount: 2, unitCredits: 7, only: ["a"] })).toEqual({ boostedRows: 0, normalRows: 1, credits: 0 });
    expect(batchPostingCredits({ ...input, only: ["b"] }).credits).toBe(0);
    expect(batchPostingCredits({ ...input, only: [] }).credits).toBe(0);
  });
  it("an unknown rate is still 0, never an unknown quote", () => {
    expect(batchPostingCredits({ ...input, unitCredits: null }).credits).toBe(0);
    expect(batchPostingCredits({ ...input, unitCredits: null, only: ["b", "c"] }).credits).toBe(0);
    expect(batchPostingCredits({ ...input, platformCount: 0 }).credits).toBe(0);
  });
});
