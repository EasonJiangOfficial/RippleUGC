// @vitest-environment jsdom
/**
 * The Creator Catalyst ADVANCE warning row.
 *
 * It has to be visible in normal use of the app and it has to be true. The
 * cases below are the ones where getting it wrong is expensive: showing it to
 * somebody outside the cohort (a plan scare aimed at a paying customer), or
 * not showing it to somebody inside it (the whole defect this fixes).
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { COMMUNITY_FUNDING_ENDS_AT } from "@/lib/plan-expiry";
import { communityFundingEndsOnLabel } from "@/app/trial-copy";
import { CommunityFundingBanner } from "@/components/CommunityFundingBanner";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const ROW = "community-funding-banner";

function stubPlan(payload: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => payload })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("who sees the advance warning", () => {
  it("a cohort member before the cutoff sees it, with the date from the constant", async () => {
    stubPlan({
      needsDecision: false,
      communityFundingEndsAt: COMMUNITY_FUNDING_ENDS_AT.toISOString(),
    });
    render(<CommunityFundingBanner />);

    const row = await screen.findByTestId(`${ROW}-message`);
    expect(row.textContent).toContain("Creator Catalyst");
    expect(row.textContent).toContain(
      communityFundingEndsOnLabel(COMMUNITY_FUNDING_ENDS_AT),
    );
    // Their work is safe, and there is a way to act.
    expect(row.textContent).toContain("safe");
    expect(screen.getByRole("link", { name: "Pick a plan" }).getAttribute("href")).toBe(
      "/pricing/decide",
    );
  });

  it("renders the days remaining", async () => {
    // Four days out, so the number is unambiguous regardless of the constant's
    // exact value.
    const ends = new Date(Date.now() + 4 * 86_400_000);
    stubPlan({ communityFundingEndsAt: ends.toISOString() });
    render(<CommunityFundingBanner />);

    const row = await screen.findByTestId(`${ROW}-message`);
    expect(row.textContent).toContain("4 days left");
  });

  it("a member AFTER the cutoff is not warned — the field is gone and the wall has them", async () => {
    stubPlan({ needsDecision: true, communityFunded: true, communityFundingEndsAt: null });
    render(<CommunityFundingBanner />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("a non-cohort user sees nothing, before or after", async () => {
    stubPlan({ needsDecision: false, communityFunded: false });
    render(<CommunityFundingBanner />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("a failed plan fetch shows nothing — a warning we cannot justify is worse than none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    render(<CommunityFundingBanner />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("carries no dismiss control — an X on day one would silence the only warning", async () => {
    stubPlan({ communityFundingEndsAt: COMMUNITY_FUNDING_ENDS_AT.toISOString() });
    render(<CommunityFundingBanner />);

    await screen.findByTestId(ROW);
    expect(screen.queryByLabelText(/dismiss/i)).toBeNull();
  });
});
