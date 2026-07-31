/**
 * Instagram paste-a-reference failure modes — the owner-reported bug.
 *
 * THE BUG
 * ───────
 * Attaching a reference video failed with:
 *
 *   "Could not fetch Instagram video metadata (RapidAPI returned no usable
 *    data). Try again in a moment, or paste a different Instagram link."
 *
 * That sentence was emitted for EVERY failure of looter2's `/post` endpoint —
 * a billing 402, a throttle 429, a timeout, a 5xx, and a genuinely deleted
 * post all produced it verbatim. It was not merely vague: for most of those
 * modes BOTH of its suggestions are provably useless. Retrying cannot clear a
 * 402 or resurrect a deleted post; a different link cannot clear a 402, a 429,
 * or a timeout.
 *
 * The information was not missing — it was DISCARDED. `/post` was the one
 * looter2 endpoint that never called `looter2RequestError`, so it never minted
 * the typed Looter2PaymentRequiredError / Looter2RateLimitError the other
 * three endpoints do; `classifyLooter2PostFetch` flattened a 402 into the
 * string "request-failed:402", and `fetchLooter2Post` then dropped even that.
 *
 * These tests pin the fix at the `fetchSingleVideo` boundary (the exact
 * function the paste-attach route calls) with axios mocked — NEVER a live
 * RapidAPI call. Every test runs with VERCEL set, because that is where the
 * attach route runs and where RapidAPI is the ONLY rung (no yt-dlp binary,
 * and IG oEmbed is auth-gated), so the provider's failure IS the user's answer.
 *
 * MUTATION PROOF (run before this file was committed): reverting the
 * `looter2RequestError` delegation in `classifyLooter2PostFetch` turns the 402
 * and 429 tests red (both fall back to the "no usable data" copy); reverting
 * the per-mode `INSTAGRAM_FAILURE_COPY` table turns all six red.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockExecFile = vi.fn();
const mockFetch = vi.fn();
const mockRedisGet = vi.fn<() => Promise<string | null>>(async () => null);
let warnSpy: ReturnType<typeof vi.spyOn>;

/** Every string argument console.warn received since the last mockClear. */
function warnLines(): string[] {
  return (warnSpy.mock.calls as unknown[][])
    .flat()
    .filter((a: unknown): a is string => typeof a === "string");
}

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));

// Pin the looter2 daily-budget gate to "no spend recorded" so a real local
// Redis can never make these tests take the budget-exhausted branch.
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: () => mockRedisGet(),
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

const IG_URL = "https://www.instagram.com/reel/DVg3qhmDzH4/";

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  process.env.RAPIDAPI_KEY = "test-key";
  // The attach route runs on Vercel: no yt-dlp binary, so RapidAPI is the
  // only rung and its failure reaches the user unmediated.
  process.env.VERCEL = "1";
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mockAxiosGet.mockReset();
  mockExecFile.mockReset();
  mockFetch.mockReset();
  mockRedisGet.mockReset();
  mockRedisGet.mockImplementation(async () => null);
  delete process.env.RAPIDAPI_KEY;
  delete process.env.VERCEL;
});

/** Fresh module graph per test — the looter2 circuit breaker is module state. */
async function importFetchSingleVideo() {
  vi.resetModules();
  return import("@/lib/scrape/fetch-single-video");
}

/** An axios error carrying a real HTTP response (provider answered). */
function axiosStatusError(status: number, data: unknown = { message: "nope" }) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    config: {},
    response: { status, data, headers: {} },
    toJSON: () => ({}),
  });
}

/** An axios error with NO response — the request never completed. */
function axiosTimeoutError() {
  return Object.assign(new Error("timeout of 15000ms exceeded"), {
    isAxiosError: true,
    code: "ECONNABORTED",
    config: {},
    toJSON: () => ({}),
  });
}

type FetchSingleVideoModule = Awaited<
  ReturnType<typeof importFetchSingleVideo>
>;
type TypedFailure = InstanceType<
  FetchSingleVideoModule["InstagramMetadataUnavailableError"]
>;

/**
 * Run one attach attempt and return the rejection ALONGSIDE the module
 * instance that produced it. The module handle matters: `importFetchSingleVideo`
 * calls `vi.resetModules()`, so a class imported from a *later* call is a
 * different identity and `toBeInstanceOf` against it would fail even on a
 * correct implementation.
 */
async function attemptFetch(): Promise<{
  err: Error;
  mod: FetchSingleVideoModule;
}> {
  const mod = await importFetchSingleVideo();
  try {
    await mod.fetchSingleVideo(IG_URL);
  } catch (err) {
    return { err: err instanceof Error ? err : new Error(String(err)), mod };
  }
  throw new Error("expected fetchSingleVideo to reject, but it resolved");
}

/** Assert the rejection is our typed failure and hand it back narrowed. */
function expectTypedFailure(
  err: Error,
  mod: FetchSingleVideoModule,
): TypedFailure {
  expect(err).toBeInstanceOf(mod.InstagramMetadataUnavailableError);
  return err as TypedFailure;
}

// The two suggestions the old copy always offered, and their explicit
// denials. These are deliberately kept apart: the honest message for a 402
// does mention a different link, but only to say it WON'T help — a regex that
// can't tell "paste a different link" from "a different link won't help"
// would score the fix as identical to the bug.
const SUGGESTS_RETRY =
  /try again in a moment|try the same link again|wait a minute and try/i;
const DENIES_RETRY = /trying again (?:or [^.]*)?won't help/i;
const SUGGESTS_DIFFERENT_LINK = /paste a different (?:instagram )?link/i;
const DENIES_DIFFERENT_LINK =
  /a different link won't help|pasting a different one won't help/i;

describe("Instagram attach — HTTP 402 (RapidAPI plan exhausted/unpaid)", () => {
  it("does NOT surface as 'no usable data' and does NOT suggest retrying or a different link", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(402));

    const { err, mod } = await attemptFetch();

    // The whole point: this is no longer the generic message.
    expect(err.message).not.toMatch(/no usable data/i);
    // Retrying can never clear a billing denial, and neither can another link.
    expect(err.message).not.toMatch(SUGGESTS_RETRY);
    expect(err.message).not.toMatch(SUGGESTS_DIFFERENT_LINK);
    // It states the opposite outright, so the user does not go and try.
    expect(err.message).toMatch(DENIES_RETRY);
    expect(err.message).toMatch(DENIES_DIFFERENT_LINK);
    // And it says the thing that IS true: it isn't the user's link, and they
    // cannot fix it.
    expect(err.message).toMatch(/isn't a problem with your link/i);

    const typed = expectTypedFailure(err, mod);
    expect(typed.mode).toBe("provider-payment-required");
    expect(typed.retryable).toBe(false);
    expect(typed.differentLinkHelps).toBe(false);
    // Structural status is what lets classifyScrapeError file this as
    // SCRAPE_PROVIDER_PAYMENT_REQUIRED instead of guessing from text.
    expect(typed.status).toBe(402);
  });

  it("never leaks the provider's billing wording to the user, but keeps it for operators", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(402));

    const { err, mod } = await attemptFetch();
    const typed = expectTypedFailure(err, mod);

    for (const leak of [/rapidapi/i, /plan/i, /unpaid/i, /402/, /quota/i]) {
      expect(typed.userMessage).not.toMatch(leak);
    }
    // …while the operator-facing detail keeps every one of those signals.
    expect(typed.diagnostic).toMatch(/402/);
    expect(typed.diagnostic).toMatch(/payment required/i);
  });

  it("files as SCRAPE_PROVIDER_PAYMENT_REQUIRED / ERROR — the alert path that could never fire before", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(402));
    const { err } = await attemptFetch();

    vi.resetModules();
    const { classifyScrapeError } = await import(
      "@/lib/scrape/scrape-alert-severity"
    );
    expect(classifyScrapeError(err)).toEqual({
      code: "SCRAPE_PROVIDER_PAYMENT_REQUIRED",
      severity: "ERROR",
    });
  });
});

describe("Instagram attach — HTTP 429 (provider throttle)", () => {
  it("surfaces as rate-limited WITH retry advice, and does not blame the link", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(429));

    const { err, mod } = await attemptFetch();

    expect(err.message).not.toMatch(/no usable data/i);
    expect(err.message).toMatch(/limiting how fast/i);
    // Retrying genuinely helps here…
    expect(err.message).toMatch(SUGGESTS_RETRY);
    // …a different link does not, and the copy says so rather than staying
    // silent and letting the user guess.
    expect(err.message).not.toMatch(SUGGESTS_DIFFERENT_LINK);
    expect(err.message).toMatch(DENIES_DIFFERENT_LINK);

    const typed = expectTypedFailure(err, mod);
    expect(typed.mode).toBe("provider-rate-limited");
    expect(typed.retryable).toBe(true);
    expect(typed.differentLinkHelps).toBe(false);
    expect(typed.status).toBe(429);
  });

  it("is NOT confused with a 402 — the two modes and messages differ", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(429));
    const { err: rateLimited } = await attemptFetch();

    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(402));
    const { err: paymentRequired } = await attemptFetch();

    expect(rateLimited.message).not.toBe(paymentRequired.message);
  });
});

describe("Instagram attach — post is gone (status:false)", () => {
  it("says the post is unavailable, suggests a DIFFERENT link, and does NOT suggest retrying", async () => {
    // The verified-live envelope IG returns for a deleted / private /
    // age-restricted post. HTTP 200 — nothing failed at the transport layer.
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, errorMessage: "Media not found or unavailable" },
    });

    const { err, mod } = await attemptFetch();

    expect(err.message).not.toMatch(/no usable data/i);
    expect(err.message).toMatch(/isn't available/i);
    expect(err.message).toMatch(/deleted|private|age-restricted/i);
    expect(err.message).toMatch(SUGGESTS_DIFFERENT_LINK);
    expect(err.message).not.toMatch(SUGGESTS_RETRY);
    expect(err.message).toMatch(DENIES_RETRY);

    const typed = expectTypedFailure(err, mod);
    expect(typed.mode).toBe("post-gone");
    expect(typed.retryable).toBe(false);
    expect(typed.differentLinkHelps).toBe(true);
  });

  it("does NOT file as a billing or rate-limit alert — nothing is wrong on our side", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, errorMessage: "Media not found or unavailable" },
    });
    const { err } = await attemptFetch();

    vi.resetModules();
    const { classifyScrapeError } = await import(
      "@/lib/scrape/scrape-alert-severity"
    );
    const classified = classifyScrapeError(err);
    expect(classified?.code).not.toBe("SCRAPE_PROVIDER_PAYMENT_REQUIRED");
    expect(classified?.code).not.toBe("SCRAPE_RATE_LIMITED");
  });
});

describe("Instagram attach — timeout vs empty payload", () => {
  it("a TIMEOUT is distinguishable from an EMPTY PAYLOAD (they were byte-identical before)", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosTimeoutError());
    const { err: timedOut, mod: timedOutMod } = await attemptFetch();

    // HTTP 200 with a body that unwraps to {} — the provider answered, it
    // just had nothing for us.
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, body: null },
    });
    const { err: empty, mod: emptyMod } = await attemptFetch();

    const timedOutTyped = expectTypedFailure(timedOut, timedOutMod);
    const emptyTyped = expectTypedFailure(empty, emptyMod);

    expect(timedOutTyped.mode).toBe("provider-timeout");
    expect(emptyTyped.mode).toBe("empty-payload");
    expect(timedOut.message).not.toBe(empty.message);

    // Timeout: retrying the SAME link is the right advice; a different link
    // is not, because nothing about the link caused it.
    expect(timedOut.message).toMatch(/took too long/i);
    expect(timedOut.message).toMatch(SUGGESTS_RETRY);
    expect(timedOut.message).not.toMatch(SUGGESTS_DIFFERENT_LINK);
    expect(timedOut.message).toMatch(DENIES_DIFFERENT_LINK);

    // Empty payload is the ONE mode where both suggestions are fair — this
    // is the only case the legacy sentence was ever correct for, so it keeps
    // that exact wording.
    expect(empty.message).toMatch(/no usable data/i);
    expect(empty.message).toMatch(SUGGESTS_RETRY);
    expect(empty.message).toMatch(SUGGESTS_DIFFERENT_LINK);
  });

  it("a provider 5xx reads as 'having trouble', not as a timeout and not as empty data", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(503));
    const { err, mod } = await attemptFetch();

    const typed = expectTypedFailure(err, mod);
    expect(typed.mode).toBe("provider-unavailable");
    expect(err.message).not.toMatch(/no usable data/i);
    expect(err.message).toMatch(SUGGESTS_RETRY);
    expect(err.message).not.toMatch(SUGGESTS_DIFFERENT_LINK);
  });

  it("never spawns yt-dlp on any of these paths (Vercel has no binary)", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosStatusError(402));
    await attemptFetch();
    expect(mockExecFile).not.toHaveBeenCalled();
  });
});

describe("Instagram attach — the circuit breaker no longer lies about RAPIDAPI_KEY", () => {
  it("logs 'circuit breaker OPEN', not 'RAPIDAPI_KEY not set', once 5 consecutive network failures trip it", async () => {
    // The breaker lives in module state, so all six calls must share ONE
    // module instance (importFetchSingleVideo resets modules per call).
    vi.resetModules();
    const { classifyLooter2PostFetch } = await import("@/lib/scrape/looter2");

    // BREAKER_TRIP_THRESHOLD consecutive network failures.
    for (let i = 0; i < 5; i++) {
      mockAxiosGet.mockRejectedValueOnce(axiosTimeoutError());
      await classifyLooter2PostFetch(IG_URL);
    }
    warnSpy.mockClear();

    // The 6th call fast-fails inside looter2RequestHeaders.
    const outcome = await classifyLooter2PostFetch(IG_URL);

    expect(outcome).toEqual({
      kind: "indeterminate",
      detail: "provider-degraded",
    });
    // No 6th HTTP request — that is what the breaker is for.
    expect(mockAxiosGet).toHaveBeenCalledTimes(5);

    const lines = warnLines();
    // THE BUG: this branch used to log a missing-env-var message that was
    // flatly false and would misdirect whoever greps production next — the
    // key is present, the provider is degraded.
    expect(lines.some((l) => /RAPIDAPI_KEY not set/.test(l))).toBe(false);
    expect(lines.some((l) => /circuit breaker OPEN/i.test(l))).toBe(true);
  });

  it("still says RAPIDAPI_KEY not set when the key really is missing", async () => {
    delete process.env.RAPIDAPI_KEY;
    vi.resetModules();
    const { classifyLooter2PostFetch } = await import("@/lib/scrape/looter2");

    const outcome = await classifyLooter2PostFetch(IG_URL);

    expect(outcome).toEqual({ kind: "indeterminate", detail: "no-api-key" });
    expect(warnLines().some((l) => /RAPIDAPI_KEY not set/.test(l))).toBe(true);
  });
});
