// @vitest-environment jsdom
/**
 * Component tests for app/register/page.tsx — the post-registration auto
 * sign-in.
 *
 * The user proves email ownership via the verify-email code. That endpoint now
 * establishes this device's trust + 2fa-passed state SERVER-SIDE (see
 * lib/auth/establish-device.ts) and sets the rc_device cookie on its response,
 * so the credential 2FA gate admits the immediate auto signIn WITHOUT a
 * redundant emailed code. The page therefore does NOT call any client-side
 * trust helper — there is deliberately no public password-only trust endpoint.
 *
 * Asserts:
 *  - On a successful verify, the page signs in and redirects (no code step, no
 *    lockout) without invoking any establishTrustedDevice client helper.
 *  - The client module exposes no establishTrustedDevice symbol (regression for
 *    the removed 2FA-bypass endpoint).
 *
 * Mocks next-auth/react, next/navigation, and fetch (register + verify-email).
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
  // Served from window.location so the existing `history.replaceState` setup
  // keeps working, and so a test cannot pass against a query the page would
  // never actually see.
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";

import RegisterPage from "@/app/register/page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockSignIn.mockResolvedValue({ error: null });
  // window.location.search is read for callbackUrl — default empty is fine.
});

/** Drive register → verify steps up to (but not clicking) the final verify. */
async function reachVerifyStep() {
  const user = userEvent.setup();
  // register POST succeeds → advances to the verify step.
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
  render(<RegisterPage />);
  await user.type(screen.getByLabelText("Full Name"), "Jane");
  await user.type(screen.getByLabelText("Email address"), "jane@example.com");
  await user.type(screen.getByLabelText("Password"), "password123");
  // Exact "Continue" — the Google button is "Sign up with Google".
  await user.click(screen.getByRole("button", { name: "Continue" }));
  // verify code input appears.
  const codeInput = await screen.findByPlaceholderText("000000");
  return { user, codeInput };
}

describe("RegisterPage post-verification auto sign-in", () => {
  it("signs in and redirects after verify (server established trust; no extra code)", async () => {
    const { user, codeInput } = await reachVerifyStep();
    // verify-email POST succeeds (and, server-side, establishes the device-pass
    // + sets the rc_device cookie — opaque to the client).
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "verified" }));

    await user.type(codeInput, "654321");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    // It calls verify-email, then signs in with the same credentials.
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("credentials", {
        redirect: false,
        email: "jane@example.com",
        password: "password123",
      }),
    );
    // The verify-email POST happens before signIn (the gate needs the
    // server-side trust state, set on that response, first).
    const verifyEmailCall = fetchMock.mock.calls.find(
      (c) => typeof c[0] === "string" && c[0].includes("/api/auth/verify-email"),
    );
    expect(verifyEmailCall).toBeTruthy();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fdashboard"));
  });

  it("uses no client-side password-only trust helper (2FA-bypass endpoint removed)", async () => {
    const mod = (await import("@/lib/auth/client")) as Record<string, unknown>;
    expect(mod.establishTrustedDevice).toBeUndefined();
  });
});

/**
 * The dual-account signup bridge (feature #60, Phase 2): when the register POST
 * returns 409 (an email that already has a VERIFIED account), the page must NOT
 * dead-end — it shows a UNIFORM, non-confirmatory "sign in to continue" bridge
 * that routes through the normal login machinery with a fixed internal
 * callbackUrl to the enable step, and it must NOT reveal the account's role or
 * whether creator is already enabled (anti-enumeration).
 */
describe("RegisterPage — existing-email bridge (feature #60)", () => {
  async function submitSignup(user: ReturnType<typeof userEvent.setup>) {
    render(<RegisterPage />);
    await user.type(screen.getByLabelText("Full Name"), "Jane");
    await user.type(screen.getByLabelText("Email address"), "jane@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue" }));
  }

  it("on 409, shows the uniform bridge → /login with the enable-step callbackUrl", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: "Email already registered" }),
    );
    await submitSignup(user);

    const bridge = await screen.findByTestId("existing-email-bridge");
    const link = screen.getByRole("link", { name: /sign in to continue/i });
    // Standard callbackUrl mechanics, fixed internal target — never the email
    // or a role-specific login URL. %2Fenable-creator === encodeURIComponent.
    expect(link).toHaveAttribute(
      "href",
      "/login?callbackUrl=%2Fenable-creator",
    );
    // Never advances to the verify step (no code was sent — no account created).
    expect(screen.queryByPlaceholderText("000000")).toBeNull();
    // Only the single register POST fired — the bridge does NOT make a second
    // request to probe the account (no enumeration amplification).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Assert on the bridge element specifically below.
    expect(bridge).toBeTruthy();
  });

  it("bridge copy is uniform + non-confirmatory: no role / existence / enabled leak", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: "Email already registered" }),
    );
    await submitSignup(user);

    const bridge = await screen.findByTestId("existing-email-bridge");
    const text = (bridge.textContent ?? "").toLowerCase();
    // The uniform, hedged phrasing (mirrors forgot-password's "if that email
    // exists"). Mutating this to a confirmatory "already registered" or a
    // role-specific message makes this test RED (anti-enum mutation smoke).
    expect(text).toContain("may already have an account");
    expect(text).not.toContain("already registered");
    expect(text).not.toContain("brand");
    expect(text).not.toContain("community");
    expect(text).not.toContain("admin");
    expect(text).not.toContain("enabled");
  });

  it("on 200 (new email), advances to the verify step — no bridge", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "sent" }));
    await submitSignup(user);

    expect(await screen.findByPlaceholderText("000000")).toBeTruthy();
    expect(screen.queryByTestId("existing-email-bridge")).toBeNull();
  });

  /**
   * EDITOR ARRIVAL, EXISTING ACCOUNT (the /editors misroute Codex flagged):
   * someone with a Ripple account already clicks "become an editor" on
   * /editors → /become-editor → /register?callbackUrl=/become-editor → 409.
   * The generic bridge above sends everyone to /enable-creator, which is the
   * WRONG destination here: it would turn on the CREATOR side of an existing
   * account instead of continuing the editor application. An editor arrival
   * must bridge to /become-editor instead, so the authenticated user lands
   * exactly where a fresh sign-up would have: the application step.
   */
  it("editor arrival + 409 bridges to /login with the become-editor callbackUrl, not enable-creator", async () => {
    const user = userEvent.setup();
    window.history.pushState({}, "", "/register?callbackUrl=%2Fbecome-editor");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: "Email already registered" }),
    );
    await submitSignup(user);

    await screen.findByTestId("existing-email-bridge");
    const link = screen.getByRole("link", { name: /sign in to continue/i });
    expect(link).toHaveAttribute("href", "/login?callbackUrl=%2Fbecome-editor");
  });

  it("⛳ an editor arrival keeps its destination on the ORDINARY sign-in link, not just the 409 bridge", async () => {
    // The path most existing editors actually take: arrive from /editors, see
    // "Already have an account?", click it WITHOUT submitting. Fixing only the
    // 409 bridge left this one dropping the callback and stranding them on
    // their default home.
    window.history.replaceState({}, "", "/register?callbackUrl=%2Fbecome-editor");
    render(<RegisterPage />);

    const signIn = await screen.findByRole("link", { name: /Sign in/i });
    expect(signIn).toHaveAttribute("href", "/login?callbackUrl=%2Fbecome-editor");
  });

  it("a NON-editor arrival's sign-in link stays a plain /login", async () => {
    window.history.replaceState({}, "", "/register");
    render(<RegisterPage />);

    const signIn = await screen.findByRole("link", { name: /Sign in/i });
    expect(signIn).toHaveAttribute("href", "/login");
  });

  it("⛳ derives the editor arrival DURING RENDER, never from an effect", () => {
    // A source guard, deliberately, because jsdom cannot prove this one: RTL's
    // `render()` wraps in `act()`, which flushes effects, so an effect-derived
    // value looks identical to a render-derived one in a test. The real defect
    // lived in the gap BEFORE hydration — first paint showed "Creator sign-up"
    // and a bare `/login`, and an editor who clicked it in that window lost the
    // destination. So assert the mechanism instead of the symptom.
    const src = readFileSync(
      join(process.cwd(), "app/register/page.tsx"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    expect(src).toMatch(/useSearchParams\(\)/);
    // No effect may own this value again.
    expect(src).not.toMatch(/setIsEditorArrival/);
  });
});
