// @vitest-environment jsdom
/**
 * app/register/page.tsx after the TASK #192 visual redesign (AuthShell split
 * layout + water-ripple field). Complements the existing
 * app/register/__tests__/page.test.tsx (post-verification auto sign-in, which
 * must keep passing unchanged) with the redesign-safety assertions:
 *
 *  1. The register form still POSTs to /api/auth/register and advances to the
 *     verify step (positive path already covered elsewhere; here we lock the
 *     payload shape).
 *  2. The Google button still triggers signIn("google", { callbackUrl }).
 *  3. Error states render: a failed register POST shows the server error; a
 *     409 shows the "already registered" notice with its /login link.
 *  4. Client-side email-format validation still fires (regex is stricter than
 *     the native email type: "user@host" passes the browser but not the page).
 *  5. Links intact: /login "Sign in" and /register/brand.
 *  6. Negative: submitting with empty fields trips native `required`
 *     validation (jsdom 25 blocks the submit) — no network call.
 *
 * Mock setup mirrors app/register/__tests__/page.test.tsx.
 */
import React from "react";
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
  // The page reads the editor-arrival flag from the query DURING RENDER (not
  // in an effect), so this mock is required — without it every render here
  // throws. Served from window.location so it reflects whatever URL a test set.
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import RegisterPage from "@/app/register/page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

async function fillForm(user: ReturnType<typeof userEvent.setup>, email = "jane@example.com") {
  await user.type(screen.getByLabelText("Full Name"), "Jane");
  await user.type(screen.getByLabelText("Email address"), email);
  await user.type(screen.getByLabelText("Password"), "password123");
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockSignIn.mockResolvedValue({ error: null });
});

describe("RegisterPage (redesigned) form submission", () => {
  it("POSTs name/email/password/role to /api/auth/register and shows the verify step", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
    const user = userEvent.setup();
    render(<RegisterPage />);

    await fillForm(user);
    // Exact "Continue" — the Google button is "Continue with Google".
    await user.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/register");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      name: "Jane",
      email: "jane@example.com",
      password: "password123",
      role: "CREATOR",
    });
    expect(await screen.findByPlaceholderText("000000")).toBeInTheDocument();
  });

  it("shows the server error when registration fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { error: "Password must be at least 8 characters" }),
    );
    const user = userEvent.setup();
    render(<RegisterPage />);

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      await screen.findByText("Password must be at least 8 characters"),
    ).toBeInTheDocument();
    // Still on the register step.
    expect(screen.queryByPlaceholderText("000000")).not.toBeInTheDocument();
  });

  it("shows the uniform existing-email bridge (→ login + enable-step) on a 409", async () => {
    // Feature #60: the 409 no longer dead-ends with a confirmatory
    // "already registered" notice. It shows a uniform, non-confirmatory
    // "this email may already have an account — sign in to continue" bridge that
    // routes through the normal login machinery to the /enable-creator step.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: "Email already registered" }),
    );
    const user = userEvent.setup();
    render(<RegisterPage />);

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      await screen.findByText(/this email may already have an account/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /sign in to continue/i }),
    ).toHaveAttribute("href", "/login?callbackUrl=%2Fenable-creator");
  });

  it("rejects an email that passes native validation but fails the page regex", async () => {
    const user = userEvent.setup();
    render(<RegisterPage />);

    // "jane@localhost" is a valid input[type=email] value but has no dot after
    // the @, so the page's own regex must catch it BEFORE any network call.
    await fillForm(user, "jane@localhost");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      await screen.findByText(/please enter a valid email address/i),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks submission with empty fields via native required validation", async () => {
    const user = userEvent.setup();
    render(<RegisterPage />);

    expect(screen.getByLabelText("Full Name")).toBeRequired();
    expect(screen.getByLabelText("Email address")).toBeRequired();
    expect(screen.getByLabelText("Password")).toBeRequired();

    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Full Name")).toBeInvalid();
  });
});

describe("RegisterPage (redesigned) Google OAuth and chrome", () => {
  it("triggers the Google provider flow", async () => {
    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.click(
      screen.getByRole("button", { name: /sign up with google/i }),
    );

    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("google", {
        callbackUrl: "/auth/continue?next=%2Fdashboard",
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps all navigation links intact", () => {
    render(<RegisterPage />);

    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(
      screen.getByRole("link", {
        name: /want a managed brand account\? talk to sales/i,
      }),
    ).toHaveAttribute("href", "/register/brand");
  });

  it("renders the RippleUGC logo", () => {
    render(<RegisterPage />);
    expect(screen.getAllByAltText("RippleUGC").length).toBeGreaterThanOrEqual(1);
  });
});
