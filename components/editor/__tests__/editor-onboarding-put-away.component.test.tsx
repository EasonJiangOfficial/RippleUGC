// @vitest-environment jsdom
/**
 * "PUT ONBOARDING AWAY" — the editor's dismissal, and the three rules that
 * make it safe.
 *
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*.
 *
 * Pins:
 *  1. THE CONTROL DOES NOT EXIST UNTIL THE CHECKLIST IS GENUINELY COMPLETE.
 *     `roadmap.complete` is the LIVE predicate; offering "put it away" to an
 *     editor who still cannot claim a job would hide the one screen that tells
 *     them why.
 *  2. Pressing it PATCHes `{dismissed:true}` — a display stamp — and LEAVES the
 *     page for /editor/dashboard. No farewell card: a placeholder explaining
 *     its own absence IS the page still showing up.
 *  3. It is gone once already put away, so the button can never be a toggle
 *     that re-dismisses an already dismissed page.
 *
 * ⚠️ NO NETWORK. Same harness as editor-onboarding-view.component.test.tsx: the
 * roadmap comes from a mocked `useEditorOnboardingRoadmap`, and `fetch` answers
 * the two DTOs the embedded PayPal/tax cards need.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

const routerReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";

function roadmap(overrides: Partial<EditorOnboardingRoadmap> = {}): EditorOnboardingRoadmap {
  return {
    steps: [
      { id: "discord", title: "Join the Ripple Discord", description: "", completed: true, skipped: false },
      { id: "paypal", title: "Add your PayPal payout email", description: "", completed: true, skipped: false },
      { id: "tax", title: "Sign and upload your tax form", description: "", completed: true, skipped: false },
    ],
    trail: [
      { status: "done", completed: true },
      { status: "done", completed: true },
      { status: "done", completed: true },
    ],
    done: 3,
    total: 3,
    pct: 100,
    nextStep: null,
    complete: true,
    discord: {
      allowed: true,
      reason: "ok",
      message: "You're in.",
      joinUrl: "https://discord.gg/real-invite",
      actionLabel: "Join the Discord",
      userActionable: false,
    },
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    usPerson: true,
    hasTaxForm: true,
    ...overrides,
  };
}

const patchCalls: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  routerReplace.mockReset();
  patchCalls.length = 0;
  roadmapState = { status: "ready", roadmap: roadmap() };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input.toString();
    if (init?.method === "PATCH") {
      patchCalls.push({ url: href, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (href.includes("/api/editor/withdrawals")) {
      return new Response(
        JSON.stringify({ hasDestination: true, paypalEmailMasked: "ed****@example.com" }),
        { status: 200 },
      );
    }
    if (href.includes("/api/editor/tax-form")) {
      return new Response(
        JSON.stringify({
          usPerson: true,
          requiredFormType: "W9",
          allowedFormTypes: [],
          forms: [],
          onFile: true,
          filedFormType: "W9",
          filedLabel: "W-9",
          filedAt: null,
          satisfied: true,
          filedFormMismatch: false,
          maxBytes: 10_000_000,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
});

describe("editor onboarding — put the page away", () => {
  it("is NOT offered while the checklist is incomplete", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({
        complete: false,
        done: 2,
        pct: 67,
        hasTaxForm: false,
      }),
    };
    render(<EditorOnboardingView />);
    await waitFor(() => expect(screen.getByTestId("editor-onboarding-pct")).toBeInTheDocument());
    expect(screen.queryByTestId("editor-onboarding-dismiss")).toBeNull();
  });

  it("is offered once the checklist is complete", async () => {
    render(<EditorOnboardingView />);
    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-dismiss")).toBeInTheDocument(),
    );
  });

  it("pressing it PATCHes {dismissed:true} and leaves the page", async () => {
    render(<EditorOnboardingView />);
    const button = await screen.findByTestId("editor-onboarding-dismiss");
    fireEvent.click(button);
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0].url).toContain("/api/editor/onboarding");
    expect(patchCalls[0].body).toEqual({ dismissed: true });
    await waitFor(() =>
      expect(routerReplace).toHaveBeenCalledWith("/editor/dashboard"),
    );
  });

  it("is gone once it has already been put away", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({ display: { dismissed: true } }),
    };
    render(<EditorOnboardingView />);
    await waitFor(() => expect(screen.getByTestId("editor-onboarding-pct")).toBeInTheDocument());
    expect(screen.queryByTestId("editor-onboarding-dismiss")).toBeNull();
  });

  it("⛔ dismissal changes NOTHING about what the editor may do — the payout and tax cards still render", async () => {
    roadmapState = {
      status: "ready",
      roadmap: roadmap({ display: { dismissed: true } }),
    };
    render(<EditorOnboardingView />);
    await waitFor(() =>
      expect(screen.getByTestId("editor-onboarding-step-paypal")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("editor-onboarding-step-tax")).toBeInTheDocument();
  });
});
