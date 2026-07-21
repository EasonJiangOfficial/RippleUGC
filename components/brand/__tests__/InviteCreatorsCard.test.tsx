// @vitest-environment jsdom
/**
 * Component tests for InviteCreatorsCard — ui-card-overflow hardening.
 *
 * Root cause: the code row (`flex items-center gap-2` around a `flex-1`
 * <code> element) was missing `truncate`/`min-w-0` — unlike its community
 * twin, CommunityInviteCard, which has `flex-1 truncate` on the equivalent
 * element. On narrow cards this clipped Copy/Regenerate at the card's inner
 * edge (the AnimatePresence wrapper carries overflow-hidden). Locks the
 * CLASS CONTRACT (jsdom cannot measure layout): the code element carries
 * truncate + min-w-0, and both the code row and the link row carry flex-wrap.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));

vi.mock("@/components/brand/InviteCreatorModal", () => ({
  InviteCreatorModal: () => null,
}));

import { InviteCreatorsCard } from "@/components/brand/InviteCreatorsCard";

function renderExpanded(inviteCode: string | null = "CODE1234") {
  render(
    <InviteCreatorsCard
      inviteCode={inviteCode}
      onCodeRegenerated={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /invite creators/i }));
}

describe("InviteCreatorsCard · overflow hardening", () => {
  it("code element carries truncate + min-w-0, and its row carries flex-wrap", () => {
    renderExpanded();

    const code = screen.getByText("CODE1234");
    expect(code.tagName).toBe("CODE");
    expect(code.className).toMatch(/truncate/);
    expect(code.className).toMatch(/min-w-0/);

    const codeRow = code.parentElement!;
    expect(codeRow.className).toMatch(/flex-wrap/);
    expect(
      codeRow.contains(screen.getByRole("button", { name: /^copy$/i })),
    ).toBe(true);
    expect(
      codeRow.contains(screen.getByRole("button", { name: /regenerate/i })),
    ).toBe(true);
  });

  it("invite-link row also carries flex-wrap (mirrors the code row treatment)", () => {
    renderExpanded();

    const linkLabel = screen.getByText("Invite Link");
    const linkRow = linkLabel.parentElement!.querySelector(
      ".flex.items-center, .flex.flex-wrap",
    ) as HTMLElement;
    expect(linkRow).toBeTruthy();
    expect(linkRow.className).toMatch(/flex-wrap/);
  });
});
