/**
 * Tests for lib/scrape/scrape-alert-severity.ts — the scrape-creator alert
 * severity/code classifier + its integration with `withWorkerAlerts`.
 *
 * The production goal being guarded: a SINGLE failed scrape must raise EXACTLY
 * ONE alert, and for the EXPECTED failure modes (provider 429s + terminal
 * private/personal/deleted accounts) that one alert must be WARN — never the
 * ERROR default that used to flood the alert feed + the influx detector.
 *
 * `classifyScrapeError` delegates permanent-vs-transient detection to
 * `isPermanentScrapeError` (lib/inspiration/backfill-mediaurls.ts), which pulls
 * in Prisma + the scraper modules at import time — so we mock those at the
 * module boundary. `withWorkerAlerts` records through `@/lib/alerts/record`,
 * which we mock so the integration assertions never touch a database.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Module-boundary mocks (backfill-mediaurls transitive deps) ────────────
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: { findMany: vi.fn(), update: vi.fn() },
    trendVideo: { findMany: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: vi.fn(),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(),
}));

// recordAlert mock — hoisted so the wrappers module resolves to it.
const { recordAlertMock } = vi.hoisted(() => ({ recordAlertMock: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

// Imports after the mocks.
import { classifyScrapeError } from "@/lib/scrape/scrape-alert-severity";
import { Looter2PaymentRequiredError } from "@/lib/scrape/looter2";
import { withWorkerAlerts } from "@/lib/alerts/wrappers";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

// ─── Minimal Job stub ──────────────────────────────────────────────────────
function makeJob<T = unknown>(data: T = {} as T) {
  return { id: "job_1", name: "scrape-creator", attemptsMade: 0, data };
}

describe("classifyScrapeError", () => {
  it("provider rate-limits → SCRAPE_RATE_LIMITED at WARN", () => {
    for (const msg of [
      "Instagram rate limit exceeded",
      "HTTP 429 Too Many Requests",
      "Looter2 rate-limited, retry after 500ms",
      "All Instagram methods failed: rapid-api 429 hit",
    ]) {
      const out = classifyScrapeError(new Error(msg));
      expect(out, msg).toEqual({
        code: ALERT_CODES.SCRAPE_RATE_LIMITED,
        severity: "WARN",
      });
    }
  });

  it("rate-limit classification also works on a raw (non-Error) string", () => {
    expect(classifyScrapeError("too many requests")).toEqual({
      code: ALERT_CODES.SCRAPE_RATE_LIMITED,
      severity: "WARN",
    });
  });

  it("expected TERMINAL account failures → severity WARN, code left as default (undefined)", () => {
    // These are the steady-state, high-volume failures that flooded the feed.
    for (const msg of [
      "Could not scrape @dani.lifts. All strategies failed.",
      "User @foo not found or profile is private",
      "this account is private",
      "user does not exist",
      "Request failed with status code 404",
      "Media is no longer available",
      "All Instagram methods failed: RapidAPI down", // defensive extra pattern
    ]) {
      const out = classifyScrapeError(new Error(msg));
      expect(out, msg).toEqual({ severity: "WARN" });
      // Crucially: no `code` override, so the wrapper keeps SCRAPE_FAILED.
      expect(out?.code, msg).toBeUndefined();
    }
  });

  // ── HTTP 402 Payment Required ────────────────────────────────────────────
  //
  // Regression guard for a CONFIRMED production mis-classification. The
  // verbatim message below is the one behind the 422-occurrence
  // `worker/scrape-creator/SCRAPE_RATE_LIMITED` row, and it contains NO rate
  // limiting at all: the old bare-`/429/` substring test matched the digits
  // "429" inside the Instagram user id `34296334179` (offset 88 —
  // 34_429_6334179). A hard billing outage was therefore filed as routine
  // WARN throttling and ignored.
  const PROD_402_MESSAGE =
    "Looter2 /user-feeds failed and /reels returned no data: Looter2 " +
    "/user-feeds failed (id=34296334179, status=402): Request failed with " +
    "status code 402";

  it("the id `34296334179` really does contain `429` — the substring trap this guards", () => {
    expect(PROD_402_MESSAGE).toContain("34296334179");
    expect(/429/.test(PROD_402_MESSAGE)).toBe(true); // the naive test's match
    expect(/rate.?limit|too many requests/i.test(PROD_402_MESSAGE)).toBe(false);
  });

  it("the verbatim production 402 → SCRAPE_PROVIDER_PAYMENT_REQUIRED at ERROR, never SCRAPE_RATE_LIMITED", () => {
    const out = classifyScrapeError(new Error(PROD_402_MESSAGE));
    expect(out).toEqual({
      code: ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED,
      severity: "ERROR",
    });
    expect(out?.code).not.toBe(ALERT_CODES.SCRAPE_RATE_LIMITED);
    // A billing condition needs the owner — it must NOT be softened to WARN.
    expect(out?.severity).not.toBe("WARN");
  });

  it("a typed Looter2PaymentRequiredError classifies structurally (statusCode 402)", () => {
    const err = new Looter2PaymentRequiredError("/user-feeds", "quota spent");
    expect(err.statusCode).toBe(402);
    expect(classifyScrapeError(err)).toEqual({
      code: ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED,
      severity: "ERROR",
    });
  });

  it("a structural `status: 402` on a plain Error also classifies as billing", () => {
    const err = Object.assign(new Error("Looter2 /post failed"), { status: 402 });
    expect(classifyScrapeError(err)).toEqual({
      code: ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED,
      severity: "ERROR",
    });
  });

  it("an id containing `429` no longer masquerades as a rate limit", () => {
    // Same trap, without any 402 in the message: an otherwise-unremarkable
    // failure whose id happens to contain 429 must NOT be called a rate limit.
    const out = classifyScrapeError(
      new Error("Looter2 /post failed (id=34296334179): socket hang up"),
    );
    expect(out).toBeUndefined();
  });

  it("real 429s still classify as SCRAPE_RATE_LIMITED (no regression)", () => {
    const structural = Object.assign(new Error("provider said no"), {
      statusCode: 429,
    });
    expect(classifyScrapeError(structural)).toEqual({
      code: ALERT_CODES.SCRAPE_RATE_LIMITED,
      severity: "WARN",
    });
    expect(
      classifyScrapeError(new Error("Looter2 /id failed (status=429)")),
    ).toEqual({ code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" });
  });

  it("402 is NOT treated as a permanent creator failure (task #46 conflation)", () => {
    // A billing denial says nothing about the creator. It must not land in the
    // WARN "terminal private/deleted account" bucket that leaves the code as
    // the default SCRAPE_FAILED — that is how budget exhaustion once got
    // recorded as a scraper miss and suppressed recoverable content.
    const out = classifyScrapeError(
      new Error(
        "Could not scrape @someone. All strategies failed: Looter2 /user-feeds failed (status=402)",
      ),
    );
    expect(out?.code).toBe(ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED);
    expect(out?.severity).toBe("ERROR");
  });

  it("UNEXPECTED failures return undefined so the wrapper keeps ERROR", () => {
    // A missing API key is a real config problem — it must NOT be silenced to
    // WARN. Note "is not configured" must NOT trip the /not[- ]found/ pattern.
    for (const msg of [
      "Instagram Looter2 scraper is unavailable: RAPIDAPI_KEY is not configured.",
      "socket hang up",
      "connect ETIMEDOUT 1.2.3.4:443",
      "Internal Server Error (500)",
    ]) {
      expect(classifyScrapeError(new Error(msg)), msg).toBeUndefined();
    }
  });
});

describe("scrape worker alert integration (withWorkerAlerts + classifyScrapeError)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
  });

  it("one terminal 'All strategies failed' scrape → EXACTLY ONE alert, WARN, code SCRAPE_FAILED", async () => {
    const wrapped = withWorkerAlerts<{ creatorId: string }, void>(
      {
        source: ALERT_SOURCES.SCRAPE_CREATOR,
        code: ALERT_CODES.SCRAPE_FAILED,
        buildContext: (job) => ({ creatorId: job.data.creatorId }),
        mapError: (err) => classifyScrapeError(err),
      },
      async () => {
        throw new Error("Could not scrape @dani.lifts. All strategies failed.");
      },
    );

    await expect(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      wrapped(makeJob({ creatorId: "c_1" }) as any),
    ).rejects.toThrow(/All strategies failed/);

    // The single most important assertion of the whole fix: ONE alert, WARN.
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.severity).toBe("WARN");
    expect(args.code).toBe(ALERT_CODES.SCRAPE_FAILED);
    expect(args.source).toBe(ALERT_SOURCES.SCRAPE_CREATOR);
    expect(args.context.creatorId).toBe("c_1");
  });

  it("a 429 scrape failure → ONE WARN alert under SCRAPE_RATE_LIMITED", async () => {
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.SCRAPE_CREATOR,
        code: ALERT_CODES.SCRAPE_FAILED,
        mapError: (err) => classifyScrapeError(err),
      },
      async () => {
        throw new Error("Instagram returned HTTP 429 Too Many Requests");
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.severity).toBe("WARN");
    expect(args.code).toBe(ALERT_CODES.SCRAPE_RATE_LIMITED);
  });

  it("an UNEXPECTED failure (missing RAPIDAPI_KEY) stays ERROR under SCRAPE_FAILED", async () => {
    const wrapped = withWorkerAlerts(
      {
        source: ALERT_SOURCES.SCRAPE_CREATOR,
        code: ALERT_CODES.SCRAPE_FAILED,
        mapError: (err) => classifyScrapeError(err),
      },
      async () => {
        throw new Error(
          "Instagram Looter2 scraper is unavailable: RAPIDAPI_KEY is not configured.",
        );
      },
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(wrapped(makeJob() as any)).rejects.toThrow();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const args = recordAlertMock.mock.calls[0][0];
    expect(args.severity).toBe("ERROR");
    expect(args.code).toBe(ALERT_CODES.SCRAPE_FAILED);
  });
});
