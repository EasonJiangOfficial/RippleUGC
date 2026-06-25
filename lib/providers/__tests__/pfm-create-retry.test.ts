import { describe, expect, it, vi } from "vitest";
import { isPfm429 } from "@/lib/providers/pfm-backoff";
import { pfmRequest } from "@/lib/providers/pfm-request";

function axiosError(status?: number, code?: string) {
  return Object.assign(
    new Error(status ? `HTTP ${status}` : code ?? "network"),
    {
      isAxiosError: true as const,
      name: "AxiosError",
      response:
        status === undefined
          ? undefined
          : { status, headers: {}, data: {} },
      code,
      request: status === undefined ? {} : undefined,
      toJSON: () => ({}),
    },
  );
}

describe("isPfm429", () => {
  it("is true ONLY for a 429", () => {
    expect(isPfm429(axiosError(429))).toBe(true);
  });
  it("is false for 5xx, other 4xx, timeouts, and non-axios errors", () => {
    expect(isPfm429(axiosError(500))).toBe(false);
    expect(isPfm429(axiosError(503))).toBe(false);
    expect(isPfm429(axiosError(400))).toBe(false);
    expect(isPfm429(axiosError(404))).toBe(false);
    expect(isPfm429(axiosError(undefined, "ECONNABORTED"))).toBe(false);
    expect(isPfm429(new Error("boom"))).toBe(false);
    expect(isPfm429(null)).toBe(false);
  });
});

describe("pfmRequest with shouldRetry: isPfm429 (non-idempotent create POST)", () => {
  const sleep = vi.fn(async () => {});

  it("retries a 429 then succeeds", async () => {
    sleep.mockClear();
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw axiosError(429);
      return "created";
    });
    await expect(
      pfmRequest(fn, { shouldRetry: isPfm429, sleep, now: () => 0 }),
    ).resolves.toBe("created");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry a 5xx (ambiguous — post may have been created)", async () => {
    sleep.mockClear();
    const fn = vi.fn(async () => {
      throw axiosError(500);
    });
    await expect(
      pfmRequest(fn, { shouldRetry: isPfm429, sleep }),
    ).rejects.toMatchObject({ response: { status: 500 } });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does NOT retry a network timeout (ambiguous)", async () => {
    sleep.mockClear();
    const fn = vi.fn(async () => {
      throw axiosError(undefined, "ECONNABORTED");
    });
    await expect(
      pfmRequest(fn, { shouldRetry: isPfm429, sleep }),
    ).rejects.toMatchObject({ code: "ECONNABORTED" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxRetries of persistent 429s", async () => {
    sleep.mockClear();
    const fn = vi.fn(async () => {
      throw axiosError(429);
    });
    await expect(
      pfmRequest(fn, { shouldRetry: isPfm429, sleep, now: () => 0, maxRetries: 2 }),
    ).rejects.toMatchObject({ response: { status: 429 } });
    expect(fn).toHaveBeenCalledTimes(3); // initial + 2 retries
    expect(sleep).toHaveBeenCalledTimes(2);
  });
});
