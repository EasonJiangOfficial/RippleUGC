// @vitest-environment jsdom
/**
 * "BRING ONBOARDING BACK" — the editor's undo, in Settings.
 *
 * The dismissal must be reversible: `/editor/onboarding` reports LIVE setup
 * state (Discord / PayPal / tax), and a one-way door on a page like that is a
 * support ticket. The undo cannot live on the page itself — the page redirects
 * a dismissed editor away before it renders — so it lives in editor Settings,
 * exactly where the creator's does.
 *
 * Pins:
 *  - nothing renders unless it has ACTUALLY been put away (a "bring it back"
 *    button for something that never went away is noise);
 *  - pressing it PATCHes `{dismissed:false}` and navigates to the page, so the
 *    editor lands on the thing they just asked for;
 *  - a failed read renders nothing rather than a broken control.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const routerPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), refresh: vi.fn() }),
}));

import { EditorOnboardingBringBackCard } from "@/components/editor/EditorOnboardingBringBackCard";

const patchCalls: unknown[] = [];
let getBody: unknown = { display: { dismissed: true } };
let getOk = true;

beforeEach(() => {
  routerPush.mockReset();
  patchCalls.length = 0;
  getBody = { display: { dismissed: true } };
  getOk = true;
  global.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      patchCalls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify(getBody), { status: getOk ? 200 : 500 });
  }) as unknown as typeof fetch;
});

describe("EditorOnboardingBringBackCard", () => {
  it("renders nothing when onboarding has NOT been put away", async () => {
    getBody = { display: { dismissed: false } };
    const { container } = render(<EditorOnboardingBringBackCard />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("renders nothing on a failed read", async () => {
    getOk = false;
    const { container } = render(<EditorOnboardingBringBackCard />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("offers the undo once it HAS been put away, and pressing it clears the stamp and opens the page", async () => {
    render(<EditorOnboardingBringBackCard />);
    const card = await screen.findByTestId("editor-onboarding-bring-back");
    expect(card).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /bring back/i }));
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]).toEqual({ dismissed: false });
    await waitFor(() =>
      expect(routerPush).toHaveBeenCalledWith("/editor/onboarding"),
    );
  });
});
