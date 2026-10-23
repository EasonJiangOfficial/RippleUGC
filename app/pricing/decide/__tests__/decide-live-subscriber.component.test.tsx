// @vitest-environment jsdom
/**
 * ═══ THE MERGE-DAY BLOCKER, ASSERTED FROM THE SCREEN ══════════════════════
 *
 * `/pricing/decide` posts to `/api/pricing/decision/{pro,max}` (Lite is off sale since 2026-10-21). All three
 * routes used to answer a live subscriber with `409 "Already subscribed"`, and
 * this page turned that into `router.replace("/dashboard")`. So every one of
 * the 38 still-subscribed merge-day users, and the 24 Creator Catalyst members
 * on live MAX subscriptions, clicked a plan and was thrown back to the
 * dashboard — silently, still on their old plan. The one screen they have to
 * pay from could not take their money.
 *
 * Two things are pinned here, and they are the two halves of that bug:
 *   1. A FAILURE IS SHOWN, NEVER NAVIGATED AWAY FROM. The silent bounce is
 *      what made this invisible for as long as it was.
 *   2. A LIVE SUBSCRIBER IS TOLD WHERE THEIR MONEY GOES before they click.
 *      Stepping down prorates into a CREDIT, not a refund (owner accepted
 *      that, 2026-08-31) — so it has to be on the screen, not a surprise.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EXISTING_SUBSCRIBER_CREDIT_NOTE } from "@/app/trial-copy";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({ current: new URLSearchParams("") }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import PricingDecidePage from "@/app/pricing/decide/page";

function seedAnswers() {
  window.localStorage.setItem(
    "ripple.earnings.answers",
    JSON.stringify({
      // ⬅️ v2 (2026-09-03): the stored answer set carries BOTH halves of the
      // form now, and `readAnswers()` rejects a payload missing either -
      // that rejection IS the "has this visitor finished?" predicate this
      // page gates on, so a v1 fixture correctly means "run the form".
      v: 2,
      needs: { posted: 150, edited: 0, boosted: 0, deals: 2 },
      answers: {
        videosPerDay: 5,
        basePayPerVideo: 25,
        minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
      },
      answeredAt: new Date().toISOString(),
    }),
  );
}

/** GET /api/user/plan, plus whatever the decision POST should answer. */
function stubFetch(opts: {
  hasLiveSubscription: boolean;
  decision?: unknown;
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).startsWith("/api/pricing/decision/")) {
        return { ok: false, json: async () => opts.decision };
      }
      return {
        ok: true,
        json: async () => ({
          needsDecision: true,
          hasLiveSubscription: opts.hasLiveSubscription,
          trial: { trialEndsAt: "2026-08-01T00:00:00.000Z" },
        }),
      };
    }),
  );
}

beforeEach(() => {
  mockReplace.mockReset();
  searchParamsRef.current = new URLSearchParams("");
  window.localStorage.clear();
  seedAnswers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("/pricing/decide serves a live subscriber instead of bouncing them", () => {
  it("tells a live subscriber the step-down becomes CREDIT, not a refund", async () => {
    stubFetch({ hasLiveSubscription: true });
    render(<PricingDecidePage />);

    expect(await screen.findByText(EXISTING_SUBSCRIBER_CREDIT_NOTE)).toBeTruthy();
    // ⛔ There is no refund path and this sentence must never imply one.
    expect(EXISTING_SUBSCRIBER_CREDIT_NOTE).toContain("not refunded");
  });

  it("says nothing about credit to a visitor who holds no subscription", async () => {
    stubFetch({ hasLiveSubscription: false });
    render(<PricingDecidePage />);

    // Wait for the cards, so this is "rendered and absent", not "not yet".
    expect(await screen.findByRole("button", { name: "Keep Max" })).toBeTruthy();
    expect(screen.queryByText(EXISTING_SUBSCRIBER_CREDIT_NOTE)).toBeNull();
  });

  it("SHOWS a refusal instead of replacing the route — the silent bounce is gone", async () => {
    stubFetch({
      hasLiveSubscription: true,
      decision: {
        error:
          "Changing to a smaller plan happens in billing, so you can see the new price and when it starts.",
        nextHref: "/billing",
      },
    });
    render(<PricingDecidePage />);

    // ⬅️ 2026-10-21: the step down is to Pro now; Lite is off sale.
    const pro = await screen.findByRole("button", { name: "Downgrade to Pro" });
    await userEvent.click(pro);
    expect(screen.queryByRole("button", { name: /lite/i })).toBeNull();

    await waitFor(() =>
      expect(screen.getByText(/Changing to a smaller plan happens in billing/)).toBeTruthy(),
    );
    // The refusal that has somewhere to go says so.
    expect(screen.getByRole("link", { name: "Go to billing" }).getAttribute("href")).toBe(
      "/billing",
    );
    // ⛔ THE WHOLE POINT. Navigating away on an error is how this hid.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows a fallback message when the route answers with no error text at all", async () => {
    stubFetch({ hasLiveSubscription: true, decision: {} });
    render(<PricingDecidePage />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Downgrade to Pro" }),
    );

    await waitFor(() =>
      expect(screen.getByText(/Could not start checkout/)).toBeTruthy(),
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("creator trial offer", () => {
  it("offers a free trial with a paid-plan exit and honest existing-billing copy", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      needsDecision: true, creatorTrialOfferAvailable: true, hasLiveSubscription: true,
      trial: { trialExpired: true, trialEndsAt: null },
    }) }));
    render(<PricingDecidePage />);
    expect(await screen.findByRole("button", { name: "Start my free trial" })).toBeInTheDocument();
    expect(screen.getByText(/does not change your current subscription billing/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Choose a paid plan instead" }));
    expect(await screen.findByRole("heading", { name: "Choose your plan" })).toBeInTheDocument();
  });
  it("starts a fresh trial for a paid creator with a stale historical trial date", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      needsDecision: true, creatorTrialOfferAvailable: true, hasLiveSubscription: true,
      trial: { isTrialing: false, trialExpired: false, trialEndsAt: "2026-01-01T00:00:00.000Z" },
    }) }));
    render(<PricingDecidePage />);
    expect(await screen.findByRole("button", { name: "Start my free trial" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Try Ripple free for 7 days" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue free trial" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Your trial runs until/)).not.toBeInTheDocument();
  });
  it("shows Continue for an existing active trial", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      needsDecision: true, creatorTrialOfferAvailable: true, hasLiveSubscription: false,
      trial: { isTrialing: true, trialExpired: false, trialEndsAt: new Date(Date.now() + 86400000).toISOString() },
    }) }));
    render(<PricingDecidePage />);
    expect(await screen.findByRole("button", { name: "Continue free trial" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start my free trial" })).not.toBeInTheDocument();
  });
});
