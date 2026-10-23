import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connection } from "next/server";
import { isPostingPaused } from "@/lib/posting/maintenance";
import RootLayout from "@/app/layout";

vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("next/font/google", () => ({
  Inter: () => ({ variable: "--font-inter" }),
  JetBrains_Mono: () => ({ variable: "--font-mono" }),
}));
vi.mock("next/font/local", () => ({ default: () => ({ variable: "--font-local" }) }));
vi.mock("@/components/providers/AuthProvider", () => ({ AuthProvider: "auth-provider" }));
vi.mock("@/components/layout/AppLayout", () => ({ AppLayout: "app-layout" }));
vi.mock("@/lib/posting/maintenance", () => ({ isPostingPaused: vi.fn(() => false) }));
vi.mock("@/lib/posting/platform-degraded", () => ({ isPlatformDegraded: () => false }));
vi.mock("@/components/PostingPausedGate", () => ({ PostingPausedProvider: "posting-provider" }));
vi.mock("@/lib/theme-context", () => ({ ThemeProvider: "theme-provider" }));
vi.mock("@/components/providers/MotionProvider", () => ({ MotionProvider: "motion-provider" }));
vi.mock("@vercel/analytics/next", () => ({ Analytics: "analytics" }));
vi.mock("@vercel/speed-insights/next", () => ({ SpeedInsights: "speed-insights" }));
vi.mock("@/app/globals.css", () => ({}));

describe("root layout request-time rendering for nonce-based CSP", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("React", React);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("waits for an incoming request before constructing any page shell", async () => {
    let requestArrived!: () => void;
    vi.mocked(connection).mockReturnValue(new Promise<void>((resolve) => {
      requestArrived = resolve;
    }));

    let rendered = false;
    const pendingLayout = RootLayout({ children: "editor dashboard" }).then((tree) => {
      rendered = true;
      return tree;
    });

    // A fire-and-forget connection() call would still prerender nonce-less
    // scripts. The whole document must wait, including the shared shell.
    await Promise.resolve();
    expect(connection).toHaveBeenCalledTimes(1);
    expect(rendered).toBe(false);
    expect(isPostingPaused).not.toHaveBeenCalled();

    requestArrived();
    const tree = await pendingLayout;
    expect(tree.type).toBe("html");
    expect(isPostingPaused).toHaveBeenCalled();
    expect(rendered).toBe(true);
  });

  it("does not swallow Next's prerender bailout and emit a static shell", async () => {
    const bailout = new Error("prerender request boundary");
    vi.mocked(connection).mockRejectedValue(bailout);

    await expect(RootLayout({ children: "login" })).rejects.toBe(bailout);
    expect(isPostingPaused).not.toHaveBeenCalled();
  });
});
