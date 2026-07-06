import { describe, expect, it } from "vitest";
import {
  buildDigestCardSvg,
  renderDigestCardImage,
} from "@/lib/community/digest-card-image";
import type { CreatorDigestData } from "@/lib/community/discord-digest";

const sampleData: CreatorDigestData = {
  creatorId: "c1",
  brandId: "b1",
  hasContent: true,
  totalViews: 12_400,
  viewsDelta: 812,
  viewPerformance: "up",
  videosYesterday: 2,
  dueToday: ["Film Phrasely slot 1"],
  overdueTodos: 0,
  openTodos: 1,
  roadmapDueToday: [],
  roadmapOverdue: [],
  wins: [{ title: "Views up", message: "Nice momentum" }],
  videosTodayByBrand: [
    {
      brandLabel: "Phrasely",
      accentColor: "#6366f1",
      totalDue: 3,
      campaigns: [{ name: "Main", color: "#6366f1", dueToday: 3, dailyTarget: 6 }],
    },
  ],
  roadmap: {
    itemsLeft: 4,
    overdue: 0,
    nextTitle: "Post daily for a week",
    currentStep: 2,
    totalSteps: 8,
  },
};

describe("digest card image", () => {
  it("uses bundled Inter instead of system-ui in the SVG", () => {
    const svg = buildDigestCardSvg(sampleData, "User Generated Motion");
    expect(svg).toContain('font-family="Inter,sans-serif"');
    expect(svg).not.toContain("system-ui");
    expect(svg).toContain("Daily rundown");
    expect(svg).toContain("Phrasely");
  });

  it("renders readable PNG bytes with bundled fonts", async () => {
    const png = await renderDigestCardImage(sampleData, "User Generated Motion");
    expect(png.byteLength).toBeGreaterThan(8_000);
    expect(Buffer.from(png.slice(0, 8)).toString("hex")).toBe("89504e470d0a1a0a");
  });
});
