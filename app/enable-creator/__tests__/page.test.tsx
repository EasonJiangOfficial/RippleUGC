// @vitest-environment jsdom
/**
 * Tests for app/enable-creator/page.tsx — the post-login "enable your creator
 * account" step of the dual-account signup bridge (feature #60, Phase 2).
 *
 * Two layers:
 *  1. resolveEnableStepView (pure) — the adversarial role branch: ADMIN and the
 *     dedicated VA role are decided BEFORE the enable CTA so neither is ever
 *     offered a creator account; CREATOR = already a creator; BRAND+enabled =
 *     idempotent; BRAND (+ any other) not-enabled = the enable CTA.
 *  2. The component — UNAUTH is redirected to /login (the flag can't flip
 *     without a session), the main BRAND-not-enabled case POSTs the existing
 *     self-scoped enable route (via the REAL toggleCreatorAccount + a mocked
 *     fetch) and lands on the creator dashboard, a write failure surfaces an
 *     error and never navigates, and the already-enabled case is idempotent.
 *
 * Mocks next-auth/react (useSession) + next/navigation. The enable itself runs
 * the REAL lib/creator/toggle-account against a mocked fetch — so the POST +
 * session-refresh path is exercised, not stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resolveEnableStepView } from "@/app/enable-creator/step-view";

const mockPush = vi.hoisted(() => vi.fn());
const mockReplace = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const sess = vi.hoisted(
  () => ({ data: null as unknown, status: "loading" as string }),
);

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: sess.data, status: sess.status, update: mockUpdate }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

import EnableCreatorPage from "@/app/enable-creator/page";

const fetchMock = vi.fn();

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}
function fail(status: number, body: unknown) {
  return { ok: false, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  sess.data = null;
  sess.status = "loading";
  global.fetch = fetchMock as unknown as typeof fetch;
  mockUpdate.mockResolvedValue(undefined);
});

describe("resolveEnableStepView — adversarial role branch", () => {
  it("ADMIN (adminRole) is decided BEFORE any enable — even a BRAND admin", () => {
    expect(
      resolveEnableStepView({ role: "BRAND", adminRole: "ADMIN" }),
    ).toBe("admin");
    expect(
      resolveEnableStepView({ role: "CREATOR", adminRole: "ADMIN" }),
    ).toBe("admin");
  });

  it("dedicated VA global role is ineligible (never offered enable)", () => {
    expect(resolveEnableStepView({ role: "VA" })).toBe("va-ineligible");
  });

  it("CREATOR (incl. staff team seats) is already a creator", () => {
    expect(resolveEnableStepView({ role: "CREATOR" })).toBe("already-creator");
  });

  it("BRAND already enabled is idempotent", () => {
    expect(
      resolveEnableStepView({ role: "BRAND", isCreatorEnabled: true }),
    ).toBe("already-enabled");
  });

  it("BRAND not enabled (brand OR community) is the enable CTA", () => {
    expect(
      resolveEnableStepView({ role: "BRAND", isCreatorEnabled: false }),
    ).toBe("enable");
    expect(resolveEnableStepView(undefined)).toBe("enable");
  });
});

describe("EnableCreatorPage — unauthenticated redirects to login (no flag flip)", () => {
  it("redirects to /login with the enable-step callbackUrl and never POSTs", async () => {
    sess.status = "unauthenticated";
    render(<EnableCreatorPage />);
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        "/login?callbackUrl=%2Fenable-creator",
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("EnableCreatorPage — BRAND owner enables (the main bridge case)", () => {
  it("POSTs the self-scoped enable route then lands on the creator dashboard", async () => {
    sess.status = "authenticated";
    sess.data = { user: { role: "BRAND", isCreatorEnabled: false } };
    fetchMock.mockResolvedValue(
      ok({ success: true, isCreatorEnabled: true, maxGranted: true }),
    );

    const user = userEvent.setup();
    render(<EnableCreatorPage />);
    await user.click(
      screen.getByRole("button", { name: /enable creator account/i }),
    );

    // Calls the EXISTING enable endpoint via POST (self-scoped, auth-required).
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/user/enable-creator");
    expect((init as RequestInit).method).toBe("POST");
    // Session refreshed then routed to the creator home.
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("a failed enable surfaces an error and does NOT navigate", async () => {
    sess.status = "authenticated";
    sess.data = { user: { role: "BRAND", isCreatorEnabled: false } };
    fetchMock.mockResolvedValue(
      fail(500, { error: "Failed to update creator account status" }),
    );

    const user = userEvent.setup();
    render(<EnableCreatorPage />);
    await user.click(
      screen.getByRole("button", { name: /enable creator account/i }),
    );

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("a 403 role-gate rejection renders the 'ask a manager/owner' blocked state, not a transient error", async () => {
    sess.status = "authenticated";
    sess.data = { user: { role: "BRAND", isCreatorEnabled: false } };
    fetchMock.mockResolvedValue(
      fail(403, {
        error:
          "Only workspace managers and owners can add a creator account. Ask a manager or owner to enable it for you.",
      }),
    );

    const user = userEvent.setup();
    render(<EnableCreatorPage />);
    await user.click(
      screen.getByRole("button", { name: /enable creator account/i }),
    );

    // Dedicated blocked panel — the enable CTA is replaced, not just an alert.
    await waitFor(() =>
      expect(screen.getByTestId("enable-creator-denied")).toBeTruthy(),
    );
    expect(
      screen.getByText(/ask a manager or owner on your team/i),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /enable creator account/i }),
    ).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("EnableCreatorPage — idempotent + non-brand cases render, don't POST", () => {
  it("already-enabled BRAND shows a friendly link, no enable button, no POST", async () => {
    sess.status = "authenticated";
    sess.data = { user: { role: "BRAND", isCreatorEnabled: true } };
    render(<EnableCreatorPage />);
    expect(
      screen.getByText(/creator account is already enabled/i),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /enable creator account/i }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ADMIN sees the admin console panel, never an enable button", async () => {
    sess.status = "authenticated";
    sess.data = { user: { role: "BRAND", adminRole: "ADMIN" } };
    render(<EnableCreatorPage />);
    expect(screen.getByText(/signed in as an admin/i)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /enable creator account/i }),
    ).toBeNull();
  });
});
