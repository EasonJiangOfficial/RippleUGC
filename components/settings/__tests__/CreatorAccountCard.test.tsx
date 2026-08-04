// @vitest-environment jsdom
/**
 * CreatorAccountCard tests — the brand-owner dual-account opt-in card.
 *
 * Focus: the round-2 NIT. A SUCCESSFUL write followed by a failing session
 * refresh must NOT read as a failure — the refresh retries once, and on
 * persistent failure the card shows accurate "may take a few minutes to
 * activate" copy (the flag IS persisted) instead of a misleading error toast.
 * Only a failed WRITE surfaces an error. Also pins the render gate (BRAND only)
 * and the POST/DELETE method mapping.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href} {...rest}>{children}</a>,
}));

const mockUseSession = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => mockToast }));

import { CreatorAccountCard } from "../CreatorAccountCard";

const fetchMock = vi.fn();

function stubSession(role: string, isCreatorEnabled: boolean) {
  mockUpdate.mockResolvedValue(undefined);
  mockUseSession.mockReturnValue({
    data: { user: { role, isCreatorEnabled } },
    update: mockUpdate,
  });
}

function okResponse() {
  return { ok: true, json: () => Promise.resolve({ success: true }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(okResponse());
});

describe("CreatorAccountCard · render gate", () => {
  it("renders nothing for a non-BRAND session (team member / creator)", () => {
    stubSession("CREATOR", false);
    const { container } = render(<CreatorAccountCard />);
    expect(container.firstChild).toBeNull();
  });

  it("renders the opt-in switch for the org owner (role BRAND)", () => {
    stubSession("BRAND", false);
    render(<CreatorAccountCard />);
    // The raw checkbox became the canonical ui/Toggle in the V2.1 restyle:
    // role="switch" + aria-checked, same off-by-default assertion.
    const toggle = screen.getByRole("switch", { name: /enable creator account/i });
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});

describe("CreatorAccountCard · enable (POST)", () => {
  it("POSTs, refreshes the session, and shows the ready copy", async () => {
    stubSession("BRAND", false);
    render(<CreatorAccountCard />);
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
        method: "POST",
      }),
    );
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockToast.success).toHaveBeenCalledWith(
      "Creator account enabled — your creator dashboard is ready.",
    );
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("shows the permanent-MAX copy when the enable placed the account on MAX (owner directive)", async () => {
    stubSession("BRAND", false);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          success: true,
          isCreatorEnabled: true,
          maxGranted: true,
        }),
    });
    render(<CreatorAccountCard />);
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockToast.success).toHaveBeenCalledWith(
      "Creator account enabled — you're on the MAX plan.",
    );
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("recovers from a single transient refresh failure (retry once) — still the ready copy", async () => {
    stubSession("BRAND", false);
    mockUpdate
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(undefined);
    render(<CreatorAccountCard />);
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockToast.success).toHaveBeenCalledWith(
      "Creator account enabled — your creator dashboard is ready.",
    );
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("on PERSISTENT refresh failure shows the accurate 'few minutes' copy — NOT an error (NIT)", async () => {
    stubSession("BRAND", false);
    mockUpdate.mockRejectedValue(new Error("still down"));
    render(<CreatorAccountCard />);
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockToast.success).toHaveBeenCalledWith(
      "Creator account enabled — access may take a few minutes to activate.",
    );
    // The DB write succeeded — the user must NOT see a failure.
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("shows an error toast (and does not refresh) when the WRITE itself fails", async () => {
    stubSession("BRAND", false);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: "Failed to update creator account status" }),
    });
    render(<CreatorAccountCard />);
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        "Failed to update creator account status",
      ),
    );
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});

describe("CreatorAccountCard · disable (DELETE)", () => {
  it("DELETEs and shows the non-destructive copy", async () => {
    stubSession("BRAND", true);
    render(<CreatorAccountCard />);
    // Already enabled → the switch is on; clicking it toggles OFF.
    fireEvent.click(screen.getByRole("switch", { name: /enable creator account/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
        method: "DELETE",
      }),
    );
    expect(mockToast.success).toHaveBeenCalledWith(
      "Creator account disabled. Your creator data is untouched.",
    );
  });
});
