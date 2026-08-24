/**
 * "Community community" — the community dashboard heading composed the org
 * name with its category word, and the org is named "Ripple Community".
 */
import { describe, it, expect } from "vitest";
import { headingSuffix } from "@/lib/org/heading";

describe("headingSuffix", () => {
  it("drops the word the org name already ends with", () => {
    expect(headingSuffix("Ripple Community", "community")).toBeNull();
    expect(headingSuffix("Northwind Analytics", "analytics")).toBeNull();
  });

  it("keeps the word for a name that does not end with it", () => {
    expect(headingSuffix("Ripple", "community")).toBe("community");
    expect(headingSuffix("Northwind", "analytics")).toBe("analytics");
  });

  it("only matches a whole trailing word", () => {
    expect(headingSuffix("Ripple Communityhub", "community")).toBe("community");
    expect(headingSuffix("Subcommunity", "community")).toBe("community");
  });

  it("handles a name that IS the word, and a missing name", () => {
    expect(headingSuffix("Community", "community")).toBeNull();
    expect(headingSuffix(null, "community")).toBe("community");
  });
});
