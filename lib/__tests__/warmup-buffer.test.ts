/**
 * Tests for the warmup-aware scheduling buffer.
 *
 * Mirrors the logic in app/api/posts/route.ts: a 5-minute buffer is required
 * only when pre-post warmup has to run BEFORE the scheduled time — i.e.
 * runWarmup=true AND at least one selected account has autoWarmup + cookies
 * on a warmup-eligible platform.
 *
 * (Brand approval was removed, so it no longer factors into the buffer.)
 *
 * If warmup won't run, only ~30 sec are needed for BullMQ to enqueue the
 * publish job.
 */
import { describe, it, expect } from "vitest";

interface Account {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  autoWarmup: boolean;
  browserCookies: unknown;
}

function willRunWarmup(runWarmup: boolean, accounts: Account[]): boolean {
  if (!runWarmup) return false;
  return accounts.some(
    (a) =>
      a.autoWarmup &&
      !!a.browserCookies &&
      (a.platform === "INSTAGRAM" || a.platform === "TIKTOK"),
  );
}

function getMinBufferMs(opts: {
  runWarmup: boolean;
  accounts: Account[];
}): number {
  const warmupWillRun = willRunWarmup(opts.runWarmup, opts.accounts);
  return warmupWillRun ? 5 * 60 * 1000 : 30 * 1000;
}

const igAccountWithCookies: Account = {
  id: "ig-1",
  platform: "INSTAGRAM",
  autoWarmup: true,
  browserCookies: { foo: "bar" },
};

const igAccountNoCookies: Account = {
  id: "ig-2",
  platform: "INSTAGRAM",
  autoWarmup: true,
  browserCookies: null,
};

const ttAccount: Account = {
  id: "tt-1",
  platform: "TIKTOK",
  autoWarmup: true,
  browserCookies: { x: 1 },
};

const ytAccount: Account = {
  id: "yt-1",
  platform: "YOUTUBE",
  autoWarmup: true,
  browserCookies: { x: 1 },
};

const igAccountAutoWarmupOff: Account = {
  id: "ig-3",
  platform: "INSTAGRAM",
  autoWarmup: false,
  browserCookies: { x: 1 },
};

describe("willRunWarmup — eligibility", () => {
  it("returns true when runWarmup=true and account has autoWarmup + cookies + IG", () => {
    expect(willRunWarmup(true, [igAccountWithCookies])).toBe(true);
  });

  it("returns true for TikTok account with cookies", () => {
    expect(willRunWarmup(true, [ttAccount])).toBe(true);
  });

  it("returns false when runWarmup=false even if account is eligible", () => {
    expect(willRunWarmup(false, [igAccountWithCookies])).toBe(false);
  });

  it("returns false when account has autoWarmup=false", () => {
    expect(willRunWarmup(true, [igAccountAutoWarmupOff])).toBe(false);
  });

  it("returns false when account has no cookies", () => {
    expect(willRunWarmup(true, [igAccountNoCookies])).toBe(false);
  });

  it("returns false when only YouTube account is selected (no warmup bot)", () => {
    expect(willRunWarmup(true, [ytAccount])).toBe(false);
  });

  it("returns true when at least one of multiple accounts is eligible", () => {
    expect(
      willRunWarmup(true, [ytAccount, igAccountWithCookies, igAccountNoCookies]),
    ).toBe(true);
  });

  it("returns false for empty account list", () => {
    expect(willRunWarmup(true, [])).toBe(false);
  });
});

describe("getMinBufferMs — warmup-driven logic", () => {
  it("warmup off → 30 sec", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [igAccountWithCookies],
      }),
    ).toBe(30 * 1000);
  });

  it("warmup on (eligible accounts) → 5 min", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [igAccountWithCookies],
      }),
    ).toBe(5 * 60 * 1000);
  });

  it("warmup on but no eligible account → 30 sec (no warmup will run)", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [ytAccount, igAccountAutoWarmupOff],
      }),
    ).toBe(30 * 1000);
  });

  it("warmup off + IG account → 30 sec (the screencast case)", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [igAccountWithCookies],
      }),
    ).toBe(30 * 1000);
  });

  it("warmup on + YouTube-only account → 30 sec", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [ytAccount],
      }),
    ).toBe(30 * 1000);
  });
});

describe("Picker minLeadMinutes — UI mirror", () => {
  function getPickerMinLeadMinutes(runWarmup: boolean): number {
    return runWarmup ? 5 : 0;
  }

  it("returns 0 when warmup off", () => {
    expect(getPickerMinLeadMinutes(false)).toBe(0);
  });

  it("returns 5 when warmup on", () => {
    expect(getPickerMinLeadMinutes(true)).toBe(5);
  });
});
