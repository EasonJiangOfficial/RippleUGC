/**
 * B5 — the presigned PUT constrained the key and the content type, but NOT the
 * body length. `sizeBytes` was validated in `createOrgResourceUploadTarget`
 * (100 MB images/PDFs, 500 MB video) and then thrown away: it never entered the
 * signed operation. A client could declare `sizeBytes: 1`, receive a URL, PUT a
 * 2 GB body and never call confirm. S3 accepts and retains it — the cap is
 * bypassed and the bucket holds an unreferenced object nobody is tracking.
 *
 * The fix binds the declared length INTO the signature. SigV4 presigning lists
 * the headers it covers in `X-Amz-SignedHeaders`; S3 recomputes the signature
 * from the headers the client actually sent, so a request whose `Content-Length`
 * differs from the signed one fails with SignatureDoesNotMatch before a byte of
 * body is stored. Browsers set `Content-Length` themselves for a Blob/File body,
 * so an honest upload of exactly the declared size is unaffected.
 *
 * Why not a presigned POST policy (`content-length-range`)? It is the only way
 * to express a RANGE, but `@aws-sdk/s3-presigned-post` is not a dependency of
 * this repo and switching from a bare PUT to a multipart POST would rewrite
 * every browser uploader behind `createSignedUploadUrl` (6 production call
 * sites). An exact-length binding needs neither: the client already knows the
 * exact size — it is what it declared to get the URL.
 *
 * These tests sign offline with fake credentials; `getSignedUrl` makes no
 * network call.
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

describe("createSignedUploadUrl binds the declared body length into the signature", () => {
  it("covers content-length when a byte cap is supplied", async () => {
    const { createSignedUploadUrl } = await import("@/lib/storage");
    const url = await createSignedUploadUrl(
      "org-resources/org-A/abc/deck.pdf",
      "application/pdf",
      12 * 1024 * 1024,
    );
    expect(signedHeaders(url)).toContain("content-length");
    expect(signedHeaders(url)).toContain("content-type");
  });

  it("leaves every existing call site byte-identical when no length is supplied", async () => {
    const { createSignedUploadUrl } = await import("@/lib/storage");
    const url = await createSignedUploadUrl("videos/u1/clip.mp4", "video/mp4");
    // MEASURED, and worth pinning because several comments in this codebase
    // asserted the opposite: a presigned PUT from this SDK signs `host` and
    // NOTHING else unless told to. Passing `ContentType` never constrained the
    // upload — it only set the metadata S3 records if the client sent that
    // type. The five call sites that don't opt in keep exactly this shape.
    expect(signedHeaders(url)).toEqual(["host"]);
  });

  it("still works with no content type at all (the /api/videos/presign shape)", async () => {
    const { createSignedUploadUrl } = await import("@/lib/storage");
    const url = await createSignedUploadUrl("videos/u1/clip.mp4");
    expect(url).toMatch(/X-Amz-Signature=/);
    expect(signedHeaders(url)).toEqual(["host"]);
  });

  it("binds only the length when there is no content type to bind", async () => {
    const { createSignedUploadUrl } = await import("@/lib/storage");
    const url = await createSignedUploadUrl("videos/u1/clip.mp4", undefined, 42);
    expect(signedHeaders(url)).toEqual(["content-length", "host"]);
  });

  it("refuses a non-positive or non-integer length rather than signing a useless bound", async () => {
    const { createSignedUploadUrl } = await import("@/lib/storage");
    await expect(createSignedUploadUrl("k", "application/pdf", 0)).rejects.toThrow(
      /contentLength/i,
    );
    await expect(createSignedUploadUrl("k", "application/pdf", 1.5)).rejects.toThrow(
      /contentLength/i,
    );
  });
});

describe("the org-resources uploader passes the size it validated", () => {
  it("signs the exact declared byte count, not just the key and MIME", async () => {
    const { createOrgResourceUploadTarget } = await import("@/lib/org/resources");
    const res = (await createOrgResourceUploadTarget({
      orgId: "org-A",
      folderId: null,
      filename: "deck.pdf",
      contentType: "application/pdf",
      sizeBytes: 12 * 1024 * 1024,
    })) as { uploadUrl: string };

    expect(signedHeaders(res.uploadUrl)).toContain("content-length");
  });
});
