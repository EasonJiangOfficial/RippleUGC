/**
 * Org resources helpers — MIME→kind, size caps, zod schemas.
 */
import { describe, expect, it } from "vitest";
import {
  confirmUploadSchema,
  createFolderSchema,
  createLinkSchema,
  INT4_MAX,
  INT4_MIN,
  kindFromMime,
  MAX_RESOURCE_TITLE_LENGTH,
  MAX_RESOURCE_URL_LENGTH,
  maxBytesForKind,
  MAX_IMAGE_PDF_BYTES,
  MAX_VIDEO_BYTES,
  updateFolderSchema,
  updateResourceSchema,
  uploadUrlSchema,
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

  // Fix 6 — an empty patch used to 200 having written nothing.
  it("rejects an empty patch", () => {
    const res = updateResourceSchema.safeParse({});
    expect(res.success).toBe(false);
  });

  it("rejects a patch whose only keys are unknown (stripped to empty)", () => {
    expect(updateResourceSchema.safeParse({ bogus: 1 }).success).toBe(false);
  });

  // Fix 6 — sortOrder must fit Postgres int4 or the write blows up at the DB.
  it("bounds sortOrder to the int4 range", () => {
    expect(updateResourceSchema.safeParse({ sortOrder: INT4_MAX }).success).toBe(
      true,
    );
    expect(updateResourceSchema.safeParse({ sortOrder: INT4_MIN }).success).toBe(
      true,
    );
    expect(
      updateResourceSchema.safeParse({ sortOrder: INT4_MAX + 1 }).success,
    ).toBe(false);
    expect(
      updateResourceSchema.safeParse({ sortOrder: INT4_MIN - 1 }).success,
    ).toBe(false);
  });

  it("bounds title length", () => {
    expect(
      updateResourceSchema.safeParse({ title: "a".repeat(MAX_RESOURCE_TITLE_LENGTH) })
        .success,
    ).toBe(true);
    expect(
      updateResourceSchema.safeParse({
        title: "a".repeat(MAX_RESOURCE_TITLE_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  // Fix 6 — ids are cuid v1 (folders, @default(cuid())) AND cuid2
  // (resources, createId()). Asserting cuid v1 rejected real cuid2 ids.
  it("accepts a cuid2 id for folderId", () => {
    const cuid2 = "yefh8p0q2n5r7t9v1w3x5y7z";
    expect(updateResourceSchema.safeParse({ folderId: cuid2 }).success).toBe(
      true,
    );
  });

  it("still rejects an empty-string folderId", () => {
    expect(updateResourceSchema.safeParse({ folderId: "" }).success).toBe(false);
  });
});

describe("updateFolderSchema", () => {
  // Fix 4 — parentId was stripped by zod, so a move silently 200'd as a no-op.
  it("accepts parentId so a folder can actually be moved", () => {
    expect(updateFolderSchema.parse({ parentId: "f2" })).toEqual({
      parentId: "f2",
    });
  });

  it("accepts a null parentId (move to root)", () => {
    expect(updateFolderSchema.parse({ parentId: null })).toEqual({
      parentId: null,
    });
  });

  it("rejects an empty patch", () => {
    expect(updateFolderSchema.safeParse({}).success).toBe(false);
  });

  it("bounds sortOrder to the int4 range", () => {
    expect(updateFolderSchema.safeParse({ sortOrder: INT4_MAX + 1 }).success).toBe(
      false,
    );
  });
});

describe("createLinkSchema url bounds", () => {
  // Fix 6 — .url() carried no length cap.
  it("rejects an absurdly long url", () => {
    const long = `https://example.com/${"a".repeat(MAX_RESOURCE_URL_LENGTH)}`;
    expect(createLinkSchema.safeParse({ title: "x", url: long }).success).toBe(
      false,
    );
  });

  it("accepts a url at the cap", () => {
    const prefix = "https://example.com/";
    const url = prefix + "a".repeat(MAX_RESOURCE_URL_LENGTH - prefix.length);
    expect(url.length).toBe(MAX_RESOURCE_URL_LENGTH);
    expect(createLinkSchema.safeParse({ title: "x", url }).success).toBe(true);
  });

  it("accepts a cuid2 folderId", () => {
    expect(
      createLinkSchema.safeParse({
        title: "x",
        url: "https://example.com",
        folderId: "yefh8p0q2n5r7t9v1w3x5y7z",
      }).success,
    ).toBe(true);
  });
});

describe("uploadUrlSchema", () => {
  // Fix 1 — presign request is validated server-side before a key is minted.
  it("accepts a well-formed presign request", () => {
    expect(
      uploadUrlSchema.safeParse({
        filename: "deck.pdf",
        contentType: "application/pdf",
        sizeBytes: 12 * 1024 * 1024,
      }).success,
    ).toBe(true);
  });

  it("rejects a non-positive or oversized declared size", () => {
    expect(
      uploadUrlSchema.safeParse({
        filename: "a.pdf",
        contentType: "application/pdf",
        sizeBytes: 0,
      }).success,
    ).toBe(false);
    expect(
      uploadUrlSchema.safeParse({
        filename: "a.mp4",
        contentType: "video/mp4",
        sizeBytes: MAX_VIDEO_BYTES + 1,
      }).success,
    ).toBe(false);
  });

  it("rejects an empty filename", () => {
    expect(
      uploadUrlSchema.safeParse({
        filename: "   ",
        contentType: "application/pdf",
        sizeBytes: 10,
      }).success,
    ).toBe(false);
  });
});

describe("confirmUploadSchema", () => {
  // Fix 5 — the upload path enforced NO title bound at all.
  it("rejects an empty / whitespace title", () => {
    expect(
      confirmUploadSchema.safeParse({
        storagePath: "org-resources/org-A/abc/deck.pdf",
        title: "   ",
      }).success,
    ).toBe(false);
  });

  it("rejects a 500KB title", () => {
    expect(
      confirmUploadSchema.safeParse({
        storagePath: "org-resources/org-A/abc/deck.pdf",
        title: "a".repeat(500 * 1024),
      }).success,
    ).toBe(false);
  });

  it("trims and accepts a sane title", () => {
    const parsed = confirmUploadSchema.parse({
      storagePath: "org-resources/org-A/abc/deck.pdf",
      title: "  Brand deck  ",
    });
    expect(parsed.title).toBe("Brand deck");
  });
});
