// @vitest-environment jsdom
/**
 * S2 — email verification had no page, and a closed tab was an unrecoverable
 * account.
 *
 * Before this: verification was `useState` inside app/register/page.tsx, no
 * route matched `app/**\/verify*\/page.tsx`, the login refusal ("Please verify
 * your email before signing in") offered no resend and no link, and
 * /api/auth/resend-verification had exactly ONE caller — the register tab.
 * Close the tab and the account was reachable by nobody, including support.
 *
 * These cover the three doors that had to open:
 *  1. a real /verify-email route the user can return to (and resend from),
 *  2. a resend control on the LOGIN refusal,
 *  3. an admin action that verifies an account by hand.
 * (3) lives in app/api/admin/users/__tests__ — it is a route, not a page.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { existsSync } from "node:fs";
import { join } from "node:path";

const mockPush = vi.hoisted(() => vi.fn());
const mockSignIn = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  signIn: (...a: unknown[]) => mockSignIn(...a),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/auth/client", () => ({
  startTwoFactor: (...a: unknown[]) => mockStart(...a),
  verifyTwoFactorCode: vi.fn(),
}));

const mockStart = vi.hoisted(() => vi.fn());

import VerifyEmailPage from "@/app/verify-email/page";
import { LoginForm } from "@/components/auth/LoginForm";

const fetchMock = vi.fn();
function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  window.history.replaceState({}, "", "/verify-email");
});

describe("S2.1 — the verify-email route exists and is returnable", () => {
  it("a route file matches app/**/verify*/page.tsx", () => {
    expect(
      existsSync(join(process.cwd(), "app/verify-email/page.tsx")),
    ).toBe(true);
  });

  it("prefills the address from ?email= so the emailed link lands ready", () => {
    window.history.replaceState(
      {},
      "",
      "/verify-email?email=lost%40example.com",
    );
    render(<VerifyEmailPage />);
    expect(screen.getByLabelText(/email address/i)).toHaveValue(
      "lost@example.com",
    );
  });

  it("verifies with the code and hands off to sign-in", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/verify-email?email=a%40b.com");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { message: "Email verified" }),
    );

    render(<VerifyEmailPage />);
    await user.type(screen.getByLabelText(/6-digit code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify email/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/auth/verify-email",
        expect.objectContaining({ method: "POST" }),
      );
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      email: "a@b.com",
      code: "123456",
    });
    // No password in hand here, so no auto sign-in — it must not strand them.
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/login?verified=1"));
  });

  it("surfaces a wrong code instead of silently failing", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/verify-email?email=a%40b.com");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { error: "Incorrect code" }),
    );

    render(<VerifyEmailPage />);
    await user.type(screen.getByLabelText(/6-digit code/i), "000000");
    await user.click(screen.getByRole("button", { name: /verify email/i }));

    // ⚠️ THE PAGE DELIBERATELY DOES NOT ECHO THE SERVER STRING (v2/catchup
    // merge repair). This asserted the raw "Incorrect code" text. Production's
    // page maps every failure through `humanError`, because the API returns
    // ONE message for unknown-address / wrong-code / expired / already-verified
    // — anti-enumeration, so nobody can probe which addresses are registered.
    // The property this case exists for is unaffected: the failure is SURFACED,
    // in words, and the user is not moved on.
    const notice = await screen.findByTestId("verify-email-error");
    expect(notice.textContent?.trim()).not.toBe("");
    expect(notice).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("can resend a fresh code — the register tab is no longer the only caller", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/verify-email?email=a%40b.com");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "ok" }));

    render(<VerifyEmailPage />);
    await user.click(screen.getByTestId("verify-email-resend"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/auth/resend-verification",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });
});

describe("S2.2 — the login refusal offers a way out", () => {
  const props = {
    eyebrow: "Creator",
    description: "d",
    googleCallbackUrl: "/dashboard",
    onAuthenticated: async () => undefined,
  };

  async function refuse() {
    const user = userEvent.setup();
    mockStart.mockResolvedValue({
      kind: "error",
      message: "Please verify your email before signing in.",
      unverified: true,
    });
    render(<LoginForm {...props} />);
    await user.type(screen.getByLabelText(/email address/i), "a@b.com");
    await user.type(screen.getByLabelText(/^password$/i), "password123");
    await user.click(screen.getByRole("button", { name: /^sign in$/i }));
    return user;
  }

  it("shows a resend control and a link to the verify page", async () => {
    await refuse();
    expect(
      await screen.findByTestId("login-unverified-recovery"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /enter your code/i }),
    ).toHaveAttribute("href", "/verify-email?email=a%40b.com");
    expect(screen.getByTestId("login-resend-verification")).toBeInTheDocument();
  });

  it("the resend button actually calls the resend API", async () => {
    const user = await refuse();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "ok" }));
    await user.click(await screen.findByTestId("login-resend-verification"));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/auth/resend-verification",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("does NOT offer it for an ordinary wrong password", async () => {
    const user = userEvent.setup();
    mockStart.mockResolvedValue({
      kind: "error",
      message: "Invalid email or password",
      unverified: false,
    });
    render(<LoginForm {...props} />);
    await user.type(screen.getByLabelText(/email address/i), "a@b.com");
    await user.type(screen.getByLabelText(/^password$/i), "nope12345");
    await user.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(
      await screen.findByText("Invalid email or password"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("login-unverified-recovery"),
    ).not.toBeInTheDocument();
  });

  it("confirms a completed verification on arrival", () => {
    window.history.replaceState({}, "", "/login?verified=1");
    render(<LoginForm {...props} />);
    expect(screen.getByTestId("login-just-verified")).toBeInTheDocument();
  });
});
