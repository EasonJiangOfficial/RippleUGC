// @vitest-environment jsdom
/**
 * /pricing/decide, reached EARLY by a Creator Catalyst member.
 *
 * Owner: *"And the screen"* — the cohort must be able to go and choose a plan
 * BEFORE the cutoff, not only be dragged there after it. Two things had to be
 * true for that: the community variant has to render before the date, and its
 * copy has to be in the future tense, because "your funding has ended" said to
 * somebody who can still post today is false.
 *
 * ⛔ Nothing here walls anybody early. `needsDecision` is the wall and this
 * page never sets it; the visit is voluntary, which is why the not-walled case
 * gets a way back out.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { COMMUNITY_FUNDING_ENDS_AT } from "@/lib/plan-expiry";
import {
  COMMUNITY_FUNDING_ENDED_BODY,
  COMMUNITY_FUNDING_ENDED_HEADLINE,
  TRIAL_ENDED_HEADLINE,
  communityFundingEndingBody,
  communityFundingEndingHeadline,
} from "@/app/trial-copy";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({ current: new URLSearchParams("") }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

import PricingDecidePage from "@/app/pricing/decide/page";

const ENDS = COMMUNITY_FUNDING_ENDS_AT.toISOString();

function stubPlan(payload: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => payload })),
  );
}

beforeEach(() => {
  mockReplace.mockReset();
  searchParamsRef.current = new URLSearchParams("");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a cohort member who arrives BEFORE the cutoff", () => {
  it("is told the funding ENDS on the date, not that it has already ended", async () => {
    stubPlan({
      needsDecision: false,
      communityFundingEndsAt: ENDS,
      trial: { trialEndsAt: "2026-07-01T00:00:00.000Z" },
    });
    render(<PricingDecidePage />);

    expect(
      await screen.findByText(communityFundingEndingHeadline(COMMUNITY_FUNDING_ENDS_AT)),
    ).toBeTruthy();
    expect(screen.queryByText(COMMUNITY_FUNDING_ENDED_HEADLINE)).toBeNull();
    // And not the trial sentence either, even though this account holds a trial
    // marker — nobody spent five videos, somebody stopped paying their bill.
    expect(screen.queryByText(TRIAL_ENDED_HEADLINE)).toBeNull();
    expect(document.body.textContent).toContain(
      communityFundingEndingBody(COMMUNITY_FUNDING_ENDS_AT),
    );
  });

  it("can leave again — a voluntary visit is not a trap", async () => {
    stubPlan({ needsDecision: false, communityFundingEndsAt: ENDS });
    render(<PricingDecidePage />);

    const back = await screen.findByRole("link", {
      name: "Not now, back to my dashboard",
    });
    expect(back.getAttribute("href")).toBe("/dashboard");
  });
});

describe("the same member AFTER the cutoff", () => {
  it("is walled and reads the ended copy, unchanged", async () => {
    stubPlan({
      needsDecision: true,
      communityFunded: true,
      communityFundingEndsAt: null,
      trial: { trialEndsAt: "2026-07-01T00:00:00.000Z" },
    });
    render(<PricingDecidePage />);

    expect(await screen.findByText(COMMUNITY_FUNDING_ENDED_HEADLINE)).toBeTruthy();
    expect(
      screen.queryByText(communityFundingEndingHeadline(COMMUNITY_FUNDING_ENDS_AT)),
    ).toBeNull();
    expect(document.body.textContent).toContain(COMMUNITY_FUNDING_ENDED_BODY);
    // The forced visit keeps having no exit that would bounce them back here.
    expect(screen.queryByRole("link", { name: "Not now, back to my dashboard" })).toBeNull();
  });
});

describe("a non-cohort user sees neither variant", () => {
  it("a walled trial user still reads the trial copy", async () => {
    stubPlan({ needsDecision: true, trial: { trialEndsAt: "2026-07-01T00:00:00.000Z" } });
    render(<PricingDecidePage />);

    expect(await screen.findByText(TRIAL_ENDED_HEADLINE)).toBeTruthy();
    expect(
      screen.queryByText(communityFundingEndingHeadline(COMMUNITY_FUNDING_ENDS_AT)),
    ).toBeNull();
    expect(screen.queryByText(COMMUNITY_FUNDING_ENDED_HEADLINE)).toBeNull();
  });

  it("a payload with no community fields at all is unaffected", async () => {
    stubPlan({ needsDecision: true, trial: { trialEndsAt: null } });
    render(<PricingDecidePage />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(
      screen.queryByText(communityFundingEndingHeadline(COMMUNITY_FUNDING_ENDS_AT)),
    ).toBeNull();
  });
});
