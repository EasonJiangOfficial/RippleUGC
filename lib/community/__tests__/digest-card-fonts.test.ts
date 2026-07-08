import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  DIGEST_CARD_FONT_FAMILY,
  loadDigestCardFontFiles,
} from "@/lib/community/digest-card-fonts";
import { isSfntFont } from "@/lib/fonts/woff1";

describe("loadDigestCardFontFiles", () => {
  it("produces raw TTF files on disk that resvg can actually parse", async () => {
    const paths = await loadDigestCardFontFiles();
    expect(paths).toHaveLength(2);
    for (const p of paths) {
      const bytes = readFileSync(p); // throws if the file doesn't exist
      // The 2025 regression shipped woff2 here — resvg silently ignores those
      // and renders glyphless cards. Only raw sfnt (TTF/OTF) is acceptable.
      expect(isSfntFont(bytes)).toBe(true);
      expect(bytes.byteLength).toBeGreaterThan(10_000);
    }
    expect(DIGEST_CARD_FONT_FAMILY).toBe("Inter");
  });

  it("re-materializes the temp files if a tmp cleaner deleted them", async () => {
    const first = await loadDigestCardFontFiles();
    await Promise.all(first.map((p) => rm(p, { force: true })));
    const second = await loadDigestCardFontFiles();
    expect(second).toHaveLength(2);
    for (const p of second) {
      expect(isSfntFont(readFileSync(p))).toBe(true);
    }
  });

  it("returns stable cached paths across calls", async () => {
    const a = await loadDigestCardFontFiles();
    const b = await loadDigestCardFontFiles();
    expect(b).toEqual(a);
  });
});
