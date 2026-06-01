import { describe, it, expect } from "vitest";
import { assertCompleteVideoDownload } from "@/lib/posting/video-download-integrity";

/** A minimal valid-looking MP4 head: 4-byte box size + "ftyp" + brand. */
function fakeMp4(totalBytes = 1024): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, // box size
    0x66, 0x74, 0x79, 0x70, // "ftyp"
    0x6d, 0x70, 0x34, 0x32, // "mp42"
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

describe("assertCompleteVideoDownload", () => {
  it("accepts a complete, video-looking buffer", () => {
    expect(() => assertCompleteVideoDownload(fakeMp4(2000), { expectedBytes: 2000 })).not.toThrow();
  });

  it("accepts when expectedBytes is unknown (null/omitted)", () => {
    expect(() => assertCompleteVideoDownload(fakeMp4(500))).not.toThrow();
    expect(() => assertCompleteVideoDownload(fakeMp4(500), { expectedBytes: null })).not.toThrow();
  });

  it("rejects an empty buffer", () => {
    expect(() => assertCompleteVideoDownload(Buffer.alloc(0))).toThrow(/empty/i);
  });

  it("rejects a truncated transfer (fewer bytes than advertised)", () => {
    expect(() =>
      assertCompleteVideoDownload(fakeMp4(900), { expectedBytes: 5000, filename: "clip.mp4" }),
    ).toThrow(/truncated/i);
  });

  it("does NOT flag a full transfer as truncated when bytes match or exceed expected", () => {
    expect(() => assertCompleteVideoDownload(fakeMp4(5000), { expectedBytes: 5000 })).not.toThrow();
    expect(() => assertCompleteVideoDownload(fakeMp4(5001), { expectedBytes: 5000 })).not.toThrow();
  });

  it("rejects an HTML error page disguised as a video", () => {
    const html = Buffer.from("<!DOCTYPE html><html><body>Not found</body></html>");
    expect(() => assertCompleteVideoDownload(html)).toThrow(/not a video|html/i);
  });

  it("rejects a leading-whitespace HTML page", () => {
    const html = Buffer.from("\n   <html>error</html>");
    expect(() => assertCompleteVideoDownload(html)).toThrow(/not a video|html/i);
  });

  it("rejects a JSON error body", () => {
    const json = Buffer.from('{"error":"File not found"}');
    expect(() => assertCompleteVideoDownload(json)).toThrow(/not a video|json/i);
  });

  it("does not false-reject a binary MP4 whose bytes happen to be non-zero", () => {
    // WebM/EBML magic — still binary, must not look like HTML/JSON.
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(1020)]);
    expect(() => assertCompleteVideoDownload(webm, { expectedBytes: 1024 })).not.toThrow();
  });
});
