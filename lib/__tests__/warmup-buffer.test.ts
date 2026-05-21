/**
 * Tests for the warmup-aware scheduling buffer.
 *
 * Mirrors the logic in app/api/posts/route.ts: a 5-minute buffer is required
 * only when something has to happen BEFORE the scheduled time. That is:
 *   - Pre-post warmup runs (runWarmup=true AND at least one selected account
 *     has autoWarmup + cookies on a warmup-eligible platform), OR
 *   - Reviewer approval is needed (feedback OR brand-required approval).
 *
 * If neither is true, only ~30 sec are needed for BullMQ to enqueue the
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
  feedback: boolean;
  brandRequiresApproval: boolean;
}): number {
  const warmupWillRun = willRunWarmup(opts.runWarmup, opts.accounts);
  const needsApproval = opts.feedback || opts.brandRequiresApproval;
  const needsLeadTime = warmupWillRun || needsApproval;
  return needsLeadTime ? 5 * 60 * 1000 : 30 * 1000;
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

describe("getMinBufferMs — composite logic", () => {
  it("warmup off + no feedback + no brand approval → 30 sec", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [igAccountWithCookies],
        feedback: false,
        brandRequiresApproval: false,
      }),
    ).toBe(30 * 1000);
  });

  it("warmup on (eligible accounts) → 5 min even with no feedback", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [igAccountWithCookies],
        feedback: false,
        brandRequiresApproval: false,
      }),
    ).toBe(5 * 60 * 1000);
  });

  it("warmup on but no eligible account → 30 sec (no warmup will run)", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [ytAccount, igAccountAutoWarmupOff],
        feedback: false,
        brandRequiresApproval: false,
      }),
    ).toBe(30 * 1000);
  });

  it("feedback=true forces 5-min buffer regardless of warmup", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [],
        feedback: true,
        brandRequiresApproval: false,
      }),
    ).toBe(5 * 60 * 1000);
  });

  it("brandRequiresApproval=true forces 5-min buffer regardless of warmup", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [],
        feedback: false,
        brandRequiresApproval: true,
      }),
    ).toBe(5 * 60 * 1000);
  });

  it("warmup off + feedback off + brand off → 30 sec (the screencast case)", () => {
    expect(
      getMinBufferMs({
        runWarmup: false,
        accounts: [igAccountWithCookies],
        feedback: false,
        brandRequiresApproval: false,
      }),
    ).toBe(30 * 1000);
  });

  it("warmup off + YouTube-only account + feedback off → 30 sec", () => {
    expect(
      getMinBufferMs({
        runWarmup: true,
        accounts: [ytAccount],
        feedback: false,
        brandRequiresApproval: false,
      }),
    ).toBe(30 * 1000);
  });
});

describe("Picker minLeadMinutes — UI mirror", () => {
  function getPickerMinLeadMinutes(
    runWarmup: boolean,
    feedbackEnabled: boolean,
  ): number {
    return runWarmup || feedbackEnabled ? 5 : 0;
  }

  it("returns 0 when warmup off and feedback off", () => {
    expect(getPickerMinLeadMinutes(false, false)).toBe(0);
  });

  it("returns 5 when warmup on", () => {
    expect(getPickerMinLeadMinutes(true, false)).toBe(5);
  });

  it("returns 5 when feedback on", () => {
    expect(getPickerMinLeadMinutes(false, true)).toBe(5);
  });

  it("returns 5 when both on", () => {
    expect(getPickerMinLeadMinutes(true, true)).toBe(5);
  });
});
