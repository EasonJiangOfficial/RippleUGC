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
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AgentTemplatePicker } from "@/components/agent/AgentTemplatePicker";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/dashboard",
}));

const CAMPAIGNS = [{ name: "Phrasly" }];
const NICHES = [{ name: "Skincare" }];

function renderPicker(access: "full" | "limited" | "help") {
  const onUseTemplate = vi.fn();
  render(
    <AgentTemplatePicker
      access={access}
      campaigns={CAMPAIGNS}
      niches={NICHES}
      onUseTemplate={onUseTemplate}
    />,
  );
  return { onUseTemplate };
}

describe("Ripple agent command picker, by tier", () => {
  it("offers the same COMMANDS to every tier, so nothing is hidden", () => {
    // The exact commands a LITE creator must still be able to read.
    const proOnly = ["Pull the scripts", "Adapt a script to my niche"];
    for (const access of ["full", "limited"] as const) {
      const { unmount } = render(
        <AgentTemplatePicker
          access={access}
          campaigns={CAMPAIGNS}
          niches={NICHES}
          onUseTemplate={vi.fn()}
        />,
      );
      for (const label of proOnly) {
        expect(screen.getByText(label), `${access}: ${label}`).toBeInTheDocument();
      }
      unmount();
    }
  });

  it("LIMITED: the Pro-only commands are disabled and say why", () => {
    renderPicker("limited");
    const scripts = screen.getByText("Pull the scripts").closest("button")!;
    expect(scripts).toBeDisabled();
    expect(scripts.textContent).toContain("Pro and Max");

    const adapt = screen.getByText("Adapt a script to my niche").closest("button")!;
    expect(adapt).toBeDisabled();
    expect(adapt.textContent).toContain("Pro and Max");
  });

  it("FULL: those same commands are live", () => {
    const { onUseTemplate } = renderPicker("full");
    const scripts = screen.getByText("Pull the scripts").closest("button")!;
    expect(scripts).not.toBeDisabled();
    scripts.click();
    // Fills the composer; it does NOT send. That is how a creator learns to
    // type their own next time.
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
    expect(onUseTemplate.mock.calls[0][0]).toContain("scripts");
  });

  it("the LITE-safe commands stay live for a LIMITED creator", () => {
    // The limit is DEPTH, not access — a paying LITE subscriber has the
    // library and a real agent over it.
    const { onUseTemplate } = renderPicker("limited");
    const top = screen.getByText("Top videos in my niche").closest("button")!;
    expect(top).not.toBeDisabled();
    top.click();
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
  });

  /**
   * ⛳ THIS TEST WAS FLIPPED ON PURPOSE, 2026-08-16, AND IS NOT WEAKER FOR IT.
   *
   * It used to assert `Fill my week` is disabled on EVERY tier with the reason
   * "Arrives with planner actions". That was correct while the propose-and-
   * confirm action layer did not exist: a picker is a promise, and a command
   * that silently does nothing turns curiosity into distrust on the first try.
   *
   * The action layer now exists — components/inspiration/AskProposalCard.tsx,
   * over `POST /api/posts/batch-plan`'s confirm door — so the old assertion has
   * become the bug it was written to prevent, in reverse: it would pin a
   * shipped capability shut.
   *
   * The GUARD ITSELF IS KEPT, aimed at the rule that survived the flip and is
   * still the one easy to lose in a refactor:
   *   1. DO commands are LIVE for the full agent, and clicking one FILLS THE
   *      COMPOSER rather than planning anything. The whole owner requirement is
   *      that a human presses confirm; a command that wrote rows on click would
   *      be the behaviour being replaced.
   *   2. Below the full agent they are GREYED WITH THE PLAN REASON, never
   *      hidden, and via the same `pro` gate every other command uses.
   *
   * If a future change makes these unavailable again, change this test in the
   * same commit and say why here. Deleting it is what must not happen.
   */
  it("FULL: the planner ACTIONS are live and fill the composer, they never plan on click", () => {
    const { onUseTemplate } = renderPicker("full");
    const fill = screen.getByText("Fill my week").closest("button")!;
    expect(fill).not.toBeDisabled();
    expect(fill.textContent).not.toContain("Arrives with planner actions");

    fill.click();
    // Fills the composer, exactly like every other command. The proposal (and
    // therefore the confirm card) only exists after the creator SENDS it.
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
    const sentence = onUseTemplate.mock.calls[0][0] as string;
    // The phrasing is what routes the question to the planner tool rather than
    // to plain research, so it is pinned, not incidental.
    expect(sentence).toContain("add them to my planner as rows");
  });

  it("the planner ACTIONS are Pro and Max only, greyed with the reason below that", () => {
    for (const access of ["limited", "help"] as const) {
      const onUseTemplate = vi.fn();
      const { unmount } = render(
        <AgentTemplatePicker
          access={access}
          campaigns={CAMPAIGNS}
          niches={NICHES}
          onUseTemplate={onUseTemplate}
        />,
      );
      const fill = screen.getByText("Fill my week").closest("button")!;
      expect(fill, access).toBeDisabled();
      expect(fill.textContent, access).toContain("Pro and Max");
      unmount();
    }
  });

  it("no command anywhere still claims planner actions are unbuilt", () => {
    // The reason string had a second home: the DO group's footnote. A flipped
    // flag with stale copy underneath it is the same lie, one line lower.
    const { container } = render(
      <AgentTemplatePicker
        access="full"
        campaigns={CAMPAIGNS}
        niches={NICHES}
        onUseTemplate={vi.fn()}
      />,
    );
    expect(container.textContent).not.toContain("Arrives with planner actions");
    expect(container.textContent).not.toContain("next thing being built");
  });

  it("the dials are populated from the creator's REAL campaigns and niches", () => {
    renderPicker("full");
    const scopeDial = screen.getByLabelText("Where to look") as HTMLSelectElement;
    const options = Array.from(scopeDial.options).map((o) => o.textContent);
    expect(options).toContain("my niche");
    expect(options).toContain("Skincare");
    expect(options).toContain("Phrasly");
  });

  it("the composed sentence carries every dial, including the campaign name", () => {
    // A campaign name has to survive VERBATIM into the question: the server
    // resolves campaign scope by token-matching the question against the
    // caller's real campaign names (matchAskCampaign), so a mangled or
    // abbreviated name silently loses the scope.
    const { onUseTemplate } = renderPicker("full");
    const scopeDial = screen.getByLabelText("Where to look") as HTMLSelectElement;
    scopeDial.value = "campaign:Phrasly";
    scopeDial.dispatchEvent(new Event("change", { bubbles: true }));

    screen.getByText("Top videos in my niche").closest("button")!.click();
    const sentence = onUseTemplate.mock.calls[0][0] as string;
    expect(sentence).toContain("Phrasly");
    expect(sentence).toContain("10");
    expect(sentence).toContain("this week");
  });

  it("the scripts DIAL option is disabled below the full agent", () => {
    renderPicker("limited");
    const typeDial = screen.getByLabelText("What kind") as HTMLSelectElement;
    const scripts = Array.from(typeDial.options).find((o) =>
      o.value === "scripts",
    )!;
    // Visible, disabled, and it says why — the same rule as the commands.
    expect(scripts.disabled).toBe(true);
    expect(scripts.textContent).toContain("Pro and Max");
  });

  it("FULL: the scripts dial option is selectable", () => {
    renderPicker("full");
    const typeDial = screen.getByLabelText("What kind") as HTMLSelectElement;
    const scripts = Array.from(typeDial.options).find((o) => o.value === "scripts")!;
    expect(scripts.disabled).toBe(false);
  });

  it("HELP-only: research commands are greyed for the PLAN reason, not hidden", () => {
    // A FREE or trial account still gets the help agent, and still has to be
    // able to see what a paid plan adds.
    renderPicker("help");
    const top = screen.getByText("Top videos in my niche").closest("button")!;
    expect(top).toBeDisabled();
    expect(top.textContent).toContain("Paid plans");
    // The fast path stays available to them.
    expect(screen.getByTestId("agent-command-learn")).not.toBeDisabled();
  });
});
