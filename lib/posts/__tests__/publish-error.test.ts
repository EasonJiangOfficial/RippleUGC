import { describe, expect, it } from "vitest";
import { shouldLeavePublishing } from "@/lib/posts/publish-error";
import { PfmPublishPendingError } from "@/lib/providers/pfm-errors";

/** Mirror the axios-error shape isRetryablePfmError inspects. */
function axiosError(status?: number, code?: string) {
  return Object.assign(
    new Error(status ? `HTTP ${status}` : code ?? "network"),
    {
      isAxiosError: true as const,
      name: "AxiosError",
      response:
        status === undefined ? undefined : { status, headers: {}, data: {} },
      code,
      request: status === undefined ? {} : undefined,
      toJSON: () => ({}),
    },
  );
}

describe("shouldLeavePublishing", () => {
  // ── No providerPostId: PFM never confirmed acceptance. Nothing to recover,
  //    so the target must FAIL (so the user can retry), never linger PUBLISHING.
  it("is false whenever there is no providerPostId, for ANY error", () => {
    expect(shouldLeavePublishing(new PfmPublishPendingError("x"), false)).toBe(
      false,
    );
    expect(shouldLeavePublishing(axiosError(429), false)).toBe(false);
    expect(shouldLeavePublishing(axiosError(500), false)).toBe(false);
    expect(shouldLeavePublishing(axiosError(undefined, "ETIMEDOUT"), false)).toBe(
      false,
    );
    expect(shouldLeavePublishing(new Error("boom"), false)).toBe(false);
    expect(shouldLeavePublishing(undefined, false)).toBe(false);
  });

  // ── With a providerPostId: PFM has the post. AMBIGUOUS errors → leave
  //    PUBLISHING for the reconciliation cron (the "live but FAILED" fix).
  it("leaves PUBLISHING on a poll-window timeout (PfmPublishPendingError)", () => {
    expect(
      shouldLeavePublishing(new PfmPublishPendingError("timeout"), true),
    ).toBe(true);
  });

  it("leaves PUBLISHING on transient HTTP errors (429 / 5xx) during polling", () => {
    expect(shouldLeavePublishing(axiosError(429), true)).toBe(true);
    expect(shouldLeavePublishing(axiosError(500), true)).toBe(true);
    expect(shouldLeavePublishing(axiosError(502), true)).toBe(true);
    expect(shouldLeavePublishing(axiosError(503), true)).toBe(true);
  });

  it("leaves PUBLISHING on a network error (no response) during polling", () => {
    expect(shouldLeavePublishing(axiosError(undefined, "ECONNABORTED"), true)).toBe(
      true,
    );
    expect(shouldLeavePublishing(axiosError(undefined, "ETIMEDOUT"), true)).toBe(
      true,
    );
    expect(shouldLeavePublishing(axiosError(undefined, "ECONNRESET"), true)).toBe(
      true,
    );
  });

  // ── DEFINITIVE failure: a plain Error (PFM reported success:false via the
  //    poller) or a permanent 4xx → FAILED even with a providerPostId.
  it("marks FAILED on a definitive non-retryable error even with a providerPostId", () => {
    expect(
      shouldLeavePublishing(
        new Error("POST_FOR_ME publish failed: content rejected"),
        true,
      ),
    ).toBe(false);
    expect(shouldLeavePublishing(axiosError(400), true)).toBe(false);
    expect(shouldLeavePublishing(axiosError(401), true)).toBe(false);
    expect(shouldLeavePublishing(axiosError(403), true)).toBe(false);
    expect(shouldLeavePublishing(axiosError(404), true)).toBe(false);
    expect(shouldLeavePublishing(axiosError(422), true)).toBe(false);
  });

  it("fails closed on non-Error junk", () => {
    expect(shouldLeavePublishing("oops", true)).toBe(false);
    expect(shouldLeavePublishing(null, true)).toBe(false);
    expect(shouldLeavePublishing({ message: "x" }, true)).toBe(false);
    expect(shouldLeavePublishing(42, true)).toBe(false);
  });
});
