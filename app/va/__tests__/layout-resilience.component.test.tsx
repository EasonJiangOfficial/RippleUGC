// @vitest-environment jsdom
/**
 * VaLayout route-group guard — resilience of the admin act-as gate.
 *
 * VaLayout already imported `useAdminImpersonationStatus` (the hook PR #770
 * hardened to be three-valued: loading / impersonating / not-impersonating /
 * error) but discarded the `status`/`retry` fields and only read the
 * `impersonating`/`loading` booleans. That flattening re-introduced the exact
 * bug #770 fixed at the CONSUMPTION site: on a terminal "error" (retries
 * exhausted), `loading` is false and `impersonating` is false, which the old
 * code treated identically to a CONFIRMED "not-impersonating" — bouncing a
 * real admin mid-impersonation to /dashboard on a transient blip.
 *
 * These tests pin: CONFIRMED (children / legit redirect), UNKNOWN (a
 * determinate "Verifying" / error card, NO redirect, NO children), and the
 * security invariant (no VA children on any non-confirmed state for a
 * no-access session). Session-carried VA access is unaffected by the act-as
 * hook entirely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { AdminImpersonationStatusState } from "@/lib/admin/use-admin-impersonation";

let sessionState: { status: string; data: { user: unknown } | null };
let hookState: AdminImpersonationStatusState;
const replace = vi.fn();
const retry = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: () => sessionState,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

// No seat preview in these cases. Stubbed rather than left to a real fetch:
// the hook resolves asynchronously, and the guard deliberately WAITS on an
// unresolved answer (bouncing on "we don't know yet" is the blank/bounce bug),
// so an unstubbed hook would hold every one of these at the wait screen.
vi.mock("@/lib/org/use-preview-role", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    usePreviewRoleStatus: () => ({
      previewing: false,
      role: null,
      status: "not-previewing" as const,
      retry: vi.fn(),
    }),
  };
});

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => hookState,
}));

// WorkspaceShell pulls in real nav/assignee-list fetching — irrelevant to the
// guard decision, so stub it to just render its children.
vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="workspace-shell">{children}</div>
  ),
}));

import VaLayout from "@/app/va/layout";

// Real, un-mocked lib/va/session — the VA-ness rule is exercised for real.
const VA_USER = { role: "CREATOR", teamMemberships: [{ role: "VA" }] };
// The admin session in the incident: no VA membership, so the legit bounce
// (on a CONFIRMED not-impersonating) is /dashboard.
const ADMIN_NO_VA = { role: "ADMIN", teamMemberships: [] };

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
    <VaLayout>
      <div>va-content</div>
    </VaLayout>,
  );

beforeEach(() => {
  replace.mockReset();
  retry.mockReset();
  sessionState = authed(ADMIN_NO_VA);
  hookState = hook({});
});

describe("VaLayout — admin act-as gate resilience", () => {
  it("unauthenticated → redirects to /login, no children", () => {
    sessionState = { status: "unauthenticated", data: null };
    hookState = hook({});

    renderLayout();

    expect(replace).toHaveBeenCalledWith("/login");
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
  });

  it("session status loading → Verifying screen, no redirect, no children", () => {
    sessionState = { status: "loading", data: null };
    hookState = hook({});

    renderLayout();

    expect(screen.getByText("Verifying access…")).toBeInTheDocument();
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("admin w/o VA access + UNKNOWN(loading) → Verifying screen, no redirect, no children", () => {
    sessionState = authed(ADMIN_NO_VA);
    hookState = hook({ status: "loading", loading: true });

    renderLayout();

    expect(screen.getByText("Verifying access…")).toBeInTheDocument();
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("admin w/o VA access + terminal error → error card + Retry, no redirect, no children", () => {
    sessionState = authed(ADMIN_NO_VA);
    hookState = hook({ status: "error" });

    renderLayout();

    expect(screen.getByText("Couldn't verify access")).toBeInTheDocument();
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();

    const retryBtn = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retryBtn);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Back to admin" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  it("admin w/o VA access + confirmed not-impersonating → redirects to /dashboard, no children (regression)", () => {
    sessionState = authed(ADMIN_NO_VA);
    hookState = hook({ status: "not-impersonating" });

    renderLayout();

    expect(replace).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
  });

  it("admin + confirmed impersonating → renders children, no redirect (regression)", () => {
    sessionState = authed(ADMIN_NO_VA);
    hookState = hook({ status: "impersonating", impersonating: true, target: TARGET });

    renderLayout();

    expect(screen.getByText("va-content")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("VA user (session-carried access) → children render even when the status endpoint errors", () => {
    sessionState = authed(VA_USER);
    hookState = hook({ status: "error" });

    renderLayout();

    expect(screen.getByText("va-content")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("VA user (session-carried access) → children render even while the status check is still loading", () => {
    sessionState = authed(VA_USER);
    hookState = hook({ status: "loading", loading: true });

    renderLayout();

    expect(screen.getByText("va-content")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("security: no-access session never renders VA children while UNKNOWN or errored", () => {
    for (const status of ["loading", "error"] as const) {
      replace.mockReset();
      sessionState = authed(ADMIN_NO_VA);
      hookState = hook({ status, loading: status === "loading" });

      const { unmount } = renderLayout();
      expect(screen.queryByText("va-content")).not.toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
      unmount();
    }
  });
});
