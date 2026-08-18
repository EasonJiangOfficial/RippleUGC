import React from "react";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";

vi.mock("@/lib/creator/require-onboarding-nav", () => ({
  redirectIfCreatorNavLocked: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/editor/require-lite-editing", () => ({
  redirectIfLiteEditingLocked: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/feature-flags", () => ({
  SAPIENT_FEEDBACK_ENABLED: true,
}));

vi.mock("@/components/sapient/VideoFeedback", () => ({
  VideoFeedback: () => null,
}));

describe("gated creator layouts call redirectIfCreatorNavLocked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("/tools layout", async () => {
    const { default: Layout } = await import("@/app/tools/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/tools");
  });

  it("/finances layout", async () => {
    const { default: Layout } = await import("@/app/finances/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/finances");
  });

  // /accounts had a gated layout until the Auto Poster redesign deleted the
  // ROUTE (D5). The case is INVERTED rather than dropped, because "the gate
  // vanished" and "the surface vanished" look identical from a missing test.
  //
  // The gate did not vanish: it moved to the modal that replaced the page —
  // components/posts/AccountsModal.tsx checks the SAME NAV_RULES entry via
  // `isNavUnlocked(ACCOUNTS_SURFACE_PATH, …)`. That is an honest equivalent
  // because the layout gate was onboarding SEQUENCING, not authorization:
  // app/api/accounts/route.ts's `requireSession()` is the real boundary and it
  // is untouched. See lib/creator/__tests__/onboarding-roadmap-shared.test.ts
  // for the rule itself.
  it("/accounts has no layout to gate — the route is gone", () => {
    // Asserted off DISK rather than via a dynamic import: `@/app/accounts/*`
    // no longer resolves, so an import expression is a COMPILE error here, not
    // a runtime rejection the test could catch.
    const accountsDir = path.join(__dirname, "..", "accounts");
    expect(existsSync(path.join(accountsDir, "layout.tsx"))).toBe(false);
    expect(existsSync(path.join(accountsDir, "page.tsx"))).toBe(false);
  });

  it("/inspiration layout", async () => {
    const { default: Layout } = await import("@/app/inspiration/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/inspiration");
  });

  it("/dashboard/portfolio layout", async () => {
    const { default: Layout } = await import("@/app/dashboard/portfolio/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/dashboard/portfolio");
  });

  it("/referrals layout", async () => {
    const { default: Layout } = await import("@/app/(dashboard)/referrals/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/referrals");
  });

  it("/auto-edit layout blocks Lite via redirectIfLiteEditingLocked", async () => {
    const { default: Layout } = await import("@/app/auto-edit/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfLiteEditingLocked).toHaveBeenCalledTimes(1);
  });

  it("/editing page runs the Lite lock before the planner redirect", async () => {
    const { default: Page } = await import("@/app/editing/page");
    let caught: unknown;
    try {
      await Page();
    } catch (e) {
      caught = e;
    }
    expect(redirectIfLiteEditingLocked).toHaveBeenCalledTimes(1);
    expect(caught).toBeTruthy();
    expect(String((caught as { digest?: string })?.digest ?? caught)).toMatch(
      /posts\/create|NEXT_REDIRECT/,
    );
  });

  it("/video-feedback page is DISABLED (UI cleanup batch 2): it redirects to /posts/create and no longer runs the nav-lock gate", async () => {
    const { default: Page } = await import("@/app/video-feedback/page");
    // next/navigation redirect() throws a NEXT_REDIRECT error whose digest
    // carries the target URL — that IS the redirect happening.
    let caught: unknown;
    try {
      await Page();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(String((caught as { digest?: string })?.digest)).toContain(
      "/posts/create",
    );
    expect(redirectIfCreatorNavLocked).not.toHaveBeenCalled();
  });
});
