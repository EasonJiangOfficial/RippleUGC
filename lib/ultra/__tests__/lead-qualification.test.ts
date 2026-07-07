import { describe, it, expect } from "vitest";
import { isUltraQualified, formatUltraApplicationNotes } from "@/lib/ultra/lead-qualification";

describe("lead-qualification", () => {
  it("qualifies high-volume creators", () => {
    expect(isUltraQualified(8000, 6, 2)).toBe(true);
    expect(isUltraQualified(5000, 5, 1)).toBe(false);
    expect(isUltraQualified(8000, 4, 2)).toBe(false);
  });

  it("formats application notes", () => {
    expect(
      formatUltraApplicationNotes(
        { email: "a@test.com", monthlyRevenue: 8000, deals: 3, videosPerDay: 6 },
        true,
      ),
    ).toContain("Monthly UGC revenue: $8,000");
  });
});
