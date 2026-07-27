// @vitest-environment jsdom
/**
 * PendingInviteResolver — the fix for the "signup via an invite link doesn't
 * join the org" bug. When authenticated, it consumes the invite the landing
 * pages stashed in localStorage (a magic-link TOKEN or a shareable CODE) and
 * calls the matching accept endpoint, so completing signup actually joins.
 *
 * Locks: reads the stashed token → POST /accept + clears + success toast;
 * reads the stashed code → POST /connect + clears + toast; no-op when nothing
 * is stashed; unauthenticated never consumes; BRAND accounts drop the value
 * without calling an endpoint; a wrong-email 403 surfaces its message.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

const useSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => useSession() }));

const refresh = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace, push: vi.fn() }),
}));

const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));

import { PendingInviteResolver } from "@/components/invites/PendingInviteResolver";
import {
  PENDING_INVITE_TOKEN_KEY,
  PENDING_INVITE_CODE_KEY,
  stashPendingInviteToken,
  stashPendingInviteCode,
  isResolvingPendingInvite,
} from "@/lib/invites/pending-invite-storage";

const fetchMock = vi.fn();

function authed(role = "CREATOR") {
  useSession.mockReturnValue({
    status: "authenticated",
    data: { user: { id: "u1", role } },
  });
}

function jsonRes(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("PendingInviteResolver", () => {
  it("accepts a stashed magic-link token, clears it, and toasts success", async () => {
    authed();
    stashPendingInviteToken("tok_abc");
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, { success: true, campaign: { id: "c1", name: "NutriCo" } }),
    );

    render(<PendingInviteResolver />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/invites/tok_abc/accept",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Joined NutriCo!"));
    expect(refresh).toHaveBeenCalled();
    // Lands them on the dashboard (both roadmaps co-render there), winning the
    // race against AppLayout's onboarding-wizard redirect.
    expect(replace).toHaveBeenCalledWith("/dashboard");
    // The resolving flag is released once the join settles (AppLayout can
    // resume its normal onboarding check).
    await waitFor(() => expect(isResolvingPendingInvite()).toBe(false));
  });

  it("joins with a stashed invite code via /api/campaigns/connect", async () => {
    authed();
    stashPendingInviteCode("CODE123");
    fetchMock.mockResolvedValueOnce(jsonRes(200, { message: 'Joined "X" by Y' }));

    render(<PendingInviteResolver />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/campaigns/connect",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ inviteCode: "CODE123" }),
        }),
      ),
    );
    expect(window.localStorage.getItem(PENDING_INVITE_CODE_KEY)).toBeNull();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Joined "X" by Y'));
  });

  it("does nothing when there is no stashed invite", async () => {
    authed();
    render(<PendingInviteResolver />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never consumes the invite while unauthenticated", async () => {
    useSession.mockReturnValue({ status: "unauthenticated", data: null });
    stashPendingInviteToken("tok_abc");
    render(<PendingInviteResolver />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    // Token stays for after they sign in.
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBe("tok_abc");
  });

  it("drops a stray invite for a BRAND account without calling any endpoint", async () => {
    authed("BRAND");
    stashPendingInviteToken("tok_abc");
    render(<PendingInviteResolver />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
  });

  it("lands on the community's member view when the accept reports a COMMUNITY redirectTo", async () => {
    authed();
    stashPendingInviteToken("tok_abc");
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, {
        success: true,
        redirectTo: "/community-view/community-1",
        campaign: { id: "c1", name: "Program" },
      }),
    );

    render(<PendingInviteResolver />);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Joined Program!"));
    // The whole point of the invite link: land on the community itself, not
    // the generic /dashboard.
    expect(replace).toHaveBeenCalledWith("/community-view/community-1");
  });

  it("lands on the community's member view when the connect reports a COMMUNITY redirectTo", async () => {
    authed();
    stashPendingInviteCode("CODE123");
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, { message: "Joined!", redirectTo: "/community-view/community-1" }),
    );

    render(<PendingInviteResolver />);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Joined!"));
    expect(replace).toHaveBeenCalledWith("/community-view/community-1");
  });

  it("surfaces the wrong-email failure and clears the token (no infinite retry)", async () => {
    authed();
    stashPendingInviteToken("tok_abc");
    fetchMock.mockResolvedValueOnce(
      jsonRes(403, {
        error:
          "This invite was sent to a different email. Log in with the invited email to accept.",
      }),
    );

    render(<PendingInviteResolver />);

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining("different email"),
      ),
    );
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
