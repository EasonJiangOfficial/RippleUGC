/**
 * The circuit breaker must say WHY it opened.
 *
 * Once the breaker latches, every subsequent looter2 call fast-fails inside
 * `looter2RequestHeaders` BEFORE it can produce a diagnostic of its own. So the
 * only error an operator ever sees is the degraded one — and it used to read
 *
 *   "Looter2 provider circuit breaker open (degraded); fast-failing for 279s"
 *
 * which is identical whether the vendor is down, the RapidAPI key expired, or
 * the plan ran out of quota. Three problems, three different responses, one
 * indistinguishable message; diagnosing a real outage cost a live HTTP probe to
 * recover a fact the process already had in hand.
 *
 * The cause of the failures that TRIPPED the breaker is therefore carried
 * forward onto the degraded error. These tests drive the real breaker — five
 * genuine network failures through the real request path — rather than
 * constructing the error directly, because the wiring (does the cause actually
 * reach the throw site?) is the part that was missing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AxiosError } from "axios";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/capacity/instrument", () => ({
  meterRapidApiRequest: vi.fn(),
  captureRapidApiHeaders: vi.fn(),
}));
vi.mock("../looter2-budget", () => ({
  ensureLooter2Budget: vi.fn(async () => {}),
  Looter2BudgetExhaustedError: class extends Error {},
}));

const axiosGet = vi.fn();
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { get: (...args: unknown[]) => axiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});

/** An axios error with NO `response` — the network-failure class the breaker counts. */
function networkError(code: string): AxiosError {
  const err = new AxiosError(`connect ${code}`, code);
  // A present `response` would mean the provider answered, which deliberately
  // does NOT trip the breaker. Leaving it undefined is the whole point.
  err.response = undefined;
  return err;
}

const BREAKER_TRIP_THRESHOLD = 5;

beforeEach(() => {
  vi.resetModules(); // breaker state is module-level — each test gets a fresh one
  axiosGet.mockReset();
  process.env.RAPIDAPI_KEY = "test-key-not-a-real-secret";
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Drive the breaker open with five real network failures, then return the
 * NEXT call's outcome.
 *
 * The probe is `looter2RequestHeaders` rather than a fetch helper because the
 * helpers (`fetchLooter2Profile` et al.) catch everything and return `null` —
 * so the degraded error is only observable at the chokepoint that throws it,
 * which is also exactly where every endpoint passes through.
 */
async function tripBreakerWith(code: string) {
  const { fetchLooter2Profile, looter2RequestHeaders } = await import("../looter2");
  axiosGet.mockRejectedValue(networkError(code));
  for (let i = 0; i < BREAKER_TRIP_THRESHOLD; i++) {
    await fetchLooter2Profile("someone").catch(() => {});
  }
  return looter2RequestHeaders();
}

describe("an open breaker reports the failure that opened it", () => {
  it("names the errno in the message a scrape row will display", async () => {
    await expect(tripBreakerWith("ECONNRESET")).rejects.toThrow(/ECONNRESET/);
  });

  it("still says it is degraded and for how long", async () => {
    // The existing contract must survive — callers and the dead-handle
    // classifier both key off this shape.
    await expect(tripBreakerWith("ECONNABORTED")).rejects.toThrow(
      /circuit breaker open \(degraded\); fast-failing for \d+s/,
    );
  });

  // A timeout, a refused connection and a DNS failure are three different
  // problems that all read "degraded" without the cause. One `it` each: the
  // breaker is module-level state reset in `beforeEach`, and tripping it twice
  // in one test would measure an already-open breaker (which records nothing
  // new, correctly — no call reaches the provider while it is fast-failing).
  it("names a timeout as ECONNABORTED", async () => {
    await expect(tripBreakerWith("ECONNABORTED")).rejects.toThrow(/ECONNABORTED/);
  });

  it("names a DNS failure as ENOTFOUND", async () => {
    await expect(tripBreakerWith("ENOTFOUND")).rejects.toThrow(/ENOTFOUND/);
  });

  it("exposes the cause structurally, not only in the string", async () => {
    // So callers can branch on it without parsing English.
    await tripBreakerWith("ECONNRESET").catch((err: unknown) => {
      expect((err as { name: string }).name).toBe("Looter2ProviderDegradedError");
      expect((err as { cause: string | null }).cause).toBe("ECONNRESET");
    });
    expect.assertions(2);
  });

  it("does not leak the request URL, which carries the RapidAPI key", async () => {
    await tripBreakerWith("ECONNRESET").catch((err: unknown) => {
      const msg = (err as Error).message;
      expect(msg).not.toMatch(/rapidapi/i);
      expect(msg).not.toMatch(/test-key-not-a-real-secret/);
    });
    expect.assertions(2);
  });
});

describe("a clean HTTP status does not trip the breaker", () => {
  it("leaves it closed after 5 provider 500s", async () => {
    // Regression guard on the deliberate exclusion at looter2.ts:151-155 — a
    // 5xx means the provider is reachable, so the "unreachable" guard must not
    // fire. If this ever changes it should be a decision, not a side effect.
    const { fetchLooter2Profile, looter2RequestHeaders } = await import("../looter2");
    const httpErr = new AxiosError("Internal Error", "ERR_BAD_RESPONSE");
    httpErr.response = {
      status: 500,
      data: { status: false, errorMessage: "Internal Error" },
      headers: {},
      statusText: "Internal Server Error",
      config: {} as never,
    };
    axiosGet.mockRejectedValue(httpErr);

    for (let i = 0; i < BREAKER_TRIP_THRESHOLD; i++) {
      await fetchLooter2Profile("someone").catch(() => {});
    }
    // Resolving at all is the assertion: an open breaker would throw here.
    await expect(looter2RequestHeaders()).resolves.toMatchObject({
      "x-rapidapi-host": "instagram-looter2.p.rapidapi.com",
    });
  });
});
