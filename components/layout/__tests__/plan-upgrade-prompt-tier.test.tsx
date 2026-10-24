// @vitest-environment jsdom
/**
 * THE PROMPT A CREATOR SEES DEPENDS ON THE PLAN THEY ARE ON.
 *
 * Owner, 2026-09-06: *"also make sure theres things telling people to upgrade
 * from lite to pro or pro to max depending on what new plan theyre on"*.
 *
 * `lib/plan/__tests__/upgrade-offer.test.ts` pins the DECISION. This file pins
 * that the component actually renders it — the gap those two halves used to
 * leave is how a correct constant ended up beside a hard-typed sentence that
 * disagreed with it.
 *
 * ⚠️ EVIDENCE IS DOM ASSERTIONS ONLY. No browser was opened and no screenshot
 * was read for this change; layout and dark-mode contrast are unverified here.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { PlanUpgradePrompt } from "@/components/layout/PlanUpgradePrompt";
import { PLAN_LIMITS } from "@/lib/plan-features";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href} {...rest}>{children}</a>,
}));

function open(plan?: "LITE" | "PRO" | "MAX" | "ADMIN" | "FREE") {
  return render(
    <PlanUpgradePrompt
      pageName="Inspiration"
      blurb="Study what is working in your niche."
      plan={plan}
      onClose={() => {}}
    />,
  );
}

describe("PlanUpgradePrompt targets the tier above the reader", () => {
  it("sells PRO to a LITE creator", () => {
    open("LITE");
    expect(screen.getByTestId("plan-upgrade-prompt-cta")).toHaveTextContent(
      "Upgrade to Pro",
    );
    expect(screen.getByTestId("plan-upgrade-prompt-cta")).toHaveAttribute(
      "href",
      "/pricing",
    );
    // A real LITE→PRO gain, not a restatement of something LITE already has.
    expect(
      screen.getByTestId("plan-upgrade-prompt-reasons"),
    ).toHaveTextContent("Video inspiration scraper");
    // 2026-10-23 ruling: Lite posts 5 a day and Pro 20, so the posts line is a
    // real gain again (a legacy Lite creator's 40 is handled on /billing).
    expect(
      screen.getByTestId("plan-upgrade-prompt-reasons"),
    ).toHaveTextContent(
      `${PLAN_LIMITS.pro.postsPerDay} posts a day, up from ${PLAN_LIMITS.lite.postsPerDay}`,
    );
  });

  it("sells MAX to a PRO creator, and never sells PRO to them", () => {
    open("PRO");
    const cta = screen.getByTestId("plan-upgrade-prompt-cta");
    expect(cta).toHaveTextContent("Upgrade to Max");
    expect(cta).not.toHaveTextContent("Pro");
    expect(
      screen.getByTestId("plan-upgrade-prompt-reasons"),
    ).toHaveTextContent(
      `${PLAN_LIMITS.max.postsPerDay} posts a day, up from ${PLAN_LIMITS.pro.postsPerDay}`,
    );
    // 2026-10-23: no credit line in any upgrade reason.
    expect(
      screen.getByTestId("plan-upgrade-prompt-reasons"),
    ).not.toHaveTextContent(/credits a month/i);
  });

  it("the PRO → MAX copy claims no new feature, only volume", () => {
    open("PRO");
    const reasons = screen.getByTestId("plan-upgrade-prompt-reasons");
    // The one genuine MAX-only capability is deliberately not sold here.
    expect(reasons).not.toHaveTextContent(/research agent/i);
    // Editing is on both tiers, so no line sells editing as a feature Pro lacks.
    expect(reasons).not.toHaveTextContent(/video editing|editors/i);
    expect(reasons).not.toHaveTextContent(/inspiration/i);
  });

  it("⛔ renders NOTHING for a MAX creator", () => {
    const { container } = open("MAX");
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("plan-upgrade-prompt-cta")).toBeNull();
    expect(document.body.textContent).not.toMatch(/upgrade/i);
  });

  it("renders nothing for ADMIN either", () => {
    open("ADMIN");
    expect(screen.queryByTestId("plan-upgrade-prompt-cta")).toBeNull();
  });

  it("falls back to the generic copy when the caller does not know the plan", () => {
    // components/layout/Sidebar.tsx does not pass `plan` yet. Unset must keep
    // the pre-existing wording rather than guessing a tier.
    open(undefined);
    expect(screen.getByTestId("plan-upgrade-prompt-cta")).toHaveTextContent(
      "Choose a plan",
    );
    expect(screen.queryByTestId("plan-upgrade-prompt-reasons")).toBeNull();
  });

  it("closes when pageName is null, whatever the plan", () => {
    render(
      <PlanUpgradePrompt
        pageName={null}
        blurb="x"
        plan="LITE"
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId("plan-upgrade-prompt-cta")).toBeNull();
  });
});
