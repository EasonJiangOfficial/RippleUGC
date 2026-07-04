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
  useAdminImpersonationStatus: () => ({ impersonating: false, loading: false }),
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

import VaLayout from "../layout";

describe("VaLayout", () => {
  it("renders WorkspaceShell with Dashboard + Warmup nav", () => {
    render(
      <VaLayout>
        <div>child</div>
      </VaLayout>,
    );

    expect(screen.getByTestId("workspace-shell")).toHaveAttribute(
      "data-role",
      "VA",
    );
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/va",
    );
    expect(screen.getByRole("link", { name: "Warmup" })).toHaveAttribute(
      "href",
      "/va/warmup",
    );
    expect(screen.getByText("child")).toBeInTheDocument();
  });
});
