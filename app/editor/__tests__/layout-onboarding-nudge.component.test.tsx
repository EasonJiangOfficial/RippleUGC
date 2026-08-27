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
 * STALE-FIXTURE REPAIR (v2/catchup). The nudge used to read `{ complete }`
 * straight off the fetch; it now goes through
 * `useEditorOnboardingRoadmap`, which VALIDATES the payload shape
 * (`typeof complete === "boolean" && Array.isArray(steps)`) so a proxy/HTML
 * error page cannot render as a roadmap. `/api/editor/onboarding` really does
 * return `{ steps, complete, completedAt }`, so the contract is unchanged —
 * only this hand-written stub was thinner than the real response.
 *
 * `steps` is added by DEFAULT, and a caller may still omit it deliberately to
 * exercise the malformed-payload path.
 */
function mockOnboarding(body: unknown, ok = true) {
  const payload =
    body && typeof body === "object" && !("steps" in body)
      ? { steps: [], ...body }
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
});
