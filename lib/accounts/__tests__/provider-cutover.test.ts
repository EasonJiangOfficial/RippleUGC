/**
 * Aggregator cutover predicate (lib/accounts/provider-cutover.ts).
 *
 * The case that matters most is the FIRST describe block: production runs
 * `NON_ADMIN_PROVIDER=POST_FOR_ME` with ~503 POST_FOR_ME accounts live. Those
 * must NEVER be told to reconnect — that would be a far worse outage than the
 * blind spot this predicate exists to close. The second block is the blind
 * spot itself: the 9 rows still stored against OUTSTAND.
 *
 * These used to assert the OPPOSITE (everything inert while the env is
 * POST_FOR_ME), which is exactly how the 9 Outstand rows became invisible.
 */
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import {
  accountNeedsProviderReconnect,
  isProviderCutoverActive,
} from "@/lib/accounts/provider-cutover";

const ENV = "NON_ADMIN_PROVIDER";
let original: string | undefined;

beforeEach(() => {
  original = process.env[ENV];
});

afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

describe("active provider POST_FOR_ME (today's production state)", () => {
  for (const [label, value] of [
    ["unset", undefined],
    ["explicitly POST_FOR_ME", "POST_FOR_ME"],
    ["a garbage value (registry falls back to POST_FOR_ME)", "NOT_A_PROVIDER"],
  ] as const) {
    describe(`NON_ADMIN_PROVIDER ${label}`, () => {
      beforeEach(() => {
        if (value === undefined) delete process.env[ENV];
        else process.env[ENV] = value;
      });

      // THE REGRESSION GUARD. 503 live accounts sit here.
      it("does NOT flag the 503 healthy POST_FOR_ME accounts", () => {
        expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
      });

      it("DOES flag an account still stored against OUTSTAND", () => {
        expect(accountNeedsProviderReconnect("OUTSTAND")).toBe(true);
      });

      it("does NOT flag a direct-provider account", () => {
        expect(accountNeedsProviderReconnect("META_DIRECT")).toBe(false);
        expect(accountNeedsProviderReconnect("TIKTOK_DIRECT")).toBe(false);
        expect(accountNeedsProviderReconnect("YOUTUBE_DIRECT")).toBe(false);
      });

      it("does not flag a null / undefined provider", () => {
        expect(accountNeedsProviderReconnect(null)).toBe(false);
        expect(accountNeedsProviderReconnect(undefined)).toBe(false);
      });

      it("is armed, because rows on the other aggregator exist", () => {
        expect(isProviderCutoverActive()).toBe(true);
      });
    });
  }
});

describe("active provider OUTSTAND (the mirror case)", () => {
  beforeEach(() => {
    process.env[ENV] = "OUTSTAND";
  });

  it("is active", () => {
    expect(isProviderCutoverActive()).toBe(true);
  });

  it("flags an account still stored against POST_FOR_ME", () => {
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(true);
  });

  it("does NOT flag an account the creator has already reconnected", () => {
    expect(accountNeedsProviderReconnect("OUTSTAND")).toBe(false);
  });

  it("does NOT flag a reviewer's direct-provider account", () => {
    expect(accountNeedsProviderReconnect("META_DIRECT")).toBe(false);
    expect(accountNeedsProviderReconnect("TIKTOK_DIRECT")).toBe(false);
    expect(accountNeedsProviderReconnect("YOUTUBE_DIRECT")).toBe(false);
  });

  it("does not flag a null / undefined provider", () => {
    expect(accountNeedsProviderReconnect(null)).toBe(false);
    expect(accountNeedsProviderReconnect(undefined)).toBe(false);
  });
});

describe("the predicate is symmetric — no hardcoded legacy provider", () => {
  it("swaps which aggregator is stale when the switch flips", () => {
    process.env[ENV] = "POST_FOR_ME";
    expect(accountNeedsProviderReconnect("OUTSTAND")).toBe(true);
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);

    process.env[ENV] = "OUTSTAND";
    expect(accountNeedsProviderReconnect("OUTSTAND")).toBe(false);
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(true);
  });
});

describe("injected cutover flag (the per-list read callers use)", () => {
  it("an explicit false suppresses the flag", () => {
    process.env[ENV] = "POST_FOR_ME";
    expect(accountNeedsProviderReconnect("OUTSTAND", false)).toBe(false);
  });

  it("an explicit true still respects the account's own provider", () => {
    process.env[ENV] = "POST_FOR_ME";
    expect(accountNeedsProviderReconnect("POST_FOR_ME", true)).toBe(false);
    expect(accountNeedsProviderReconnect("OUTSTAND", true)).toBe(true);
  });
});

describe("env is read per call, never captured at module load", () => {
  it("picks up a change without re-importing", () => {
    process.env[ENV] = "POST_FOR_ME";
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
    process.env[ENV] = "OUTSTAND";
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(true);
    process.env[ENV] = "POST_FOR_ME";
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
  });
});
