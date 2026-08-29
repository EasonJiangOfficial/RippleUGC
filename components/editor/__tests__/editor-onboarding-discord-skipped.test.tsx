// @vitest-environment jsdom
/**
 * components/editor/__tests__/editor-onboarding-discord-skipped.test.tsx
 *
 * ONE MEANING FOR "SKIPPED", ON BOTH HALVES OF /editor/onboarding.
 *
 * `buildEditorOnboardingRoadmap` maps a `not_configured` Discord bot to
 * `not_required` and SKIPS the step: it is not counted, it is not in the trail,
 * so the header can legitimately read 100% and "you're all set". The card used
 * to contradict that in the same viewport — an UNCHECKED step heading above
 * "Withdrawals are temporarily unavailable" and a Try-again button that could
 * never come good, because there is nothing on that deployment to join.
 *
 * Pinned here, not in editor-onboarding-view.component.test.tsx, because that
 * file's fixtures pair `reason: "not_configured"` with `skipped: false` — a
 * combination the server never produces. Its three states stay as they are;
 * this adds the two the mismatch turned on:
 *   · skipped ⇒ the Discord card is ABSENT (the roadmap's meaning wins);
 *   · optional (an outage: bot_misconfigured / rate_limited / unreachable) ⇒
 *     the card STAYS, with its notice and a Try again that works once the
 *     outage ends. Fail open on infrastructure, silent only on absence.
 *
 * ⚠️ And the `?discord=` outcome must survive a skipped step: it now renders
 * ABOVE the step cards, so an outcome the editor just lived through is not
 * swallowed by the card being gone.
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
 * A roadmap as the SERVER builds it when the bot is unconfigured: the Discord
 * step skipped and therefore out of the count and the trail, so PayPal and tax
 * are the only two steps that exist.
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

/** The OUTAGE shape: the step applies, is unenforced, and still renders. */
function optionalDiscordRoadmap(): EditorOnboardingRoadmap {
  const base = skippedDiscordRoadmap();
  return {
    ...base,
    steps: base.steps.map((s) =>
      s.id === "discord" ? { ...s, skipped: false, optional: true } : s,
    ),
    discord: {
      ...NOT_CONFIGURED_GATE,
      reason: "rate_limited",
      message: "We couldn't reach Discord just now. Try again in a minute.",
    },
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
    roadmapState = { status: "ready", roadmap: optionalDiscordRoadmap() };

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-discord")).toBeInTheDocument(),
    );
    expect(screen.getByText(/couldn't reach Discord/i)).toBeInTheDocument();
  });
});
