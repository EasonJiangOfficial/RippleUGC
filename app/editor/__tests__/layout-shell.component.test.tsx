// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { teamRole: "EDITOR" } } }),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

vi.mock("@/lib/editor/session", () => ({ sessionIsEditor: () => true }));

const shellProps = vi.fn();
vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children, roleLabel, navItems }: {
    children: React.ReactNode;
    roleLabel: string;
    navItems: { name: string; href: string }[];
  }) => {
    shellProps({ roleLabel, navItems });
    return (
      <div data-testid="shell">
        {navItems.map((n) => (
          <a key={n.href} href={n.href}>{n.name}</a>
        ))}
        {children}
      </div>
    );
  },
}));

import EditorLayout from "../layout";

describe("EditorLayout shell", () => {
  it("wires WorkspaceShell with Editor role and Dashboard-only nav", () => {
    render(<EditorLayout><span>child</span></EditorLayout>);
    expect(screen.getByTestId("shell")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/editor");
    expect(shellProps).toHaveBeenCalledWith(
      expect.objectContaining({ roleLabel: "Editor", navItems: [expect.objectContaining({ href: "/editor" })] }),
    );
  });
});
