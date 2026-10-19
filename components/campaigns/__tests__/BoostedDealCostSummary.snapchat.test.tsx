// @vitest-environment jsdom
// F1 (round 2): the free-platform chip renders through the REAL production
// caller (StepReview, which passes no platform list: the wizard runs before
// any partner account is attached). A per-deal prop no caller passed made the
// chip vanish in the app while the harness, which fed the prop, still showed it.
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

it("the boosted review step names Snapchat as free next to the per-platform price", async () => {
  render(<StepReview campaign={CAMPAIGN} onFinish={() => {}} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);
  expect(await screen.findByTestId("boosted-free-platforms")).toHaveTextContent(/^Snapchat posts are free$/);
  expect(screen.getByText(/credits per platform, per post/)).toBeInTheDocument();
});
