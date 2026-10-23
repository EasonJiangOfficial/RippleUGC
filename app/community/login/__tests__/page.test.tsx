// @vitest-environment jsdom
/**
 * Component tests for app/community/login/page.tsx — the Codex lockout fix.
 *
 * Before the fix this page called signIn("credentials") DIRECTLY, which the
 * `authorize` 2FA gate now rejects on an unrecognized device → community
 * leaders locked out. These tests assert the page now routes through the SAME
 * email-code 2FA flow as the creator login:
 *
 *  - A new (unrecognized) device → /2fa/start returns 2fa_required → the page
 *    shows the 6-digit code step and does NOT call signIn yet.
 *  - Entering the code → /2fa/verify → THEN signIn("credentials") → redirect to
 *    the community dashboard.
 *  - A recognized device → /2fa/start ok → signIn immediately (no code step).
 *  - There is NO "BRAND accounts must use the brand login" sign-out branch
 *    (community leaders ARE brand-role), so a brand-role session is NOT bounced.
 *
 * Mocks next-auth/react, next/navigation, and the 2FA client helpers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSignIn = vi.hoisted(() => vi.fn());
const mockSignOut = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());
const mockStart = vi.hoisted(() => vi.fn());
const mockVerify = vi.hoisted(() => vi.fn());
const nav = vi.hoisted(() => ({ search: "" }));

vi.mock("next-auth/react", () => ({
  signIn: (...a: unknown[]) => mockSignIn(...a),
  signOut: (...a: unknown[]) => mockSignOut(...a),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/lib/auth/client", () => ({
  startTwoFactor: (...a: unknown[]) => mockStart(...a),
  verifyTwoFactorCode: (...a: unknown[]) => mockVerify(...a),
}));

import CommunityLoginPage from "@/app/community/login/page";

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = "";
  mockSignIn.mockResolvedValue({ error: null });
});

async function fillCredentials() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Email address"), "leader@example.com");
  await user.type(screen.getByLabelText("Password"), "pw123456");
  return user;
}

describe("CommunityLoginPage 2FA flow", () => {
  it("new device → shows code step, does NOT sign in until the code is verified", async () => {
    mockStart.mockResolvedValue({ kind: "2fa_required", emailHint: "l•••@example.com" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();

    await user.click(screen.getByRole("button", { name: "Sign In" }));

    // start was called; signIn was NOT (we're at the code step now).
    await waitFor(() => expect(mockStart).toHaveBeenCalledWith("leader@example.com", "pw123456"));
    expect(mockSignIn).not.toHaveBeenCalled();
    // Code step UI is visible.
    expect(await screen.findByLabelText("6-digit code")).toBeInTheDocument();
    expect(screen.getByText(/l•••@example.com/)).toBeInTheDocument();
  });

  it("completes after verify: code → /2fa/verify → signIn → redirect to dashboard", async () => {
    mockStart.mockResolvedValue({ kind: "2fa_required", emailHint: "l•••@example.com" });
    mockVerify.mockResolvedValue({ kind: "ok" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    const codeInput = await screen.findByLabelText("6-digit code");
    await user.type(codeInput, "123456");
    await user.click(screen.getByRole("button", { name: /verify and sign in/i }));

    await waitFor(() =>
      expect(mockVerify).toHaveBeenCalledWith("leader@example.com", "pw123456", "123456"),
    );
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "leader@example.com",
        password: "pw123456",
      }),
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fcommunity%2Fdashboard"));
    // verify ran before signIn (the gate needs the passed flag first).
    expect(mockVerify.mock.invocationCallOrder[0]).toBeLessThan(
      mockSignIn.mock.invocationCallOrder[0],
    );
  });

  it("recognized device → /2fa/start ok → signIn immediately, no code step", async () => {
    mockStart.mockResolvedValue({ kind: "ok" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    expect(mockVerify).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("6-digit code")).not.toBeInTheDocument();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fcommunity%2Fdashboard"));
  });

  it("does NOT bounce a brand-role session (no sign-out branch for community leaders)", async () => {
    mockStart.mockResolvedValue({ kind: "ok" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fcommunity%2Fdashboard"));
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("start error → surfaces the message and never calls signIn", async () => {
    mockStart.mockResolvedValue({ kind: "error", message: "Invalid email or password" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    expect(await screen.findByText("Invalid email or password")).toBeInTheDocument();
    expect(mockSignIn).not.toHaveBeenCalled();
  });
});


describe("CommunityLoginPage creator offer continuation", () => {
  it.each(["password", "google"])("checks the offer before community callback for %s", async (method) => {
    nav.search = "callbackUrl=/community-view/catalyst";
    mockStart.mockResolvedValue({ kind: "ok" });
    render(<CommunityLoginPage />);
    const user = await fillCredentials();
    const destination = "/auth/continue?next=%2Fcommunity-view%2Fcatalyst";
    if (method === "password") {
      await user.click(screen.getByRole("button", { name: "Sign In" }));
      await waitFor(() => expect(mockPush).toHaveBeenCalledWith(destination));
    } else {
      await user.click(screen.getByRole("button", { name: /google/i }));
      await waitFor(() => expect(mockSignIn).toHaveBeenCalledWith("google", { callbackUrl: destination }));
    }
  });
});
