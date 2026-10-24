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
  COMMUNITY_FUNDING_ENDED_BODY,
  COMMUNITY_FUNDING_ENDED_HEADLINE,
  FREE_PLAN_RETIRED_HEADLINE,
  TRIAL_ENDED_HEADLINE,
} from "@/app/trial-copy";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({
  current: new URLSearchParams(""),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import PricingDecidePage from "@/app/pricing/decide/page";

/** One GET /api/user/plan response, only the fields the page reads. */
function planResponse(trialEndsAt: string | null, communityFunded = false) {
  return {
    ok: true,
    json: async () => ({
      needsDecision: true,
      communityFunded,
      trial: { trialEndsAt },
    }),
  };
}

// Ruling 2026-10-23 ("remove the typeform from everywhere"): the cards show
// directly, so no saved answer set is seeded any more.
beforeEach(() => {
  mockReplace.mockReset();
  searchParamsRef.current = new URLSearchParams("");
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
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
    expect(
      screen.getByRole("button", { name: "Downgrade to Pro" }),
    ).toBeTruthy();
  });

  it("an account that never had a trial is NOT told it posted free videos", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse(null)),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(FREE_PLAN_RETIRED_HEADLINE)).toBeTruthy();
    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    // "Your trial plan" / "Keep Max" / "Downgrade to Pro" all assert a trial
    // this account never had.
    expect(screen.queryByText("Your trial plan")).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep Max" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Downgrade to Pro" }),
    ).toBeNull();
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
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending),
    );
    render(<PricingDecidePage />);

    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    expect(screen.queryByText(FREE_PLAN_RETIRED_HEADLINE)).toBeNull();

    release(planResponse(null));
    await waitFor(() =>
      expect(screen.getByText(FREE_PLAN_RETIRED_HEADLINE)).toBeTruthy(),
    );
  });
});

/**
 * ═══ THE THIRD COHORT: CREATOR CATALYST ════════════════════════════════════
 *
 * A community was PAYING for these accounts and has stopped. Both existing
 * sentences are false to them: 23 of them carry a trial marker and would be
 * told they posted five free videos (they did not; somebody stopped paying
 * their bill), and the rest would be told their free plan was retired (they
 * were never on a free plan, they were on comped Max).
 *
 * The separator is `communityFunded` on GET /api/user/plan, which lib/plan.ts
 * sets only for a member of the Creator Catalyst brand who is BOTH being walled
 * AND past the funding cutoff.
 */
describe("a community-funded plan that has ended says so", () => {
  it("shows the community copy even though the account also has a trial marker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z", true)),
    );
    render(<PricingDecidePage />);

    expect(
      await screen.findByText(COMMUNITY_FUNDING_ENDED_HEADLINE),
    ).toBeTruthy();
    // The trial marker is present, so this is the case that would otherwise
    // have lied to 23 real accounts.
    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    expect(screen.queryByText(FREE_PLAN_RETIRED_HEADLINE)).toBeNull();
  });

  it("states what happened, that their work is safe, and the two real choices", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse(null, true)),
    );
    render(<PricingDecidePage />);

    const body = await screen.findByText(COMMUNITY_FUNDING_ENDED_BODY);
    expect(body).toBeTruthy();
    expect(COMMUNITY_FUNDING_ENDED_BODY).toMatch(/funding has ended/i);
    expect(COMMUNITY_FUNDING_ENDED_BODY).toMatch(/safe/i);
    expect(COMMUNITY_FUNDING_ENDED_BODY).toMatch(/pick a plan/i);
    expect(COMMUNITY_FUNDING_ENDED_BODY).toMatch(/do nothing/i);

    // Paying is a real, reachable choice on this screen.
    expect(screen.getByRole("button", { name: "Choose Max" })).toBeTruthy();
  });

  it("never claims a trial this account did not have", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z", true)),
    );
    render(<PricingDecidePage />);

    await screen.findByText(COMMUNITY_FUNDING_ENDED_HEADLINE);
    // These three all ASSERT a trial plan. A comped Max account never had one.
    expect(screen.queryByText("Your trial plan")).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep Max" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Downgrade to Pro" }),
    ).toBeNull();
    expect(screen.queryByText(/on Max during your trial/i)).toBeNull();
  });

  it("shows NOBODY else the community copy", async () => {
    // Every other payload shape the page can receive.
    for (const res of [
      planResponse("2026-08-01T00:00:00.000Z", false), // spent trial
      planResponse(null, false), // retired free plan
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => res),
      );
      const { unmount } = render(<PricingDecidePage />);
      await waitFor(() =>
        expect(
          screen.queryByText(TRIAL_ENDED_HEADLINE) ??
            screen.queryByText(FREE_PLAN_RETIRED_HEADLINE),
        ).toBeTruthy(),
      );
      expect(screen.queryByText(COMMUNITY_FUNDING_ENDED_HEADLINE)).toBeNull();
      expect(screen.queryByText(COMMUNITY_FUNDING_ENDED_BODY)).toBeNull();
      unmount();
    }
  });

  it("a payload with no communityFunded field at all is unaffected", async () => {
    // Older/other server shapes must keep the status-quo copy, not crash into
    // the new branch.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          needsDecision: true,
          trial: { trialEndsAt: "2026-08-01T00:00:00.000Z" },
        }),
      })),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(screen.queryByText(COMMUNITY_FUNDING_ENDED_HEADLINE)).toBeNull();
  });
});

/**
 * Ruling 2026-10-23 (owner: "remove the typeform from everywhere"): the
 * questionnaire no longer stands in front of the payment. These cases used to
 * pin the gate; they now pin that every storage state lands on the cards.
 */
describe("the cards show directly, whatever is in storage", () => {
  const FIRST_QUESTION = "How many videos do you make in a day?";

  it("with NO answers stored, the wall's explanation and the checkouts both show", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
    expect(screen.queryByTestId("pricing-decide-flow")).toBeNull();
  });

  it("a corrupt or hand-edited value changes nothing and never prints a wrong number", async () => {
    window.localStorage.setItem("ripple.earnings.answers", "{not json");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);
    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/NaN/);
    expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
  });

  it("answers older than 90 days no longer bring the form back", async () => {
    window.localStorage.setItem(
      "ripple.earnings.answers",
      JSON.stringify({
        v: 2,
        needs: { posted: 150, edited: 0, boosted: 0, deals: 2 },
        answers: {
          videosPerDay: 9,
          basePayPerVideo: 25,
          minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
        },
        answeredAt: new Date(Date.now() - 200 * 864e5).toISOString(),
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);
    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
    expect(
      screen.queryByText("Still about right? Update anything that has changed."),
    ).toBeNull();
  });
});

// Ruling 2026-10-23: the trial offer shows its actions directly (no questionnaire
// to exit first); they still sit in the page's 1080px column.
it("shows the trial offer's actions directly, in the page column", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({
    needsDecision: true, creatorTrialOfferAvailable: true, trial: { trialEndsAt: null },
  }) })));
  render(<PricingDecidePage />);
  await screen.findByText("Try Ripple free for 7 days");
  const start = await screen.findByRole("button", { name: "Start my free trial" });
  expect(start.parentElement).toHaveClass("max-w-[1080px]");
  expect(screen.queryByText("How many videos do you make in a day?")).toBeNull();
});
