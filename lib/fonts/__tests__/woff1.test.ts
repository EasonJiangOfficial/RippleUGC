import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  convertWoff1ToSfnt,
  isSfntFont,
  Woff1ParseError,
} from "@/lib/fonts/woff1";

const require = createRequire(import.meta.url);

const WOFF_400 = require.resolve(
  "@fontsource/inter/files/inter-latin-400-normal.woff",
);
const WOFF2_400 = require.resolve(
  "@fontsource/inter/files/inter-latin-400-normal.woff2",
);

describe("convertWoff1ToSfnt", () => {
  it("reconstructs the exact original sfnt from the bundled Inter WOFF v1", () => {
    const woff = readFileSync(WOFF_400);
    const ttf = convertWoff1ToSfnt(woff);

    // Raw TrueType magic — what resvg's ttf-parser demands.
    expect(Buffer.from(ttf.slice(0, 4)).toString("hex")).toBe("00010000");
    expect(isSfntFont(ttf)).toBe(true);

    // numTables must round-trip.
    const numTables = woff.readUInt16BE(12);
    expect(Buffer.from(ttf).readUInt16BE(4)).toBe(numTables);

    // WOFF header records the original sfnt byte size — reconstruction must
    // match it EXACTLY (proves offsets/padding/table layout are right).
    const totalSfntSize = woff.readUInt32BE(16);
    expect(ttf.byteLength).toBe(totalSfntSize);
  });

  it("converts the bold weight too", () => {
    const ttf = convertWoff1ToSfnt(
      readFileSync(
        require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff"),
      ),
    );
    expect(isSfntFont(ttf)).toBe(true);
  });

  it("REJECTS woff2 input — the exact file type that shipped blank digest cards", () => {
    const woff2 = readFileSync(WOFF2_400);
    expect(() => convertWoff1ToSfnt(woff2)).toThrow(Woff1ParseError);
    expect(() => convertWoff1ToSfnt(woff2)).toThrow(/signature/);
  });

  it("rejects truncated input", () => {
    const woff = readFileSync(WOFF_400);
    // Header + directory intact, table data cut off → overrun error.
    expect(() => convertWoff1ToSfnt(woff.subarray(0, 400))).toThrow(
      Woff1ParseError,
    );
  });

  it("rejects empty and garbage input", () => {
    expect(() => convertWoff1ToSfnt(new Uint8Array(0))).toThrow(
      Woff1ParseError,
    );
    expect(() => convertWoff1ToSfnt(new Uint8Array(64).fill(0xab))).toThrow(
      Woff1ParseError,
    );
  });
});

describe("isSfntFont", () => {
  it("accepts TrueType/OTTO magics and rejects woff family", () => {
    expect(isSfntFont(new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00]))).toBe(true);
    expect(isSfntFont(Buffer.from("OTTOxxxx"))).toBe(true);
    expect(isSfntFont(Buffer.from("wOFFxxxx"))).toBe(false);
    expect(isSfntFont(Buffer.from("wOF2xxxx"))).toBe(false);
    expect(isSfntFont(new Uint8Array(2))).toBe(false);
  });
});
