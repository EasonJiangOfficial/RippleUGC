/**
 * `createSignedDownloadUrl` and `Content-Disposition`.
 *
 * The defect: a signed S3 URL carried no disposition, so a PDF or an image
 * OPENED in a browser tab instead of saving. The client cannot compensate —
 * `<a download>` is ignored on a cross-origin href and every one of these URLs
 * is cross-origin S3 — so the header on the signed URL is the only lever.
 *
 * These sign for real (offline: a presign is a local HMAC, no request) and
 * read the query string the SDK produced, so they fail if the parameter is
 * dropped, renamed, or left out of the signature.
 *
 * ⚠️ The INLINE default is the load-bearing half. Almost every caller —
 * avatars, campaign logos, `<video>` sources, lesson playback, email images,
 * the worker, the transcription API — needs the browser to RENDER the bytes.
 * The "stays inline" test below is what stops the next person flipping the
 * default and breaking all of them at once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const KEY = "org-resources/brand-guidelines.pdf";

function disposition(url: string): string | null {
  return new URL(url).searchParams.get("response-content-disposition");
}

describe("createSignedDownloadUrl — Content-Disposition", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.S3_BUCKET_NAME = "test-bucket";
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIA-test-key";
    process.env.AWS_SECRET_ACCESS_KEY = "secret-test-key";
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it("stays INLINE by default — no disposition parameter at all", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(KEY);
    expect(disposition(url)).toBeNull();
  });

  it("signs an attachment disposition when a filename is passed", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(KEY, 3600, "Brand guidelines.pdf");
    expect(disposition(url)).toBe(
      `attachment; filename="Brand guidelines.pdf"; filename*=UTF-8''Brand%20guidelines.pdf`,
    );
  });

  it("covers the parameter with the signature", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(KEY, 3600, "a.pdf");
    const signed = new URL(url).searchParams.get("X-Amz-SignedHeaders");
    // The presigner puts non-header overrides in the canonical QUERY string,
    // so tampering with the parameter invalidates the signature: two names
    // must not produce the same signature.
    const other = await createSignedDownloadUrl(KEY, 3600, "b.pdf");
    expect(signed).toBeTruthy();
    expect(new URL(url).searchParams.get("X-Amz-Signature")).not.toBe(
      new URL(other).searchParams.get("X-Amz-Signature"),
    );
  });

  it("neutralises a filename that would break or split the header", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(
      KEY,
      3600,
      'evil".pdf\r\nX-Injected: 1',
    );
    const value = disposition(url)!;
    expect(value).not.toContain("\r");
    expect(value).not.toContain("\n");
    // The ASCII half is quoted and must contain no bare quote of its own.
    expect(value.slice(0, value.indexOf('";'))).toBe(
      'attachment; filename="evil_.pdf__X-Injected: 1',
    );
  });

  it("keeps a non-ASCII name readable through filename*", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(KEY, 3600, "报告.pdf");
    const value = disposition(url)!;
    // Two CJK characters fold to two underscores in the ASCII fallback.
    expect(value).toContain('filename="__.pdf"');
    expect(value).toContain(
      `filename*=UTF-8''${encodeURIComponent("报告.pdf")}`,
    );
  });

  it("falls back to a usable name when nothing printable survives", async () => {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const url = await createSignedDownloadUrl(KEY, 3600, "  ");
    expect(disposition(url)).toContain('filename="download"');
  });
});
