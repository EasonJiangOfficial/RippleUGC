import { Resvg } from "@resvg/resvg-js";
import { describe, expect, it } from "vitest";
import {
  buildDigestCardSvg,
  renderDigestCardImage,
} from "@/lib/community/digest-card-image";
import {
  DIGEST_CARD_FONT_FAMILY,
  loadDigestCardFontFiles,
} from "@/lib/community/digest-card-fonts";
import type { CreatorDigestData } from "@/lib/community/discord-digest";

// NOTE: the daily rundown no longer attaches this card (owner, 2026-08-18) —
// deliverCreatorDigest sends text only. The renderer is kept and still tested,
// but nothing in production calls it today.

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
  weeklyGoalsDueToday: [],
  weeklyGoalsOverdue: 0,
  openWeeklyGoals: 0,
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
  income: { monthly: 1200, daily: 40 },
  roadmap: {
    itemsLeft: 4,
    overdue: 0,
    nextTitle: "Post daily for a week",
    currentStep: 2,
    totalSteps: 8,
  },
};

describe("digest card SVG", () => {
  it("uses bundled Inter instead of system-ui", () => {
    const svg = buildDigestCardSvg(sampleData, "User Generated Motion");
    expect(svg).toContain('font-family="Inter,sans-serif"');
    expect(svg).not.toContain("system-ui");
  });

  it("threads every stat label AND value into the SVG", () => {
    const svg = buildDigestCardSvg(sampleData, "User Generated Motion");
    expect(svg).toContain("Daily rundown");
    expect(svg).toContain("User Generated Motion · RippleUGC");
    // Label + computed value for each of the four tiles.
    expect(svg).toContain("Views");
    expect(svg).toContain(">+812</text>");
    expect(svg).toContain("Videos today");
    expect(svg).toContain(">3</text>");
    expect(svg).toContain("Wins");
    expect(svg).toContain(">1</text>");
    expect(svg).toContain("Roadmap");
    expect(svg).toContain(">0</text>");
    // Brand breakdown line.
    expect(svg).toContain("Phrasely");
    expect(svg).toContain("Main (3)");
  });
});

describe("digest card PNG", () => {
  it("renders readable PNG bytes with bundled fonts", async () => {
    const png = await renderDigestCardImage(sampleData, "User Generated Motion");
    expect(png.byteLength).toBeGreaterThan(8_000);
    expect(Buffer.from(png.slice(0, 8)).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("REGRESSION: text contributes real glyph pixels (fonts must parse)", async () => {
    // The July 2026 bug: resvg silently ignored the woff2 fontFiles, so the
    // card rendered the tile rects but ZERO glyphs — pixel-identical to the
    // same SVG with every <text> node stripped. Assert the opposite: a card
    // with text must rasterize differently (and larger) than a textless one.
    const svg = buildDigestCardSvg(sampleData, "User Generated Motion");
    const strippedSvg = svg.replace(/<text[\s\S]*?<\/text>/g, "");
    expect(strippedSvg).not.toBe(svg); // sanity: stripping actually removed text

    const fontFiles = await loadDigestCardFontFiles();
    const renderPng = (source: string): Buffer =>
      Buffer.from(
        new Resvg(source, {
          fitTo: { mode: "width", value: 640 },
          font: {
            fontFiles: [...fontFiles],
            loadSystemFonts: false,
            defaultFontFamily: DIGEST_CARD_FONT_FAMILY,
          },
        })
          .render()
          .asPng(),
      );

    const withText = Buffer.from(
      await renderDigestCardImage(sampleData, "User Generated Motion"),
    );
    const withoutText = renderPng(strippedSvg);

    // Glyphless regression ⇒ both images identical. Must never happen again.
    expect(withText.equals(withoutText)).toBe(false);
    // Text adds thousands of bytes of PNG entropy (blank repro was ~3.5 KB,
    // a real card ~39 KB) — a generous margin that still catches "no glyphs".
    expect(withText.byteLength).toBeGreaterThan(withoutText.byteLength + 4_000);
  });
});
