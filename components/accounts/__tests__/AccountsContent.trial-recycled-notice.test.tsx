// @vitest-environment jsdom
/**
 * The trial_recycled notice never names a "Free plan".
 *
 * Owner, 2026-10-23: "there is no free tier, theres lite, pro and max". The
 * OAuth callbacks land on Accounts with ?notice=trial_recycled when a connected
 * account already burned a trial; the toast tells the creator to choose a plan,
 * and must never say they are on a Free plan.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("success=tiktok&notice=trial_recycled"),
}));

const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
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

import { AccountsContent } from "@/components/accounts/AccountsContent";

describe("Accounts — trial_recycled notice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve([]),
          text: () => Promise.resolve("[]"),
        } as unknown as Response),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("tells the creator to choose a plan and never says Free plan", async () => {
    render(<AccountsContent />);
    const notice = await waitFor(() => {
      const hit = toastError.mock.calls
        .map(([msg]) => String(msg))
        .find((msg) => msg.includes("previous RippleUGC account"));
      expect(hit).toBeDefined();
      return hit as string;
    });
    expect(notice).toContain("Choose Lite, Pro or Max");
    expect(notice).not.toMatch(/Free plan/i);
  });
});
