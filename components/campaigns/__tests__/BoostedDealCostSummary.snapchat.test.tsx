// @vitest-environment jsdom
// Through the REAL production caller (StepReview). Owner 2026-10-19: Snapchat
// costs 0.5 like every platform, so the "Snapchat posts are free" chip is gone
// and the one per-platform price covers Snapchat too.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("@/components/credits/use-credit-balance", async importOriginal => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
  useCreditBalance: () => ({ balance: { metered: true, plan: "PRO" }, loading: false, failed: false, reload: async () => {} }),
}));
import { StepReview } from "@/components/campaigns/wizard/StepReview";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

const CAMPAIGN = { id: "c1", name: "Deal", color: "#123456", defaultHashtags: null, dailyVideos: 1, paymentPerVideo: null } as unknown as WizardCampaign;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: true, eligible: true, boosted: false, blockedReason: null, chargeCredits: 30, recurringCredits: 30, entitledCount: 1, remainingIncluded: 0, usedIncluded: 1 }) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("the boosted review step shows one per-platform price and never calls Snapchat free", async () => {
  render(<StepReview campaign={CAMPAIGN} onFinish={() => {}} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);
  expect(await screen.findByText(/credits per platform, per post/)).toBeInTheDocument();
  expect(screen.queryByTestId("boosted-free-platforms")).toBeNull();
  expect(document.body.textContent).not.toMatch(/posts are free/i);
});
