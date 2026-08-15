// @vitest-environment jsdom
/**
 * components/editor/__tests__/editor-onboarding-view.component.test.tsx
 *
 * Pins the THREE DISCORD STATES on the onboarding roadmap page itself:
 *   1. bot not configured — no clickable Join button, honest "not your fault"
 *      copy.
 *   2. bot configured, not in guild — a Join button whose href IS the real
 *      invite (joinUrl).
 *   3. already a member — no button, a confirmed sentence instead.
 * Plus that the PayPal + tax cards render (proving reuse — no rebuilt form),
 * and the roadmap header's % / complete state.
 *
 * ⚠️ NO NETWORK. `fetch` is stubbed for /api/editor/withdrawals and
 * /api/editor/tax-form (the two DTOs the embedded cards need); the roadmap
 * itself comes from a mocked `useEditorOnboardingRoadmap`, matching the
 * pattern `layout-onboarding-lock.component.test.tsx` uses.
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

import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";

function roadmap(overrides: Partial<EditorOnboardingRoadmap> = {}): EditorOnboardingRoadmap {
  return {
    steps: [
      { id: "discord", title: "Join the Ripple Discord", description: "", completed: false, skipped: false },
      { id: "paypal", title: "Add your PayPal payout email", description: "", completed: false, skipped: false },
      { id: "tax", title: "Sign and upload your tax form", description: "", completed: false, skipped: false },
    ],
    trail: [
      { status: "upcoming", completed: false },
      { status: "upcoming", completed: false },
      { status: "upcoming", completed: false },
    ],
    done: 0,
    total: 3,
    pct: 0,
    nextStep: null,
    complete: false,
    discord: {
      allowed: false,
      reason: "not_in_guild",
      message: "Join the Ripple Discord with the account you connected.",
      joinUrl: "https://discord.gg/real-invite",
      actionLabel: "Join the Discord",
      userActionable: true,
    },
    hasDestination: false,
    paypalEmailMasked: null,
    usPerson: null,
    hasTaxForm: false,
    ...overrides,
  };
}

function stubFetch() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const href = typeof input === "string" ? input : input.toString();
    if (href.includes("/api/editor/withdrawals")) {
      return new Response(
        JSON.stringify({ hasDestination: false, paypalEmailMasked: null }),
        { status: 200 },
      );
    }
    if (href.includes("/api/editor/tax-form")) {
      return new Response(
        JSON.stringify({
          usPerson: null,
          requiredFormType: null,
          allowedFormTypes: [],
          forms: [],
          onFile: false,
          filedFormType: null,
          filedLabel: null,
          filedAt: null,
          satisfied: false,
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
  refresh.mockClear();
  stubFetch();
});

describe("EditorOnboardingView — the Discord step's three states", () => {
  it("state 1: bot not configured — no clickable Join button, honest not-our-fault copy", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({
        discord: {
          allowed: false,
          reason: "not_configured",
          message:
            "Withdrawals are temporarily unavailable: the Discord check isn't set up on our side yet.",
          joinUrl: "https://discord.gg/real-invite",
          actionLabel: "Join the Discord",
          userActionable: false,
        },
      }),
    };

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-discord")).toBeInTheDocument(),
    );
    const step = screen.getByTestId("editor-onboarding-step-discord");
    // Never render a clickable Join that would fail — no link at all here.
    expect(step.querySelector("a")).toBeNull();
    expect(screen.getByText(/isn't set up on our side yet/i)).toBeInTheDocument();
  });

  it("state 2: bot configured, editor not in the guild — a Join button targeting the real invite", async () => {
    roadmapState = { status: "ready", roadmap: roadmap() }; // default: not_in_guild

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-discord")).toBeInTheDocument(),
    );
    const link = screen.getByRole("link", { name: "Join the Discord" });
    expect(link).toHaveAttribute("href", "https://discord.gg/real-invite");
  });

  it("state 3: already a member — no button, a confirmed sentence instead", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({
        discord: {
          allowed: true,
          reason: "member",
          message: "You're in the Ripple Discord.",
          joinUrl: "https://discord.gg/real-invite",
          actionLabel: "Open Discord",
          userActionable: false,
        },
      }),
    };

    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-discord")).toBeInTheDocument(),
    );
    const step = screen.getByTestId("editor-onboarding-step-discord");
    expect(step.querySelector("a")).toBeNull();
    expect(screen.getByText(/private channel are set up/i)).toBeInTheDocument();
  });
});

describe("EditorOnboardingView — reuses the existing controls, doesn't rebuild them", () => {
  it("renders the real PayPal email input and the real US-person radiogroup", async () => {
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByLabelText(/Your PayPal email/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("radiogroup", { name: /Are you a US person/i })).toBeInTheDocument();
  });

  it("shows the roadmap's percentage and step count", async () => {
    roadmapState = { status: "ready", roadmap: roadmap({ done: 1, total: 3, pct: 33 }) };
    render(<EditorOnboardingView />);

    await waitFor(() => expect(screen.getByTestId("editor-onboarding-pct")).toHaveTextContent("33%"));
  });

  it("a fully complete roadmap shows the confirmed-complete message", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({
        done: 3,
        total: 3,
        pct: 100,
        complete: true,
        discord: {
          allowed: true,
          reason: "member",
          message: "You're in.",
          joinUrl: "https://discord.gg/real-invite",
          actionLabel: "Open Discord",
          userActionable: false,
        },
      }),
    };
    render(<EditorOnboardingView />);

    await waitFor(() =>
      expect(screen.getByText(/you can claim jobs from the marketplace/i)).toBeInTheDocument(),
    );
  });
});
