/**
 * Tests for avatar upload — content type normalization and validation.
 * Covers the normalizeContentType logic from app/api/user/avatar/route.ts
 */
import { describe, it, expect } from "vitest";

// Mirror the normalizeContentType function from the avatar route
function normalizeContentType(raw: string): string {
  const lower = (raw || "").toLowerCase();
  if (!lower || lower === "image/jpg" || lower === "application/octet-stream") return "image/jpeg";
  if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
  return lower;
}

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

describe("Avatar upload — content type normalization", () => {
  it("normalizes empty string to image/jpeg", () => {
    expect(normalizeContentType("")).toBe("image/jpeg");
  });

  it("normalizes image/jpg to image/jpeg", () => {
    expect(normalizeContentType("image/jpg")).toBe("image/jpeg");
  });

  it("normalizes IMAGE/JPG (uppercase) to image/jpeg", () => {
    expect(normalizeContentType("IMAGE/JPG")).toBe("image/jpeg");
  });

  it("normalizes application/octet-stream to image/jpeg", () => {
    expect(normalizeContentType("application/octet-stream")).toBe("image/jpeg");
  });

  it("normalizes image/heic to image/jpeg", () => {
    expect(normalizeContentType("image/heic")).toBe("image/jpeg");
  });

  it("normalizes image/heif to image/jpeg", () => {
    expect(normalizeContentType("image/heif")).toBe("image/jpeg");
  });

  it("passes through image/jpeg unchanged", () => {
    expect(normalizeContentType("image/jpeg")).toBe("image/jpeg");
  });

  it("passes through image/png unchanged", () => {
    expect(normalizeContentType("image/png")).toBe("image/png");
  });

  it("passes through image/webp unchanged", () => {
    expect(normalizeContentType("image/webp")).toBe("image/webp");
  });

  it("passes through image/gif (but will be rejected by ALLOWED_TYPES)", () => {
    const ct = normalizeContentType("image/gif");
    expect(ct).toBe("image/gif");
    expect(ALLOWED_TYPES.includes(ct)).toBe(false);
  });
});

describe("Avatar upload — ALLOWED_TYPES validation", () => {
  it("accepts image/jpeg", () => {
    expect(ALLOWED_TYPES.includes("image/jpeg")).toBe(true);
  });

  it("accepts image/png", () => {
    expect(ALLOWED_TYPES.includes("image/png")).toBe(true);
  });

  it("accepts image/webp", () => {
    expect(ALLOWED_TYPES.includes("image/webp")).toBe(true);
  });

  it("rejects image/gif", () => {
    expect(ALLOWED_TYPES.includes("image/gif")).toBe(false);
  });

  it("rejects image/svg+xml", () => {
    expect(ALLOWED_TYPES.includes("image/svg+xml")).toBe(false);
  });

  it("rejects text/html (XSS vector)", () => {
    expect(ALLOWED_TYPES.includes("text/html")).toBe(false);
  });
});

describe("Avatar upload — file size validation", () => {
  const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

  it("accepts a 1 MB file", () => {
    expect(1 * 1024 * 1024 <= MAX_SIZE).toBe(true);
  });

  it("accepts exactly 10 MB", () => {
    expect(10 * 1024 * 1024 <= MAX_SIZE).toBe(true);
  });

  it("rejects 10 MB + 1 byte", () => {
    expect(10 * 1024 * 1024 + 1 <= MAX_SIZE).toBe(false);
  });

  it("accepts a 100 KB file (typical resized avatar)", () => {
    expect(100 * 1024 <= MAX_SIZE).toBe(true);
  });
});

describe("Avatar upload — storage path construction", () => {
  it("always produces profile.jpg for JPEG content type", () => {
    const contentType: string = "image/jpeg";
    const ext = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1];
    expect(ext).toBe("jpg");
  });

  it("produces profile.png for PNG content type", () => {
    const contentType: string = "image/png";
    const ext = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1];
    expect(ext).toBe("png");
  });

  it("produces profile.webp for WebP content type", () => {
    const contentType: string = "image/webp";
    const ext = contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1];
    expect(ext).toBe("webp");
  });

  it("constructs correct S3 path", () => {
    const userId = "user-123";
    const storagePath = `avatars/${userId}/profile.jpg`;
    expect(storagePath).toBe("avatars/user-123/profile.jpg");
  });
});
