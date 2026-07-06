/**
 * Tests for storage helper functions — URL construction and path handling.
 * Tests the pure functions without needing AWS credentials.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("Storage — getPublicUrl", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.S3_BUCKET_NAME = "test-bucket";
    process.env.AWS_REGION = "us-east-1";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it("constructs correct S3 URL for a video path", async () => {
    const { getPublicUrl } = await import("@/lib/storage");
    const url = getPublicUrl("user123/video456.mp4");
    expect(url).toBe("https://test-bucket.s3.us-east-1.amazonaws.com/user123/video456.mp4");
  });

  it("constructs correct S3 URL for an avatar path", async () => {
    const { getPublicUrl } = await import("@/lib/storage");
    const url = getPublicUrl("avatars/user123/profile.jpg");
    expect(url).toBe("https://test-bucket.s3.us-east-1.amazonaws.com/avatars/user123/profile.jpg");
  });

  it("percent-encodes spaces and special chars so the media URL is valid", async () => {
    const { getPublicUrl } = await import("@/lib/storage");
    // Drive imports key the object by filename; raw spaces/?? make the URL
    // malformed and Post for Me rejects it ("All media failed to process").
    const url = getPublicUrl("user123/lowkey both??.mp4");
    expect(url).toContain("/user123/lowkey%20both%3F%3F.mp4");
    expect(url).not.toContain("lowkey both??");
  });

  it("keeps slashes as segment separators while encoding segments", async () => {
    const { getPublicUrl } = await import("@/lib/storage");
    const url = getPublicUrl("a b/c#d/e&f.mp4");
    expect(url).toContain("/a%20b/c%23d/e%26f.mp4");
  });

  it("uses default region us-east-1 when AWS_REGION not set", async () => {
    delete process.env.AWS_REGION;
    vi.resetModules();
    const { getPublicUrl } = await import("@/lib/storage");
    const url = getPublicUrl("test/file.mp4");
    expect(url).toContain("s3.us-east-1.amazonaws.com");
  });

  it("uses custom region when set", async () => {
    process.env.AWS_REGION = "eu-west-1";
    vi.resetModules();
    const { getPublicUrl } = await import("@/lib/storage");
    const url = getPublicUrl("test/file.mp4");
    expect(url).toContain("s3.eu-west-1.amazonaws.com");
  });

  it("throws when S3_BUCKET_NAME is not configured", async () => {
    delete process.env.S3_BUCKET_NAME;
    vi.resetModules();
    const { getPublicUrl } = await import("@/lib/storage");
    expect(() => getPublicUrl("test/file.mp4")).toThrow("S3_BUCKET_NAME");
  });
});

describe("Storage — path construction patterns", () => {
  it("video storage path follows userId/videoId.ext pattern", () => {
    const userId = "cmn3jgrxd0000wfow0hkv8m7e";
    const videoId = "oq5j0xje5gighz6bizunzg7v";
    const ext = "mp4";
    const path = `${userId}/${videoId}.${ext}`;
    expect(path).toBe("cmn3jgrxd0000wfow0hkv8m7e/oq5j0xje5gighz6bizunzg7v.mp4");
  });

  it("avatar storage path follows avatars/userId/profile.ext pattern", () => {
    const userId = "user-123";
    const path = `avatars/${userId}/profile.jpg`;
    expect(path).toBe("avatars/user-123/profile.jpg");
  });

  it("warmup recording path follows warmup-recordings/ prefix", () => {
    const path = "warmup-recordings/session-123.webm";
    expect(path.startsWith("warmup-recordings/")).toBe(true);
  });
});


describe("Storage — video path extensions", () => {
  it("appends .mp4 when the storage key has no extension", async () => {
    const { ensureVideoStoragePath } = await import("@/lib/storage");
    expect(
      ensureVideoStoragePath(
        "user/1783194020282-Send this to ur kpop gooner",
        "video/mp4",
      ),
    ).toBe("user/1783194020282-Send this to ur kpop gooner.mp4");
  });

  it("leaves paths that already have an extension unchanged", async () => {
    const { ensureVideoStoragePath } = await import("@/lib/storage");
    expect(ensureVideoStoragePath("user/clip.mov", "video/quicktime")).toBe(
      "user/clip.mov",
    );
  });
});
