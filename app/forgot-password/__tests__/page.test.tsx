// @vitest-environment jsdom
/**
 * Component tests for app/forgot-password/page.tsx — the Codex lockout fix for
 * the post-password-reset auto sign-in.
 *
 * The reset code just proved email ownership, so a redundant 2FA email code
 * before the auto sign-in is bad UX. The fix: before the auto signIn, call
 * establishTrustedDevice() to set the device's 2fa-passed state server-side so
 * the `authorize` gate admits the immediate signIn WITHOUT a code.
 *
 * Asserts:
 *  - On a successful reset, establishTrustedDevice is called (with the NEW
 *    password) BEFORE signIn, then the user is redirected — no lockout.
 *  - Best-effort: even if it errors, signIn still runs.
 *
 * Mocks next-auth/react, next/navigation, the 2FA client helper, and fetch
 * (forgot-password + reset-password endpoints).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSignIn = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());
const mockEstablish = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  signIn: (...a: unknown[]) => mockSignIn(...a),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));
vi.mock("@/lib/auth/client", () => ({
  establishTrustedDevice: (...a: unknown[]) => mockEstablish(...a),
}));

import ForgotPasswordPage from "@/app/forgot-password/page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockSignIn.mockResolvedValue({ error: null });
  mockEstablish.mockResolvedValue({ kind: "ok" });
});

/** Drive email → code → password steps up to (but not submitting) the reset. */
async function reachPasswordStep() {
  const user = userEvent.setup();
  // forgot-password POST (send code) succeeds → advances to the code step.
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
  render(<ForgotPasswordPage />);

  await user.type(screen.getByPlaceholderText("Email address"), "jane@example.com");
  await user.click(screen.getByRole("button", { name: /send reset code/i }));

  const codeInput = await screen.findByPlaceholderText("000000");
  await user.type(codeInput, "111111");
  await user.click(screen.getByRole("button", { name: /^continue$/i }));

  const pwInput = await screen.findByPlaceholderText(/new password/i);
  return { user, pwInput };
}

describe("ForgotPasswordPage post-reset auto sign-in", () => {
  it("establishes the device-pass (new password) BEFORE signIn, then redirects", async () => {
    const { user, pwInput } = await reachPasswordStep();
    // reset-password POST succeeds.
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "reset" }));

    await user.type(pwInput, "newpass123");
    await user.click(screen.getByRole("button", { name: /reset password & sign in/i }));

    await waitFor(() =>
      expect(mockEstablish).toHaveBeenCalledWith("jane@example.com", "newpass123"),
    );
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "jane@example.com",
        password: "newpass123",
      }),
    );
    expect(mockEstablish.mock.invocationCallOrder[0]).toBeLessThan(
      mockSignIn.mock.invocationCallOrder[0],
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("still signs in when establishTrustedDevice errors (best-effort)", async () => {
    const { user, pwInput } = await reachPasswordStep();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "reset" }));
    mockEstablish.mockResolvedValue({ kind: "error", message: "redis down" });

    await user.type(pwInput, "newpass123");
    await user.click(screen.getByRole("button", { name: /reset password & sign in/i }));

    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });
});
