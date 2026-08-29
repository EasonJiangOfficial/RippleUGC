// @vitest-environment jsdom
/**
 * THE GATING, RENDERED.
 *
 * The rule this pins is the one that is easy to get wrong in a refactor and
 * impossible to see in a diff:
 *
 *   A creator without the research plan must SEE the fuller agent, greyed,
 *   with a reason and a working way out. Never hidden. Hiding it is the
 *   failure mode — it costs revenue silently, because a creator who never
 *   learns a capability exists never buys it.
 *
 * ⚠️ CORRECTED 2026-08-29. This said: *"'Without the research plan' here means
 * FREE **and PRO**, because `app/api/inspiration/ask/route.ts` is guarded by
 * `requireMaxUser()`."* It is not — it admits `requireSoftwareFeatureUser()`
 * (LITE / PRO / MAX / ADMIN) and then splits on `isProTierFeatureEligible`.
 * There are THREE levels, and this file now renders all three:
 *
 *   "help"     FREE / lapsed — every research command greyed.
 *   "limited"  a paying LITE creator — research live, but the three commands
 *              that need `fullAgent` (scripts, and both DO sentences) greyed.
 *   "full"     PRO / MAX / ADMIN — nothing greyed.
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  AgentCommandMenu,
  AGENT_COMMAND_LOCKED_REASON,
  AGENT_COMMAND_FULL_ONLY_REASON,
} from "@/components/agent/AgentCommandMenu";
import {
  classifyRippleAgentRoute,
  type RippleAgentAccess,
} from "@/lib/agent/ripple-agent-route";

/** Render the menu and OPEN it — closed, it is one icon. */
function renderMenu(access: RippleAgentAccess) {
  const onUseTemplate = vi.fn();
  const view = render(
    <AgentCommandMenu access={access} onUseTemplate={onUseTemplate} />,
  );
  fireEvent.click(screen.getByTestId("agent-command-menu-trigger"));
  return { onUseTemplate, ...view };
}

const RESEARCH_LABELS = [
  "Top videos",
  "What a creator is doing",
  "Formats that are working",
  "Pull the scripts",
  "Script ideas",
  "Adapt a script",
  "Write hooks",
  "Why did this work",
  // The DO group. Research-gated like the rest, and additionally
  // `fullAgent`-gated: both sentences need `canPropose`.
  "Fill my week",
  "Clear the rows I will not film",
];

describe("Ripple agent commands, by plan", () => {
  it("offers the same COMMANDS to every plan, so nothing is hidden", () => {
    for (const access of ["full", "limited", "help"] as const) {
      const { unmount } = renderMenu(access);
      for (const label of RESEARCH_LABELS) {
        expect(screen.getByText(label), `${access}: ${label}`).toBeInTheDocument();
      }
      unmount();
    }
  });

  it("a plan without research: every research command is greyed and says what to do", () => {
    // This is a FREE / lapsed creator. A PRO one is "full" and a paying LITE
    // one is "limited" — neither reaches this branch.
    renderMenu("help");
    for (const label of RESEARCH_LABELS) {
      const button = screen.getByText(label).closest("button")!;
      expect(button, label).toBeDisabled();
      // The refusal names the plan AND the way out, in the one line it has.
      expect(button.textContent, label).toContain(AGENT_COMMAND_LOCKED_REASON);
      // ⚠️ 2026-08-29 — was `/Max/`. The cheapest plan that actually reaches
      // the research agent is LITE, and naming Max upsold three tiers past it.
      expect(AGENT_COMMAND_LOCKED_REASON).toMatch(/Lite/);
      expect(AGENT_COMMAND_LOCKED_REASON).toMatch(/pricing/i);
    }
  });

  it("a plan without research still gets the fast help commands, live", () => {
    // The help agent has always been on every plan. It must never be a dead end.
    const { onUseTemplate } = renderMenu("help");
    const learn = screen.getByText("Schedule a post").closest("button")!;
    expect(learn).not.toBeDisabled();
    fireEvent.click(learn);
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
  });

  it("the full agent has NO gated command at all", () => {
    const { container } = renderMenu("full");
    expect(
      container.querySelectorAll('[data-testid="agent-command-locked"]'),
    ).toHaveLength(0);
    expect(container.textContent).not.toContain(AGENT_COMMAND_LOCKED_REASON);
  });

  it("FULL: a research command is live and FILLS THE COMPOSER, it does not send", () => {
    const { onUseTemplate } = renderMenu("full");
    const scripts = screen.getByText("Pull the scripts").closest("button")!;
    expect(scripts).not.toBeDisabled();
    fireEvent.click(scripts);
    // Fills the composer; it does NOT send. That is how a creator learns to
    // type their own next time.
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
    expect(onUseTemplate.mock.calls[0][0]).toContain("scripts");
  });

  it("every command's sentence carries a scope and a period, so the composer is editable prose", () => {
    const { onUseTemplate } = renderMenu("full");
    fireEvent.click(screen.getByText("Top videos").closest("button")!);
    const sentence = onUseTemplate.mock.calls[0][0] as string;
    expect(sentence).toContain("in my niche");
    expect(sentence).toContain("this week");
    expect(sentence).toContain("10");
  });

  /**
   * ⚠️ THIS TEST USED TO ASSERT THE OPPOSITE, and its premise expired.
   *
   * It read: *"V2's DO group ('Fill my week') rode on a propose-and-confirm
   * planner layer that is not here … so it is absent, not greyed."* That layer
   * landed — `AskProposalCard` over a proposal marker (#1431 for add and
   * attach, and the removal card with it) — so the sentences now reach a card
   * the creator can press. The rule the old test was protecting is unchanged:
   * NEVER OFFER A COMMAND THAT QUIETLY DOES NOTHING. What changed is which
   * commands qualify.
   */
  it("offers the DO group, because the layer it needs is now here", () => {
    const { container } = renderMenu("full");
    expect(container.textContent).toContain("Fill my week");
    expect(container.textContent).toContain("Clear the rows I will not film");
  });

  it("⛳ every DO sentence routes to RESEARCH, never to the tool-less help path", () => {
    // The help path has no tools and would answer a request to act with a
    // description of how to act — the exact failure this feature closes.
    // Rendered one at a time because using a command CLOSES the menu.
    for (const label of ["Fill my week", "Clear the rows I will not film"]) {
      const { onUseTemplate, unmount } = renderMenu("full");
      fireEvent.click(screen.getByText(label).closest("button")!);
      const sentence = onUseTemplate.mock.calls[0]![0] as string;
      expect(classifyRippleAgentRoute(sentence)).toBe("research");
      unmount();
    }
  });

  it("still claims no capability this branch does not have", () => {
    const { container } = renderMenu("full");
    // No credit / balance / per-message-cost vocabulary came across from V2.
    expect(container.textContent).not.toMatch(/credit/i);
    expect(container.textContent).not.toMatch(/balance/i);
    // And no marketplace / payout / earnings vocabulary either.
    expect(container.textContent).not.toMatch(/payout|earnings|marketplace/i);
  });

  it("is CLOSED until asked for", () => {
    render(<AgentCommandMenu access="full" onUseTemplate={vi.fn()} />);
    expect(screen.queryByTestId("agent-command-menu")).not.toBeInTheDocument();
    expect(screen.queryByText("Top videos")).not.toBeInTheDocument();
  });
});

/**
 * THE MIDDLE TIER, RENDERED (added 2026-08-29 with the gate correction).
 *
 * A paying LITE creator is the cohort the old two-level gate erased: the
 * server admits them (`requireSoftwareFeatureUser()`) and caps their citations,
 * but the client sent them to the help engine. These cases pin the two halves
 * of what LITE really gets, because "limited" collapsing back into either
 * neighbour is silent in a diff.
 */
describe("LIMITED — a paying LITE creator", () => {
  /** The three the SERVER would take and then quietly not do. */
  const FULL_ONLY_LABELS = [
    "Pull the scripts", // script retrieval is `fullAgent`-gated
    "Fill my week", // needs canPropose = fullAgent
    "Clear the rows I will not film", // same
  ];

  it("research commands are LIVE — they are not sent to the help engine", () => {
    const { onUseTemplate } = renderMenu("limited");
    const live = RESEARCH_LABELS.filter((l) => !FULL_ONLY_LABELS.includes(l));
    expect(live.length).toBeGreaterThan(0);
    for (const label of live) {
      const button = screen.getByText(label).closest("button")!;
      expect(button, label).not.toBeDisabled();
      expect(button.textContent, label).not.toContain(
        AGENT_COMMAND_LOCKED_REASON,
      );
    }
    // …and one of them really fills the composer.
    fireEvent.click(screen.getByText("Top videos").closest("button")!);
    expect(onUseTemplate).toHaveBeenCalledTimes(1);
  });

  it("the three fullAgent-only commands are greyed, and name PRO not MAX", () => {
    renderMenu("limited");
    for (const label of FULL_ONLY_LABELS) {
      const button = screen.getByText(label).closest("button")!;
      expect(button, label).toBeDisabled();
      expect(button.textContent, label).toContain(
        AGENT_COMMAND_FULL_ONLY_REASON,
      );
    }
    expect(AGENT_COMMAND_FULL_ONLY_REASON).toMatch(/Pro/);
    expect(AGENT_COMMAND_FULL_ONLY_REASON).toMatch(/pricing/i);
    expect(AGENT_COMMAND_FULL_ONLY_REASON).not.toMatch(/Max/);
  });

  it("is NOT the help tier — it never shows the paid-plan refusal", () => {
    const { container } = renderMenu("limited");
    expect(container.textContent).not.toContain(AGENT_COMMAND_LOCKED_REASON);
  });
});
