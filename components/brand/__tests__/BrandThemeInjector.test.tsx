// @vitest-environment jsdom
/**
 * Component tests for `BrandThemeInjector` — the SESSION-driven brand-portal
 * theming (mounted in app/brand/layout.tsx + app/community/layout.tsx).
 *
 * Pins the brand-login theming contract across the lib/brand-theme refactor:
 *  - BRAND sessions fetch /api/brand/settings and inject the brand CSS,
 *  - non-BRAND (creator) sessions inject NOTHING and never call the API,
 *  - `brand-colors-updated` events re-fetch so settings saves apply live,
 *  - unmount removes the injected style,
 *  - admin "Log in as" (full act-as) themes by the TARGET org's role — the
 *    raw JWT carries the ADMIN's role, so the status hook's target wins; the
 *    settings fetch resolves to the target server-side. Ending the act-as
 *    session clears the theme.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

const mockUseAdminImpersonationStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => mockUseAdminImpersonationStatus(),
}));

import { BrandThemeInjector } from "@/components/brand/BrandThemeInjector";

const styleEl = () => document.querySelector("style[data-brand-theme]");

function sessionWithRole(role: string | undefined) {
  mockUseSession.mockReturnValue({
    data: { user: { id: "u1", role } },
    status: "authenticated",
  });
}

/** No live admin act-as session (the default for every test). */
function noActAs() {
  mockUseAdminImpersonationStatus.mockReturnValue({
    impersonating: false,
    target: null,
    loading: false,
  });
}

/** A live admin act-as session whose TARGET account has the given role. */
function actingAsTarget(role: string) {
  mockUseAdminImpersonationStatus.mockReturnValue({
    impersonating: true,
    target: {
      id: "target-1",
      name: "Acme",
      email: "acme@example.com",
      image: null,
      role,
      orgType: "BRAND",
      brandName: "Acme",
      isCoachingAccount: false,
      teamMemberships: [],
    },
    loading: false,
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
  noActAs();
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

  describe("admin act-as (Log in as)", () => {
    it("injects the TARGET org's theme while acting as a BRAND account", async () => {
      // The admin's RAW JWT carries the admin's own (non-BRAND) role — the
      // act-as target's role must drive the theme instead.
      sessionWithRole("CREATOR");
      actingAsTarget("BRAND");
      const f = mockSettingsFetch({
        primary: "#ff0066",
        background: "#101820",
      });

      render(<BrandThemeInjector />);

      await waitFor(() => expect(styleEl()).toBeTruthy());
      // Same guarded endpoint a real org login uses; the server resolves the
      // EFFECTIVE (target) user, so these colors are the target org's.
      expect(f).toHaveBeenCalledWith("/api/brand/settings");
      expect(styleEl()!.textContent).toContain("--color-primary: #ff0066");
      expect(styleEl()!.textContent).toContain("--background: #101820");
    });

    it("injects NOTHING while acting as a CREATOR account", async () => {
      sessionWithRole("CREATOR");
      actingAsTarget("CREATOR");
      const f = mockSettingsFetch({ primary: "#ff0066" });

      const { container } = render(<BrandThemeInjector />);

      await new Promise((r) => setTimeout(r, 0));
      expect(f).not.toHaveBeenCalled();
      expect(styleEl()).toBeNull();
      expect(container.innerHTML).toBe("");
    });

    it("injects NOTHING while the act-as status is still resolving", async () => {
      sessionWithRole("CREATOR");
      mockUseAdminImpersonationStatus.mockReturnValue({
        impersonating: false,
        target: null,
        loading: true,
      });
      const f = mockSettingsFetch({ primary: "#ff0066" });

      render(<BrandThemeInjector />);

      await new Promise((r) => setTimeout(r, 0));
      expect(f).not.toHaveBeenCalled();
      expect(styleEl()).toBeNull();
    });

    it("clears the theme when the act-as session ends (exit restores defaults)", async () => {
      sessionWithRole("CREATOR");
      actingAsTarget("BRAND");
      mockSettingsFetch({ primary: "#ff0066", background: "#101820" });

      const { rerender } = render(<BrandThemeInjector />);
      await waitFor(() => expect(styleEl()).toBeTruthy());

      // The exit route stamps the audit row; the status hook re-resolves to
      // "not impersonating" — the injected style must disappear immediately.
      noActAs();
      rerender(<BrandThemeInjector />);
      expect(styleEl()).toBeNull();
    });

    it("does NOT delay a real BRAND login's theme on the act-as status", async () => {
      // A real org session themes from its own role even while the status
      // fetch is still pending (loading: true) — no flash of default chrome.
      sessionWithRole("BRAND");
      mockUseAdminImpersonationStatus.mockReturnValue({
        impersonating: false,
        target: null,
        loading: true,
      });
      mockSettingsFetch({ primary: "#00cc88" });

      render(<BrandThemeInjector />);

      await waitFor(() =>
        expect(styleEl()?.textContent).toContain("--color-primary: #00cc88"),
      );
    });
  });
});
