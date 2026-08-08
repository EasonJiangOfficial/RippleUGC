/**
 * `lib/storage.ts`'s S3 CLIENT CONFIG — the production shape, and the local
 * escape hatch that must not change it.
 *
 * ═══ WHY THIS FILE EXISTS (owner, 2026-08-08) ══════════════════════════════
 * *"also make sure upload works right now im getting a internal server error"*.
 *
 * The proximate cause was missing AWS credentials. The reason NOBODY had ever
 * noticed is that `getS3Client()` hard-coded real AWS — no `endpoint`, no
 * `forcePathStyle` — so no S3-compatible local server (MinIO, LocalStack) could
 * be pointed at it and the only way to exercise an upload was to upload to
 * production storage.
 *
 * `S3_ENDPOINT` fixes that. ⚠️ AND THIS FILE'S FIRST JOB IS THE OPPOSITE ONE:
 * proving the option is INERT when unset. This module signs URLs for real
 * customer media; an endpoint leaking in from a stray env var would silently
 * redirect presigned PUTs, and a `forcePathStyle` leaking in would emit a
 * request shape AWS has deprecated.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const ENV_KEYS = [
  "AWS_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "S3_BUCKET_NAME",
  "S3_ENDPOINT",
  "S3_FORCE_PATH_STYLE",
] as const;

async function config() {
  vi.resetModules();
  const { buildS3ClientConfig } = await import("@/lib/storage");
  return buildS3ClientConfig();
}

describe("the S3 client config", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.AWS_ACCESS_KEY_ID = "AKIA-test-key";
    process.env.AWS_SECRET_ACCESS_KEY = "secret-test-key";
    process.env.AWS_REGION = "eu-west-2";
    process.env.S3_BUCKET_NAME = "test-bucket";
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  // ═══ THE GUARD THAT MATTERS ═════════════════════════════════════════════
  it("⚠️ with S3_ENDPOINT UNSET is EXACTLY what it was before the option existed", async () => {
    // Not "has the right region" — the WHOLE object, key for key. A test that
    // only checked the values it expected would pass with an `endpoint:
    // undefined` key present, and `undefined` is not the same as absent to
    // every AWS SDK middleware that does `if ("endpoint" in config)`.
    const cfg = await config();
    expect(Object.keys(cfg).sort()).toEqual(["credentials", "region"]);
    expect(cfg).toEqual({
      region: "eu-west-2",
      credentials: {
        accessKeyId: "AKIA-test-key",
        secretAccessKey: "secret-test-key",
      },
    });
  });

  it("still defaults the region when AWS_REGION is unset, unchanged", async () => {
    delete process.env.AWS_REGION;
    expect((await config()).region).toBe("us-east-1");
  });

  it("treats an EMPTY or whitespace S3_ENDPOINT as unset", async () => {
    // A `.env` line left as `S3_ENDPOINT=` is the ordinary way an empty string
    // reaches production. It must not switch addressing modes.
    for (const value of ["", "   ", "\t"]) {
      process.env.S3_ENDPOINT = value;
      const cfg = await config();
      expect({ value, keys: Object.keys(cfg).sort() }).toEqual({
        value,
        keys: ["credentials", "region"],
      });
    }
  });

  // ═══ AND THE ESCAPE HATCH ITSELF ════════════════════════════════════════
  it("adds the endpoint AND path-style addressing when S3_ENDPOINT is set", async () => {
    // Virtual-hosted addressing needs DNS per bucket, which a container on
    // localhost does not have. Every S3-compatible local server wants path
    // style, so it rides WITH the endpoint rather than needing a second env var
    // nobody would remember to set.
    process.env.S3_ENDPOINT = "http://localhost:9000";
    const cfg = await config();
    expect(cfg.endpoint).toBe("http://localhost:9000");
    expect(cfg.forcePathStyle).toBe(true);
    // …and it still carries the same credentials and region.
    expect(cfg.region).toBe("eu-west-2");
    expect(cfg.credentials.accessKeyId).toBe("AKIA-test-key");
  });

  it("lets S3_FORCE_PATH_STYLE=false opt back out, for a virtual-hosted endpoint", async () => {
    process.env.S3_ENDPOINT = "https://account.r2.cloudflarestorage.com";
    process.env.S3_FORCE_PATH_STYLE = "false";
    expect((await config()).forcePathStyle).toBe(false);
  });

  it("NEVER sets forcePathStyle without an endpoint, even if asked", async () => {
    // A path-style request to real AWS still works today and is on AWS's
    // deprecation list. The flag is meaningless without a custom endpoint, so
    // it is not emitted — and this is the assertion that stops someone
    // "simplifying" the two into one flat spread.
    process.env.S3_FORCE_PATH_STYLE = "true";
    const cfg = await config();
    expect(Object.keys(cfg).sort()).toEqual(["credentials", "region"]);
  });

  it("still refuses to build anything at all without credentials", async () => {
    // The endpoint option must not become a way to skip the credential check.
    delete process.env.AWS_ACCESS_KEY_ID;
    process.env.S3_ENDPOINT = "http://localhost:9000";
    await expect(config()).rejects.toThrow(/AWS_ACCESS_KEY_ID/);
  });
});
