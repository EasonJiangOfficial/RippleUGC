// @vitest-environment jsdom
/**
 * /pricing/decide states the RIGHT reason it is blocking you.
 *
 * `needsDecision` (lib/plan.ts) is an OR of two unrelated walls: a spent 5-post
 * trial, and `needsFreePlanUpgrade` — a stored FREE plan, retired 2026-08-11.
 * The page rendered TRIAL_ENDED_HEADLINE unconditionally, so the second cohort
 * was told it had posted five free videos. On production that was five real
 * accounts with `trialEndsAt: null`, i.e. no trial and no free videos, reading
 * a false sentence on the one screen they must pay from.
 *
 * The separator is `trial.trialEndsAt` on the GET /api/user/plan payload:
 * present = this account HAS a trial. It is a marker, never compared to `now`.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  FREE_PLAN_RETIRED_HEADLINE,
  TRIAL_ENDED_HEADLINE,
} from "@/app/trial-copy";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({ current: new URLSearchParams("") }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import PricingDecidePage from "@/app/pricing/decide/page";

/** One GET /api/user/plan response, only the field the page reads. */
function planResponse(trialEndsAt: string | null) {
  return {
    ok: true,
    json: async () => ({ needsDecision: true, trial: { trialEndsAt } }),
  };
}

beforeEach(() => {
  mockReplace.mockReset();
  searchParamsRef.current = new URLSearchParams("");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("/pricing/decide names the wall the creator actually hit", () => {
  it("a spent trial still reads 'you have posted all 5 of your free videos'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(screen.queryByText(FREE_PLAN_RETIRED_HEADLINE)).toBeNull();
    // The trial-specific card copy travels with the headline.
    expect(screen.getByText("Your trial plan")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep Max" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Downgrade to Pro" })).toBeTruthy();
  });

  it("an account that never had a trial is NOT told it posted free videos", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => planResponse(null)));
    render(<PricingDecidePage />);

    expect(await screen.findByText(FREE_PLAN_RETIRED_HEADLINE)).toBeTruthy();
    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    // "Your trial plan" / "Keep Max" / "Downgrade to Pro" all assert a trial
    // this account never had.
    expect(screen.queryByText("Your trial plan")).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep Max" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Downgrade to Pro" })).toBeNull();
    expect(screen.getByRole("button", { name: "Choose Max" })).toBeTruthy();
    // And the body no longer claims they were on Max during a trial.
    expect(screen.queryByText(/on Max during your trial/i)).toBeNull();
  });

  it("a failed plan fetch falls back to the trial copy, never an error card", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      }),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep Max" })).toBeTruthy();
  });

  it("nothing is rendered until the cohort is known, so neither sentence flashes", async () => {
    let release: (v: unknown) => void = () => {};
    const pending = new Promise((r) => {
      release = r;
    });
    vi.stubGlobal("fetch", vi.fn(() => pending));
    render(<PricingDecidePage />);

    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    expect(screen.queryByText(FREE_PLAN_RETIRED_HEADLINE)).toBeNull();

    release(planResponse(null));
    await waitFor(() =>
      expect(screen.getByText(FREE_PLAN_RETIRED_HEADLINE)).toBeTruthy(),
    );
  });
});
