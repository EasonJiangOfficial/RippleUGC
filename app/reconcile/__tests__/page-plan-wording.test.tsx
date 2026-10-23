// @vitest-environment jsdom
/**
 * The downgrade chooser never names FREE as a plan.
 *
 * Owner, 2026-10-23: "there is no free tier, theres lite, pro and max". FREE is
 * the lapsed-trial terminal state (lib/plan-tiers.ts), so a FREE creator held on
 * /reconcile reads trial-ended wording, never "You're now on Free". A paid tier
 * keeps its branded label.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const Stub = ReactMod.forwardRef(
    ({ children }: Record<string, unknown>, ref: unknown) =>
      ReactMod.createElement("div", { ref }, children as React.ReactNode),
  );
  return {
    motion: new Proxy({}, { get: () => Stub }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import ReconcilePage from "../page";

function campaign(id: string) {
  return {
    id,
    name: `Deal ${id}`,
    color: "#000000",
    description: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    accountCount: 0,
    accounts: [],
    postCount: 0,
    lastPostAt: null,
  };
}

function stubReconcile(plan: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            needsReconcile: true,
            plan,
            campaignLimit: 1,
            activeCount: 2,
            mustArchive: 1,
            campaigns: [campaign("a"), campaign("b")],
          }),
      } as unknown as Response),
    ),
  );
}

describe("/reconcile plan wording", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("a FREE creator reads trial-ended wording and never the word Free", async () => {
    stubReconcile("FREE");
    render(<ReconcilePage />);
    expect(
      await screen.findByText(/Your trial has ended\. Choose Lite, Pro or Max to add UGC deals\./),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bFree\b/);
    expect(document.body.textContent).not.toMatch(/You.re now on/);
  });

  it("a paid tier still reads its branded label", async () => {
    stubReconcile("PRO");
    render(<ReconcilePage />);
    expect(await screen.findByText("Creator Pro")).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/You.re now on Creator Pro/);
  });
});
