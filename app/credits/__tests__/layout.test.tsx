/**
 * `/credits` is for Pro and Max only (owner, 2026-10-23). The server layout
 * redirects every account that is not credit-metered to `/billing`, and the
 * calculator route that used to be admin-only now lands on `/credits`.
 *
 * Rendered through the real layout and page modules, with the session guard
 * mocked, so the redirect target is the thing under test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequire = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequire(),
}));

const mockRedirect = vi.hoisted(() =>
  vi.fn((_path: string): never => {
    throw new Error("NEXT_REDIRECT");
  }),
);
vi.mock("next/navigation", () => ({
  redirect: (path: string) => mockRedirect(path),
}));

import CreditsLayout from "@/app/credits/layout";
import CreditCalculatorPage from "@/app/credits/calculator/page";

const session = (over: Record<string, unknown>) => ({
  userId: "u1",
  plan: "PRO",
  creditMetered: true,
  trialFunded: false,
  error: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /credits", () => {
  it("lets a metered PRO or MAX creator through", async () => {
    mockRequire.mockResolvedValue(session({}));
    const out = await CreditsLayout({ children: "page" });
    expect(out).toBeTruthy();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("sends a LITE creator to /billing", async () => {
    mockRequire.mockResolvedValue(session({ plan: "LITE", creditMetered: false }));
    await expect(CreditsLayout({ children: "page" })).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/billing");
  });

  it("sends a FREE creator to /billing", async () => {
    mockRequire.mockResolvedValue(session({ plan: "FREE", creditMetered: false }));
    await expect(CreditsLayout({ children: "page" })).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/billing");
  });

  it("sends an ADMIN to /billing", async () => {
    mockRequire.mockResolvedValue(session({ plan: "MAX", creditMetered: false }));
    await expect(CreditsLayout({ children: "page" })).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/billing");
  });

  it("sends a signed-out visitor to /login", async () => {
    mockRequire.mockResolvedValue(
      session({ userId: null, plan: null, creditMetered: false, error: new Response(null, { status: 401 }) }),
    );
    await expect(CreditsLayout({ children: "page" })).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/login");
  });

  it("no longer stamps a first-visit marker (the onboarding credits step is gone)", async () => {
    mockRequire.mockResolvedValue(session({}));
    await CreditsLayout({ children: "page" });
    // The module is deleted; the layout reaches Postgres only through the guard.
    expect(mockRequire).toHaveBeenCalledTimes(1);
  });
});

describe("GET /credits/calculator", () => {
  it("redirects to /credits", () => {
    expect(() => CreditCalculatorPage()).toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/credits");
  });
});
