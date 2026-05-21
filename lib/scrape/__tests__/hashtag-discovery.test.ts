import { describe, it, expect } from "vitest";
import { hashtagsForNiche } from "@/lib/scrape/hashtag-discovery";

describe("hashtagsForNiche", () => {
  it("derives a concatenated tag plus per-word tags", () => {
    const tags = hashtagsForNiche("Health Fitness");
    expect(tags).toContain("healthfitness");
    expect(tags).toContain("health");
    expect(tags).toContain("fitness");
  });

  it("strips non-alphanumeric characters from the name", () => {
    const tags = hashtagsForNiche("Food & Cooking");
    expect(tags).toContain("foodcooking");
    expect(tags).toContain("food");
    expect(tags).toContain("cooking");
  });

  it("drops words shorter than 3 characters", () => {
    const tags = hashtagsForNiche("AI Tools");
    // "AI" is too short — only "tools" survives as a word.
    expect(tags).toContain("tools");
    expect(tags).not.toContain("ai");
  });

  it("includes the slug with hyphens removed", () => {
    const tags = hashtagsForNiche("Beauty", "skin-care");
    expect(tags).toContain("skincare");
  });

  it("caps the number of hashtag seeds at 4", () => {
    const tags = hashtagsForNiche("One Two Three Four Five Six");
    expect(tags.length).toBeLessThanOrEqual(4);
  });

  it("returns an empty list for a name with no usable words", () => {
    expect(hashtagsForNiche("!!")).toEqual([]);
  });
});
