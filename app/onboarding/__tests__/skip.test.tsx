// @vitest-environment jsdom
/**
 * Component tests for the creator onboarding tour (app/onboarding/page.tsx)
 * "Skip for now" behavior.
 *
 * Asserts:
 *  - the persistent chrome skip pill renders (with the driver.js
 *    pointer-events escape class) and, on click, persists completion via
 *    PATCH /api/user/onboarding-complete then routes to the creator home
 *  - every driver.js popover gets a "Skip for now" button injected via
 *    onPopoverRender, and clicking it ends onboarding the same way
 *  - the pending brand-invite handoff still wins the routing (skip → accept
 *    invite → /campaigns), a regression for the pre-existing invite flow
 *
 * driver.js is mocked (no real overlay in jsdom) — the captured config is
 * invoked directly to exercise onPopoverRender.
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

/** Captured driver() configs — the page recreates the driver per phase. */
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

import OnboardingPage from "@/app/onboarding/page";
import { POPOVER_SKIP_CLASS } from "@/lib/onboarding/popover-skip";

const fetchMock = vi.fn();

function okJson(body: unknown = { success: true }) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  driverConfigs.length = 0;
  window.localStorage.clear();
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockResolvedValue(okJson());
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR" } },
    status: "authenticated",
  });
});

/** The PATCH call that persists onboarding completion server-side. */
function onboardingCompleteCalls() {
  return fetchMock.mock.calls.filter(
    (c) =>
      typeof c[0] === "string" &&
      c[0].includes("/api/user/onboarding-complete") &&
      (c[1] as RequestInit | undefined)?.method === "PATCH",
  );
}

describe("creator onboarding — Skip for now", () => {
  it("renders the persistent skip pill with the driver pointer-events escape class", () => {
    render(<OnboardingPage />);
    const skip = screen.getByRole("button", { name: /skip for now/i });
    expect(skip).toBeInTheDocument();
    expect(skip.className).toContain("onboarding-skip-chrome");
  });

  it("chrome skip persists completion and routes to the creator dashboard", async () => {
    const user = userEvent.setup();
    render(<OnboardingPage />);

    await user.click(screen.getByRole("button", { name: /skip for now/i }));

    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("injects a working Skip for now button into every driver popover", async () => {
    render(<OnboardingPage />);

    // The page arms driver.js ~500ms after mount.
    await waitFor(() => expect(driverConfigs.length).toBeGreaterThan(0), {
      timeout: 3000,
    });
    const config = driverConfigs[0] as {
      onPopoverRender?: (popover: { footerButtons: HTMLElement }) => void;
    };
    expect(typeof config.onPopoverRender).toBe("function");

    // Simulate driver rendering a step popover. Kept DETACHED from
    // document.body so RTL queries in later tests never see it (click
    // listeners fire on detached nodes just fine).
    const footerButtons = document.createElement("div");
    config.onPopoverRender!({ footerButtons });

    const injected = footerButtons.querySelector(
      `.${POPOVER_SKIP_CLASS}`,
    ) as HTMLButtonElement;
    expect(injected).toBeTruthy();
    expect(injected.textContent).toBe("Skip for now");

    injected.click();
    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("skip still honors a pending brand invite (accept + /campaigns)", async () => {
    window.localStorage.setItem("pendingBrandInviteToken", "tok-123");
    const user = userEvent.setup();
    render(<OnboardingPage />);

    await user.click(screen.getByRole("button", { name: /skip for now/i }));

    await waitFor(() => expect(onboardingCompleteCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0] === "/api/invites/tok-123/accept" &&
            (c[1] as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/campaigns"));
    expect(mockPush).not.toHaveBeenCalledWith("/dashboard");
  });
});
