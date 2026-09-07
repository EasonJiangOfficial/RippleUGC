// @vitest-environment jsdom
/**
 * Component tests for app/login/page.tsx — the creator login, focused on the
 * dual-account bridge (feature #60) additions and their security guards.
 *
 * The bridge routes a would-be dual-account owner through the NORMAL login
 * machinery with a fixed internal callbackUrl (/enable-creator). Because a
 * role=BRAND owner is BOUNCED off the creator login, the ONLY way the bridge
 * lands them on the enable step is for /login to forward a VALIDATED callbackUrl
 * to /login/brand. These tests pin:
 *
 *  - BRAND bounce FORWARDS a valid internal callbackUrl to /login/brand.
 *  - OPEN-REDIRECT rejection: an absolute ("https://evil.com") or
 *    protocol-relative ("//evil.com") callback is NOT forwarded (falls back to
 *    the informational error) — never handed to router.push.
 *  - A non-BRAND session honors the validated callbackUrl (the bridge's
 *    already-a-creator path).
 *
 * Mocks next-auth/react (signIn/signOut), next/navigation, @/lib/auth/client,
 * and fetch (the /api/auth/session role lookup).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSignIn = vi.hoisted(() => vi.fn());
const mockSignOut = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());
const mockStartTwoFactor = vi.hoisted(() => vi.fn());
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
  startTwoFactor: (...a: unknown[]) => mockStartTwoFactor(...a),
  verifyTwoFactorCode: vi.fn(),
}));

import LoginPage from "@/app/login/page";

const fetchMock = vi.fn();

function sessionResponse(role: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ user: { role } }),
  } as unknown as Response;
}

function sessionResponseFor(user: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ user }),
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = "";
  global.fetch = fetchMock as unknown as typeof fetch;
  // Recognized device → login proceeds straight to completeSignIn.
  mockStartTwoFactor.mockResolvedValue({ kind: "ok" });
  mockSignIn.mockResolvedValue({ error: null });
  mockSignOut.mockResolvedValue(undefined);
});

async function signInAs(role: string) {
  const user = userEvent.setup();
  fetchMock.mockResolvedValue(sessionResponse(role));
  render(<LoginPage />);
  await user.type(screen.getByLabelText("Email address"), "owner@example.com");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign In" }));
}

describe("LoginPage — BRAND bounce forwards a validated callbackUrl (#60)", () => {
  it("forwards /enable-creator to /login/brand (encoded), after signing out", async () => {
    nav.search = "callbackUrl=/enable-creator";
    await signInAs("BRAND");

    await waitFor(() => expect(mockSignOut).toHaveBeenCalled());
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith(
        "/login/brand?callbackUrl=%2Fenable-creator",
      ),
    );
  });
});

describe("LoginPage — open-redirect rejection on the forwarded callback (#60)", () => {
  const evilCallbacks: Array<[string, string]> = [
    ["absolute URL", "callbackUrl=https://evil.com"],
    ["protocol-relative", "callbackUrl=//evil.com"],
    // Backslash bypass: new URL("/\\evil.com", origin) normalizes to
    // https://evil.com/, so the old startsWith("//") guard let it through.
    ["backslash host", "callbackUrl=/%5Cevil.com"],
  ];

  for (const [label, search] of evilCallbacks) {
    it(`does NOT forward a ${label} callback — shows the brand-login hint instead`, async () => {
      nav.search = search;
      await signInAs("BRAND");

      await waitFor(() => expect(mockSignOut).toHaveBeenCalled());
      // The informational error is shown; nothing is pushed to /login/brand.
      await waitFor(() =>
        expect(screen.getByText(/sign in at \/login\/brand/i)).toBeTruthy(),
      );
      const forwarded = mockPush.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].startsWith("/login/brand"),
      );
      expect(forwarded).toBe(false);
    });
  }
});

describe("LoginPage — non-BRAND honors the validated callbackUrl (#60)", () => {
  it("a CREATOR session lands on the enable step callbackUrl", async () => {
    nav.search = "callbackUrl=/enable-creator";
    await signInAs("CREATOR");

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fenable-creator"),
    );
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});

describe("LoginPage — VA / editor landings (resolveLoginRedirect, unconditional)", () => {
  // These exercise the REAL sessionIsVa/sessionIsEditor (not mocked in this
  // file) through the shared resolveLoginRedirect helper — locking that the
  // refactor into lib/account-home.ts kept the credential-flow wiring intact.

  it("lands a VA on /va, ignoring a deep-link callbackUrl", async () => {
    nav.search = "callbackUrl=/dashboard";
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      sessionResponseFor({
        role: "CREATOR",
        teamMemberships: [{ role: "VA", orgType: "BRAND" }],
      }),
    );
    render(<LoginPage />);
    await user.type(screen.getByLabelText("Email address"), "va@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/va"));
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("lands an editor on /editor, ignoring a deep-link callbackUrl", async () => {
    nav.search = "callbackUrl=/dashboard";
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      sessionResponseFor({
        role: "CREATOR",
        teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
      }),
    );
    render(<LoginPage />);
    await user.type(
      screen.getByLabelText("Email address"),
      "editor@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/editor"));
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("lands a coaching account on its org dashboard with no callbackUrl", async () => {
    nav.search = "";
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      sessionResponseFor({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "MANAGER", orgType: "COMMUNITY" }],
      }),
    );
    render(<LoginPage />);
    await user.type(
      screen.getByLabelText("Email address"),
      "coach@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/community/dashboard"),
    );
  });
});

it("Google uses the same server offer check before a community callback", async () => {
  nav.search="callbackUrl=%2Fcommunity-view%2Fcatalyst";
  render(<LoginPage />);
  await userEvent.setup().click(screen.getByRole("button",{name:"Sign in with Google"}));
  expect(mockSignIn).toHaveBeenCalledWith("google",{callbackUrl:"/auth/continue?next=%2Fcommunity-view%2Fcatalyst"});
});

describe("LoginPage — failed session lookup", () => {
  it.each([
    { ok: false, status: 500, body: { error: "Unavailable" } },
    { ok: true, status: 200, body: {} },
  ])("does not follow a community callback after $status with no valid session", async ({ ok, status, body }) => {
    nav.search = "callbackUrl=/community-view/catalyst";
    fetchMock.mockResolvedValue({ ok, status, json: async () => body });
    const user = userEvent.setup();
    render(<LoginPage />);
    await user.type(screen.getByLabelText("Email address"), "owner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(screen.getByText("We couldn't check your account. Please try again.")).toBeInTheDocument());
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign In" })).toBeEnabled();
  });
});
