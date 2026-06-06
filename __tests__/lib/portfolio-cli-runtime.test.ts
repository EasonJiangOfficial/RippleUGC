/**
 * Unit tests for the portfolio CLI runtime helpers.
 *
 * Covers:
 *   - resolveCliTimeoutMs reads CLAUDE_CLI_TIMEOUT_MS, sanitizes invalid /
 *     out-of-range values, and emits a WARN through the logger when it
 *     falls back to the default.
 *   - createCliHeartbeat emits "claude still working" at the configured
 *     cadence while no `touch()` is observed, and STOPS the moment a touch
 *     arrives — verified with vitest fake timers so the test is deterministic.
 *
 * The CliRuntimeLogger surface (just info/warn) is the same one
 * worker/portfolio.ts hands in via its JobLogger.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_CLI_TIMEOUT_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_PORTFOLIO_MODEL,
  MAX_CLI_TIMEOUT_MS,
  MIN_CLI_TIMEOUT_MS,
  createCliHeartbeat,
  formatTimeoutShort,
  resolveCliTimeoutMs,
  resolvePortfolioModel,
} from "@/lib/portfolio/cli-runtime";

/** Minimal logger spy used in every test. */
function makeLoggerSpy() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
  };
}

describe("resolveCliTimeoutMs", () => {
  it("returns the 40-minute default when the env var is unset", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs({}, logger);
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(out).toBe(40 * 60 * 1000);
    // No warn — unset is the common case.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("returns the default for an empty / whitespace string without warning", () => {
    const logger = makeLoggerSpy();
    expect(resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: "" }, logger)).toBe(
      DEFAULT_CLI_TIMEOUT_MS,
    );
    expect(
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: "   " }, logger),
    ).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("honours a valid in-range integer value", () => {
    const logger = makeLoggerSpy();
    const fifteenMin = String(15 * 60 * 1000);
    const out = resolveCliTimeoutMs(
      { CLAUDE_CLI_TIMEOUT_MS: fifteenMin },
      logger,
    );
    expect(out).toBe(15 * 60 * 1000);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("honours the floor boundary (exactly 60s)", () => {
    const logger = makeLoggerSpy();
    expect(
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: String(MIN_CLI_TIMEOUT_MS) }, logger),
    ).toBe(MIN_CLI_TIMEOUT_MS);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("honours the ceiling boundary (exactly 60min)", () => {
    const logger = makeLoggerSpy();
    expect(
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: String(MAX_CLI_TIMEOUT_MS) }, logger),
    ).toBe(MAX_CLI_TIMEOUT_MS);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("falls back to the default + WARN when below the 60s floor", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs(
      { CLAUDE_CLI_TIMEOUT_MS: "500" },
      logger,
    );
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const msg = logger.warn.mock.calls[0][0] as string;
    expect(msg).toMatch(/below.*floor/);
    expect(msg).toContain("500");
  });

  it("falls back to the default + WARN when above the 60min ceiling", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs(
      { CLAUDE_CLI_TIMEOUT_MS: String(2 * 60 * 60 * 1000) }, // 2h
      logger,
    );
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const msg = logger.warn.mock.calls[0][0] as string;
    expect(msg).toMatch(/above.*ceiling/);
  });

  it("falls back to the default + WARN for non-decimal-numeric junk", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs(
      { CLAUDE_CLI_TIMEOUT_MS: "fifteen-minutes" },
      logger,
    );
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/not a decimal number/);
  });

  it("rejects hex / octal / binary literals that Number() would otherwise accept", () => {
    for (const junk of ["0x927c0", "0o2235010", "0b10010001001111000000"]) {
      const logger = makeLoggerSpy();
      const out = resolveCliTimeoutMs(
        { CLAUDE_CLI_TIMEOUT_MS: junk },
        logger,
      );
      expect(out, `input=${junk}`).toBe(DEFAULT_CLI_TIMEOUT_MS);
      expect(logger.warn, `input=${junk}`).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0][0]).toMatch(/not a decimal number/);
    }
  });

  it("works without a logger (logger is optional)", () => {
    // Out-of-range value with no logger should not throw.
    expect(() =>
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: "1" }),
    ).not.toThrow();
    expect(
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: "1" }),
    ).toBe(DEFAULT_CLI_TIMEOUT_MS);
  });

  it("floors fractional values before clamping", () => {
    const logger = makeLoggerSpy();
    // 90000.9 ms → 90000 ms → above the 60s floor, accepted as-is.
    expect(
      resolveCliTimeoutMs({ CLAUDE_CLI_TIMEOUT_MS: "90000.9" }, logger),
    ).toBe(90000);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("formatTimeoutShort renders durations the operator can scan", () => {
    expect(formatTimeoutShort(DEFAULT_CLI_TIMEOUT_MS)).toBe("40m");
    expect(formatTimeoutShort(90 * 1000)).toBe("1m 30s");
    expect(formatTimeoutShort(45 * 1000)).toBe("45s");
    expect(formatTimeoutShort(60 * 60 * 1000)).toBe("60m");
  });
});

describe("resolvePortfolioModel", () => {
  it("defaults to Opus 4.8 when PORTFOLIO_MODEL is unset", () => {
    const logger = makeLoggerSpy();
    const out = resolvePortfolioModel({}, logger);
    expect(out).toBe(DEFAULT_PORTFOLIO_MODEL);
    expect(out).toBe("claude-opus-4-8");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("defaults for an empty / whitespace value without warning", () => {
    const logger = makeLoggerSpy();
    expect(resolvePortfolioModel({ PORTFOLIO_MODEL: "" }, logger)).toBe(
      DEFAULT_PORTFOLIO_MODEL,
    );
    expect(resolvePortfolioModel({ PORTFOLIO_MODEL: "   " }, logger)).toBe(
      DEFAULT_PORTFOLIO_MODEL,
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("honours short aliases (opus / sonnet / haiku)", () => {
    const logger = makeLoggerSpy();
    for (const alias of ["opus", "sonnet", "haiku"]) {
      expect(resolvePortfolioModel({ PORTFOLIO_MODEL: alias }, logger)).toBe(
        alias,
      );
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("honours full claude-* model ids", () => {
    const logger = makeLoggerSpy();
    for (const id of [
      "claude-opus-4-8",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ]) {
      expect(resolvePortfolioModel({ PORTFOLIO_MODEL: id }, logger)).toBe(id);
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("lower-cases and trims a recognized value", () => {
    const logger = makeLoggerSpy();
    expect(
      resolvePortfolioModel({ PORTFOLIO_MODEL: "  OPUS  " }, logger),
    ).toBe("opus");
    expect(
      resolvePortfolioModel({ PORTFOLIO_MODEL: "Claude-Opus-4-8" }, logger),
    ).toBe("claude-opus-4-8");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("falls back to the default + WARN for junk or another provider", () => {
    for (const junk of ["gpt-4o", "gemini-pro", "opus 4.8", "claude opus"]) {
      const logger = makeLoggerSpy();
      const out = resolvePortfolioModel({ PORTFOLIO_MODEL: junk }, logger);
      expect(out, `input=${junk}`).toBe(DEFAULT_PORTFOLIO_MODEL);
      expect(logger.warn, `input=${junk}`).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0][0]).toMatch(/not a recognized model/);
    }
  });

  it("works without a logger (logger is optional)", () => {
    expect(() => resolvePortfolioModel({ PORTFOLIO_MODEL: "junk" })).not.toThrow();
    expect(resolvePortfolioModel({ PORTFOLIO_MODEL: "junk" })).toBe(
      DEFAULT_PORTFOLIO_MODEL,
    );
  });
});

describe("createCliHeartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Silence-based semantics (consolidated codex review) ───────────────
  //
  // The heartbeat now resets the silence clock on every touch() instead of
  // permanently stopping. This catches the "Claude emits one early line then
  // runs silent for 10+ minutes" failure mode the previous touch===stop
  // semantics missed. Tests below pin the new behaviour:
  //   - intervalMs of silence → one INFO row, then another intervalMs later
  //   - touch() resets the clock; next row fires intervalMs AFTER the touch
  //   - stop() cancels the timer permanently (process closed/errored)

  it("emits an INFO row every `intervalMs` of silence", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // Before any tick — nothing logged yet.
    expect(logger.info).not.toHaveBeenCalled();

    // First silence threshold at 60s — should log once.
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][0]).toMatch(
      /^claude still working — \d+m \d+s elapsed$/,
    );

    // Three more silent intervals → four total heartbeats after 4×60s.
    vi.advanceTimersByTime(60_000);
    vi.advanceTimersByTime(60_000);
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(4);

    // Elapsed clock counts from heartbeat creation, so the 4th message
    // should report "4m 0s elapsed".
    expect(logger.info.mock.calls[3][0]).toBe(
      "claude still working — 4m 0s elapsed",
    );

    hb.stop();
  });

  it("touch() resets the silence clock — next heartbeat is intervalMs LATER", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // Two silent intervals — heartbeat fires twice.
    vi.advanceTimersByTime(60_000);
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(2);

    // A chunk of stdout arrives → silence clock resets.
    hb.touch();

    // Less than intervalMs of fresh silence → no new heartbeat (the touch
    // pushed the next threshold out to t+intervalMs).
    vi.advanceTimersByTime(59_000);
    expect(logger.info).toHaveBeenCalledTimes(2);

    // Crossing the fresh intervalMs window → exactly one more heartbeat.
    vi.advanceTimersByTime(2_000);
    expect(logger.info).toHaveBeenCalledTimes(3);

    hb.stop();
  });

  it("keeps beating after the FIRST touch — the prior 'touch===stop' bug stays fixed", () => {
    // Regression: previously the first touch retired the heartbeat
    // permanently, so a Claude run that emitted one early chunk and then
    // sat silent for 10 minutes left the live log empty. With silence-based
    // semantics the heartbeat keeps firing once per intervalMs of silence
    // AFTER the most recent touch.
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // CLI emits an early chunk at t=5s — no heartbeat yet.
    vi.advanceTimersByTime(5_000);
    hb.touch();
    expect(logger.info).not.toHaveBeenCalled();

    // 10 more minutes of silence → at least 9 heartbeats fire on the
    // intervalMs cadence after the touch (first one at t=65s, then
    // t=125s, …). The poll runs every intervalMs/2 = 30s so a heartbeat
    // can land on either the on-cadence poll or the half-cadence poll
    // depending on phase alignment; bound it tightly without overspecifying.
    vi.advanceTimersByTime(60_000 * 10);
    const fired = logger.info.mock.calls.length;
    expect(fired).toBeGreaterThanOrEqual(9);
    expect(fired).toBeLessThanOrEqual(10);
    expect(logger.info.mock.calls[0][0]).toMatch(/elapsed$/);

    hb.stop();
  });

  it("touch() before the first tick delays the heartbeat — but does NOT cancel it", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // 30s pass — heartbeat hasn't fired yet.
    vi.advanceTimersByTime(30_000);
    expect(logger.info).not.toHaveBeenCalled();

    // CLI emits its first chunk at 30s — silence clock resets.
    hb.touch();

    // 30s after touch (60s total) — still no heartbeat (silence threshold
    // is now t=30s + 60s = 90s).
    vi.advanceTimersByTime(30_000);
    expect(logger.info).not.toHaveBeenCalled();

    // Crossing 90s mark → exactly one heartbeat fires.
    vi.advanceTimersByTime(31_000);
    expect(logger.info).toHaveBeenCalledTimes(1);

    hb.stop();
  });

  it("stop() clears the timer — no more heartbeats after stop", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);

    hb.stop();

    // Five intervals later — still exactly one log.
    vi.advanceTimersByTime(60_000 * 5);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it("stop() is idempotent (close + finally both call it)", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });
    expect(() => {
      hb.stop();
      hb.stop();
      hb.stop();
    }).not.toThrow();
  });

  it("touch() is idempotent and a no-op after stop()", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });
    hb.stop();
    expect(() => {
      hb.touch();
      hb.touch();
    }).not.toThrow();
    vi.advanceTimersByTime(60_000 * 3);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("defaults to a 60s heartbeat interval", () => {
    expect(DEFAULT_HEARTBEAT_INTERVAL_MS).toBe(60 * 1000);
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger });
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);
    hb.stop();
  });

  it("emits the heartbeat as info, never warn or as a fake stdout", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });
    vi.advanceTimersByTime(60_000 * 3);
    expect(logger.info).toHaveBeenCalledTimes(3);
    expect(logger.warn).not.toHaveBeenCalled();
    hb.stop();
  });
});
