// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { teamRole: "VA" } } }),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

vi.mock("@/lib/va/session", () => ({ sessionIsVa: () => true }));

vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children, roleLabel, navItems }: {
    children: React.ReactNode;
    roleLabel: string;
    navItems: { name: string; href: string }[];
  }) => (
    <div data-testid="shell" data-role={roleLabel}>
      {navItems.map((n) => (
        <a key={n.href} href={n.href}>{n.name}</a>
      ))}
      {children}
    </div>
  ),
}));

import VaLayout from "../layout";

describe("VaLayout shell", () => {
  it("wires WorkspaceShell with VA role, Dashboard + Warmup nav", () => {
    render(<VaLayout><span>child</span></VaLayout>);
    expect(screen.getByTestId("shell")).toHaveAttribute("data-role", "VA");
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/va");
    expect(screen.getByRole("link", { name: "Warmup" })).toHaveAttribute("href", "/va/warmup");
  });
});
