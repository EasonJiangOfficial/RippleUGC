// @vitest-environment jsdom
/**
 * EditorLayout admits an org OWNER who is previewing one of their EDITOR /
 * HEAD_EDITOR seats.
 *
 * The owner carries NO editor team-membership claim and is not an admin
 * acting-as, so before this the layout bounced them to /dashboard the moment
 * middleware let them through: the preview started, the banner appeared, and
 * the editor workspace never rendered. Jomar's "how can i see what editors look
 * like" is exactly this.
 *
 * The role filter is the security-relevant half — a VA preview must NOT open
 * the editor workspace. (Data access is a separate, server-side boundary:
 * lib/org/preview-role-session.ts + lib/editor/auth.ts. This layout is UI only.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PreviewRoleStatusState } from "@/lib/org/use-preview-role";
import type { AdminImpersonationStatusState } from "@/lib/admin/use-admin-impersonation";

let sessionState: { status: string; data: { user: unknown } | null };
let previewState: PreviewRoleStatusState;
const replace = vi.fn();

vi.mock("next-auth/react", () => ({ useSession: () => sessionState }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/editor/dashboard",
}));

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

import EditorLayout from "@/app/editor/layout";

/** A brand/community OWNER: role BRAND, and no editor seat of their own. */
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
    <EditorLayout>
      <div>editor-content</div>
    </EditorLayout>,
  );

beforeEach(() => {
  replace.mockReset();
  sessionState = { status: "authenticated", data: { user: ORG_OWNER } };
  previewState = preview({});
});

describe("EditorLayout — team-member seat preview", () => {
  it.each(["EDITOR", "HEAD_EDITOR"])(
    "renders the editor workspace for a CONFIRMED %s preview, no redirect",
    async (role) => {
      previewState = preview({ previewing: true, role, status: "previewing" });

      renderLayout();

      expect(await screen.findByText("editor-content")).toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it("ROLE FILTER: a VA preview does NOT open the editor workspace", () => {
    previewState = preview({
      previewing: true,
      role: "VA",
      status: "previewing",
    });

    renderLayout();

    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/dashboard");
  });

  it("ROLE FILTER: a MANAGER preview does NOT open the editor workspace", () => {
    previewState = preview({
      previewing: true,
      role: "MANAGER",
      status: "previewing",
    });

    renderLayout();

    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/dashboard");
  });

  it("UNKNOWN: while the preview answer is loading, it waits — no bounce", () => {
    previewState = preview({ status: "loading" });

    renderLayout();

    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
  });

  it("CONFIRMED not-previewing: an owner with no editor seat still bounces", () => {
    renderLayout();

    expect(replace).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
  });

  it("a failed preview check never grants access", () => {
    previewState = preview({ status: "error" });

    renderLayout();

    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
  });

  it("the previewing owner is never sent to the editor ONBOARDING brief", async () => {
    // The owner is not the editor being onboarded; that nudge is gated on the
    // session's OWN editor claim, which they do not carry.
    previewState = preview({
      previewing: true,
      role: "EDITOR",
      status: "previewing",
    });

    renderLayout();

    expect(await screen.findByText("editor-content")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalledWith("/editor/onboarding");
  });
});
