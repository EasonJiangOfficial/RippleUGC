// @vitest-environment jsdom
/**
 * Component tests for app/login/brand/page.tsx — the brand login, focused on the
 * dual-account bridge (feature #60) callbackUrl honoring + open-redirect guard.
 *
 * The creator login forwards a validated callbackUrl here (e.g. /enable-creator)
 * so a brand/community owner completing the signup bridge lands on the enable
 * step. These tests pin:
 *
 *  - A validated internal callbackUrl is HONORED (post-auth push target).
 *  - OPEN-REDIRECT rejection: absolute / protocol-relative callbacks fall back
 *    to /brand/dashboard — never pushed as-is.
 *  - A non-BRAND session is STILL bounced (signOut + error) even with a
 *    callbackUrl, so the brand login can't be used to log a creator in.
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

import BrandLoginPage from "@/app/login/brand/page";

const fetchMock = vi.fn();

function sessionResponse(role: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ user: { role } }),
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = "";
  global.fetch = fetchMock as unknown as typeof fetch;
  mockStartTwoFactor.mockResolvedValue({ kind: "ok" });
  mockSignIn.mockResolvedValue({ error: null });
  mockSignOut.mockResolvedValue(undefined);
});

async function signInAs(role: string) {
  const user = userEvent.setup();
  fetchMock.mockResolvedValue(sessionResponse(role));
  render(<BrandLoginPage />);
  await user.type(screen.getByLabelText("Email address"), "owner@example.com");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign In" }));
}

describe("BrandLoginPage — honors a validated callbackUrl (#60)", () => {
  it("a BRAND session lands on /enable-creator when forwarded there", async () => {
    nav.search = "callbackUrl=/enable-creator";
    await signInAs("BRAND");
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/enable-creator"),
    );
  });

  it("defaults to /brand/dashboard when no callbackUrl is present", async () => {
    nav.search = "";
    await signInAs("BRAND");
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/brand/dashboard"),
    );
  });
});

describe("BrandLoginPage — open-redirect rejection (#60)", () => {
  const evilCallbacks: Array<[string, string]> = [
    ["absolute URL", "callbackUrl=https://evil.com"],
    ["protocol-relative", "callbackUrl=//evil.com"],
    // Backslash bypass: new URL("/\\evil.com", origin) normalizes to
    // https://evil.com/, so the old startsWith("//") guard let it through.
    ["backslash host", "callbackUrl=/%5Cevil.com"],
  ];

  for (const [label, search] of evilCallbacks) {
    it(`falls back to /brand/dashboard for a ${label} callback`, async () => {
      nav.search = search;
      await signInAs("BRAND");
      await waitFor(() =>
        expect(mockPush).toHaveBeenCalledWith("/brand/dashboard"),
      );
      const pushedEvil = mockPush.mock.calls.some(
        (c) =>
          typeof c[0] === "string" &&
          (c[0].includes("evil.com") || c[0].startsWith("//")),
      );
      expect(pushedEvil).toBe(false);
    });
  }
});

describe("BrandLoginPage — non-BRAND is still bounced (#60)", () => {
  it("a CREATOR session is signed out + shown the error, never pushed to the callback", async () => {
    nav.search = "callbackUrl=/enable-creator";
    await signInAs("CREATOR");
    await waitFor(() => expect(mockSignOut).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByText(/this is the brand login/i)).toBeTruthy(),
    );
    expect(mockPush).not.toHaveBeenCalledWith("/enable-creator");
  });
});

it("Google from the brand login still checks an existing creator's offer", async () => {
  nav.search="callbackUrl=%2Fcommunity-view%2Fcatalyst";
  render(<BrandLoginPage />);
  await userEvent.setup().click(screen.getByRole("button",{name:"Sign in with Google"}));
  expect(mockSignIn).toHaveBeenCalledWith("google",{callbackUrl:"/auth/continue?next=%2Fcommunity-view%2Fcatalyst"});
});
