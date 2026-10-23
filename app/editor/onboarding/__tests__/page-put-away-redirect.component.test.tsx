// @vitest-environment jsdom
/**
 * /editor/onboarding — PUT AWAY MEANS GONE, NOT A PLACEHOLDER.
 *
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*. Shown a "you put this
 * away" screen on the creator side, the owner rejected exactly that: *"you
 * misunderstand me, after onboaridng is put away the onboarding page sho8uld no
 * longer show up"*.
 *
 * ⚠️ THE REDIRECT REQUIRES `complete` TOO, AND THAT IS NOT DECORATION.
 * `app/editor/layout.tsx` bounces an editor with an INCOMPLETE roadmap TO this
 * page. If the dismissal redirected away regardless, those two redirects would
 * chase each other forever. So a dismissed editor whose setup later regresses
 * lands here and finds the real, unfinished checklist.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const routerReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// The roadmap half of the page is covered by its own suites; this one is about
// the page's redirect, so the embedded view is stubbed to keep it network-free.
vi.mock("@/components/editor/EditorOnboardingView", () => ({
  EditorOnboardingView: () => <div data-testid="roadmap-stub" />,
}));

import EditorOnboardingPage from "@/app/editor/onboarding/page";

let body: Record<string, unknown> = {};

beforeEach(() => {
  routerReplace.mockReset();
  body = { acknowledged: true, complete: true, display: { dismissed: false } };
  global.fetch = vi.fn(
    async () => new Response(JSON.stringify(body), { status: 200 }),
  ) as unknown as typeof fetch;
});

describe("/editor/onboarding — the put-away redirect", () => {
  it("put away AND complete → redirects to /editor/dashboard and renders nothing", async () => {
    body = { acknowledged: true, complete: true, display: { dismissed: true } };
    const { container } = render(<EditorOnboardingPage />);
    await waitFor(() =>
      expect(routerReplace).toHaveBeenCalledWith("/editor/dashboard"),
    );
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("not put away → the page renders as before", async () => {
    render(<EditorOnboardingPage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-stub")).toBeInTheDocument());
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("⛔ put away but INCOMPLETE → NO redirect, or it would fight the workspace lock forever", async () => {
    body = { acknowledged: true, complete: false, display: { dismissed: true } };
    render(<EditorOnboardingPage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-stub")).toBeInTheDocument());
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("a response with no `display` at all fails OPEN — the page stays", async () => {
    body = { acknowledged: true, complete: true };
    render(<EditorOnboardingPage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-stub")).toBeInTheDocument());
    expect(routerReplace).not.toHaveBeenCalled();
  });
});
