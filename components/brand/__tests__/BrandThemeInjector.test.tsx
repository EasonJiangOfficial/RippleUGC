// @vitest-environment jsdom
/**
 * Component tests for `BrandThemeInjector` — the SESSION-driven brand-portal
 * theming (mounted in app/brand/layout.tsx + app/community/layout.tsx).
 *
 * Pins the brand-login theming contract across the lib/brand-theme refactor:
 *  - BRAND sessions fetch /api/brand/settings and inject the brand CSS,
 *  - non-BRAND (creator) sessions inject NOTHING and never call the API,
 *  - `brand-colors-updated` events re-fetch so settings saves apply live,
 *  - unmount removes the injected style.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";

const styleEl = () => document.querySelector("style[data-brand-theme]");

function sessionWithRole(role: string | undefined) {
  mockUseSession.mockReturnValue({
    data: { user: { id: "u1", role } },
    status: "authenticated",
  });
}

function mockSettingsFetch(brandColors: unknown) {
  const f = vi.fn(() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ brandColors }),
    } as Response),
  );
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BrandThemeInjector", () => {
  it("injects the brand theme for a BRAND session", async () => {
    sessionWithRole("BRAND");
    const f = mockSettingsFetch({ primary: "#ff0066", background: "#101820" });

    render(<BrandThemeInjector />);

    await waitFor(() => expect(styleEl()).toBeTruthy());
    expect(f).toHaveBeenCalledWith("/api/brand/settings");
    expect(styleEl()!.textContent).toContain("--color-primary: #ff0066");
    expect(styleEl()!.textContent).toContain("--background: #101820");
  });

  it("injects NOTHING for a creator session and never calls the settings API", async () => {
    sessionWithRole("CREATOR");
    const f = mockSettingsFetch({ primary: "#ff0066" });

    const { container } = render(<BrandThemeInjector />);

    // Effect flush: give any (wrong) fetch a chance to fire.
    await new Promise((r) => setTimeout(r, 0));
    expect(f).not.toHaveBeenCalled();
    expect(styleEl()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("injects NOTHING when the brand has no stored colors", async () => {
    sessionWithRole("BRAND");
    const f = mockSettingsFetch(null);

    render(<BrandThemeInjector />);

    await waitFor(() => expect(f).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(styleEl()).toBeNull();
  });

  it("re-fetches on the brand-colors-updated event (live settings saves)", async () => {
    sessionWithRole("BRAND");
    const f = vi.fn();
    f.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ brandColors: { primary: "#ff0066" } }),
    } as Response).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ brandColors: { primary: "#00cc88" } }),
    } as Response);
    vi.stubGlobal("fetch", f);

    render(<BrandThemeInjector />);
    await waitFor(() =>
      expect(styleEl()?.textContent).toContain("--color-primary: #ff0066"),
    );

    window.dispatchEvent(new Event("brand-colors-updated"));
    await waitFor(() =>
      expect(styleEl()?.textContent).toContain("--color-primary: #00cc88"),
    );
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("removes the injected style on unmount", async () => {
    sessionWithRole("BRAND");
    mockSettingsFetch({ primary: "#ff0066" });

    const { unmount } = render(<BrandThemeInjector />);
    await waitFor(() => expect(styleEl()).toBeTruthy());

    unmount();
    expect(styleEl()).toBeNull();
  });
});
