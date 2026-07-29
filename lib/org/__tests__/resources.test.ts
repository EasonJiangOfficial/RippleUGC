/**
 * Org resources helpers — MIME→kind, size caps, zod schemas.
 */
import { describe, expect, it } from "vitest";
import {
  createFolderSchema,
  createLinkSchema,
  kindFromMime,
  maxBytesForKind,
  MAX_IMAGE_PDF_BYTES,
  MAX_VIDEO_BYTES,
  updateResourceSchema,
} from "@/lib/org/resources";

describe("kindFromMime", () => {
  it("maps image/pdf/video mimes", () => {
    expect(kindFromMime("image/jpeg")).toBe("IMAGE");
    expect(kindFromMime("image/png")).toBe("IMAGE");
    expect(kindFromMime("application/pdf")).toBe("PDF");
    expect(kindFromMime("video/mp4")).toBe("VIDEO");
    expect(kindFromMime("video/webm")).toBe("VIDEO");
  });

  it("rejects unsupported types", () => {
    expect(kindFromMime("application/zip")).toBeNull();
    expect(kindFromMime("text/plain")).toBeNull();
    expect(kindFromMime("")).toBeNull();
  });
});

describe("maxBytesForKind", () => {
  it("allows larger videos than images/pdfs", () => {
    expect(maxBytesForKind("VIDEO")).toBe(MAX_VIDEO_BYTES);
    expect(maxBytesForKind("IMAGE")).toBe(MAX_IMAGE_PDF_BYTES);
    expect(maxBytesForKind("PDF")).toBe(MAX_IMAGE_PDF_BYTES);
    expect(maxBytesForKind("LINK")).toBe(MAX_IMAGE_PDF_BYTES);
  });
});

describe("createFolderSchema", () => {
  it("accepts a name and optional parent", () => {
    expect(createFolderSchema.parse({ name: " Brand kit " })).toEqual({
      name: "Brand kit",
      parentId: undefined,
    });
    expect(
      createFolderSchema.parse({
        name: "Nested",
        parentId: "clxxxxxxxxxxxxxxxxxxxxxxxxx",
      }).name,
    ).toBe("Nested");
  });

  it("rejects empty names", () => {
    expect(createFolderSchema.safeParse({ name: "  " }).success).toBe(false);
  });
});

describe("createLinkSchema", () => {
  it("requires http(s) URL", () => {
    expect(
      createLinkSchema.parse({
        title: "Guide",
        url: "https://example.com/a",
      }).url,
    ).toBe("https://example.com/a");
    expect(
      createLinkSchema.safeParse({
        title: "x",
        url: "ftp://example.com",
      }).success,
    ).toBe(false);
  });
});

describe("updateResourceSchema", () => {
  it("allows clearing folder via null", () => {
    expect(updateResourceSchema.parse({ folderId: null })).toEqual({
      folderId: null,
    });
  });
});
