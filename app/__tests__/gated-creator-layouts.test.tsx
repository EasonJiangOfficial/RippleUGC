import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

vi.mock("@/lib/creator/require-onboarding-nav", () => ({
  redirectIfCreatorNavLocked: vi.fn().mockResolvedValue(undefined),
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

  it("/accounts layout", async () => {
    const { default: Layout } = await import("@/app/accounts/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/accounts");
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

  it("/video-feedback page", async () => {
    const { default: Page } = await import("@/app/video-feedback/page");
    await Page();
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/video-feedback");
  });

  it("/dashboard/feedback layout", async () => {
    const { default: Layout } = await import("@/app/dashboard/feedback/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/dashboard/feedback");
  });
});
