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
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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
    // SPEC CHANGE 2026-10-23 (owner: "make sure lite plan is still a thing"):
    // the trial cohort can step down to Lite again. It reads "Downgrade",
    // like Pro: they were on Max, never on Lite.
    expect(
      screen.getByRole("button", { name: "Downgrade to Lite" }),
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
    expect(screen.getByRole("button", { name: "Choose Lite" })).toBeTruthy();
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
 * THERE IS NO GATE. Owner, 2026-10-23: *"get rid of the typeform thing and just
 * show the pricing cards"*. This block used to assert that the earnings
 * typeform came before the payment (no stored answers: the questions, not the
 * checkouts; corrupt or 90-day-old answers: the form again). Those cases
 * encoded a product the owner retired, so they are replaced, not loosened: the
 * checkouts render straight away whatever `localStorage` holds, and no question
 * ever appears.
 */
describe("the cards come first: there is no typeform in front of the payment", () => {
  const QUESTION = "How many videos do you make in a day?";

  it("with NOTHING stored, the three checkouts are shown and no question is", async () => {
    window.localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Downgrade to Pro" })).toBeTruthy();
    // 2026-10-23 ruling: Lite is offered again, as a step down.
    expect(screen.getByRole("button", { name: "Downgrade to Lite" })).toBeTruthy();
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByTestId("pricing-decide-flow")).toBeNull();
  });

  it("garbage in the old answers key changes nothing and is never read", async () => {
    window.localStorage.setItem("ripple.earnings.answers", "{not json");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);
    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByText(/numbers you gave us/i)).toBeNull();
    expect(screen.queryByText(/Update them/i)).toBeNull();
  });

  // 2026-10-23 ruling: Lite is $29 a month, or $24 a month billed $288 a year.
  it("three plan cards, in ascending order, at $24 / $49 / $79 yearly and $29 / $69 / $99 monthly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Lite", "Pro", "Max"]);
    // Yearly is the page's default interval; the toggle flips it.
    const cardText = () =>
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.closest("div.flex-col")?.textContent ?? "");
    const [liteY, proY, maxY] = cardText();
    expect(liteY).toContain("$24/mo");
    expect(liteY).toContain("$288/year billed annually");
    expect(proY).toContain("$49/mo");
    expect(proY).toContain("$588/year billed annually");
    expect(maxY).toContain("$79/mo");
    expect(maxY).toContain("$948/year billed annually");
    fireEvent.click(screen.getByRole("switch"));
    const [liteM, proM, maxM] = cardText();
    expect(liteM).toContain("$29/mo");
    expect(proM).toContain("$69/mo");
    expect(maxM).toContain("$99/mo");
    // The 2026-10-23 limits, on the cards.
    // 2026-10-23 (review UI-2): Lite says "posts a day", the same unit as Pro and Max.
    expect(liteM).toContain("5 posts a day");
    expect(liteM).toContain("1 UGC deal");
    expect(proM).toContain("20 posts a day");
  });

  it("states no credit count and no posting-rails sentence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => planResponse("2026-08-01T00:00:00.000Z")),
    );
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\d+ credits[ ]a[ ]month/i);
    expect(text).not.toContain("Credits are only for editing");
  });
});

describe("the trial offer shows its buttons directly, with no form", () => {
  function offer(trialEndsAt: string | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          needsDecision: true,
          creatorTrialOfferAvailable: true,
          trial: { trialEndsAt, isTrialing: trialEndsAt !== null },
        }),
      })),
    );
  }

  it("a NEW trial says 'Full Max, with 5 edited videos. No card needed.' and offers Start my free trial at once", async () => {
    offer(null);
    render(<PricingDecidePage />);
    await screen.findByText("Try Ripple free for 7 days");
    expect(
      screen.getByText("Full Max, with 5 edited videos. No card needed."),
    ).toBeTruthy();
    const start = screen.getByRole("button", { name: "Start my free trial" });
    expect(start.parentElement).toHaveClass("max-w-[1080px]");
    expect(screen.queryByText("How many videos do you make in a day?")).toBeNull();
    expect(screen.queryByTestId("pricing-decide-flow")).toBeNull();
    expect(screen.getByRole("button", { name: /Choose a paid plan instead/i })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("a CONTINUING trial says 'Your trial runs until {date}.' and offers Continue free trial", async () => {
    const ends = new Date(Date.now() + 3 * 864e5).toISOString();
    offer(ends);
    render(<PricingDecidePage />);
    await screen.findByText("Continue your free trial");
    expect(
      screen.getByText(`Your trial runs until ${new Date(ends).toLocaleDateString()}.`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue free trial" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("'Choose a paid plan instead' opens the three-card plan choice", async () => {
    offer(null);
    render(<PricingDecidePage />);
    await screen.findByText("Try Ripple free for 7 days");
    fireEvent.click(screen.getByRole("button", { name: /Choose a paid plan instead/i }));
    expect(await screen.findByRole("button", { name: "Choose Lite" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose Pro" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose Max" })).toBeTruthy();
  });
});
