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
  MAX_CLI_TIMEOUT_MS,
  MIN_CLI_TIMEOUT_MS,
  createCliHeartbeat,
  formatTimeoutShort,
  resolveCliTimeoutMs,
} from "@/lib/portfolio/cli-runtime";

/** Minimal logger spy used in every test. */
function makeLoggerSpy() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
  };
}

describe("resolveCliTimeoutMs", () => {
  it("returns the 25-minute default when the env var is unset", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs({}, logger);
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(out).toBe(25 * 60 * 1000);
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

  it("falls back to the default + WARN for non-numeric junk", () => {
    const logger = makeLoggerSpy();
    const out = resolveCliTimeoutMs(
      { CLAUDE_CLI_TIMEOUT_MS: "fifteen-minutes" },
      logger,
    );
    expect(out).toBe(DEFAULT_CLI_TIMEOUT_MS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/not a number/);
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
    expect(formatTimeoutShort(DEFAULT_CLI_TIMEOUT_MS)).toBe("25m");
    expect(formatTimeoutShort(90 * 1000)).toBe("1m 30s");
    expect(formatTimeoutShort(45 * 1000)).toBe("45s");
    expect(formatTimeoutShort(60 * 60 * 1000)).toBe("60m");
  });
});

describe("createCliHeartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits an INFO row every `intervalMs` while no touch is observed", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // Before any tick — nothing logged yet.
    expect(logger.info).not.toHaveBeenCalled();

    // First tick at 60s — should log once.
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][0]).toMatch(
      /^claude still working — \d+m \d+s elapsed$/,
    );

    // Three more silent ticks → four total heartbeats after 4×60s.
    vi.advanceTimersByTime(60_000);
    vi.advanceTimersByTime(60_000);
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(4);

    // The elapsed clock counts from heartbeat creation, so the 4th message
    // should report "4m 0s elapsed".
    expect(logger.info.mock.calls[3][0]).toBe(
      "claude still working — 4m 0s elapsed",
    );

    hb.stop();
  });

  it("does NOT emit a heartbeat when touch() arrives within the silence window", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // 30s pass — heartbeat hasn't fired yet (timer interval is 60s).
    vi.advanceTimersByTime(30_000);
    expect(logger.info).not.toHaveBeenCalled();

    // A chunk of stdout arrives — touch resets the silence clock.
    hb.touch();

    // Another 30s pass — we hit the t=60s setInterval tick, but only 30s of
    // silence has passed since the last touch, so the heartbeat is skipped.
    vi.advanceTimersByTime(30_000);
    expect(logger.info).not.toHaveBeenCalled();

    // Advance to the next setInterval tick at t=120s. 90s have now elapsed
    // since the last touch (>= 60s silence window) so the heartbeat fires
    // exactly once.
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);

    hb.stop();
  });

  it("touch() received between ticks suppresses the very next heartbeat", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });

    // First tick at 60s — silent → heartbeat fires.
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(1);

    // 30s of silence then a chunk arrives → next tick at 120s skips.
    vi.advanceTimersByTime(30_000);
    hb.touch();
    vi.advanceTimersByTime(30_000); // total elapsed = 120s, last touch at 90s
    expect(logger.info).toHaveBeenCalledTimes(1);

    // Subsequent tick at 180s — 90s since the last touch → heartbeat fires.
    vi.advanceTimersByTime(60_000);
    expect(logger.info).toHaveBeenCalledTimes(2);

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

  it("stop() is idempotent", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });
    expect(() => {
      hb.stop();
      hb.stop();
      hb.stop();
    }).not.toThrow();
  });

  it("touch() after stop() is a no-op", () => {
    const logger = makeLoggerSpy();
    const hb = createCliHeartbeat({ logger, intervalMs: 60_000 });
    hb.stop();
    hb.touch();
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
