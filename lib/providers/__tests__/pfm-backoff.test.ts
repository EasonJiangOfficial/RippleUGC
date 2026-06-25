import { describe, expect, it, vi } from "vitest";
import {
  isRetryablePfmError,
  nextBackoffMs,
  parseRetryAfterMs,
} from "@/lib/providers/pfm-backoff";

function axiosError({
  status,
  code,
  request = true,
}: {
  status?: number;
  code?: string;
  request?: boolean;
}): Error & {
  isAxiosError: true;
  response?: { status: number; headers: Record<string, string>; data: unknown };
  code?: string;
  request?: unknown;
} {
  return Object.assign(new Error(status ? `HTTP ${status}` : code ?? "network"), {
    isAxiosError: true as const,
    name: "AxiosError",
    response:
      status === undefined
        ? undefined
        : { status, headers: {}, data: { message: "provider error" } },
    code,
    request: status === undefined && request ? {} : undefined,
    toJSON: () => ({}),
  });
}

describe("parseRetryAfterMs", () => {
  const nowMs = Date.UTC(2026, 5, 25, 12, 0, 0);

  it("parses delta-seconds into milliseconds", () => {
    expect(parseRetryAfterMs("5", nowMs)).toBe(5_000);
    expect(parseRetryAfterMs(" 17 ", nowMs)).toBe(17_000);
    expect(parseRetryAfterMs("0", nowMs)).toBe(0);
  });

  it("parses an RFC1123 date into milliseconds from the injected now", () => {
    const retryAt = new Date(nowMs + 90_000).toUTCString();
    expect(parseRetryAfterMs(retryAt, nowMs)).toBe(90_000);
  });

  it("clamps a past RFC1123 date to zero", () => {
    const retryAt = new Date(nowMs - 10_000).toUTCString();
    expect(parseRetryAfterMs(retryAt, nowMs)).toBe(0);
  });

  it("returns null for absent, blank, or malformed headers", () => {
    expect(parseRetryAfterMs(undefined, nowMs)).toBeNull();
    expect(parseRetryAfterMs(null, nowMs)).toBeNull();
    expect(parseRetryAfterMs("", nowMs)).toBeNull();
    expect(parseRetryAfterMs("   ", nowMs)).toBeNull();
    expect(parseRetryAfterMs("not a retry-after value", nowMs)).toBeNull();
  });
});

describe("nextBackoffMs", () => {
  it("uses capped exponential growth when jitter returns the ceiling", () => {
    const jitter = (n: number) => n;

    expect(nextBackoffMs(0, { baseMs: 100, capMs: 1_000, jitter })).toBe(100);
    expect(nextBackoffMs(1, { baseMs: 100, capMs: 1_000, jitter })).toBe(200);
    expect(nextBackoffMs(2, { baseMs: 100, capMs: 1_000, jitter })).toBe(400);
    expect(nextBackoffMs(4, { baseMs: 100, capMs: 1_000, jitter })).toBe(1_000);
  });

  it("injects jitter deterministically and rounds the result", () => {
    expect(
      nextBackoffMs(3, {
        baseMs: 125,
        capMs: 10_000,
        jitter: (ceiling) => ceiling / 3,
      }),
    ).toBe(333);
  });

  it("clamps jitter outside the valid range", () => {
    expect(nextBackoffMs(0, { baseMs: 500, capMs: 1_000, jitter: () => -10 })).toBe(0);
    expect(nextBackoffMs(4, { baseMs: 500, capMs: 1_000, jitter: () => 50_000 })).toBe(1_000);
  });

  it("passes the capped ceiling to the jitter function", () => {
    const jitter = vi.fn((n: number) => n);

    expect(nextBackoffMs(20, { baseMs: 500, capMs: 2_500, jitter })).toBe(2_500);
    expect(jitter).toHaveBeenCalledWith(2_500);
  });

  it("treats negative or fractional attempts as safe integer attempts", () => {
    const jitter = (n: number) => n;

    expect(nextBackoffMs(-3, { baseMs: 100, capMs: 1_000, jitter })).toBe(100);
    expect(nextBackoffMs(2.9, { baseMs: 100, capMs: 1_000, jitter })).toBe(400);
  });

  it("lets Retry-After win without jitter or cap truncation", () => {
    const jitter = vi.fn(() => 0);

    expect(
      nextBackoffMs(10, {
        capMs: 30_000,
        retryAfterMs: 75_500,
        jitter,
      }),
    ).toBe(75_500);
    expect(jitter).not.toHaveBeenCalled();
  });

  it("ignores a negative Retry-After value and falls back to exponential backoff", () => {
    expect(
      nextBackoffMs(1, {
        baseMs: 100,
        capMs: 1_000,
        retryAfterMs: -1,
        jitter: (n) => n,
      }),
    ).toBe(200);
  });
});

describe("isRetryablePfmError", () => {
  it("retries HTTP 429 rate limits", () => {
    expect(isRetryablePfmError(axiosError({ status: 429 }))).toBe(true);
  });

  it("retries HTTP 5xx provider errors", () => {
    for (const status of [500, 502, 503, 504]) {
      expect(isRetryablePfmError(axiosError({ status })), `HTTP ${status}`).toBe(true);
    }
  });

  it("does not retry permanent HTTP 4xx errors other than 429", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isRetryablePfmError(axiosError({ status })), `HTTP ${status}`).toBe(false);
    }
  });

  it("retries axios timeout and network-layer errors with no response", () => {
    for (const code of [
      "ECONNABORTED",
      "ETIMEDOUT",
      "ECONNRESET",
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "EPIPE",
    ]) {
      expect(isRetryablePfmError(axiosError({ code })), code).toBe(true);
    }
  });

  it("retries an axios error with a request but no response", () => {
    expect(isRetryablePfmError(axiosError({ request: true }))).toBe(true);
  });

  it("does not retry non-axios errors", () => {
    expect(isRetryablePfmError(new Error("POST_FOR_ME publish failed"))).toBe(false);
    expect(isRetryablePfmError({ response: { status: 429 } })).toBe(false);
    expect(isRetryablePfmError(null)).toBe(false);
  });
});
