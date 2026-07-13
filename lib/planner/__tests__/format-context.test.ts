import { describe, it, expect } from "vitest";
import { formatContextFor } from "@/lib/planner/format-context";

describe("formatContextFor", () => {
  it("returns null when trendingFormatId is absent", () => {
    expect(
      formatContextFor({
        trendingFormatId: null,
        trendingFormat: { name: "POV Hook", description: "Grabs attention fast." },
      }),
    ).toBeNull();
    expect(formatContextFor({})).toBeNull();
  });

  it("returns null when trendingFormatId is set but the joined format is missing (deleted/unpublished since drop)", () => {
    expect(
      formatContextFor({
        trendingFormatId: "fmt-1",
        trendingFormat: null,
      }),
    ).toBeNull();
    expect(
      formatContextFor({
        trendingFormatId: "fmt-1",
        // trendingFormat omitted entirely — server didn't join it
      }),
    ).toBeNull();
  });

  it("surfaces the format name + description as the why-line when description is non-empty", () => {
    const result = formatContextFor({
      trendingFormatId: "fmt-1",
      trendingFormat: {
        name: "Day-in-the-life",
        description: "Viewers binge these because they feel like a friend hanging out.",
      },
    });
    expect(result).toEqual({
      name: "Day-in-the-life",
      whyThisWorks: "Viewers binge these because they feel like a friend hanging out.",
    });
  });

  it("trims the description before using it", () => {
    const result = formatContextFor({
      trendingFormatId: "fmt-1",
      trendingFormat: { name: "Unboxing", description: "   Builds anticipation.   " },
    });
    expect(result?.whyThisWorks).toBe("Builds anticipation.");
  });

  it("falls back to the extracted hook (first sentence of script) when description is empty", () => {
    const result = formatContextFor({
      trendingFormatId: "fmt-1",
      trendingFormat: { name: "Transformation", description: "" },
      script: "This changed my skin in 7 days. Full routine below.",
      description: "some caption",
    });
    expect(result).toEqual({
      name: "Transformation",
      whyThisWorks: "This changed my skin in 7 days.",
    });
  });

  it("falls back to the extracted hook when description is whitespace-only", () => {
    const result = formatContextFor({
      trendingFormatId: "fmt-1",
      trendingFormat: { name: "Transformation", description: "   " },
      script: null,
      description: "Caption hook line\n#hashtag #another",
    });
    expect(result).toEqual({
      name: "Transformation",
      whyThisWorks: "Caption hook line",
    });
  });

  it("returns a null why-line (but still the name) when description AND script/caption are all empty", () => {
    const result = formatContextFor({
      trendingFormatId: "fmt-1",
      trendingFormat: { name: "Mystery Format", description: "" },
      script: null,
      description: null,
    });
    expect(result).toEqual({ name: "Mystery Format", whyThisWorks: null });
  });

  it("MUTATION SMOKE — a broken lookup that always returns null format renders no context", () => {
    // Simulates the API's trendingFormat join failing/being dropped: the
    // format-render tests keyed on this helper must go RED, not silently
    // pass. Restored to the real behavior above.
    const brokenLookup = (): null => null;
    expect(
      formatContextFor({
        trendingFormatId: "fmt-1",
        trendingFormat: brokenLookup(),
      }),
    ).toBeNull();
  });
});
