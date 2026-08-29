/**
 * Tests for the pure brand-library selector helpers used by the portfolio
 * form's BrandsStep. The picker UI is rendered separately — these tests cover
 * the decisions it encodes (search/filter, library matching, draft entry
 * conversion, duplicate detection).
 */
import { describe, it, expect } from "vitest";
import {
  attachEntryToLibrary,
  convertEntryToCustom,
  filterLibrary,
  findLibraryMatch,
  isDuplicateName,
  isLibraryMatched,
  libraryBrandToEntry,
  normalizeBrandQuery,
  type LibraryBrand,
} from "@/lib/portfolio/brand-selector";

const LIB: LibraryBrand[] = [
  { id: "nike", name: "Nike", logoUrl: "https://cdn/x/nike.png" },
  { id: "nyx", name: "NYX Cosmetics", logoUrl: "https://cdn/x/nyx.png" },
  {
    id: "ofb",
    name: "Off-Brand",
    logoUrl: null,
    websiteUrl: "https://offbrand.example",
  },
  { id: "adidas", name: "Adidas", logoUrl: "https://cdn/x/adidas.png" },
];

// ─── normalizeBrandQuery ─────────────────────────────────────────────────────

describe("normalizeBrandQuery", () => {
  it("lowercases + trims", () => {
    expect(normalizeBrandQuery("  Nike  ")).toBe("nike");
  });

  it("returns an empty string for whitespace-only", () => {
    expect(normalizeBrandQuery("   \t \n ")).toBe("");
  });

  it("returns an empty string for an empty input", () => {
    expect(normalizeBrandQuery("")).toBe("");
  });
});

// ─── filterLibrary ───────────────────────────────────────────────────────────

describe("filterLibrary", () => {
  it("returns all brands (minus selected) when query is empty", () => {
    const out = filterLibrary(LIB, "", []);
    expect(out.map((b) => b.id)).toEqual(["nike", "nyx", "ofb", "adidas"]);
  });

  it("excludes already-selected brand ids", () => {
    const out = filterLibrary(LIB, "", ["nike", "adidas"]);
    expect(out.map((b) => b.id)).toEqual(["nyx", "ofb"]);
  });

  it("is case-insensitive", () => {
    const out = filterLibrary(LIB, "NIKE", []);
    expect(out.map((b) => b.id)).toEqual(["nike"]);
  });

  it("ignores leading/trailing whitespace in the query", () => {
    const out = filterLibrary(LIB, "  nike  ", []);
    expect(out.map((b) => b.id)).toEqual(["nike"]);
  });

  it("ranks startsWith matches above includes matches", () => {
    const lib: LibraryBrand[] = [
      { id: "a", name: "Banana", logoUrl: null }, // includes("an") at idx 1
      { id: "b", name: "Antelope", logoUrl: null }, // startsWith("an")
    ];
    const out = filterLibrary(lib, "an", []);
    expect(out.map((b) => b.id)).toEqual(["b", "a"]);
  });

  it("ranks exact match above startsWith", () => {
    const lib: LibraryBrand[] = [
      { id: "a", name: "Apex", logoUrl: null },
      { id: "b", name: "Ap", logoUrl: null },
    ];
    const out = filterLibrary(lib, "ap", []);
    expect(out.map((b) => b.id)).toEqual(["b", "a"]);
  });

  it("returns an empty array when nothing matches", () => {
    expect(filterLibrary(LIB, "zzzz", [])).toEqual([]);
  });

  it("never returns selected brands even if they match the query", () => {
    const out = filterLibrary(LIB, "nike", ["nike"]);
    expect(out).toEqual([]);
  });
});

// ─── findLibraryMatch ────────────────────────────────────────────────────────

describe("findLibraryMatch", () => {
  it("matches by exact name (case-insensitive)", () => {
    expect(findLibraryMatch(LIB, "nike")?.id).toBe("nike");
    expect(findLibraryMatch(LIB, "NIKE")?.id).toBe("nike");
    expect(findLibraryMatch(LIB, " Nike ")?.id).toBe("nike");
  });

  it("returns null for a partial match", () => {
    expect(findLibraryMatch(LIB, "Nik")).toBeNull();
  });

  it("returns null for an empty / whitespace query", () => {
    expect(findLibraryMatch(LIB, "")).toBeNull();
    expect(findLibraryMatch(LIB, "   ")).toBeNull();
  });

  it("returns null for an unknown brand", () => {
    expect(findLibraryMatch(LIB, "Acme")).toBeNull();
  });
});

// ─── libraryBrandToEntry ─────────────────────────────────────────────────────

describe("libraryBrandToEntry", () => {
  it("produces a brandId-bound entry without customLogo", () => {
    const entry = libraryBrandToEntry(LIB[0]);
    expect(entry.brandId).toBe("nike");
    expect(entry.name).toBe("Nike");
    expect(entry.customLogo).toBeUndefined();
  });

  it("carries the websiteUrl through when set", () => {
    const entry = libraryBrandToEntry(LIB[2]);
    expect(entry.websiteUrl).toBe("https://offbrand.example");
  });

  it("yields undefined websiteUrl when the library row has none", () => {
    const entry = libraryBrandToEntry(LIB[0]);
    expect(entry.websiteUrl).toBeUndefined();
  });
});

// ─── convertEntryToCustom ────────────────────────────────────────────────────

describe("convertEntryToCustom", () => {
  it("drops brandId so the entry becomes a custom one", () => {
    const out = convertEntryToCustom({ brandId: "nike", name: "Nike" });
    expect(out.brandId).toBeUndefined();
    expect(out.name).toBe("Nike");
  });

  it("preserves websiteUrl", () => {
    const out = convertEntryToCustom({
      brandId: "nike",
      name: "Nike",
      websiteUrl: "https://nike.com",
    });
    expect(out.websiteUrl).toBe("https://nike.com");
  });

  it("does not carry over a stale customLogo (entry from library never has one)", () => {
    const out = convertEntryToCustom({ brandId: "nike", name: "Nike" });
    expect(out.customLogo).toBeUndefined();
  });
});

// ─── attachEntryToLibrary ────────────────────────────────────────────────────

describe("attachEntryToLibrary", () => {
  it("drops the customLogo so the brief never wastes the upload", () => {
    const out = attachEntryToLibrary(
      {
        name: "Nik",
        customLogo: {
          storagePath: "portfolio-assets/abcasset0000000000000000.png",
          mimeType: "image/png",
          sizeBytes: 1000,
        },
      },
      LIB[0],
    );
    expect(out.brandId).toBe("nike");
    expect(out.name).toBe("Nike");
    expect(out.customLogo).toBeUndefined();
  });

  it("uses the library brand's name (not the typed one)", () => {
    const out = attachEntryToLibrary({ name: "n i k e" }, LIB[0]);
    expect(out.name).toBe("Nike");
  });

  it("prefers the library websiteUrl over the existing entry's", () => {
    const out = attachEntryToLibrary(
      { name: "Off", websiteUrl: "https://stale.example" },
      LIB[2],
    );
    expect(out.websiteUrl).toBe("https://offbrand.example");
  });

  it("falls back to the existing websiteUrl when the library row has none", () => {
    const out = attachEntryToLibrary(
      { name: "Nike", websiteUrl: "https://nike.com" },
      LIB[0],
    );
    expect(out.websiteUrl).toBe("https://nike.com");
  });
});

// ─── isDuplicateName ─────────────────────────────────────────────────────────

describe("isDuplicateName", () => {
  it("detects a case-insensitive duplicate", () => {
    expect(
      isDuplicateName([{ name: "Nike" }, { name: "Adidas" }], "NIKE"),
    ).toBe(true);
  });

  it("ignores leading / trailing whitespace", () => {
    expect(isDuplicateName([{ name: "Nike" }], "  nike  ")).toBe(true);
  });

  it("returns false when no entry matches", () => {
    expect(isDuplicateName([{ name: "Nike" }], "Adidas")).toBe(false);
  });

  it("returns false for an empty name", () => {
    expect(isDuplicateName([{ name: "Nike" }], "")).toBe(false);
    expect(isDuplicateName([{ name: "Nike" }], "   ")).toBe(false);
  });

  it("respects ignoreIndex so an entry doesn't flag itself", () => {
    expect(
      isDuplicateName([{ name: "Nike" }, { name: "Adidas" }], "Nike", 0),
    ).toBe(false);
  });

  it("still flags a different entry when ignoreIndex is set", () => {
    expect(
      isDuplicateName(
        [{ name: "Nike" }, { name: "Adidas" }, { name: "Nike" }],
        "Nike",
        0,
      ),
    ).toBe(true);
  });
});

// ─── isLibraryMatched ────────────────────────────────────────────────────────

describe("isLibraryMatched", () => {
  it("is true when brandId is a non-empty string", () => {
    expect(isLibraryMatched({ brandId: "nike", name: "Nike" })).toBe(true);
  });

  it("is false when brandId is undefined", () => {
    expect(isLibraryMatched({ name: "Acme" })).toBe(false);
  });

  it("is false when brandId is an empty string", () => {
    expect(isLibraryMatched({ brandId: "", name: "Acme" })).toBe(false);
  });
});
