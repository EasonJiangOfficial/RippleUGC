import { describe, expect, it, vi } from "vitest";
import { pfmRequest } from "@/lib/providers/pfm-request";

function axiosError({
  status,
  headers = {},
  code,
}: {
  status?: number;
  headers?: Record<string, unknown>;
  code?: string;
}): Error & {
  isAxiosError: true;
  response?: { status: number; headers: Record<string, unknown>; data: unknown };
  code?: string;
  request?: unknown;
} {
  return Object.assign(new Error(status ? `HTTP ${status}` : code ?? "network"), {
    isAxiosError: true as const,
    name: "AxiosError",
    response:
      status === undefined
        ? undefined
        : { status, headers, data: { message: "provider error" } },
    code,
    request: status === undefined ? {} : undefined,
    toJSON: () => ({}),
  });
}

describe("pfmRequest", () => {
  it("returns immediately when the first attempt succeeds", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const sleep = vi.fn(async () => {});

    await expect(pfmRequest(fn, { sleep })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries transient failures and then returns the successful result", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError({ status: 429 }))
      .mockRejectedValueOnce(axiosError({ status: 503 }))
      .mockResolvedValueOnce({ id: "sp_ok" });
    const waits: number[] = [];
    const onRetry = vi.fn();

    await expect(
      pfmRequest(fn, {
        maxRetries: 4,
        baseMs: 100,
        capMs: 1_000,
        jitter: (n) => n,
        sleep: async (ms) => {
          waits.push(ms);
        },
        onRetry,
      }),
    ).resolves.toEqual({ id: "sp_ok" });

    expect(fn).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([100, 200]);
    expect(onRetry).toHaveBeenNthCalledWith(1, { attempt: 0, waitMs: 100, status: 429 });
    expect(onRetry).toHaveBeenNthCalledWith(2, { attempt: 1, waitMs: 200, status: 503 });
  });

  it("gives up after maxRetries and rethrows the last transient error", async () => {
    const lastError = axiosError({ status: 502 });
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError({ status: 500 }))
      .mockRejectedValueOnce(axiosError({ code: "ECONNABORTED" }))
      .mockRejectedValueOnce(lastError);
    const waits: number[] = [];

    await expect(
      pfmRequest(fn, {
        maxRetries: 2,
        baseMs: 50,
        jitter: (n) => n,
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    ).rejects.toBe(lastError);

    expect(fn).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([50, 100]);
  });

  it("honors Retry-After delta-seconds from a 429 response", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError({ status: 429, headers: { "retry-after": "7" } }))
      .mockResolvedValueOnce("ok");
    const waits: number[] = [];

    await expect(
      pfmRequest(fn, {
        maxRetries: 1,
        jitter: () => 0,
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    ).resolves.toBe("ok");

    expect(waits).toEqual([7_000]);
  });

  it("honors Retry-After HTTP-date with case-insensitive header lookup", async () => {
    const nowMs = Date.UTC(2026, 5, 25, 12, 0, 0);
    const retryAt = new Date(nowMs + 42_000).toUTCString();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError({ status: 503, headers: { "Retry-After": retryAt } }))
      .mockResolvedValueOnce("ok");
    const waits: number[] = [];

    await expect(
      pfmRequest(fn, {
        maxRetries: 1,
        now: () => nowMs,
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    ).resolves.toBe("ok");

    expect(waits).toEqual([42_000]);
  });

  it("does not cap a server-provided Retry-After delay", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError({ status: 429, headers: { "retry-after": "90" } }))
      .mockResolvedValueOnce("ok");
    const waits: number[] = [];

    await pfmRequest(fn, {
      maxRetries: 1,
      capMs: 1_000,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    expect(waits).toEqual([90_000]);
  });

  it("never retries a permanent 400 response", async () => {
    const err = axiosError({ status: 400 });
    const fn = vi.fn().mockRejectedValue(err);
    const sleep = vi.fn(async () => {});

    await expect(pfmRequest(fn, { maxRetries: 5, sleep })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("never retries non-axios errors from local validation or poll failure mapping", async () => {
    const err = new Error("POST_FOR_ME publish returned no post ID");
    const fn = vi.fn().mockRejectedValue(err);
    const sleep = vi.fn(async () => {});

    await expect(pfmRequest(fn, { sleep })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
