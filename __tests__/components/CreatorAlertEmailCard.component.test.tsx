// @vitest-environment jsdom
/**
 * Smoke tests for the org-account "Creator alert emails" toggle card
 * (components/settings/CreatorAlertEmailCard.tsx), following the existing
 * prefs-card test pattern (ApprovalModeCard):
 *   - renders ONLY for the org account (session role BRAND); a delegated
 *     leader/creator session renders nothing (their toggle is the
 *     per-membership one on the team page)
 *   - loads User.emailOnCreatorAlerts from GET /api/user/profile
 *   - PATCHes { emailOnCreatorAlerts } optimistically on click
 *   - rolls the checkbox back when the PATCH fails
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CreatorAlertEmailCard } from "@/components/settings/CreatorAlertEmailCard";
import { ToastProvider } from "@/lib/toast-context";

const sessionMock = vi.hoisted(() => ({ useSession: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: sessionMock.useSession }));

const fetchMock = vi.fn();

function brandSession() {
  sessionMock.useSession.mockReturnValue({
    data: { user: { id: "org-1", role: "BRAND" } },
    status: "authenticated",
  });
}

function creatorSession() {
  sessionMock.useSession.mockReturnValue({
    data: { user: { id: "u-1", role: "CREATOR" } },
    status: "authenticated",
  });
}

function renderCard() {
  return render(
    <ToastProvider>
      <CreatorAlertEmailCard />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  brandSession();
});
afterEach(() => vi.unstubAllGlobals());

describe("CreatorAlertEmailCard", () => {
  it("renders nothing (and fetches nothing) for a non-org session", () => {
    creatorSession();
    const { container } = renderCard();
    expect(container.firstChild).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads the org pref and reflects an opted-out state", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ emailOnCreatorAlerts: false }),
    });
    renderCard();

    const toggle = await screen.findByRole("checkbox", {
      name: /creator alert emails/i,
    });
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(fetchMock).toHaveBeenCalledWith("/api/user/profile");
  });

  it("PATCHes the flipped value optimistically", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ emailOnCreatorAlerts: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ emailOnCreatorAlerts: false }),
      });
    renderCard();

    const toggle = await screen.findByRole("checkbox", {
      name: /creator alert emails/i,
    });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked(); // optimistic
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/user/profile" &&
          (init as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      expect(JSON.parse((patch?.[1] as RequestInit).body as string)).toEqual({
        emailOnCreatorAlerts: false,
      });
    });
    expect(toggle).not.toBeChecked();
  });

  it("rolls back when the PATCH fails", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ emailOnCreatorAlerts: true }),
      })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "nope" }),
      });
    renderCard();

    const toggle = await screen.findByRole("checkbox", {
      name: /creator alert emails/i,
    });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked()); // rolled back
  });
});
