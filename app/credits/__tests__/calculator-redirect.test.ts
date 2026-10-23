import { describe, expect, it, vi, beforeEach } from "vitest";

const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }),
}));
vi.mock("next/navigation", () => ({ redirect }));

import LegacyCalculator from "@/app/credits/calculator/page";

// 2026-10-23: the credit calculator is gone (owner: credits are packs for
// Pro and Max). The old URL lands on /credits for everyone; the credits
// layout then sends a non-metered account on to /billing.
describe("old credit calculator URL", () => {
  beforeEach(() => vi.clearAllMocks());

  it("redirects to /credits", () => {
    expect(() => LegacyCalculator()).toThrow("redirect:/credits");
  });
});
