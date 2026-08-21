// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "EDITOR" } },
  }),
}));

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  // The layout reads the pathname so its onboarding nudge never redirects an
  // editor who is ALREADY on /editor/onboarding.
  usePathname: () => "/editor/dashboard",
}));

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
  sessionIsHeadEditor: () => false,
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({
    roleLabel,
    navItems,
    assigneeNav,
    children,
  }: {
    roleLabel: string;
    navItems: { name: string; href: string }[];
    assigneeNav?: { sectionLabel: string };
    children: React.ReactNode;
  }) => (
    <div data-testid="workspace-shell" data-role={roleLabel}>
      {assigneeNav && <span>{assigneeNav.sectionLabel}</span>}
      <nav>
        {navItems.map((item) => (
          <a key={item.href} href={item.href}>
            {item.name}
          </a>
        ))}
      </nav>
      {children}
    </div>
  ),
}));

import EditorLayout from "../layout";

describe("EditorLayout", () => {
  it("renders WorkspaceShell with clients section and Dashboard, no Queue", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "Editor",
    );
    expect(screen.getByText("Your clients")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/editor/dashboard",
    );
    // The pool Queue nav row was removed with the Ultra editor pool.
    expect(screen.queryByRole("link", { name: "Queue" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Overall" })).toBeNull();
    expect(screen.getByText("child")).toBeInTheDocument();
  });
});
