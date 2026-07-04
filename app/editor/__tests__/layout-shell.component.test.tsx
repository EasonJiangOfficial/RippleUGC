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
  useAdminImpersonationStatus: () => ({ impersonating: false, loading: false }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("@/lib/editor/session", () => ({
  sessionIsEditor: () => true,
}));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({
    roleLabel,
    navItems,
    children,
  }: {
    roleLabel: string;
    navItems: { name: string; href: string }[];
    children: React.ReactNode;
  }) => (
    <div data-testid="workspace-shell" data-role={roleLabel}>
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
  it("renders WorkspaceShell with Dashboard nav only", () => {
    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "Editor",
    );
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/editor",
    );
    expect(screen.queryByRole("link", { name: "Warmup" })).toBeNull();
    expect(screen.getByText("child")).toBeInTheDocument();
  });
});
