// @vitest-environment jsdom
/**
 * app/login/page.tsx after the TASK #192 visual redesign (AuthShell split
 * layout + water-ripple field). The redesign is PURELY visual, so these tests
 * lock the auth behavior that must not have changed:
 *
 *  1. Credentials submit → startTwoFactor gate → NextAuth signIn("credentials",
 *     { redirect:false, email, password }) → router.push(callbackUrl).
 *  2. A ?callbackUrl=… query param (internal path) is honored on redirect.
 *  3. The Google button triggers signIn("google", { callbackUrl }).
 *  4. Error states render: failed credential signIn shows "Invalid email or
 *     password"; a startTwoFactor error shows the server message.
 *  5. The 2FA-required branch swaps to the code step.
 *  6. Links intact: /forgot-password, /register, /login/brand.
 *  7. Negative: submitting with empty fields trips native `required`
 *     validation (jsdom 25 blocks the submit), so the 2FA gate is never hit.
 *
 * Mocks mirror app/register/__tests__/page.test.tsx: next-auth/react,
 * next/navigation, @/lib/auth/client, fetch (/api/auth/session). The pure
 * session-shape helpers are mocked to their pass-through defaults so the test
 * exercises the default creator landing path.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSignIn = vi.hoisted(() => vi.fn());
const mockSignOut = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());
const mockStartTwoFactor = vi.hoisted(() => vi.fn());
const mockVerifyTwoFactorCode = vi.hoisted(() => vi.fn());
// Mutable search-params source so individual tests can set ?callbackUrl=…
const searchParamsRef = vi.hoisted(() => ({
  current: new URLSearchParams(""),
}));

vi.mock("next-auth/react", () => ({
  signIn: (...a: unknown[]) => mockSignIn(...a),
  signOut: (...a: unknown[]) => mockSignOut(...a),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("@/lib/auth/client", () => ({
  startTwoFactor: (...a: unknown[]) => mockStartTwoFactor(...a),
  verifyTwoFactorCode: (...a: unknown[]) => mockVerifyTwoFactorCode(...a),
}));
// Pure helpers around the session shape — pinned to the default creator path
// so these tests only exercise the login page's own logic.
vi.mock("@/lib/va/session", () => ({ sessionIsVa: () => false }));
vi.mock("@/lib/editor/session", () => ({ sessionIsEditor: () => false }));
vi.mock("@/lib/team/workspace", () => ({
  resolveHomeWorkspace: () => null,
  workspaceDashboard: () => "/dashboard",
}));

import LoginPage from "@/app/login/page";

const fetchMock = vi.fn();

function sessionResponse(user: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ user }),
  } as unknown as Response;
}

async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(
    screen.getByLabelText("Email address"),
    "creator@example.com",
  );
  await user.type(screen.getByLabelText("Password"), "hunter2!");
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParamsRef.current = new URLSearchParams("");
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockResolvedValue(sessionResponse({ role: "CREATOR" }));
  mockStartTwoFactor.mockResolvedValue({ kind: "ok" });
  mockSignIn.mockResolvedValue({ error: null });
});

describe("LoginPage (redesigned) credential flow", () => {
  it("submits credentials through the 2FA gate to NextAuth signIn and redirects", async () => {
    const user = userEvent.setup();
    render(<LoginPage />);

    await fillCredentials(user);
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() =>
      expect(mockStartTwoFactor).toHaveBeenCalledWith(
        "creator@example.com",
        "hunter2!",
      ),
    );
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "creator@example.com",
        password: "hunter2!",
      }),
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fposts%2Fcreate"));
    expect(mockRefresh).toHaveBeenCalled();
  });

  it("honors an internal ?callbackUrl=… on redirect", async () => {
    searchParamsRef.current = new URLSearchParams("callbackUrl=/settings");
    const user = userEvent.setup();
    render(<LoginPage />);

    await fillCredentials(user);
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fsettings"));
  });

  it("shows 'Invalid email or password' when credential signIn fails", async () => {
    mockSignIn.mockResolvedValueOnce({ error: "CredentialsSignin" });
    const user = userEvent.setup();
    render(<LoginPage />);

    await fillCredentials(user);
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    expect(
      await screen.findByText("Invalid email or password"),
    ).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    // The button recovers so the user can retry.
    expect(screen.getByRole("button", { name: "Sign In" })).toBeEnabled();
  });

  it("surfaces a startTwoFactor error message without calling signIn", async () => {
    mockStartTwoFactor.mockResolvedValueOnce({
      kind: "error",
      message: "Too many attempts. Try again later.",
    });
    const user = userEvent.setup();
    render(<LoginPage />);

    await fillCredentials(user);
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    expect(
      await screen.findByText("Too many attempts. Try again later."),
    ).toBeInTheDocument();
    expect(mockSignIn).not.toHaveBeenCalled();
  });

  it("switches to the code step when 2FA is required", async () => {
    mockStartTwoFactor.mockResolvedValueOnce({
      kind: "2fa_required",
      emailHint: "c***@example.com",
      delayed: false,
    });
    const user = userEvent.setup();
    render(<LoginPage />);

    await fillCredentials(user);
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    expect(
      await screen.findByRole("heading", { name: "Enter your code" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("6-digit code")).toBeInTheDocument();
    expect(mockSignIn).not.toHaveBeenCalled();
  });
});

describe("LoginPage (redesigned) Google OAuth", () => {
  it("triggers the Google provider flow with the default callbackUrl", async () => {
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.click(
      screen.getByRole("button", { name: /sign in with google/i }),
    );

    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("google", {
        callbackUrl: "/auth/continue",
      }),
    );
    // No credential gate for OAuth.
    expect(mockStartTwoFactor).not.toHaveBeenCalled();
  });

  it("passes an internal ?callbackUrl=… through to the Google flow", async () => {
    searchParamsRef.current = new URLSearchParams("callbackUrl=/campaigns");
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.click(
      screen.getByRole("button", { name: /sign in with google/i }),
    );

    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("google", {
        callbackUrl: "/auth/continue?next=%2Fcampaigns",
      }),
    );
  });
});

describe("LoginPage (redesigned) chrome: links, logo, validation", () => {
  it("keeps all navigation links intact", () => {
    render(<LoginPage />);

    expect(
      screen.getByRole("link", { name: "Forgot password?" }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(screen.getByRole("link", { name: "Create one" })).toHaveAttribute(
      "href",
      "/register",
    );
    expect(
      screen.getByRole("link", { name: "Looking for Brand login?" }),
    ).toHaveAttribute("href", "/login/brand");
  });

  it("renders the RippleUGC logo", () => {
    render(<LoginPage />);
    // AuthShell renders the logo for mobile (white over the ripple band) and
    // desktop (black/white swap on the form column).
    expect(screen.getAllByAltText("RippleUGC").length).toBeGreaterThanOrEqual(1);
  });

  it("blocks submission with empty fields via native required validation", async () => {
    const user = userEvent.setup();
    render(<LoginPage />);

    const email = screen.getByLabelText("Email address");
    const password = screen.getByLabelText("Password");
    expect(email).toBeRequired();
    expect(password).toBeRequired();

    await user.click(screen.getByRole("button", { name: "Sign In" }));

    // jsdom 25 enforces constraint validation: the submit handler never runs.
    expect(mockStartTwoFactor).not.toHaveBeenCalled();
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(email).toBeInvalid();
  });
});
