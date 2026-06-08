// @vitest-environment jsdom
/**
 * Component tests for app/register/page.tsx — the Codex lockout fix for the
 * post-registration auto sign-in.
 *
 * The user just proved email ownership via the verify-email code, so a SECOND
 * 2FA email code before the auto sign-in is bad UX. The fix: before the auto
 * signIn, call establishTrustedDevice() to set the device's 2fa-passed state
 * server-side so the `authorize` gate admits the immediate signIn WITHOUT a
 * code.
 *
 * Asserts:
 *  - On a successful verify, establishTrustedDevice is called BEFORE signIn
 *    (the gate needs the passed state first), then the user is redirected — no
 *    code step, no lockout.
 *  - establishTrustedDevice is best-effort: even if it errors, signIn still
 *    runs (worst case a redundant code, never a hard block).
 *
 * Mocks next-auth/react, next/navigation, the 2FA client helper, and fetch
 * (register + verify-email endpoints).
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

import RegisterPage from "@/app/register/page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockSignIn.mockResolvedValue({ error: null });
  mockEstablish.mockResolvedValue({ kind: "ok" });
  // window.location.search is read for callbackUrl — default empty is fine.
});

/** Drive register → verify steps up to (but not clicking) the final verify. */
async function reachVerifyStep() {
  const user = userEvent.setup();
  // register POST succeeds → advances to the verify step.
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
  render(<RegisterPage />);
  await user.type(screen.getByPlaceholderText("Full Name"), "Jane");
  await user.type(screen.getByPlaceholderText("Email address"), "jane@example.com");
  await user.type(screen.getByPlaceholderText("Password"), "password123");
  // Exact "Continue" — the Google button is "Continue with Google".
  await user.click(screen.getByRole("button", { name: "Continue" }));
  // verify code input appears.
  const codeInput = await screen.findByPlaceholderText("000000");
  return { user, codeInput };
}

describe("RegisterPage post-verification auto sign-in", () => {
  it("establishes the device-pass BEFORE signIn, then redirects (no extra code)", async () => {
    const { user, codeInput } = await reachVerifyStep();
    // verify-email POST succeeds.
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "verified" }));

    await user.type(codeInput, "654321");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() =>
      expect(mockEstablish).toHaveBeenCalledWith("jane@example.com", "password123"),
    );
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "jane@example.com",
        password: "password123",
      }),
    );
    // Ordering: the device-pass must be set before signIn or the gate rejects.
    expect(mockEstablish.mock.invocationCallOrder[0]).toBeLessThan(
      mockSignIn.mock.invocationCallOrder[0],
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("still signs in when establishTrustedDevice errors (best-effort, no hard block)", async () => {
    const { user, codeInput } = await reachVerifyStep();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "verified" }));
    mockEstablish.mockResolvedValue({ kind: "error", message: "redis down" });

    await user.type(codeInput, "654321");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });
});
