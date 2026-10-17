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

// The page now renders the `?discord=<status>` outcome of a just-finished link
// (2026-08-14): the OAuth callback lands an EDITOR here rather than on
// /settings, which an editor is bounced off. That needs the app router.
let currentSearch = new URLSearchParams();
const routerReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentSearch,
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

// The DTO cards render a placeholder until their fetch lands (the tax card's
// radiogroup is the visible case). A machine under load stretches that gap, so
// the stub makes it a FIXED, real one: every assertion about fetched UI must
// wait for it, on an idle laptop and on a busy one alike. Without this the
// race only showed up in a full run at load 68 (the PayPal field renders
// immediately, so a `waitFor` on it returned before the radiogroup existed).
const DTO_LATENCY_MS = 40;

function stubFetch() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const href = typeof input === "string" ? input : input.toString();
    if (href.includes("/api/editor/withdrawals") || href.includes("/api/editor/tax-form")) {
      await new Promise((r) => setTimeout(r, DTO_LATENCY_MS));
    }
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
  currentSearch = new URLSearchParams();
  routerReplace.mockClear();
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
    // The radiogroup only renders once the tax-form DTO has landed; the PayPal
    // field above is there from the first paint, so wait for this one too.
    expect(
      await screen.findByRole("radiogroup", { name: /Are you a US person/i }),
    ).toBeInTheDocument();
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

describe("the ?discord= outcome an editor gets after finishing the link", () => {
  // ⛔ THE GAP THIS CLOSES. The callback used to send everyone to
  // /settings?discord=<status>, where the creator card renders one of nine
  // specific sentences. An editor is confined to /editor, so they were bounced
  // and the outcome was lost: a cancelled consent screen, an expired request
  // and a Discord account already claimed by ANOTHER Ripple account all looked
  // identical, which is the "it did not work, and I will not say why" failure
  // this codebase keeps fixing.
  it("renders the SPECIFIC sentence for a cancelled consent screen", async () => {
    currentSearch = new URLSearchParams("discord=denied");
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);
    const notice = await screen.findByTestId("discord-link-notice");
    expect(notice.getAttribute("data-status")).toBe("denied");
    expect(notice.textContent).toMatch(/cancelled/i);
  });

  it("distinguishes an account already claimed by another Ripple user", async () => {
    // The one outcome where retrying with the SAME Discord account can never
    // work, so it must not read like the transient failures.
    currentSearch = new URLSearchParams("discord=already_linked");
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);
    const notice = await screen.findByTestId("discord-link-notice");
    expect(notice.getAttribute("data-status")).toBe("already_linked");
    expect(notice.textContent).toMatch(/another ripple account/i);
  });

  it("STRIPS the param so a refresh does not re-announce a stale outcome", async () => {
    currentSearch = new URLSearchParams("discord=linked");
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);
    await screen.findByTestId("discord-link-notice");
    // Back to the bare editor route, NOT /settings.
    expect(routerReplace).toHaveBeenCalledWith("/editor/onboarding", { scroll: false });
  });

  it("renders NOTHING when there is no outcome to report", async () => {
    currentSearch = new URLSearchParams();
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);
    await screen.findByTestId("editor-onboarding-step-discord");
    expect(screen.queryByTestId("discord-link-notice")).toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("ignores a hand-typed junk status rather than inventing one", async () => {
    currentSearch = new URLSearchParams("discord=lol");
    roadmapState = { status: "ready", roadmap: roadmap() };
    render(<EditorOnboardingView />);
    await screen.findByTestId("editor-onboarding-step-discord");
    expect(screen.queryByTestId("discord-link-notice")).toBeNull();
  });
});
