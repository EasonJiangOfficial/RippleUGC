/**
 * The application answers land verbatim in a `Json` column and the portfolio
 * link is rendered back to an ADMIN as something they click. Both of those make
 * this schema a trust boundary, not a formality.
 */
import { describe, it, expect } from "vitest";
import {
  editorApplicationSchema,
  isHttpUrl,
} from "@/lib/editor/application";

const VALID = {
  // Required since 2026-08-27: the country seeds the editor UI language.
  country: "US",
  portfolioUrls: ["https://example.com/reel"],
  yearsEditing: "UNDER_1",
  software: ["CAPCUT"],
  weeklyVideoCapacity: 3,
  turnaround: "UNDER_24H",
};

describe("portfolio link scheme allowlist", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
  ])("rejects %s — zod's .url() would accept it", (url) => {
    expect(isHttpUrl(url)).toBe(false);
    expect(
      editorApplicationSchema.safeParse({ ...VALID, portfolioUrls: [url] })
        .success,
    ).toBe(false);
  });

  it.each(["https://drive.google.com/x", "http://my-portfolio.dev"])(
    "accepts %s",
    (url) => {
      expect(isHttpUrl(url)).toBe(true);
    },
  );
});

describe("anti mass-assignment", () => {
  it("REFUSES an unknown key rather than dropping it", () => {
    const parsed = editorApplicationSchema.safeParse({
      ...VALID,
      status: "APPROVED",
    });
    expect(parsed.success).toBe(false);
  });
});

describe('the "Other" software box', () => {
  it("refuses OTHER with nothing typed", () => {
    expect(
      editorApplicationSchema.safeParse({ ...VALID, software: ["OTHER"] })
        .success,
    ).toBe(false);
  });

  it("refuses free text with OTHER unticked", () => {
    expect(
      editorApplicationSchema.safeParse({ ...VALID, softwareOther: "Kdenlive" })
        .success,
    ).toBe(false);
  });

  it("accepts the matched pair", () => {
    expect(
      editorApplicationSchema.safeParse({
        ...VALID,
        software: ["OTHER"],
        softwareOther: "Kdenlive",
      }).success,
    ).toBe(true);
  });
});

describe("bounds", () => {
  it("needs at least one link", () => {
    expect(
      editorApplicationSchema.safeParse({ ...VALID, portfolioUrls: [] }).success,
    ).toBe(false);
  });

  it("caps the link list at five", () => {
    expect(
      editorApplicationSchema.safeParse({
        ...VALID,
        portfolioUrls: Array(6).fill("https://example.com"),
      }).success,
    ).toBe(false);
  });

  it("refuses an out-of-range weekly capacity", () => {
    expect(
      editorApplicationSchema.safeParse({ ...VALID, weeklyVideoCapacity: 500 })
        .success,
    ).toBe(false);
  });

  it("refuses an invented enum value", () => {
    expect(
      editorApplicationSchema.safeParse({ ...VALID, turnaround: "INSTANT" })
        .success,
    ).toBe(false);
  });
});
