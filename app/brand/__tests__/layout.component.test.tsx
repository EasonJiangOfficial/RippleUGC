// @vitest-environment jsdom
/**
 * BrandLayout route-group guard — resilience of the admin act-as gate.
 *
 * The admin's OWN session carries no brand claims, so an admin acting-as a
 * brand is admitted SOLELY on a CONFIRMED impersonating status. The bug: when
 * that status check was UNKNOWN (cold serverless start), the old guard blanked
 * (`return null`) and redirected to /community/dashboard. These tests pin the
 * three behaviors: CONFIRMED (children / legit redirect), UNKNOWN (a
 * determinate "Verifying" / error card, NO redirect, NO children), and the
 * security invariant (no brand children on any non-confirmed state for a
 * no-access session).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { AdminImpersonationStatusState } from "@/lib/admin/use-admin-impersonation";

// --- Controllable mocks -----------------------------------------------------
let sessionState: { status: string; data: { user: unknown } | null };
let hookState: AdminImpersonationStatusState;
let pathname: string;
const push = vi.fn();
const retry = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => sessionState,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => pathname,
}));

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => hookState,
}));

// BrandThemeInjector pulls in the real impersonation hook + framer-motion —
// irrelevant to the guard decision, so stub it to a marker.
vi.mock("@/components/brand/BrandThemeInjector", () => ({
  BrandThemeInjector: () => <div data-testid="brand-theme-injector" />,
}));

import BrandLayout from "@/app/brand/layout";

// --- Fixtures ---------------------------------------------------------------
const BRAND_USER = { role: "BRAND", orgType: "BRAND" };
// The owner-admin session in the bug: no brand membership, a COMMUNITY seat —
// so sessionHasBrandAccess is false and the legit bounce is /community/dashboard.
const ADMIN_NO_BRAND = {
  role: "ADMIN",
  teamMemberships: [{ orgType: "COMMUNITY" }],
};

const TARGET = {
  id: "u-1",
  name: "Creator",
  email: "c@x.com",
  image: null,
  role: "CREATOR",
  orgType: "BRAND",
  brandName: null,
  isCoachingAccount: false,
  teamMemberships: [],
};

const hook = (
  over: Partial<AdminImpersonationStatusState>,
): AdminImpersonationStatusState => ({
  impersonating: false,
  target: null,
  loading: false,
  status: "not-impersonating",
  retry,
  ...over,
});

const authed = (user: unknown) => ({ status: "authenticated", data: { user } });

const renderLayout = () =>
  render(
    <BrandLayout>
      <div>brand-content</div>
    </BrandLayout>,
  );

beforeEach(() => {
  push.mockReset();
  retry.mockReset();
  pathname = "/brand/dashboard";
  sessionState = authed(ADMIN_NO_BRAND);
  hookState = hook({});
});

describe("BrandLayout — staff routes follow the SEAT, not the primary role", () => {
  // Same seam as the community layout and the sidebar: the guard read
  // sessionSeesStaffNav, which only knew role BRAND / coach-only, so a brand
  // OWNER whose primary role is CREATOR was ejected from /brand/team.
  it("brand OWNER whose primary role is CREATOR stays on /brand/team", async () => {
    pathname = "/brand/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships: [{ orgType: "BRAND", role: "OWNER" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    expect(screen.getByText("brand-content")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 0));
    expect(push).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  // 2026-08-18: owners and managers became ONE visibility group, so a manager
  // key now applies to the owner too. This is the owner's own instruction
  // ("include owners what they see with managers, they should be grouped").
  // Before that, the test above hid `staff:manager:team` and still expected the
  // owner to stay, which is exactly the behaviour that is no longer true.
  it("brand OWNER is now subject to the manager key, and is redirected", async () => {
    pathname = "/brand/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships: [{ orgType: "BRAND", role: "OWNER" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: ["staff:manager:team"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    await new Promise((r) => setTimeout(r, 0));
    expect(push).toHaveBeenCalledWith("/brand/dashboard");
    vi.unstubAllGlobals();
  });

  it("creator-primary EDITOR seat on /brand/team with Team hidden → redirects", async () => {
    pathname = "/brand/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships: [{ orgType: "BRAND", role: "EDITOR" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: ["staff:editor:team"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/brand/dashboard"));
    vi.unstubAllGlobals();
  });
});

describe("BrandLayout — admin act-as gate resilience", () => {
  // (6) UNKNOWN (loading) for an admin mid-check → Verifying, no redirect, no children.
  it("admin w/o brand access + UNKNOWN(loading) → Verifying screen, no redirect, no children", () => {
    sessionState = authed(ADMIN_NO_BRAND);
    hookState = hook({ status: "loading", loading: true });

    renderLayout();

    expect(screen.getByText("Verifying access…")).toBeInTheDocument();
    expect(screen.queryByText("brand-content")).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  // (7) Terminal error → error card with a working Retry, no redirect, no children.
  it("admin w/o brand access + terminal error → error card + Retry, no redirect, no children", () => {
    sessionState = authed(ADMIN_NO_BRAND);
    hookState = hook({ status: "error" });

    renderLayout();

    expect(screen.getByText("Couldn't verify access")).toBeInTheDocument();
    expect(screen.queryByText("brand-content")).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retryBtn);
    expect(retry).toHaveBeenCalledTimes(1);

    // A route back to admin is offered (no auto-redirect).
    expect(screen.getByRole("link", { name: "Back to admin" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  // (8) CONFIRMED not-impersonating + no access → the legit bounce (regression).
  it("admin w/o brand access + confirmed not-impersonating → redirects to /community/dashboard, no children", () => {
    sessionState = authed(ADMIN_NO_BRAND);
    hookState = hook({ status: "not-impersonating" });

    renderLayout();

    expect(push).toHaveBeenCalledWith("/community/dashboard");
    expect(screen.queryByText("brand-content")).not.toBeInTheDocument();
  });

  // (9) CONFIRMED impersonating → children render (regression).
  it("admin + confirmed impersonating → renders children, no redirect", () => {
    sessionState = authed(ADMIN_NO_BRAND);
    hookState = hook({ status: "impersonating", impersonating: true, target: TARGET });

    renderLayout();

    expect(screen.getByText("brand-content")).toBeInTheDocument();
    expect(screen.getByTestId("brand-theme-injector")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  // (10) A real brand user is unaffected by hook state — children even on error.
  it("brand user (session-carried access) → children render even when the status endpoint errors", () => {
    sessionState = authed(BRAND_USER);
    hookState = hook({ status: "error" });

    renderLayout();

    expect(screen.getByText("brand-content")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  // (11) SECURITY: no brand children for a no-access session on EITHER
  // non-confirmed state (loading or error).
  it("security: no-access session never renders brand children while UNKNOWN or errored", () => {
    for (const status of ["loading", "error"] as const) {
      push.mockReset();
      sessionState = authed(ADMIN_NO_BRAND);
      hookState = hook({ status, loading: status === "loading" });

      const { unmount } = renderLayout();
      expect(screen.queryByText("brand-content")).not.toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
      unmount();
    }
  });
});
