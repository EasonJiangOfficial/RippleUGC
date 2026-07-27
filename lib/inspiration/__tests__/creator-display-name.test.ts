import { describe, it, expect } from "vitest";
import {
  extractProviderDisplayName,
  feedDisplayNameFill,
} from "@/lib/inspiration/creator-display-name";

describe("extractProviderDisplayName", () => {
  it("returns a real name", () => {
    expect(extractProviderDisplayName("National Geographic", "natgeo")).toBe(
      "National Geographic",
    );
  });

  it("trims surrounding whitespace", () => {
    expect(extractProviderDisplayName("  Nick Dominguez  ", "nickd")).toBe(
      "Nick Dominguez",
    );
  });

  it("returns null when the value merely echoes the handle (case-insensitively)", () => {
    expect(extractProviderDisplayName("natgeo", "natgeo")).toBeNull();
    expect(extractProviderDisplayName("NatGeo", "natgeo")).toBeNull();
    expect(extractProviderDisplayName("@natgeo", "natgeo")).toBeNull();
    expect(extractProviderDisplayName("natgeo", "@NatGeo")).toBeNull();
  });

  it("returns null for blanks and non-strings", () => {
    expect(extractProviderDisplayName("", "x")).toBeNull();
    expect(extractProviderDisplayName("   ", "x")).toBeNull();
    expect(extractProviderDisplayName(null, "x")).toBeNull();
    expect(extractProviderDisplayName(undefined, "x")).toBeNull();
    expect(extractProviderDisplayName(42, "x")).toBeNull();
    expect(extractProviderDisplayName({ full_name: "y" }, "x")).toBeNull();
  });
});

describe("feedDisplayNameFill", () => {
  it("fills from the first video carrying a name when the row has none", () => {
    expect(
      feedDisplayNameFill(null, [
        { authorDisplayName: null },
        { authorDisplayName: "Maria Lifts" },
        { authorDisplayName: "Someone Else" },
      ]),
    ).toEqual({ displayName: "Maria Lifts" });
  });

  it("NEVER overwrites a name the row already has", () => {
    expect(
      feedDisplayNameFill("Admin Entered Name", [
        { authorDisplayName: "Feed Name" },
      ]),
    ).toEqual({});
  });

  it("treats a blank existing name as absent", () => {
    expect(
      feedDisplayNameFill("   ", [{ authorDisplayName: "Feed Name" }]),
    ).toEqual({ displayName: "Feed Name" });
  });

  it("returns an EMPTY patch (never displayName: null) when nothing is recoverable", () => {
    // Load-bearing: the result is spread into a Prisma `data` payload, so a
    // `{ displayName: null }` would BLANK a name rather than leave it alone.
    expect(feedDisplayNameFill(null, [])).toEqual({});
    expect(feedDisplayNameFill(null, [{ authorDisplayName: null }])).toEqual({});
    expect(feedDisplayNameFill(null, [{}])).toEqual({});
    expect(feedDisplayNameFill(undefined, [{ authorDisplayName: "  " }])).toEqual(
      {},
    );
    expect("displayName" in feedDisplayNameFill(null, [])).toBe(false);
  });

  it("trims the name it writes", () => {
    expect(
      feedDisplayNameFill(null, [{ authorDisplayName: "  Padded Name  " }]),
    ).toEqual({ displayName: "Padded Name" });
  });
});
