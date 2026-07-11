// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { teamRole: "VA" } },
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
}));

vi.mock("@/lib/va/session", () => ({
  sessionIsVa: () => true,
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

import VaLayout from "../layout";

describe("VaLayout", () => {
  it("renders WorkspaceShell with students section, Dashboard, and Overall", () => {
    render(
      <VaLayout>
        <div>child</div>
      </VaLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "VA",
    );
    expect(screen.getByText("Your students")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/va/dashboard",
    );
    expect(screen.getByRole("link", { name: "Overall" })).toHaveAttribute(
      "href",
      "/va/overall",
    );
    expect(screen.getByText("child")).toBeInTheDocument();
  });
});
