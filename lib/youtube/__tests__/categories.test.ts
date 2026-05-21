/**
 * Tests for the curated YouTube videoCategory list — the single source of
 * truth shared by the planner UI and the POST /api/posts server validation.
 *
 * A wrong category id here means a post schedules fine but fails inside the
 * worker / YouTube Data API call, so this list and its validator must be
 * tight.
 */
import { describe, it, expect } from "vitest";
import {
  YOUTUBE_CATEGORIES,
  YOUTUBE_CATEGORY_IDS,
  DEFAULT_YOUTUBE_CATEGORY_ID,
  isValidYouTubeCategoryId,
} from "@/lib/youtube/categories";

describe("lib/youtube/categories", () => {
  describe("YOUTUBE_CATEGORIES list", () => {
    it("is non-empty", () => {
      expect(YOUTUBE_CATEGORIES.length).toBeGreaterThan(0);
    });

    it("every entry has a non-empty string id and label", () => {
      for (const c of YOUTUBE_CATEGORIES) {
        expect(typeof c.id).toBe("string");
        expect(c.id.length).toBeGreaterThan(0);
        expect(typeof c.label).toBe("string");
        expect(c.label.length).toBeGreaterThan(0);
      }
    });

    it("every id is a numeric string (stable YouTube Data API ids)", () => {
      for (const c of YOUTUBE_CATEGORIES) {
        expect(c.id).toMatch(/^\d+$/);
      }
    });

    it("has no duplicate ids", () => {
      const ids = YOUTUBE_CATEGORIES.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("has no duplicate labels", () => {
      const labels = YOUTUBE_CATEGORIES.map((c) => c.label);
      expect(new Set(labels).size).toBe(labels.length);
    });
  });

  describe("YOUTUBE_CATEGORY_IDS set", () => {
    it("contains exactly the ids from YOUTUBE_CATEGORIES", () => {
      expect(YOUTUBE_CATEGORY_IDS.size).toBe(YOUTUBE_CATEGORIES.length);
      for (const c of YOUTUBE_CATEGORIES) {
        expect(YOUTUBE_CATEGORY_IDS.has(c.id)).toBe(true);
      }
    });
  });

  describe("DEFAULT_YOUTUBE_CATEGORY_ID", () => {
    it("is a member of the curated set", () => {
      expect(YOUTUBE_CATEGORY_IDS.has(DEFAULT_YOUTUBE_CATEGORY_ID)).toBe(true);
    });

    it('is "22" (People & Blogs)', () => {
      expect(DEFAULT_YOUTUBE_CATEGORY_ID).toBe("22");
      const entry = YOUTUBE_CATEGORIES.find(
        (c) => c.id === DEFAULT_YOUTUBE_CATEGORY_ID,
      );
      expect(entry?.label).toBe("People & Blogs");
    });
  });

  describe("isValidYouTubeCategoryId", () => {
    it("accepts every curated id", () => {
      for (const c of YOUTUBE_CATEGORIES) {
        expect(isValidYouTubeCategoryId(c.id)).toBe(true);
      }
    });

    it("rejects a numeric id not in the curated subset", () => {
      // "25" (News & Politics) is a real YouTube category but intentionally
      // excluded from the curated UGC list.
      expect(isValidYouTubeCategoryId("25")).toBe(false);
      expect(isValidYouTubeCategoryId("999")).toBe(false);
    });

    it("rejects an empty string", () => {
      expect(isValidYouTubeCategoryId("")).toBe(false);
    });

    it("rejects non-numeric garbage", () => {
      expect(isValidYouTubeCategoryId("People & Blogs")).toBe(false);
      expect(isValidYouTubeCategoryId("abc")).toBe(false);
      expect(isValidYouTubeCategoryId("22 ")).toBe(false); // trailing space
      expect(isValidYouTubeCategoryId(" 22")).toBe(false); // leading space
    });

    it("is case/format strict — exact match only", () => {
      expect(isValidYouTubeCategoryId("022")).toBe(false); // zero-padded
    });
  });
});
