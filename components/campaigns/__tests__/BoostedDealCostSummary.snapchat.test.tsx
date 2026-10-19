// @vitest-environment jsdom
// CHIP: the free-platform chip names Snapchat only for a deal that has a
// Snapchat account, as "Snapchat: Free".
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("@/components/credits/use-credit-balance", async importOriginal => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
  useCreditBalance: () => ({ balance: { metered: true, plan: "PRO" }, loading: false, failed: false, reload: async () => {} }),
}));
import { BoostedDealCostSummary } from "../BoostedDealCostSummary";

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("a deal with a Snapchat account shows 'Snapchat: Free'", () => {
  render(<BoostedDealCostSummary platforms={["INSTAGRAM", "SNAPCHAT", "SNAPCHAT"]} />);
  expect(screen.getByTestId("boosted-free-platforms")).toHaveTextContent(/^Snapchat: Free$/);
});

it.each([[["INSTAGRAM", "TIKTOK"]], [[]], [undefined]])("a deal without one (%j) shows no free chip", platforms => {
  render(<BoostedDealCostSummary platforms={platforms} />);
  expect(screen.getByText(/credits per platform, per post/)).toBeInTheDocument();
  expect(screen.queryByTestId("boosted-free-platforms")).toBeNull();
  expect(screen.queryByText(/Snapchat/)).toBeNull();
});
