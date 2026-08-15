// @vitest-environment jsdom
/**
 * `UploadError` classification — the fix for the owner's "Upload failed"
 * report (2026-08-14): a bare red box with no status, no reason, and no next
 * step. Two things get unit coverage here that `lesson-upload.test.ts`
 * cannot, because that suite injects a fake `put` and never touches the real
 * `xhrPut`:
 *
 *  - `xhrPut` itself, tagging BOTH the ways an S3 PUT can fail (a non-2xx
 *    response vs the connection dropping) as "storage" phase, with distinct
 *    wording per the honesty rule — neither invents a specific cause (CORS
 *    vs expiry vs network) it cannot actually distinguish.
 *  - `readApiError`, the shared classifier every one of lesson-upload.ts's
 *    API calls goes through: 401/403 -> "auth", 400/413 -> "validation"
 *    (server's own message passed through untouched), anything else keeps
 *    the caller's phase and status.
 */
import { describe, it, expect } from "vitest";
import { UploadError, readApiError, xhrPut } from "@/lib/upload/multipart-upload";

/** Minimal fake XHR driving `xhrPut` without a real network or a real S3. */
class FakeXHR {
  static instances: FakeXHR[] = [];
  status = 0;
  upload = { addEventListener: (_: string, __: EventListener) => {} };
  private listeners = new Map<string, EventListener[]>();
  open() {}
  setRequestHeader() {}
  getResponseHeader() {
    return null;
  }
  addEventListener(type: string, cb: EventListener) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  send() {
    FakeXHR.instances.push(this);
  }
  private fire(type: string) {
    for (const cb of this.listeners.get(type) ?? []) cb(new Event(type));
  }
  respondWith(status: number) {
    this.status = status;
    this.fire("load");
  }
  networkError() {
    this.fire("error");
  }
}

describe("xhrPut — the S3 PUT itself, independent of our own API", () => {
  it("classifies a non-2xx S3 response as phase 'storage', with the status and no invented cause", async () => {
    const OrigXHR = globalThis.XMLHttpRequest;
    // @ts-expect-error test double
    globalThis.XMLHttpRequest = FakeXHR;
    try {
      const promise = xhrPut({ url: "https://s3.example/part", body: new Blob(["x"]) });
      // The presigned link expired mid-transfer, or CORS blocked it — S3
      // answers 403 either way.
      (FakeXHR.instances.at(-1) as FakeXHR).respondWith(403);
      const err: unknown = await promise.catch((e) => e);
      expect(err).toBeInstanceOf(UploadError);
      const uploadErr = err as UploadError;
      expect(uploadErr.phase).toBe("storage");
      expect(uploadErr.status).toBe(403);
      expect(uploadErr.message).toContain("403");
      // Honest: names the CATEGORIES it could be, asserts none of them as fact.
      expect(uploadErr.message).toMatch(/expired|CORS|blocked/i);
    } finally {
      globalThis.XMLHttpRequest = OrigXHR;
    }
  });

  it("classifies a dropped connection as phase 'storage' too, but with NO status and different wording than the non-2xx case", async () => {
    const OrigXHR = globalThis.XMLHttpRequest;
    // @ts-expect-error test double
    globalThis.XMLHttpRequest = FakeXHR;
    try {
      const promise = xhrPut({ url: "https://s3.example/part", body: new Blob(["x"]) });
      (FakeXHR.instances.at(-1) as FakeXHR).networkError();
      const err: unknown = await promise.catch((e) => e);
      expect(err).toBeInstanceOf(UploadError);
      const uploadErr = err as UploadError;
      expect(uploadErr.phase).toBe("storage");
      expect(uploadErr.status).toBeUndefined();
      expect(uploadErr.message).toMatch(/connection was lost/i);
    } finally {
      globalThis.XMLHttpRequest = OrigXHR;
    }
  });
});

describe("readApiError — classifying OUR OWN API's refusal", () => {
  function jsonResponse(body: unknown, status: number) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("reclassifies 401 to phase 'auth' regardless of the phase passed in, and reports it as an access problem", async () => {
    const res = jsonResponse({ error: "Unauthorized" }, 401);
    const err = await readApiError(res, "presign", "Could not start the upload");
    expect(err.phase).toBe("auth");
    expect(err.status).toBe(401);
    expect(err.message).toContain("401");
    expect(err.message).toMatch(/access|sign in/i);
    expect(err.message).toContain("Unauthorized");
  });

  it("reclassifies 403 to phase 'auth' too — the admin-platform-scope refusal case", async () => {
    const res = jsonResponse({ error: "Forbidden" }, 403);
    const err = await readApiError(res, "complete", "Every byte was sent, but finishing the upload failed");
    expect(err.phase).toBe("auth");
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/access/i);
  });

  it("reclassifies 413 to phase 'validation' and passes the server's own limit-naming message through untouched", async () => {
    const res = jsonResponse({ error: "Video exceeds the 5 GB limit" }, 413);
    const err = await readApiError(res, "presign", "Could not start the upload");
    expect(err.phase).toBe("validation");
    expect(err.message).toBe("Video exceeds the 5 GB limit");
  });

  it("keeps the caller's phase for a 500 and names the phase, the status, and the server's message", async () => {
    const res = jsonResponse({ error: "assemble failed" }, 500);
    const err = await readApiError(res, "complete", "Every byte was sent, but finishing the upload failed");
    expect(err.phase).toBe("complete");
    expect(err.status).toBe(500);
    expect(err.message).toContain("500");
    expect(err.message).toContain("assemble failed");
    // The worst-case phase says explicitly that it is safe to retry.
    expect(err.message).toMatch(/safe to retry/i);
  });

  it("never invents a message when the response body isn't JSON (never blames the wrong thing)", async () => {
    const res = new Response("<html>Internal Server Error</html>", { status: 500 });
    const err = await readApiError(res, "presign", "Could not start the upload");
    expect(err.status).toBe(500);
    expect(err.message).toContain("500");
    // Says it doesn't know, rather than guessing.
    expect(err.message).toMatch(/no reason given/i);
  });
});
