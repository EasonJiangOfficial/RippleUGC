/**
 * The rules for the multi-file editor hand-off.
 *
 * The one that MATTERS here is the per-post TOTAL BYTES cap. On the V2 branch
 * `MAX_INGREDIENT_TOTAL_BYTES` existed and never fired, because its only caller
 * passed a hardcoded `existingBytes: 0` — ten files each under the 500 MB video
 * cap really did total 5 GB for one request. These assertions are what stops
 * that regressing: if `existingBytes` ever stops being threaded through, the
 * "nine 500 MB clips" case below goes green-to-red immediately.
 */
import { describe, it, expect } from "vitest";
import {
  EDIT_ASSET_ACCEPT_ATTRIBUTE,
  MAX_EDIT_ASSETS_PER_POST,
  MAX_EDIT_ASSET_BYTES,
  MAX_EDIT_ASSET_TOTAL_BYTES,
  admitEditAssetUpload,
  editAssetExtension,
  editAssetKindFromMime,
  formatBytes,
  sanitizeEditAssetFilename,
} from "@/lib/editing/edit-assets";

const MB = 1024 * 1024;

function admit(over: Partial<Parameters<typeof admitEditAssetUpload>[0]> = {}) {
  return admitEditAssetUpload({
    contentType: "video/mp4",
    sizeBytes: 10 * MB,
    existingCount: 0,
    existingBytes: 0,
    ...over,
  });
}

describe("editAssetKindFromMime", () => {
  it("maps all three families the owner named", () => {
    expect(editAssetKindFromMime("video/quicktime")).toBe("VIDEO");
    expect(editAssetKindFromMime("image/png")).toBe("IMAGE");
    expect(editAssetKindFromMime("audio/mpeg")).toBe("AUDIO");
  });

  it("ignores MIME parameters browsers really send", () => {
    expect(editAssetKindFromMime("audio/webm;codecs=opus")).toBe("AUDIO");
    expect(editAssetKindFromMime("VIDEO/MP4")).toBe("VIDEO");
  });

  it("REFUSES image/svg+xml — it is a scriptable document, not a picture", () => {
    expect(editAssetKindFromMime("image/svg+xml")).toBeNull();
    expect(EDIT_ASSET_ACCEPT_ATTRIBUTE).not.toContain("svg");
  });

  it("is an allowlist, not a prefix test", () => {
    expect(editAssetKindFromMime("image/x-anything")).toBeNull();
    expect(editAssetKindFromMime("application/zip")).toBeNull();
    expect(editAssetKindFromMime("")).toBeNull();
    expect(editAssetKindFromMime(null)).toBeNull();
  });
});

describe("admitEditAssetUpload", () => {
  it("admits a normal clip and returns the bare content type", () => {
    const out = admit({ contentType: "video/mp4;codecs=avc1" });
    expect(out).toMatchObject({ ok: true, kind: "VIDEO", contentType: "video/mp4" });
  });

  it("refuses an unsupported type with 415", () => {
    expect(admit({ contentType: "application/pdf" })).toMatchObject({
      ok: false,
      status: 415,
      reason: "UNSUPPORTED_TYPE",
    });
  });

  it("enforces the PER-KIND file cap, not one cap for everything", () => {
    // 30 MB is fine as a video and too big as an image.
    expect(admit({ contentType: "video/mp4", sizeBytes: 30 * MB })).toMatchObject({
      ok: true,
    });
    expect(admit({ contentType: "image/png", sizeBytes: 30 * MB })).toMatchObject({
      ok: false,
      status: 413,
      reason: "FILE_TOO_LARGE",
    });
    expect(admit({ contentType: "audio/mpeg", sizeBytes: 30 * MB })).toMatchObject({
      ok: true,
    });
    expect(admit({ contentType: "audio/mpeg", sizeBytes: 60 * MB })).toMatchObject({
      ok: false,
      reason: "FILE_TOO_LARGE",
    });
  });

  it("refuses a non-integer, zero or negative claimed size", () => {
    expect(admit({ sizeBytes: 0 })).toMatchObject({ reason: "FILE_TOO_LARGE" });
    expect(admit({ sizeBytes: -1 })).toMatchObject({ reason: "FILE_TOO_LARGE" });
    expect(admit({ sizeBytes: 1.5 })).toMatchObject({ reason: "FILE_TOO_LARGE" });
  });

  it("caps the file COUNT per post", () => {
    expect(admit({ existingCount: MAX_EDIT_ASSETS_PER_POST - 1 })).toMatchObject({
      ok: true,
    });
    expect(admit({ existingCount: MAX_EDIT_ASSETS_PER_POST })).toMatchObject({
      ok: false,
      status: 400,
      reason: "TOO_MANY_ASSETS",
    });
  });

  // ── THE REGRESSION THIS FILE EXISTS FOR ─────────────────────────────────
  it("THE TOTAL-BYTES CAP IS REAL: files under the per-file cap still add up", () => {
    // Nine 500 MB clips are each individually admissible. Together they are
    // 4.5 GB, and on V2 all nine were admitted because existingBytes was
    // hardcoded to 0.
    const perFile = MAX_EDIT_ASSET_BYTES.VIDEO;
    expect(admit({ sizeBytes: perFile, existingBytes: 0 })).toMatchObject({ ok: true });

    let running = 0;
    let refusedAt: number | null = null;
    for (let i = 0; i < 9; i++) {
      const out = admit({ sizeBytes: perFile, existingCount: i, existingBytes: running });
      if (!out.ok) {
        refusedAt = i;
        break;
      }
      running += perFile;
    }
    expect(refusedAt).not.toBeNull();
    expect(running).toBeLessThanOrEqual(MAX_EDIT_ASSET_TOTAL_BYTES);
  });

  it("refuses the byte that crosses the total, and admits the one that lands on it", () => {
    expect(
      admit({ sizeBytes: 1, existingCount: 1, existingBytes: MAX_EDIT_ASSET_TOTAL_BYTES - 1 }),
    ).toMatchObject({ ok: true });
    expect(
      admit({ sizeBytes: 2, existingCount: 1, existingBytes: MAX_EDIT_ASSET_TOTAL_BYTES - 1 }),
    ).toMatchObject({ ok: false, status: 413, reason: "POST_TOO_LARGE" });
  });

  it("says how much is already attached, so the refusal is actionable", () => {
    const out = admit({
      sizeBytes: 100 * MB,
      existingCount: 3,
      existingBytes: MAX_EDIT_ASSET_TOTAL_BYTES - 10 * MB,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain("attached already");
  });

  it("no refusal message contains an em dash", () => {
    const messages = [
      admit({ contentType: "application/pdf" }),
      admit({ sizeBytes: 0 }),
      admit({ existingCount: MAX_EDIT_ASSETS_PER_POST }),
      admit({ sizeBytes: 2, existingBytes: MAX_EDIT_ASSET_TOTAL_BYTES }),
    ];
    for (const m of messages) {
      expect(m.ok).toBe(false);
      if (!m.ok) expect(m.message).not.toContain("\u2014");
    }
  });
});

describe("sanitizeEditAssetFilename", () => {
  it("strips paths, traversal tokens and spaces", () => {
    expect(sanitizeEditAssetFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeEditAssetFilename("C:\\clips\\my clip.mov")).toBe("my-clip.mov");
    expect(sanitizeEditAssetFilename("a..b.mp4")).toBe("a.b.mp4");
  });

  it("never returns an empty, hidden or dash-leading name", () => {
    expect(sanitizeEditAssetFilename("")).toBe("clip");
    expect(sanitizeEditAssetFilename("...")).toBe("clip");
    expect(sanitizeEditAssetFilename("---")).toBe("clip");
    expect(sanitizeEditAssetFilename(".hidden.mp4")).toBe("hidden.mp4");
  });

  it("bounds the length", () => {
    expect(sanitizeEditAssetFilename("x".repeat(500)).length).toBeLessThanOrEqual(120);
  });
});

describe("editAssetExtension", () => {
  it("uses the real extension when there is one", () => {
    expect(editAssetExtension("clip.MOV", "VIDEO")).toBe("mov");
    expect(editAssetExtension("shot.jpeg", "IMAGE")).toBe("jpeg");
  });

  it("falls back per kind when the name has none", () => {
    expect(editAssetExtension("noextension", "VIDEO")).toBe("mp4");
    expect(editAssetExtension("noextension", "IMAGE")).toBe("jpg");
    expect(editAssetExtension("noextension", "AUDIO")).toBe("mp3");
  });
});

describe("formatBytes", () => {
  it("reads as a human would say it", () => {
    expect(formatBytes(MAX_EDIT_ASSET_TOTAL_BYTES)).toBe("1 GB");
    expect(formatBytes(500 * MB)).toBe("500 MB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(7)).toBe("7 B");
  });
});
