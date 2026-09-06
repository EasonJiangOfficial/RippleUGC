// @vitest-environment jsdom
/**
 * The layout's onboarding NUDGE — not the gate.
 *
 * `requireEditor` is the enforcement point. This layout only sends an editor
 * who owes onboarding to the screen that clears it, and it must do so on a
 * DEFINITE `complete: false` only: every editor on production today has no
 * `EditorProfile` row, and a nudge that fires on a loading or failed answer
 * would bounce the entire roster off their dashboard.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const replace = vi.hoisted(() => vi.fn());
let pathname = "/editor/dashboard";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { role: "CREATOR", teamMemberships: [{ role: "EDITOR" }] } },
    status: "authenticated",
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => pathname,
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ status: "not-impersonating", retry: vi.fn() }),
}));
vi.mock("@/components/layout/WorkspaceShell", () => ({
  WorkspaceShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="workspace-shell">{children}</div>
  ),
}));

import EditorLayout from "@/app/editor/layout";

/**
 * STALE-FIXTURE REPAIR (v2/catchup), WIDENED 2026-08-27.
 *
 * The nudge used to read `{ complete }` straight off the fetch; it now goes
 * through `useEditorOnboardingRoadmap`, which VALIDATES the payload shape so a
 * proxy/HTML error page cannot render as a roadmap.
 *
 * ⚠️ THAT GUARD WAS TIGHTENED (owner 2026-08-27: *"there should be an
 * onboaridng page for editors too"*). `{complete, steps}` alone is no longer
 * enough, because the FOUR-STEP BRIEF satisfied exactly that — and
 * `/api/editor/onboarding` was serving the brief, so this layout's lock was
 * silently gating on "did the editor press a button" instead of on Discord /
 * PayPal / tax. The route now serves `getEditorOnboardingRoadmap`, so the
 * fixture's default carries the roadmap's own markers (`pct`, `trail`,
 * `discord`). NOT A WEAKENING: every assertion below is unchanged, and the
 * malformed-payload path is still reachable by passing them explicitly.
 *
 * ⚠️ `acknowledged` JOINED THE MARKERS (QA editing-assignment-09). The lock is
 * now `editorWorkspaceOnboarded` — the live steps AND the brief's
 * acknowledgement — and `useEditorOnboardingRoadmap`'s shape guard requires
 * the field for `status: "ready"`. `true` is the DEFAULT so every case below
 * keeps testing exactly what it tested before (the steps half); the
 * acknowledgement half gets its own case at the bottom of this file, which
 * overrides it.
 */
const ROADMAP_MARKERS = {
  steps: [],
  trail: [],
  pct: 0,
  acknowledged: true,
  discord: {
    allowed: false,
    reason: "not_linked",
    message: "Connect your Discord account.",
    joinUrl: "https://discord.gg/test",
    actionLabel: "Connect Discord",
    userActionable: true,
  },
};

function mockOnboarding(body: unknown, ok = true) {
  const payload =
    body && typeof body === "object" && !("steps" in body)
      ? { ...ROADMAP_MARKERS, ...body }
      : body;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, json: async () => payload })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  pathname = "/editor/dashboard";
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("onboarding nudge", () => {
  it("sends an editor who owes onboarding to /editor/onboarding", async () => {
    mockOnboarding({ complete: false });

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/editor/onboarding"));
  });

  it("does NOT redirect an editor who is already ON the onboarding page", async () => {
    pathname = "/editor/onboarding";
    mockOnboarding({ complete: false });

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(screen.getByText("child")).toBeInTheDocument());
    expect(replace).not.toHaveBeenCalledWith("/editor/onboarding");
  });

  it("does NOT redirect an editor with NO profile (complete: true)", async () => {
    mockOnboarding({ complete: true });

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(screen.getByText("child")).toBeInTheDocument());
    expect(replace).not.toHaveBeenCalled();
  });

  it("does NOT redirect when the check FAILS — a blip is not a bounce", async () => {
    mockOnboarding({}, false);

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(screen.getByText("child")).toBeInTheDocument());
    expect(replace).not.toHaveBeenCalled();
  });

  /**
   * REGRESSION — QA editing-assignment-09.
   *
   * ⛔ EVERY STEP DONE IS NOT "ONBOARDED". `complete` is the three LIVE
   * predicates (Discord / PayPal / tax) and is what `claimEditRequest`
   * refuses on; the BRIEF'S ACKNOWLEDGEMENT is a separate fact, and it is the
   * one `requireEditor` gates every single /api/editor route on
   * (`editorOnboardingBlocks`, lib/editor/auth.ts).
   *
   * The lock used to read `complete` ALONE. An APPROVED editor who had
   * finished all three steps but never pressed confirm therefore sailed past
   * it and was then 403'd by every request the workspace made: "Dashboard
   * failed (403)", "Could not load the marketplace", and a FABRICATED "6 OF 6
   * ACTIVE JOBS — you're at the limit" strip (the marketplace board's
   * at-capacity fetch-failure fallback) while holding one job. Nothing on
   * screen named the confirm button that would have cleared it.
   *
   * The bounce is the fix AND the signpost: /editor/onboarding is the page
   * that button is on.
   */
  it("sends an editor who did every step but never pressed confirm to /editor/onboarding", async () => {
    mockOnboarding({ complete: true, acknowledged: false });

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/editor/onboarding"));
  });

  it("does NOT bounce that same editor away from /editor/onboarding itself", async () => {
    // Otherwise the fix above is a redirect loop onto the one page that can
    // clear it — the exemption list is what makes the bounce terminate.
    pathname = "/editor/onboarding";
    mockOnboarding({ complete: true, acknowledged: false });

    render(
      <EditorLayout>
        <div>child</div>
      </EditorLayout>,
    );

    await waitFor(() => expect(screen.getByText("child")).toBeInTheDocument());
    expect(replace).not.toHaveBeenCalledWith("/editor/onboarding");
  });
});
