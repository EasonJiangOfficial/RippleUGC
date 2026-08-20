/**
 * Post for Me -> Outstand cutover predicate (lib/accounts/provider-cutover.ts).
 *
 * The case that matters most is the FIRST describe block: with today's
 * production env (`NON_ADMIN_PROVIDER` unset) nothing is stale, so no notice
 * renders anywhere. Every one of these fails without the module under test.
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

describe("before the cutover — the notice must be inert", () => {
  it("is inactive when NON_ADMIN_PROVIDER is unset (today's production state)", () => {
    delete process.env[ENV];
    expect(isProviderCutoverActive()).toBe(false);
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
  });

  it("is inactive when NON_ADMIN_PROVIDER is explicitly POST_FOR_ME", () => {
    process.env[ENV] = "POST_FOR_ME";
    expect(isProviderCutoverActive()).toBe(false);
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
  });

  it("is inactive for a garbage value (registry falls back to POST_FOR_ME)", () => {
    process.env[ENV] = "NOT_A_PROVIDER";
    expect(isProviderCutoverActive()).toBe(false);
    expect(accountNeedsProviderReconnect("POST_FOR_ME")).toBe(false);
  });

  it("flags no account of any provider before the cutover", () => {
    delete process.env[ENV];
    for (const p of [
      "POST_FOR_ME",
      "OUTSTAND",
      "META_DIRECT",
      "TIKTOK_DIRECT",
      "YOUTUBE_DIRECT",
    ]) {
      expect(accountNeedsProviderReconnect(p)).toBe(false);
    }
  });
});

describe("after the cutover", () => {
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

describe("injected cutover flag (the per-list read callers use)", () => {
  it("honours the passed flag over the env", () => {
    delete process.env[ENV];
    expect(accountNeedsProviderReconnect("POST_FOR_ME", true)).toBe(true);
    process.env[ENV] = "OUTSTAND";
    expect(accountNeedsProviderReconnect("POST_FOR_ME", false)).toBe(false);
  });
});

describe("env is read per call, never captured at module load", () => {
  it("picks up a change without re-importing", () => {
    delete process.env[ENV];
    expect(isProviderCutoverActive()).toBe(false);
    process.env[ENV] = "OUTSTAND";
    expect(isProviderCutoverActive()).toBe(true);
    process.env[ENV] = "POST_FOR_ME";
    expect(isProviderCutoverActive()).toBe(false);
  });
});
