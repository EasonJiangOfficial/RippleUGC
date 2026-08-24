// @vitest-environment jsdom
/**
 * VaLayout admits an org OWNER who is previewing one of their VA seats.
 *
 * The owner carries NO VA team-membership claim and is not an admin acting-as,
 * so before this the layout bounced them to /dashboard the moment middleware
 * let them through: the preview started, the banner appeared, and the VA
 * workspace never rendered. That is the "view-as is super inaccurate" report.
 *
 * The role filter is the security-relevant half — an EDITOR preview must NOT
 * open the VA workspace. (Data access is a separate, server-side boundary:
 * lib/org/preview-role-session.ts + lib/va/auth.ts. This layout is UI only.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PreviewRoleStatusState } from "@/lib/org/use-preview-role";
import type { AdminImpersonationStatusState } from "@/lib/admin/use-admin-impersonation";

let sessionState: { status: string; data: { user: unknown } | null };
let previewState: PreviewRoleStatusState;
const replace = vi.fn();

vi.mock("next-auth/react", () => ({ useSession: () => sessionState }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

vi.mock("@/lib/org/use-preview-role", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, usePreviewRoleStatus: () => previewState };
});

// Confirmed NOT acting-as: without the preview this session bounces. That is
// what makes the preview the thing under test.
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: (): AdminImpersonationStatusState => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="workspace-shell">{children}</div>
  ),
}));

import VaLayout from "@/app/va/layout";

/** A brand/community OWNER: role BRAND, and no VA seat of their own. */
const ORG_OWNER = { role: "BRAND", teamMemberships: [] };

const preview = (
  over: Partial<PreviewRoleStatusState>,
): PreviewRoleStatusState => ({
  previewing: false,
  role: null,
  status: "not-previewing",
  retry: vi.fn(),
  ...over,
});

const renderLayout = () =>
  render(
    <VaLayout>
      <div>va-content</div>
    </VaLayout>,
  );

beforeEach(() => {
  replace.mockReset();
  sessionState = { status: "authenticated", data: { user: ORG_OWNER } };
  previewState = preview({});
});

describe("VaLayout — team-member seat preview", () => {
  it("renders the VA workspace for a CONFIRMED VA preview, no redirect", async () => {
    previewState = preview({
      previewing: true,
      role: "VA",
      status: "previewing",
    });

    renderLayout();

    expect(await screen.findByText("va-content")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("ROLE FILTER: an EDITOR preview does NOT open the VA workspace", async () => {
    previewState = preview({
      previewing: true,
      role: "EDITOR",
      status: "previewing",
    });

    renderLayout();

    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/dashboard");
  });

  it("UNKNOWN: while the preview answer is loading, it waits — no bounce", () => {
    previewState = preview({ status: "loading" });

    renderLayout();

    // Bouncing here is the race that made the feature look broken: the guard
    // would eject the owner before the server had answered.
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
  });

  it("CONFIRMED not-previewing: an owner with no VA seat still bounces", () => {
    renderLayout();

    expect(replace).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
  });

  it("a failed preview check never grants access", () => {
    previewState = preview({ status: "error" });

    renderLayout();

    expect(screen.queryByText("va-content")).not.toBeInTheDocument();
  });
});
