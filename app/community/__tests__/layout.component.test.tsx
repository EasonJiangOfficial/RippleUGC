// @vitest-environment jsdom
/**
 * CommunityLayout route-group guard — same admin act-as resilience fix as the
 * brand layout (an admin acting-as a community carries no community claims and
 * is admitted solely on a CONFIRMED impersonating status). Adds the
 * community-specific /community/login public-route exemption (Bugbot #211).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { AdminImpersonationStatusState } from "@/lib/admin/use-admin-impersonation";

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

vi.mock("@/components/brand/BrandThemeInjector", () => ({
  BrandThemeInjector: () => <div data-testid="brand-theme-injector" />,
}));

import CommunityLayout from "@/app/community/layout";

const COMMUNITY_USER = { role: "BRAND", orgType: "COMMUNITY" };
// Admin with a BRAND seat but no community access → legit bounce is /dashboard.
const ADMIN_NO_COMMUNITY = {
  role: "ADMIN",
  teamMemberships: [{ orgType: "BRAND" }],
};

const TARGET = {
  id: "u-2",
  name: "Creator",
  email: "c@x.com",
  image: null,
  role: "CREATOR",
  orgType: "COMMUNITY",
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
    <CommunityLayout>
      <div>community-content</div>
    </CommunityLayout>,
  );

beforeEach(() => {
  push.mockReset();
  retry.mockReset();
  pathname = "/community/dashboard";
  sessionState = authed(ADMIN_NO_COMMUNITY);
  hookState = hook({});
});

describe("CommunityLayout — admin act-as gate resilience", () => {
  it("admin w/o community access + UNKNOWN(loading) → Verifying, no redirect, no children", () => {
    hookState = hook({ status: "loading", loading: true });
    renderLayout();
    expect(screen.getByText("Verifying access…")).toBeInTheDocument();
    expect(screen.queryByText("community-content")).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("admin w/o community access + terminal error → error card + Retry, no redirect, no children", () => {
    hookState = hook({ status: "error" });
    renderLayout();
    expect(screen.getByText("Couldn't verify access")).toBeInTheDocument();
    expect(screen.queryByText("community-content")).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("admin w/o community access + confirmed not-impersonating → redirects to /dashboard, no children", () => {
    hookState = hook({ status: "not-impersonating" });
    renderLayout();
    expect(push).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByText("community-content")).not.toBeInTheDocument();
  });

  it("admin + confirmed impersonating → renders children, no redirect", () => {
    hookState = hook({ status: "impersonating", impersonating: true, target: TARGET });
    renderLayout();
    expect(screen.getByText("community-content")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("community user (session-carried access) → children even when the status endpoint errors", () => {
    sessionState = authed(COMMUNITY_USER);
    hookState = hook({ status: "error" });
    renderLayout();
    expect(screen.getByText("community-content")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  // Community-specific: /community/login renders for anyone (even unauth),
  // unaffected by the act-as gate. Regression for Bugbot #211.
  it("coach-only staff on /community/team with Team hidden → redirects to dashboard", async () => {
    pathname = "/community/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: true,
      teamMemberships: [{ orgType: "COMMUNITY", role: "MANAGER" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: ["team"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    expect(screen.getByText("community-content")).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(push).toHaveBeenCalledWith("/community/dashboard"),
    );
    vi.unstubAllGlobals();
  });

  // 2026-08-18 report: "im trying to find editors or team page but I cant from
  // owner side". The guard asked sessionSeesStaffNav, which read the primary
  // role only — so a community OWNER whose role is CREATOR was ejected from
  // /community/team even by direct URL. It now reads the SEAT.
  it("community OWNER whose primary role is CREATOR stays on /community/team", async () => {
    pathname = "/community/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships: [{ orgType: "COMMUNITY", role: "OWNER" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: ["staff:manager:team"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    expect(screen.getByText("community-content")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 0));
    expect(push).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  // The widened guard: a creator holding a real EDITOR seat is NOT a
  // coach-only account, so the old isCoachOnlyStaff condition skipped the
  // hidden-key check for them entirely once they could reach the route.
  it("creator-primary EDITOR seat on /community/team with Team hidden → redirects", async () => {
    pathname = "/community/team";
    sessionState = authed({
      role: "CREATOR",
      isCoachingAccount: false,
      teamMemberships: [{ orgType: "COMMUNITY", role: "EDITOR" }],
    });
    hookState = hook({ status: "not-impersonating" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ hiddenNavItems: ["staff:editor:team"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLayout();
    await vi.waitFor(() =>
      expect(push).toHaveBeenCalledWith("/community/dashboard"),
    );
    vi.unstubAllGlobals();
  });

  it("/community/login is public → renders children even unauthenticated, no redirect", () => {
    pathname = "/community/login";
    sessionState = { status: "unauthenticated", data: null };
    hookState = hook({ status: "error" });
    renderLayout();
    expect(screen.getByText("community-content")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});
