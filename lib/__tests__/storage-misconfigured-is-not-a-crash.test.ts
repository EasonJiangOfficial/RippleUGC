/**
 * A STORAGE MISCONFIGURATION MUST NOT LOOK LIKE A CRASH.
 *
 * ═══ THE INCIDENT (owner, 2026-08-08) ══════════════════════════════════════
 * *"also make sure upload works right now im getting a internal server error"*.
 *
 * He was uploading edit-request material on a machine with no AWS credentials.
 * `requireAwsCredentials()` threw, the throw escaped the route handler, and
 * `withJsonErrorBoundary` — which maps everything it does not recognise to a
 * 500 — answered `{"error":"Internal server error"}`. Truthful and useless:
 *   · the creator was told to try again, and retrying could never work;
 *   · the operator got a stack, not a setting name;
 *   · IN PRODUCTION an expired key or a changed bucket policy would look
 *     IDENTICAL to a genuine bug.
 *
 * This file pins the fix in both directions — the shape the user sees, and the
 * shape the operator sees — and pins that a REAL crash is still a 500, because
 * a boundary that answered 503 for everything would be the same defect wearing
 * a different number.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  StorageNotConfiguredError,
  STORAGE_NOT_CONFIGURED_MESSAGE,
  isStorageNotConfiguredError,
} from "@/lib/storage-errors";

let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errorLog.mockRestore();
});

const throwing = (err: unknown) =>
  withJsonErrorBoundary("test/route POST", async () => {
    throw err;
  });

describe("a storage misconfiguration", () => {
  it("answers 503, not 500 — the request was fine, the server is not", async () => {
    const res = await throwing(new StorageNotConfiguredError("AWS_ACCESS_KEY_ID"))();
    expect(res.status).toBe(503);
  });

  it("tells the user it is OUR problem and that retrying will not help", async () => {
    // "Try again" on a misconfiguration is how a user spends ten minutes
    // proving our bug to themselves.
    const res = await throwing(new StorageNotConfiguredError("S3_BUCKET_NAME"))();
    const body = await res.json();
    expect(body.error).toBe(STORAGE_NOT_CONFIGURED_MESSAGE);
    expect(body.error).toMatch(/on our side/i);
    expect(body.error).toMatch(/won't help/i);
    expect(body.reason).toBe("STORAGE_NOT_CONFIGURED");
  });

  it("⚠️ LEAKS NO ENV VAR NAME AND NO CREDENTIAL TO THE BROWSER", async () => {
    // The setting name is the operator's half and belongs in the log. Handing
    // a browser a map of our configuration is not an acceptable price for a
    // better error message.
    const res = await throwing(
      new StorageNotConfiguredError("AWS_SECRET_ACCESS_KEY"),
    )();
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toMatch(/AWS_/);
    expect(raw).not.toMatch(/S3_/);
    expect(raw).not.toMatch(/secret/i);
    expect(raw).not.toMatch(/bucket/i);
  });

  it("NAMES THE FAILING SETTING in the server log, with the route label", async () => {
    // The whole point: an operator reading this line fixes it in a minute.
    await throwing(new StorageNotConfiguredError("AWS_ACCESS_KEY_ID"))();
    const line = errorLog.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(line).toMatch(/test\/route POST/);
    expect(line).toMatch(/storage misconfigured/i);
    expect(line).toMatch(/AWS_ACCESS_KEY_ID/);
  });

  it("recognises the error across module identities, not by instanceof", async () => {
    // A `vi.resetModules()`, a dual CJS/ESM resolution or a worker bundle all
    // produce a second copy of the class, and `instanceof` is silently false
    // for it. The discriminator is a string on purpose.
    const lookalike = { code: "STORAGE_NOT_CONFIGURED", setting: "S3_BUCKET_NAME" };
    expect(isStorageNotConfiguredError(lookalike)).toBe(true);
    const res = await throwing(lookalike)();
    expect(res.status).toBe(503);
  });

  it("does NOT swallow a genuine crash — that is still a 500", async () => {
    // NON-VACUITY. A boundary that answered 503 for everything would be the
    // same defect in a different suit.
    const res = await throwing(new Error("prisma exploded"))();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Internal server error");
  });

  it("leaves successful responses completely untouched", async () => {
    const ok = withJsonErrorBoundary("test/route GET", async () =>
      NextResponse.json({ hello: "world" }),
    );
    const res = await ok();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hello: "world" });
  });
});

describe("lib/storage throws the typed error, not a bare one", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it("a missing credential reaches the boundary as a 503, end to end", async () => {
    // The real path the owner hit: no AWS keys, an upload route, a 500. This
    // walks the WHOLE chain — lib/storage's throw, through the boundary, to the
    // status code — rather than trusting that the two halves agree.
    process.env.S3_BUCKET_NAME = "test-bucket";
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    vi.resetModules();
    const { createSignedUploadUrl } = await import("@/lib/storage");

    const route = withJsonErrorBoundary("editing/upload POST", async () => {
      await createSignedUploadUrl("edit-requests/u1/abc/clip.mp4", "video/mp4", 10);
      return NextResponse.json({ ok: true });
    });
    const res = await route();
    expect(res.status).toBe(503);
    expect((await res.json()).reason).toBe("STORAGE_NOT_CONFIGURED");
  });

  it("a missing BUCKET is the same class of failure, not a 500", async () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA-test-key";
    process.env.AWS_SECRET_ACCESS_KEY = "secret-test-key";
    delete process.env.S3_BUCKET_NAME;
    vi.resetModules();
    const { createSignedUploadUrl } = await import("@/lib/storage");

    const route = withJsonErrorBoundary("editing/upload POST", async () => {
      await createSignedUploadUrl("edit-requests/u1/abc/clip.mp4");
      return NextResponse.json({ ok: true });
    });
    expect((await route()).status).toBe(503);
  });
});
