// @vitest-environment jsdom
/**
 * Component tests for the brand/community onboarding tour
 * (app/onboarding/brand/page.tsx) "Skip for now" behavior + the normal
 * finish path.
 *
 * Asserts:
 *  - the top-bar skip control renders inside chrome that carries the
 *    driver.js pointer-events escape class, and persists completion via
 *    PATCH /api/user/onboarding-complete then routes home
 *  - BRAND org accounts land on /brand/dashboard; COMMUNITY org accounts
 *    (role=BRAND, orgType=COMMUNITY — they share this tour) land directly
 *    on /community/dashboard
 *  - the driver popover injection works here too
 *  - REGRESSION: completing the tour normally (Next Section × 5 →
 *    Finish Tour) still hits the same endpoint and routes home unchanged
 *
 * driver.js is mocked (no real overlay in jsdom).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockPush = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

const driverConfigs = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("driver.js", () => ({
  driver: (config: Record<string, unknown>) => {
    driverConfigs.push(config);
    return {
      drive: vi.fn(),
      destroy: vi.fn(),
      isLastStep: vi.fn(() => false),
      moveNext: vi.fn(),
      movePrevious: vi.fn(),
    };
  },
}));

import BrandOnboardingPage from "@/app/onboarding/brand/page";
import { POPOVER_SKIP_CLASS } from "@/lib/onboarding/popover-skip";

const fetchMock = vi.fn();

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function setSession(orgType: "BRAND" | "COMMUNITY") {
  mockUseSession.mockReturnValue({
    data: { user: { id: "org-1", role: "BRAND", orgType } },
    status: "authenticated",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  driverConfigs.length = 0;
  window.localStorage.clear();
  global.fetch = fetchMock as unknown as typeof fetch;
  // Profile check on mount (role gate) + completion PATCH. Community org
  // accounts are role=BRAND too, so the profile gate admits them.
  fetchMock.mockImplementation(async (url: string) => {
    if (typeof url === "string" && url.includes("/api/user/profile")) {
      return okJson({ role: "BRAND" });
    }
    return okJson({ success: true });
  });
  setSession("BRAND");
});

function onboardingCompleteCalls() {
  return fetchMock.mock.calls.filter(
    (c) =>
      typeof c[0] === "string" &&
      c[0].includes("/api/user/onboarding-complete") &&
      (c[1] as RequestInit | undefined)?.method === "PATCH",
  );
}

describe("brand onboarding — Skip for now", () => {
  it("renders the top-bar skip control inside pointer-events-escaped chrome", () => {
    render(<BrandOnboardingPage />);
    const skip = screen.getByRole("button", { name: /skip for now/i });
    expect(skip).toBeInTheDocument();
    expect(skip.closest(".onboarding-skip-chrome")).not.toBeNull();
  });

  it("skip persists completion and routes a BRAND org to /brand/dashboard", async () => {
    const user = userEvent.setup();
    render(<BrandOnboardingPage />);

    await user.click(screen.getByRole("button", { name: /skip for now/i }));

    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/brand/dashboard"),
    );
  });

  it("skip routes a COMMUNITY org account straight to /community/dashboard", async () => {
    setSession("COMMUNITY");
    const user = userEvent.setup();
    render(<BrandOnboardingPage />);

    await user.click(screen.getByRole("button", { name: /skip for now/i }));

    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/community/dashboard"),
    );
    expect(mockPush).not.toHaveBeenCalledWith("/brand/dashboard");
  });

  it("injects a working Skip for now button into every driver popover", async () => {
    render(<BrandOnboardingPage />);

    await waitFor(() => expect(driverConfigs.length).toBeGreaterThan(0), {
      timeout: 3000,
    });
    const config = driverConfigs[0] as {
      onPopoverRender?: (popover: { footerButtons: HTMLElement }) => void;
    };
    expect(typeof config.onPopoverRender).toBe("function");

    // Detached on purpose — RTL queries in later tests must not see it.
    const footerButtons = document.createElement("div");
    config.onPopoverRender!({ footerButtons });

    const injected = footerButtons.querySelector(
      `.${POPOVER_SKIP_CLASS}`,
    ) as HTMLButtonElement;
    expect(injected).toBeTruthy();

    injected.click();
    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/brand/dashboard"),
    );
  });
});

describe("brand onboarding — normal completion regression", () => {
  it("Next Section × 5 then Finish Tour persists completion and routes home", async () => {
    const user = userEvent.setup();
    render(<BrandOnboardingPage />);

    // Walk all 6 phases via the bottom nav (independent of driver popovers).
    for (let i = 0; i < 5; i++) {
      await user.click(screen.getByRole("button", { name: /next section/i }));
    }
    await user.click(screen.getByRole("button", { name: /finish tour/i }));

    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/brand/dashboard"),
    );
  });
});
