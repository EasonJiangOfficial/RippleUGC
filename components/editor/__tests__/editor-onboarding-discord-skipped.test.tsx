// @vitest-environment jsdom
/**
 * components/editor/__tests__/editor-onboarding-discord-skipped.test.tsx
 *
 * ONE MEANING FOR EACH DISCORD STEP STATE, ON BOTH HALVES OF /editor/onboarding.
 *
 * ⬅️ REWRITTEN 2026-08-29. This file used to pin `not_configured` ⇒ the Discord
 * card is ABSENT, because the server mapped it to `not_required` and skipped the
 * step. The owner reversed that: an unconfigured Discord does not waive the
 * payout rule, it means WE CANNOT VERIFY, so the money gate closes and the step
 * is `optional` — SHOWN, unenforced, and honest about whose fault it is. The old
 * assertion is kept, inverted, as the first case below; nothing was deleted.
 *
 * The property that survives unchanged is the one this file exists for: THE TWO
 * HALVES OF THE PAGE MUST NEVER CONTRADICT EACH OTHER IN ONE VIEWPORT. Before,
 * that meant hiding a card whose notice could never come good. Now it means
 * showing it, because the withdrawal it describes really is refused.
 *
 *   · not_configured / an outage ⇒ optional ⇒ the card STAYS, with its notice
 *     and a Try again, and no Join button to blame the editor with.
 *   · skipped ⇒ the card is ABSENT (still the builder's contract for a step
 *     that does not apply; no live membership answer produces it any more).
 *
 * ⚠️ And the `?discord=` outcome must survive either shape: it renders ABOVE the
 * step cards, so an outcome the editor just lived through is never swallowed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { EditorOnboardingRoadmapStatus } from "@/components/editor/useEditorOnboardingRoadmap";
import type { EditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";

let roadmapState: {
  status: EditorOnboardingRoadmapStatus;
  roadmap: EditorOnboardingRoadmap | null;
};
const refresh = vi.fn();

vi.mock("@/components/editor/useEditorOnboardingRoadmap", () => ({
  useEditorOnboardingRoadmap: () => ({ ...roadmapState, refresh }),
}));

let currentSearch = new URLSearchParams();
const routerReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentSearch,
}));

import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";

/** The gate `lib/discord/payout-gate.ts` produces when the bot is unconfigured. */
const NOT_CONFIGURED_GATE = {
  allowed: false,
  reason: "not_configured",
  message:
    "Withdrawals are temporarily unavailable: the Discord check isn't set up on our side yet.",
  joinUrl: "https://discord.gg/real-invite",
  actionLabel: "Join the Discord",
  userActionable: false,
} as const;

/**
 * A roadmap with the Discord step SKIPPED — out of the count and the trail, so
 * PayPal and tax are the only two steps that exist. The builder still supports
 * this on a `not_required` verdict; since 2026-08-29 no live membership answer
 * produces one, so this is the pure-contract shape, not the unconfigured one.
 */
function skippedDiscordRoadmap(): EditorOnboardingRoadmap {
  return {
    steps: [
      {
        id: "discord",
        title: "Join the Ripple Discord",
        description: "",
        completed: false,
        skipped: true,
      },
      { id: "paypal", title: "Add your PayPal payout email", description: "", completed: true, skipped: false },
      { id: "tax", title: "Sign and upload your tax form", description: "", completed: true, skipped: false },
    ],
    trail: [
      { status: "done", completed: true },
      { status: "done", completed: true },
    ],
    done: 2,
    total: 2,
    pct: 100,
    nextStep: null,
    complete: true,
    discord: { ...NOT_CONFIGURED_GATE },
    hasDestination: true,
    paypalEmailMasked: "n***@example.com",
    usPerson: false,
    hasTaxForm: true,
  } as EditorOnboardingRoadmap;
}

/** The UNVERIFIABLE shape: the step applies, is unenforced, and still renders.
 *  This is what the server now builds for an unconfigured bot AND for an
 *  outage — the two are the same verdict. */
function optionalDiscordRoadmap(
  discord: EditorOnboardingRoadmap["discord"] = { ...NOT_CONFIGURED_GATE },
): EditorOnboardingRoadmap {
  const base = skippedDiscordRoadmap();
  return {
    ...base,
    steps: base.steps.map((s) =>
      s.id === "discord" ? { ...s, skipped: false, optional: true } : s,
    ),
    discord,
  } as EditorOnboardingRoadmap;
}

function stubFetch() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const href = typeof input === "string" ? input : input.toString();
    if (href.includes("/api/editor/withdrawals")) {
      return new Response(
        JSON.stringify({ hasDestination: true, paypalEmailMasked: "n***@example.com" }),
        { status: 200 },
      );
    }
    if (href.includes("/api/editor/tax-form")) {
      return new Response(
        JSON.stringify({
          usPerson: false,
          requiredFormType: "W8BEN",
          allowedFormTypes: ["W8BEN"],
          forms: [],
          onFile: true,
          filedFormType: "W8BEN",
          filedLabel: "W-8BEN",
          filedAt: new Date("2026-08-01T00:00:00Z").toISOString(),
          satisfied: true,
          filedFormMismatch: false,
          maxBytes: 10_000_000,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  currentSearch = new URLSearchParams();
  routerReplace.mockClear();
  refresh.mockClear();
  stubFetch();
});

describe("EditorOnboardingView — an UNCONFIGURED Discord bot", () => {
  /**
   * ⬅️ THE INVERSION. This assertion used to be `queryByTestId(...)` is null:
   * the card was hidden because the server had already waived the requirement.
   * It is not waived any more, so hiding the card would leave the editor with a
   * refused withdrawal and no explanation anywhere on the page they were sent to.
   */
  it("SHOWS the Discord step, pending on us, rather than hiding it", async () => {
    roadmapState = { status: "ready", roadmap: optionalDiscordRoadmap() };

    render(<EditorOnboardingView />);

    const step = await screen.findByTestId("editor-onboarding-step-discord");
    expect(screen.getByText(/isn't set up on our side yet/i)).toBeInTheDocument();
    // ⛔ NOT DONE, and ⛔ NOT the editor's fault: no clickable Join at all.
    expect(step.querySelector("a")).toBeNull();
    // The other two steps still render, so this is the whole page, not a stub.
    expect(screen.getByTestId("editor-onboarding-step-paypal")).toBeInTheDocument();
  });

  /**
   * THE SURFACES AGREE. The header's sentence is about CLAIMING JOBS, which an
   * optional step genuinely does not block (enforcing it would lock every
   * editor out of earning during an outage — see the roadmap docblock). So 100%
   * stands, and the Discord step below it is openly unfinished and openly ours.
   * What must never happen is the reverse: the step reading DONE while the
   * money is refused.
   */
  it("never marks the Discord step done while the withdrawal is refused", async () => {
    roadmapState = { status: "ready", roadmap: optionalDiscordRoadmap() };

    render(<EditorOnboardingView />);

    const step = await screen.findByTestId("editor-onboarding-step-discord");
    expect(step).not.toHaveTextContent(/You're in the Ripple Discord/i);
    expect(step).toHaveTextContent(/isn't set up on our side yet/i);
  });
});

describe("EditorOnboardingView — a SKIPPED Discord step", () => {
  it("does not render the Discord card at all", async () => {
    roadmapState = { status: "ready", roadmap: skippedDiscordRoadmap() };

    render(<EditorOnboardingView />);

    // The page rendered: the two steps that DO apply are here.
    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-paypal")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("editor-onboarding-step-tax")).toBeInTheDocument();
    expect(screen.queryByTestId("editor-onboarding-step-discord")).toBeNull();
  });

  it("never shows the dead 'Withdrawals are temporarily unavailable' + Try again beside 100%", async () => {
    roadmapState = { status: "ready", roadmap: skippedDiscordRoadmap() };

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-pct")).toHaveTextContent("100%"),
    );
    expect(screen.queryByText(/Withdrawals are temporarily unavailable/i)).toBeNull();
    expect(screen.queryByText(/isn't set up on our side yet/i)).toBeNull();
  });

  it("still reports the outcome of a link the editor just finished", async () => {
    currentSearch = new URLSearchParams("discord=denied");
    roadmapState = { status: "ready", roadmap: skippedDiscordRoadmap() };

    render(<EditorOnboardingView />);

    const notice = await screen.findByTestId("discord-link-notice");
    expect(notice.getAttribute("data-status")).toBe("denied");
    expect(screen.queryByTestId("editor-onboarding-step-discord")).toBeNull();
  });
});

describe("EditorOnboardingView — an OPTIONAL Discord step is NOT skipped", () => {
  it("keeps the card, its notice and its retry through a Discord outage", async () => {
    roadmapState = {
      status: "ready",
      roadmap: optionalDiscordRoadmap({
        ...NOT_CONFIGURED_GATE,
        reason: "rate_limited",
        message: "We couldn't reach Discord just now. Try again in a minute.",
      }),
    };

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-discord")).toBeInTheDocument(),
    );
    expect(screen.getByText(/couldn't reach Discord/i)).toBeInTheDocument();
  });
});
