/**
 * Unit tests for lib/resolve-image.ts — the signed-URL helper that serves
 * User.image / Brand.brandLogo values to the browser.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCreateSignedDownloadUrl = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...args: unknown[]) =>
    mockCreateSignedDownloadUrl(...args),
}));

import { resolveDisplayImage } from "@/lib/resolve-image";

describe("resolveDisplayImage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when input is null", async () => {
    const result = await resolveDisplayImage(null);
    expect(result).toBeNull();
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("returns null when input is undefined", async () => {
    const result = await resolveDisplayImage(undefined);
    expect(result).toBeNull();
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("returns null when input is an empty string", async () => {
    const result = await resolveDisplayImage("");
    expect(result).toBeNull();
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("returns an https URL unchanged", async () => {
    const url = "https://lh3.googleusercontent.com/a/abc";
    const result = await resolveDisplayImage(url);
    expect(result).toBe(url);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("returns an http URL unchanged", async () => {
    const url = "http://cdn.example.com/avatar.png";
    const result = await resolveDisplayImage(url);
    expect(result).toBe(url);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("signs a storage path with the default 1-hour TTL", async () => {
    mockCreateSignedDownloadUrl.mockResolvedValue(
      "https://s3.example.com/signed?X-Amz-Expires=3600",
    );
    const result = await resolveDisplayImage("avatars/user-1/avatar.jpg");
    expect(result).toBe("https://s3.example.com/signed?X-Amz-Expires=3600");
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "avatars/user-1/avatar.jpg",
      3600,
    );
  });

  it("forwards a custom expiresIn value to the signer", async () => {
    mockCreateSignedDownloadUrl.mockResolvedValue("https://signed");
    await resolveDisplayImage("brand-logos/brand-1/logo.jpg", 60 * 60 * 24 * 7);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "brand-logos/brand-1/logo.jpg",
      60 * 60 * 24 * 7,
    );
  });

  it("returns null and swallows the error when signing fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockCreateSignedDownloadUrl.mockRejectedValue(new Error("S3 down"));

    const result = await resolveDisplayImage("avatars/user-1/avatar.jpg");

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("treats protocol-relative or other schemes as storage paths", async () => {
    // Only http:// and https:// are treated as URLs — everything else is
    // routed through the signer so we don't accidentally hand the browser
    // an unsigned s3://... value.
    mockCreateSignedDownloadUrl.mockResolvedValue("https://signed");
    await resolveDisplayImage("s3://bucket/key");
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "s3://bucket/key",
      3600,
    );
  });
});
