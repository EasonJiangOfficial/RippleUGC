/**
 * Task #131, extended to multipart.
 *
 * The single presigned PUT binds the declared body length INTO the signature,
 * so a client that declared 1 byte cannot PUT 500 MB. Multipart hands out MANY
 * upload URLs for one file, so if the part URLs did not carry the same binding,
 * the multipart route would be a wide-open bypass of the very cap #131 closed —
 * ask for 32 part URLs, push arbitrary bytes through each.
 *
 * These tests sign offline with fake credentials; `getSignedUrl` makes no
 * network call, so this asserts the real signature shape without S3.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env.AWS_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  process.env.AWS_REGION = "us-east-1";
  process.env.S3_BUCKET_NAME = "ripple-test-bucket";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function signedHeaders(url: string): string[] {
  const value = new URL(url).searchParams.get("X-Amz-SignedHeaders") ?? "";
  return value.split(";").filter(Boolean);
}

describe("createSignedPartUploadUrl binds each part's length into its signature", () => {
  it("covers content-length, so a part cannot carry more bytes than it declared", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    const url = await createSignedPartUploadUrl("u1/vid.mov", "upload-abc", 1, 16 * 1024 * 1024);
    expect(signedHeaders(url)).toContain("content-length");
  });

  it("targets the UploadPart operation with the right part number and upload id", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    const url = await createSignedPartUploadUrl("u1/vid.mov", "upload-abc", 7, 1024);
    const params = new URL(url).searchParams;
    expect(params.get("partNumber")).toBe("7");
    expect(params.get("uploadId")).toBe("upload-abc");
    expect(url).toMatch(/X-Amz-Signature=/);
  });

  it("gives each part a DISTINCT signature — one part's URL cannot be replayed as another", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    const a = await createSignedPartUploadUrl("u1/vid.mov", "upload-abc", 1, 16 * 1024 * 1024);
    const b = await createSignedPartUploadUrl("u1/vid.mov", "upload-abc", 2, 16 * 1024 * 1024);
    expect(new URL(a).searchParams.get("X-Amz-Signature")).not.toBe(
      new URL(b).searchParams.get("X-Amz-Signature"),
    );
  });

  it("expires in an hour, not the single-PUT's 15 minutes — a 500 MB upload can outlive 900s", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    const url = await createSignedPartUploadUrl("u1/vid.mov", "upload-abc", 1, 1024);
    expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("3600");
  });

  it("refuses an out-of-range part number rather than signing an unusable URL", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    await expect(createSignedPartUploadUrl("k", "u", 0, 1024)).rejects.toThrow(/partNumber/i);
    await expect(createSignedPartUploadUrl("k", "u", 10_001, 1024)).rejects.toThrow(/partNumber/i);
    await expect(createSignedPartUploadUrl("k", "u", 1.5, 1024)).rejects.toThrow(/partNumber/i);
  });

  it("refuses a non-positive or fractional part length rather than signing a useless bound", async () => {
    const { createSignedPartUploadUrl } = await import("@/lib/storage");
    await expect(createSignedPartUploadUrl("k", "u", 1, 0)).rejects.toThrow(/partLength/i);
    await expect(createSignedPartUploadUrl("k", "u", 1, -5)).rejects.toThrow(/partLength/i);
    await expect(createSignedPartUploadUrl("k", "u", 1, 1.5)).rejects.toThrow(/partLength/i);
  });
});

describe("completeMultipartUpload part ordering", () => {
  it("refuses to complete with no parts instead of sending S3 an empty manifest", async () => {
    const { completeMultipartUpload } = await import("@/lib/storage");
    await expect(completeMultipartUpload("u1/vid.mov", "upload-abc", [])).rejects.toThrow(
      /no parts/i,
    );
  });
});
