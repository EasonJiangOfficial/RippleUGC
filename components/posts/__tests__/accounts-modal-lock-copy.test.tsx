// @vitest-environment jsdom
/**
 * components/posts/__tests__/accounts-modal-lock-copy.test.tsx
 *
 * THE DEFECT THIS PINS: the accounts modal's locked panel used to hardcode
 * "Connect accounts after your campaign" / "Set up a campaign first". That was
 * true while the surface had exactly ONE prerequisite. On 2026-08-08 it grew a
 * second, and the hardcoded copy became a flat lie for anyone held by the new
 * rule — it would tell a creator who ALREADY had a campaign to go and set one
 * up, with a CTA pointing at /campaigns where there is nothing left to do.
 *
 * ⛳ THE SECOND PREREQUISITE IS NOW "discord", NOT THE PARTNER CALL. The
 * partner-call step was removed on 2026-09-01 — owner, verbatim: *"dont make
 * this a step for onboarding"* — so `NAV_RULES` for this surface reads
 * ["discord", "campaign"]. The DEFECT and the fix are unchanged: this surface
 * still has more than one prerequisite, so the panel must still derive its copy
 * from whichever one is actually blocking. Only the example changed.
 *
 * The panel now derives its heading, body and CTA from `navLockStep`, which is
 * the same function that decides whether the lock applies at all. That makes
 * "the lock" and "the reason shown for the lock" the same fact rather than two
 * facts that can disagree.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { AccountsModal } from "@/components/posts/AccountsModal";
import {
  buildCreatorOnboardingRoadmap,
  type CreatorDiscordJoinGateView,
  DEALS_SURFACE_PATH,
} from "@/lib/creator/onboarding-roadmap-shared";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";

// The UNLOCKED branch renders the real accounts list, which needs a
// ToastProvider and fires network calls. This suite is about the LOCKED
// panel's copy, so the unlocked half is stubbed exactly as the sibling
// accounts-modal suite does — "no lock rendered" is still fully observable.
vi.mock("@/components/accounts/AccountsContent", () => ({
  AccountsContent: () => <div data-testid="accounts-content">accounts</div>,
}));
vi.mock("@/components/posts/DriveAutoPostSettings", () => ({
  DriveAutoPostSettings: () => <div data-testid="drive-settings">drive form</div>,
}));

afterEach(cleanup);

const base = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

function open(
  steps: ReturnType<typeof buildCreatorOnboardingRoadmap>["steps"],
  discordGate?: CreatorDiscordJoinGateView | null,
) {
  return render(
    <AccountsModal
      open
      onClose={() => {}}
      roadmapSteps={steps}
      discordGate={discordGate}
    />,
  );
}

function discordLockSteps() {
  return buildCreatorOnboardingRoadmap({
    ...base,
    campaignCount: 1,
    discordJoinConfigured: true,
    discordJoined: false,
  }).steps;
}

const SERVER_INVITE = "https://discord.gg/ripple-from-server";

function discordGate(
  over: Partial<CreatorDiscordJoinGateView> = {},
): CreatorDiscordJoinGateView {
  return {
    allowed: false,
    reason: "not_linked",
    message: "Connect your Discord account so we know which member is you.",
    joinUrl: SERVER_INVITE,
    actionLabel: "Connect Discord",
    userActionable: true,
    channels: "unknown",
    channelMessage: null,
    ...over,
  };
}

function discordLockCta() {
  return screen.getByRole("link", { name: /Join the Ripple Discord/ });
}

describe("the locked panel names the step that is ACTUALLY blocking", () => {
  it("no campaign → campaign copy and the campaign CTA (unchanged behaviour)", () => {
    const steps = buildCreatorOnboardingRoadmap(base).steps;
    open(steps);
    const panel = screen.getByTestId("accounts-modal-locked");
    expect(panel).toBeInTheDocument();
    expect(screen.getByText("Set up your UGC deal first")).toBeInTheDocument();
    expect(
      panel.querySelector("[data-blocked-by='campaign']"),
    ).not.toBeNull();
    // The CTA points at the campaign STEP's own href, which moved to the Auto
    // Poster's deals tab on 2026-08-27 (owner: Auto Poster must not bounce to
    // the roadmap). Read from the shared constant so the link and the step can
    // never drift into pointing at different pages.
    expect(screen.getByRole("link", { name: /Set up your UGC deal/ })).toHaveAttribute(
      "href",
      DEALS_SURFACE_PATH,
    );
  });

  // ⛳ RE-EXPRESSED 2026-09-01 ON THE SURVIVING SECOND PREREQUISITE, NOT
  // DELETED. This was "campaign done but the partner call outstanding → PARTNER
  // CALL copy". The partner-call step is gone (owner: *"dont make this a step
  // for onboarding"*), so the second prerequisite this surface has is
  // "discord" — and the property under test is identical: a creator who has
  // ALREADY done the FIRST-listed thing must not be told to go and do it again.
  it("campaign done but DISCORD outstanding → DISCORD copy, not campaign copy", () => {
    open(discordLockSteps());
    expect(
      screen.getByTestId("accounts-modal-locked").querySelector(
        "[data-blocked-by='discord']",
      ),
    ).not.toBeNull();
    // The exact lie this test exists to prevent: the creator HAS a deal.
    expect(screen.queryByText(/Set up a campaign first/i)).toBeNull();
    expect(screen.queryByText("Set up your UGC deal first")).toBeNull();
    // And the panel is not silently empty — it names the real blocker.
    expect(discordLockCta()).toBeInTheDocument();
  });

  it("both prerequisites met → the panel is gone and the accounts content renders", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      discordJoinConfigured: true,
      discordJoined: true,
    }).steps;
    open(steps);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });

  it("a deployment with no Discord configured is unaffected once the campaign exists", () => {
    // ⛳ WAS "a plan with no partner call is unaffected…". Same shape: the
    // surface's SECOND prerequisite does not apply on this deployment (the
    // Discord membership check is unconfigured ⇒ the step is skipped ⇒
    // satisfied), so the campaign alone opens the modal.
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    open(steps);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });

  it("STILL fails open on an empty roadmap (a lock must never flash while loading)", () => {
    open([]);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });
});

/**
 * Owner 2026-08-17: the Your-accounts lock popup titled "Join the Ripple
 * Discord first" had a blue "Join the Ripple Discord →" link that went to
 * Settings. It must go to Discord join/connect — the same destinations the
 * Roadmap/Auto Poster Connect Discord button already uses.
 */
describe("the Discord lock CTA goes to Discord join/connect, never Settings", () => {
  it("renders Join the Ripple Discord first with a CTA that does not href settings", () => {
    open(discordLockSteps(), discordGate());
    expect(screen.getByText("Join the Ripple Discord first")).toBeInTheDocument();
    expect(
      screen.getByTestId("accounts-modal-locked").querySelector(
        "[data-blocked-by='discord']",
      ),
    ).not.toBeNull();
    const href = discordLockCta().getAttribute("href") ?? "";
    expect(href).not.toBe("/settings");
    expect(href).not.toBe("/settings/discord");
    expect(href).not.toMatch(/^\/settings(\/|\?|$)/);
  });

  it("not_linked uses the same OAuth start path as Connect Discord", () => {
    open(discordLockSteps(), discordGate({ reason: "not_linked" }));
    expect(discordLockCta()).toHaveAttribute("href", DISCORD_LINK_START_PATH);
  });

  it("not_in_guild uses the invite URL the server already returned", () => {
    open(
      discordLockSteps(),
      discordGate({
        reason: "not_in_guild",
        actionLabel: "Join the Discord",
      }),
    );
    expect(discordLockCta()).toHaveAttribute("href", SERVER_INVITE);
  });

  it("without a gate payload still uses the OAuth connect path rather than settings", () => {
    open(discordLockSteps());
    expect(discordLockCta()).toHaveAttribute("href", DISCORD_LINK_START_PATH);
    expect(discordLockCta().getAttribute("href")).not.toMatch(/settings/);
  });

  it("the Auto Poster threads the live discord gate into the accounts lock CTA", () => {
    const src = readFileSync(
      join(process.cwd(), "app/posts/create/page.tsx"),
      "utf8",
    );
    expect(src).toMatch(/discordGate=\{roadmap\?\.discord/);
  });
});
