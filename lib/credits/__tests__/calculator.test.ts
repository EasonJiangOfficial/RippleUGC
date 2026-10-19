import { describe, expect, it } from "vitest";
import { calculateCreditUsage, calculateBrandQuote } from "../calculator";
import { priceCredits } from "../rates";

const input = { videosPerDay: "2", daysPerMonth: "30", editedVideos: "10", extraBoostedDeals: "0", mode: "BOOSTED" as const, platforms: ["TIKTOK", "INSTAGRAM", "YOUTUBE", "FACEBOOK"] as const };
describe("credit calculator", () => {
  it("charges all four destinations and editing once per video", () => {
    expect(calculateCreditUsage(input)).toMatchObject({ ok: true, monthlyVideos: 60, destinationPosts: 240, billableDestinations: 4, postingCredits: priceCredits("PREMIUM_POST", 240), editingCredits: priceCredits("EDIT", 10), totalCredits: 160 });
  });
  it("charges Facebook crossposting as a distinct delivery", () => {
    const withFacebook = calculateCreditUsage(input);
    const without = calculateCreditUsage({ ...input, platforms: ["TIKTOK", "INSTAGRAM", "YOUTUBE"] });
    expect(withFacebook.ok && without.ok && withFacebook.totalCredits - without.totalCredits).toBe(priceCredits("PREMIUM_POST", 60));
  });
  it("prices 120 four-platform videos at 240 credits, or 720 when all edited", () => {
    expect(calculateCreditUsage({ ...input, videosPerDay: 4, editedVideos: 0 })).toMatchObject({ ok: true, postingCredits: 240, totalCredits: 240 });
    expect(calculateCreditUsage({ ...input, videosPerDay: 4, editedVideos: 120 })).toMatchObject({ ok: true, postingCredits: 240, editingCredits: 480, totalCredits: 720 });
  });
  it("prices Boosted Snapchat at 0.5 per video like every platform, and refuses it in normal mode", () => {
    expect(calculateCreditUsage({ ...input, editedVideos: 0, platforms: ["INSTAGRAM", "SNAPCHAT"] })).toMatchObject({ ok: true, billableDestinations: 2, postingCredits: priceCredits("PREMIUM_POST", 120), totalCredits: 60 });
    expect(calculateCreditUsage({ ...input, editedVideos: 0, platforms: ["SNAPCHAT"] })).toMatchObject({ ok: true, postingCredits: 30 });
    expect(calculateCreditUsage({ ...input, mode: "NATIVE", platforms: ["TIKTOK", "SNAPCHAT"] })).toMatchObject({ ok: false, errors: { platforms: expect.stringMatching(/Snapchat posts only through Boosted/) } });
  });
  it("keeps native Facebook independent and posting free", () => {
    expect(calculateCreditUsage({ ...input, mode: "NATIVE", platforms: ["FACEBOOK"] })).toMatchObject({ ok: true, postingCredits: 0, editingCredits: 40, totalCredits: 40, destinationPosts: 60 });
  });
  it.each([28, 29, 30, 31])("uses %i days without rounding the month", daysPerMonth => {
    expect(calculateCreditUsage({ ...input, daysPerMonth, editedVideos: 0 })).toMatchObject({ ok: true, monthlyVideos: daysPerMonth * 2, postingCredits: priceCredits("PREMIUM_POST", daysPerMonth * 8) });
  });
  it("prices only extra deals, even when no videos are planned", () => {
    expect(calculateCreditUsage({ ...input, videosPerDay: 0, editedVideos: 0, extraBoostedDeals: 2 })).toMatchObject({ ok: true, postingCredits: 0, editingCredits: 0, dealCredits: priceCredits("BOOSTED_CAMPAIGN", 2), totalCredits: 60 });
  });
  it("accepts a genuinely zero workload", () => {
    expect(calculateCreditUsage({ ...input, videosPerDay: 0, editedVideos: 0 })).toMatchObject({ ok: true, totalCredits: 0 });
  });
  it.each([
    { videosPerDay: "" }, { videosPerDay: -1 }, { videosPerDay: 1.5 }, { videosPerDay: Infinity }, { videosPerDay: NaN },
    { daysPerMonth: 0 }, { daysPerMonth: 32 }, { editedVideos: 61 }, { editedVideos: "" }, { extraBoostedDeals: -1 },
    { extraBoostedDeals: Number.MAX_SAFE_INTEGER }, { videosPerDay: Number.MAX_SAFE_INTEGER }, { platforms: [] }, { platforms: ["FACEBOOK"] },
  ])("refuses invalid input %j without a plausible total", patch => {
    expect(calculateCreditUsage({ ...input, ...patch })).toMatchObject({ ok: false });
    expect(calculateCreditUsage({ ...input, ...patch })).not.toHaveProperty("totalCredits");
  });
  it("estimates volumes beyond the older pack estimator's ceiling", () => {
    expect(calculateCreditUsage({ ...input, videosPerDay: 100 })).toMatchObject({ ok: true, monthlyVideos: 3000, destinationPosts: 12000 });
  });
});

const assumptions = { creatorCount: "2", minPerDay: "1", selectedPerDay: "2", maxPerDay: "4", daysPerMonth: "30", editingPercent: "50", postingCost: "0.20", creatorSetCost: "25", editingCost: "3.50", marginPercent: "50", postingPrice: "1.60", creatorSetPrice: "50", editingPrice: "7" };
describe("brand team quote", () => {
  it("scales one selling rate across minimum, selected and maximum team volume", () => {
    expect(calculateBrandQuote(input, assumptions)).toMatchObject({ ok: true, scenarios: [
      { label: "Minimum", teamVideos: 60, teamEditedVideos: 30, teamCredits: 240, teamCost: 203, teamQuote: 406, contribution: 203 },
      { label: "Selected", teamVideos: 120, teamEditedVideos: 60, teamCredits: 480, teamCost: 356, teamQuote: 712, contribution: 356 },
      { label: "Maximum", teamVideos: 240, teamEditedVideos: 120, teamCredits: 960, teamCost: 662, teamQuote: 1324, contribution: 662 },
    ] });
  });
  it("keeps personal volume, editing and extra deals out of the brand scenarios", () => {
    expect(calculateBrandQuote({ ...input, editedVideos: "", extraBoostedDeals: 99, videosPerDay: "" }, assumptions)).toEqual(calculateBrandQuote(input, assumptions));
  });
  it("rounds advisory unit prices up without changing the entered selling rates", () => {
    const result = calculateBrandQuote(input, { ...assumptions, creatorSetCost: "0.01", marginPercent: "33.33", creatorSetPrice: "0" });
    expect(result).toMatchObject({ ok: true, suggestedCreatorSetPrice: 0.02, scenarios: [{ teamQuote: 306 }, { teamQuote: 612 }, { teamQuote: 1224 }] });
  });
  it("keeps the fixed fee once per active creator even at zero volume", () => {
    expect(calculateBrandQuote(input, { ...assumptions, minPerDay: 0, selectedPerDay: 0, maxPerDay: 0 })).toMatchObject({ ok: true, scenarios: [
      { teamVideos: 0, teamEditedVideos: 0, teamCredits: 0, teamCost: 50, teamQuote: 100 },
      { teamCost: 50, teamQuote: 100 }, { teamCost: 50, teamQuote: 100 },
    ] });
  });
  it.each([28, 29, 30, 31])("uses exactly %i days in each scenario", daysPerMonth => {
    expect(calculateBrandQuote(input, { ...assumptions, daysPerMonth })).toMatchObject({ ok: true, scenarios: [{ teamVideos: daysPerMonth * 2 }, { teamVideos: daysPerMonth * 4 }, { teamVideos: daysPerMonth * 8 }] });
  });
  it("rounds edits up per creator within each scenario, never above its volume", () => {
    expect(calculateBrandQuote(input, { ...assumptions, daysPerMonth: 1, editingPercent: "0.01" })).toMatchObject({ ok: true, scenarios: [{ teamEditedVideos: 2 }, { teamEditedVideos: 2 }, { teamEditedVideos: 2 }] });
    expect(calculateBrandQuote(input, { ...assumptions, daysPerMonth: 1, editingPercent: 100 })).toMatchObject({ ok: true, scenarios: [{ teamEditedVideos: 2 }, { teamEditedVideos: 4 }, { teamEditedVideos: 8 }] });
  });
  it("allows zero selling rates and reports negative contribution honestly", () => {
    expect(calculateBrandQuote(input, { ...assumptions, postingPrice: 0, creatorSetPrice: 0, editingPrice: 0, marginPercent: 0 })).toMatchObject({ ok: true, scenarios: [{ teamQuote: 0, contribution: -203, contributionPercent: null }, { teamQuote: 0, contribution: -356 }, { teamQuote: 0, contribution: -662 }] });
  });
  it("does not apply Swello costs to native posting", () => {
    expect(calculateBrandQuote({ ...input, mode: "NATIVE" }, assumptions)).toMatchObject({ ok: false });
  });
  it.each([{ creatorCount: "" }, { creatorCount: 0 }, { creatorCount: 1.2 }, { postingCost: "" }, { postingCost: -1 }, { editingCost: Infinity }, { creatorSetCost: "1.001" }, { marginPercent: 100 }, { marginPercent: -1 }, { marginPercent: "50.001" }, { creatorCount: Number.MAX_SAFE_INTEGER }, { postingCost: Number.MAX_SAFE_INTEGER }, { minPerDay: 3 }, { maxPerDay: 1 }, { selectedPerDay: 5 }, { minPerDay: -1 }, { selectedPerDay: "" }, { maxPerDay: 1.5 }, { daysPerMonth: 32 }, { daysPerMonth: 0 }, { editingPercent: 101 }, { editingPercent: -1 }, { postingPrice: "1.001" }, { creatorSetPrice: Infinity }])("rejects invalid or unsafe assumptions %j", patch => {
    const result = calculateBrandQuote(input, { ...assumptions, ...patch });
    expect(result).toMatchObject({ ok: false });
    expect(result).not.toHaveProperty("scenarios");
  });
});
