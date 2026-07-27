/**
 * Tests for the provider-limits config: default thresholds, global + per-provider
 * env overrides, and fail-open parsing of malformed env values.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { providerLimits, providerLimit, PROVIDER_IDS } from "../limits";

const TOUCHED = [
  "CAPACITY_WARN_PCT",
  "CAPACITY_CRIT_PCT",
  "CAPACITY_RESEND_WARN_PCT",
  "CAPACITY_RESEND_CRIT_PCT",
  "CAPACITY_RAPIDAPI_TIKTOK_API23_WARN_PCT",
  "RESEND_MONTHLY_LIMIT",
  "SUPABASE_DB_BYTES_LIMIT",
  "ASR_DAILY_MINUTES_LIMIT",
  "DEEPGRAM_DAILY_MINUTES_LIMIT",
];

function clear() {
  for (const k of TOUCHED) delete process.env[k];
}

beforeEach(clear);
afterEach(clear);

describe("limits — defaults", () => {
  it("default thresholds are 0.80 / 0.90 when env unset", () => {
    const resend = providerLimit("resend")!;
    expect(resend.warnPct).toBe(0.8);
    expect(resend.critPct).toBe(0.9);
  });

  it("exposes every known provider id", () => {
    const ids = providerLimits().map((l) => l.id);
    expect(new Set(ids)).toEqual(new Set(PROVIDER_IDS));
    expect(ids).toContain("supabase:db");
    expect(ids).toContain("rapidapi:tiktok-api23");
  });

  it("resend default limit is the CONFIRMED Pro-plan 50,000 — NOT the 3,000 free-tier placeholder", () => {
    // The stale 3,000 default was the entire content of the daily
    // CAPACITY_NEAR_LIMIT ERROR ("Resend … 120%"): a healthy account was
    // being divided by the free tier's ceiling. Asserting the old value is
    // gone is the regression tripwire — a revert makes this red.
    expect(providerLimit("resend")!.limit).toBe(50_000);
    expect(providerLimit("resend")!.limit).not.toBe(3000);
  });

  it("verifier round 1, item 6: tiktok-api23 default monthly limit is the CONFIRMED 200,000 (Pro plan, owner's 2026-07-12 pricing screenshot) — not the old 100,000 placeholder", () => {
    expect(providerLimit("rapidapi:tiktok-api23")!.limit).toBe(200_000);
    expect(providerLimit("rapidapi:tiktok-api23")!.limit).not.toBe(100_000);
  });
});

describe("limits — env overrides", () => {
  it("global CAPACITY_WARN_PCT / CRIT_PCT apply to all providers", () => {
    process.env.CAPACITY_WARN_PCT = "0.5";
    process.env.CAPACITY_CRIT_PCT = "0.7";
    for (const l of providerLimits()) {
      expect(l.warnPct).toBe(0.5);
      expect(l.critPct).toBe(0.7);
    }
  });

  it("per-provider override beats the global threshold", () => {
    process.env.CAPACITY_WARN_PCT = "0.5";
    process.env.CAPACITY_RESEND_WARN_PCT = "0.6";
    const resend = providerLimit("resend")!;
    const groqAsr = providerLimit("groq:asr")!;
    expect(resend.warnPct).toBe(0.6); // per-provider wins
    expect(groqAsr.warnPct).toBe(0.5); // global still applies elsewhere
  });

  it("id with colon/dash maps to an underscored env key", () => {
    process.env.CAPACITY_RAPIDAPI_TIKTOK_API23_WARN_PCT = "0.55";
    expect(providerLimit("rapidapi:tiktok-api23")!.warnPct).toBe(0.55);
  });

  it("numeric limit override is honoured", () => {
    process.env.RESEND_MONTHLY_LIMIT = "50000";
    expect(providerLimit("resend")!.limit).toBe(50000);
  });
});

describe("limits — groq:asr legacy env back-compat", () => {
  it("defaults to 500 minutes/day when neither env is set", () => {
    expect(providerLimit("groq:asr")!.limit).toBe(500);
  });

  it("prefers ASR_DAILY_MINUTES_LIMIT when both envs are set", () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "750";
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "1500";
    expect(providerLimit("groq:asr")!.limit).toBe(750);
  });

  it("still honors the legacy DEEPGRAM_DAILY_MINUTES_LIMIT when the new env is unset", () => {
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "1500";
    expect(providerLimit("groq:asr")!.limit).toBe(1500);
  });

  it("keeps the Groq ASR label + per-day window", () => {
    const groqAsr = providerLimit("groq:asr")!;
    expect(groqAsr.label).toBe("Groq ASR (minutes / day)");
    expect(groqAsr.period).toBe("day");
    expect(groqAsr.unit).toBe("minutes");
  });
});

describe("limits — fail-open parsing", () => {
  it("malformed threshold env falls back to default (no throw)", () => {
    process.env.CAPACITY_WARN_PCT = "not-a-number";
    expect(() => providerLimits()).not.toThrow();
    expect(providerLimit("resend")!.warnPct).toBe(0.8);
  });

  it("out-of-range threshold (>1) falls back to default", () => {
    process.env.CAPACITY_CRIT_PCT = "1.5";
    expect(providerLimit("resend")!.critPct).toBe(0.9);
  });

  it("threshold of 0 is rejected (would fire on everything)", () => {
    process.env.CAPACITY_WARN_PCT = "0";
    expect(providerLimit("resend")!.warnPct).toBe(0.8);
  });

  it("malformed numeric limit falls back to default", () => {
    process.env.RESEND_MONTHLY_LIMIT = "abc";
    expect(providerLimit("resend")!.limit).toBe(50_000);
  });

  it("negative numeric limit falls back to default", () => {
    process.env.SUPABASE_DB_BYTES_LIMIT = "-100";
    expect(providerLimit("supabase:db")!.limit).toBeGreaterThan(0);
  });
});
