/**
 * Regression tests for AWS credential validation in `lib/storage.ts`.
 *
 * Background — the bug this guards against:
 *   The portfolio worker's `generatePortfolio()` calls `buildBrief()` which
 *   in turn calls `createSignedDownloadUrl()` (S3 presign) for every uploaded
 *   asset. When `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` is missing or
 *   empty on the worker, the AWS SDK's `@smithy/signature-v4`
 *   `validateResolvedCredentials` throws `"Resolved credential object is not
 *   valid"` — a cryptic message that has historically been misattributed to
 *   the Claude Code SDK (since the worker also spawns the `claude` CLI).
 *
 *   Fix: validate the env vars eagerly in `lib/storage.ts` so we throw a
 *   self-describing error before reaching the AWS SDK. Tests below pin the
 *   contract via the upload/download presign helpers — both share the same
 *   `getS3Client()`, so this covers every S3-touching helper transitively.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("Storage — AWS credential validation", () => {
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

  it("rejects createSignedDownloadUrl when AWS_ACCESS_KEY_ID is missing", async () => {
    delete process.env.AWS_ACCESS_KEY_ID;
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    await expect(createSignedDownloadUrl("some/key.mp4")).rejects.toThrow(
      /AWS_ACCESS_KEY_ID/,
    );
  });

  it("rejects createSignedDownloadUrl when AWS_SECRET_ACCESS_KEY is missing", async () => {
    delete process.env.AWS_SECRET_ACCESS_KEY;
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    await expect(createSignedDownloadUrl("some/key.mp4")).rejects.toThrow(
      /AWS_SECRET_ACCESS_KEY/,
    );
  });

  it("rejects createSignedDownloadUrl when AWS_ACCESS_KEY_ID is an empty string", async () => {
    process.env.AWS_ACCESS_KEY_ID = "";
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    await expect(createSignedDownloadUrl("some/key.mp4")).rejects.toThrow(
      /AWS_ACCESS_KEY_ID/,
    );
  });

  it("rejects createSignedDownloadUrl when AWS_SECRET_ACCESS_KEY is whitespace-only", async () => {
    process.env.AWS_SECRET_ACCESS_KEY = "   \t\n";
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    await expect(createSignedDownloadUrl("some/key.mp4")).rejects.toThrow(
      /AWS_SECRET_ACCESS_KEY/,
    );
  });

  it("rejects createSignedUploadUrl when AWS credentials are missing", async () => {
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    vi.resetModules();
    const { createSignedUploadUrl } = await import("@/lib/storage");
    await expect(createSignedUploadUrl("some/key.mp4")).rejects.toThrow(
      /AWS_ACCESS_KEY_ID/,
    );
  });

  it("never surfaces the cryptic AWS SDK error when env vars are missing", async () => {
    // This is the regression guard: the misleading
    // `"Resolved credential object is not valid"` from `@smithy/signature-v4`
    // must never reach the caller — our own message must replace it.
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    let captured: unknown;
    try {
      await createSignedDownloadUrl("some/key.mp4");
    } catch (e) {
      captured = e;
    }
    expect(captured).toBeInstanceOf(Error);
    const message = (captured as Error).message;
    expect(message).not.toMatch(/Resolved credential object is not valid/);
    expect(message).toMatch(/AWS_/);
  });

  it("does NOT mutate process.env while validating", async () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA-snapshot";
    process.env.AWS_SECRET_ACCESS_KEY = "secret-snapshot";
    const snapshot = {
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    };
    vi.resetModules();
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    // Don't actually need it to succeed — only that env stays unchanged.
    await createSignedDownloadUrl("some/key.mp4").catch(() => {});
    expect(process.env.AWS_ACCESS_KEY_ID).toBe(snapshot.AWS_ACCESS_KEY_ID);
    expect(process.env.AWS_SECRET_ACCESS_KEY).toBe(snapshot.AWS_SECRET_ACCESS_KEY);
  });
});
