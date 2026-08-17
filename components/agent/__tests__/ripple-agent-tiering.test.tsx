// @vitest-environment jsdom
/**
 * THE TIER DIFFERENTIATION, RENDERED.
 *
 * Owner, 2026-08-16: *"limit the ripple agent to pro and max plans, for the
 * lite plan it should only be the inspo library and limited inspo agent. help
 * agent should be for lite too, it shouldnt have full access ripple agent.
 * differentiate the ui for the ripple agent."*
 *
 * The server half is asserted in app/api/inspiration/ask/__tests__/route.test.ts
 * (citation cap + no transcript retrieval). This is the CLIENT half, and the
 * rule it pins is the one that is easy to get wrong in a refactor and
 * impossible to see in a diff:
 *
 *   A LIMITED creator must SEE the fuller agent, greyed, with a reason and a
 *   working upgrade path. Never hidden. Hiding it is the failure mode — it
 *   costs revenue silently, because a creator who never learns a capability
 *   exists never buys it.
 *
 * ⛳ RETARGETED 2026-08-17, deliberately, and not weaker for it. The commands
 * used to live in `AgentTemplatePicker`: a sixteen-card grid plus four dials
 * that filled the empty state before the creator had typed anything. The owner
 * replaced it with a menu next to the composer, so these same assertions now
 * open the menu first. Two tests were DELETED with the thing they tested — the
 * scope and type DIALS no longer exist, and the sentence carries defaults the
 * creator edits in the composer instead. Every tiering rule survived; if a
 * future change hides a gated command rather than greying it, this file fails.
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgentCommandMenu } from "@/components/agent/AgentCommandMenu";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/dashboard",
}));

/** Render the menu and OPEN it — closed, it is one icon. */
function renderMenu(access: "full" | "limited" | "help") {
  const onUseTemplate = vi.fn();
  const view = render(
    <AgentCommandMenu access={access} onUseTemplate={onUseTemplate} />,
  );
  fireEvent.click(screen.getByTestId("agent-command-menu-trigger"));
  return { onUseTemplate, ...view };
}

describe("Ripple agent commands, by tier", () => {
  it("offers the same COMMANDS to every tier, so nothing is hidden", () => {
    // The exact commands a LITE creator must still be able to read.
    const proOnly = ["Pull the scripts", "Adapt a script"];
    for (const access of ["full", "limited"] as const) {
      const { unmount } = renderMenu(access);
      for (const label of proOnly) {
        expect(screen.getByText(label), `${access}: ${label}`).toBeInTheDocument();
      }
      unmount();
    }
  });

  it("LIMITED: the Pro-only commands are disabled and say why", () => {
    renderMenu("limited");
    const scripts = screen.getByText("Pull the scripts").closest("button")!;
    expect(scripts).toBeDisabled();
    expect(scripts.textContent).toContain("Pro and Max");

    const adapt = screen.getByText("Adapt a script").closest("button")!;
    expect(adapt).toBeDisabled();
    expect(adapt.textContent).toContain("Pro and Max");
  });

  it("FULL: those same commands are live", () => {
    const { onUseTemplate } = renderMenu("full");
    const scripts = screen.getByText("Pull the scripts").closest("button")!;
    expect(scripts).not.toBeDisabled();
    fireEvent.click(scripts);
    // Fills the composer; it does NOT send. That is how a creator learns to
    // type their own next time.
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
    expect(onUseTemplate.mock.calls[0][0]).toContain("scripts");
  });

  it("the LITE-safe commands stay live for a LIMITED creator", () => {
    // The limit is DEPTH, not access — a paying LITE subscriber has the
    // library and a real agent over it.
    const { onUseTemplate } = renderMenu("limited");
    const top = screen.getByText("Top videos").closest("button")!;
    expect(top).not.toBeDisabled();
    fireEvent.click(top);
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
  });

  /**
   * ⛳ THIS TEST WAS FLIPPED ON PURPOSE, 2026-08-16, AND IS NOT WEAKER FOR IT.
   *
   * It used to assert `Fill my week` is disabled on EVERY tier with the reason
   * "Arrives with planner actions". That was correct while the propose-and-
   * confirm action layer did not exist: a command that silently does nothing
   * turns curiosity into distrust on the first try.
   *
   * The action layer now exists — components/inspiration/AskProposalCard.tsx,
   * over `POST /api/posts/batch-plan`'s confirm door — so the old assertion has
   * become the bug it was written to prevent, in reverse: it would pin a
   * shipped capability shut.
   *
   * The GUARD ITSELF IS KEPT, aimed at the rule that survived the flip:
   *   1. DO commands are LIVE for the full agent, and clicking one FILLS THE
   *      COMPOSER rather than planning anything. A human presses confirm; a
   *      command that wrote rows on click would be the behaviour being replaced.
   *   2. Below the full agent they are GREYED WITH THE PLAN REASON, never
   *      hidden, via the same gate every other command uses.
   */
  it("FULL: the planner ACTIONS are live and fill the composer, they never plan on click", () => {
    const { onUseTemplate } = renderMenu("full");
    const fill = screen.getByText("Fill my week").closest("button")!;
    expect(fill).not.toBeDisabled();
    expect(fill.textContent).not.toContain("Arrives with planner actions");

    fireEvent.click(fill);
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
    const sentence = onUseTemplate.mock.calls[0][0] as string;
    // The phrasing is what routes the question to the planner tool rather than
    // to plain research, so it is pinned, not incidental.
    expect(sentence).toContain("add them to my planner as rows");
  });

  it("the planner ACTIONS are Pro and Max only, greyed with the reason below that", () => {
    for (const access of ["limited", "help"] as const) {
      const { unmount } = renderMenu(access);
      const fill = screen.getByText("Fill my week").closest("button")!;
      expect(fill, access).toBeDisabled();
      expect(fill.textContent, access).toContain("Pro and Max");
      unmount();
    }
  });

  it("no command anywhere still claims planner actions are unbuilt", () => {
    // The reason string had a second home: the DO group's footnote. A flipped
    // flag with stale copy underneath it is the same lie, one line lower.
    const { container } = renderMenu("full");
    expect(container.textContent).not.toContain("Arrives with planner actions");
    expect(container.textContent).not.toContain("next thing being built");
  });

  it("HELP-only: research commands are greyed for the PLAN reason, not hidden", () => {
    // A FREE or trial account still gets the help agent, and still has to be
    // able to see what a paid plan adds.
    renderMenu("help");
    const top = screen.getByText("Top videos").closest("button")!;
    expect(top).toBeDisabled();
    expect(top.textContent).toContain("Paid plans");
    // The fast path stays available to them.
    const learn = screen.getByText("Schedule a post").closest("button")!;
    expect(learn).not.toBeDisabled();
  });

  it("every command's sentence carries a scope and a period, so the composer is editable prose", () => {
    // The dials are gone; the defaults they held now ride in the sentence.
    const { onUseTemplate } = renderMenu("full");
    fireEvent.click(screen.getByText("Top videos").closest("button")!);
    const sentence = onUseTemplate.mock.calls[0][0] as string;
    expect(sentence).toContain("in my niche");
    expect(sentence).toContain("this week");
    expect(sentence).toContain("10");
  });

  it("is CLOSED until asked for — the wall is gone", () => {
    render(<AgentCommandMenu access="full" onUseTemplate={vi.fn()} />);
    expect(screen.queryByTestId("agent-command-menu")).not.toBeInTheDocument();
    expect(screen.queryByText("Top videos")).not.toBeInTheDocument();
  });
});
