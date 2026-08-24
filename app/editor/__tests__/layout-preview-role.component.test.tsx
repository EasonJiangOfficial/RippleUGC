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

// The read-only "View as" status hook — the OTHER way a session with no editor
// claim of its own reaches this workspace (a leader viewing one of their own
// members who holds an editor seat). EditorLayout waits on an unresolved answer
// by design, so leaving this to a real fetch would hold every case here at the
// "Verifying access" screen. Default: confirmed NOT viewing-as, which is what
// keeps the seat-preview cases below about the PREVIEW.
let viewAsState: {
  impersonating: boolean;
  creatorId: string | null;
  name: string | null;
  image: string | null;
  orgId: string | null;
  editorRole: "EDITOR" | "HEAD_EDITOR" | null;
  loading: boolean;
};
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => viewAsState,
}));

const notViewingAs = () => ({
  impersonating: false,
  creatorId: null,
  name: null,
  image: null,
  orgId: null,
  editorRole: null,
  loading: false,
});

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
  viewAsState = notViewingAs();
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

/**
 * The OTHER no-editor-claim session that must reach this workspace: a leader in
 * a read-only "View as" preview of one of their own members.
 *
 * The leader carries no editor membership, so before this the layout bounced
 * them exactly as it bounced a seat preview — the owner's *"he cant see editor
 * side for student"*. The gate is the member's seat AS RESOLVED BY THE SERVER
 * for the ONE bound org (`editorRole` from /api/community/impersonate/status),
 * never a guess from the leader's own session.
 *
 * This layout is UI only. The data boundary is server-side and is pinned in
 * lib/editor/__tests__/auth-view-as-member.test.ts, where a member whose only
 * editor seat is in ANOTHER org is refused 403.
 */
describe("EditorLayout — read-only 'View as' a member with an editor seat", () => {
  const viewingAs = (editorRole: "EDITOR" | "HEAD_EDITOR" | null) => {
    viewAsState = {
      impersonating: true,
      creatorId: "member-1",
      name: "Member",
      image: null,
      orgId: "org-a",
      editorRole,
      loading: false,
    };
  };

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "renders the workspace when the member holds a %s seat in the bound org",
    async (role) => {
      viewingAs(role);

      renderLayout();

      expect(await screen.findByText("editor-content")).toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it("BOUNCES when the previewed member holds NO editor seat in the bound org", () => {
    // editorRole null is the server's answer for a member with no seat here —
    // including a member whose seat is in a DIFFERENT org, which the status
    // route deliberately never reports (see its own test).
    viewingAs(null);

    renderLayout();

    expect(replace).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
  });

  it("WAITS on an unresolved status — never bounces on 'we do not know yet'", () => {
    viewAsState = { ...notViewingAs(), loading: true };

    renderLayout();

    // The blank/bounce bug: an unresolved answer is UNKNOWN, not a denial.
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText("editor-content")).not.toBeInTheDocument();
  });
});
