// @vitest-environment jsdom
/**
 * Component tests for app/forgot-password/page.tsx — the post-password-reset
 * auto sign-in.
 *
 * The reset code proves email ownership. The reset-password endpoint now
 * establishes this device's trust + 2fa-passed state SERVER-SIDE (see
 * lib/auth/establish-device.ts) and sets the rc_device cookie on its response,
 * so the credential 2FA gate admits the immediate auto signIn WITHOUT a
 * redundant emailed code. The page therefore does NOT call any client-side
 * trust helper — there is deliberately no public password-only trust endpoint.
 *
 * Asserts:
 *  - On a successful reset, the page signs in (with the NEW password) and
 *    redirects — no lockout — without invoking any establishTrustedDevice helper.
 *
 * Mocks next-auth/react, next/navigation, and fetch (forgot-password +
 * reset-password endpoints).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSignIn = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  signIn: (...a: unknown[]) => mockSignIn(...a),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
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
});

/** Drive email → code → password steps up to (but not submitting) the reset.
 *
 * RIPPLE x LINEAR redesign: the two text fields queried here used to carry a
 * placeholder and NO <label>, so their accessible name vanished as soon as a
 * value was typed. Both now have a real label, and these queries moved from
 * `ByPlaceholderText` to `ByLabelText` to match. That is a STRICTER query, not
 * a weaker one — it now asserts the accessible name exists. The 6-digit field
 * is still found by its "000000" placeholder because it carries an aria-label
 * rather than a visible one. */
async function reachPasswordStep() {
  const user = userEvent.setup();
  // forgot-password POST (send code) succeeds → advances to the code step.
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
  render(<ForgotPasswordPage />);

  await user.type(screen.getByLabelText("Email address"), "jane@example.com");
  await user.click(screen.getByRole("button", { name: /send reset code/i }));

  const codeInput = await screen.findByPlaceholderText("000000");
  await user.type(codeInput, "111111");
  await user.click(screen.getByRole("button", { name: /^continue$/i }));

  const pwInput = await screen.findByLabelText("New password");
  return { user, pwInput };
}

describe("ForgotPasswordPage post-reset auto sign-in", () => {
  it("signs in with the new password and redirects (server established trust)", async () => {
    const { user, pwInput } = await reachPasswordStep();
    // reset-password POST succeeds (and server-side establishes the device-pass
    // + sets the rc_device cookie — opaque to the client).
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "reset" }));

    await user.type(pwInput, "newpass123");
    await user.click(screen.getByRole("button", { name: /reset password & sign in/i }));

    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "jane@example.com",
        password: "newpass123",
      }),
    );
    // The reset-password POST happens before signIn (the gate needs the
    // server-side trust state, set on that response, first).
    const resetCall = fetchMock.mock.calls.find(
      (c) => typeof c[0] === "string" && c[0].includes("/api/auth/reset-password"),
    );
    expect(resetCall).toBeTruthy();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("uses no client-side password-only trust helper (2FA-bypass endpoint removed)", async () => {
    const mod = (await import("@/lib/auth/client")) as Record<string, unknown>;
    expect(mod.establishTrustedDevice).toBeUndefined();
  });
});
