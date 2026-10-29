// @vitest-environment jsdom
/**
 * S1 (client half) + S3 (carry) at app/register/page.tsx.
 *
 * S1: the page does `throw new Error(data.error)` and renders `err.message`.
 * With the server handing back an object that rendered "[object Object]" — and
 * because there was no client-side length rule, a password under 8 characters
 * was the ORDINARY path to it, not an edge case.
 *
 * S3: the landing cards all linked to a bare `/register`, so the tier was
 * dropped on the floor. It must be posted, and the SERVER-validated echo — not
 * the page's own copy of the query param — must drive where the user lands.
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

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockSignIn.mockResolvedValue({ error: null });
  window.history.replaceState({}, "", "/register");
});

async function fillAndSubmit(password: string) {
  const user = userEvent.setup();
  render(<RegisterPage />);
  await user.type(screen.getByLabelText(/full name/i), "Person");
  await user.type(screen.getByLabelText(/email address/i), "a@b.com");
  await user.type(screen.getByLabelText(/^password$/i), password);
  await user.click(screen.getByRole("button", { name: /continue/i }));
  return user;
}

describe("S1 — a weak password never renders [object Object]", () => {
  it("is caught on the client, so it never reaches the server at all", async () => {
    await fillAndSubmit("short");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /at least 8 characters/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
  });

  it("states the rule up front, before anyone types", () => {
    render(<RegisterPage />);
    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toHaveAttribute(
      "minlength",
      "8",
    );
  });

  it("renders a server-side rejection as its sentence, never an object", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, {
        error: "Password must be at least 8 characters",
        fieldErrors: { password: ["Password must be at least 8 characters"] },
      }),
    );
    // 8+ chars so the client guard passes and the server reply is what shows.
    await fillAndSubmit("passwordbutbad");

    expect(
      await screen.findByText("Password must be at least 8 characters"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
  });
});

describe("S3 — the chosen tier is carried through registration", () => {
  it("posts the tier from ?plan=", async () => {
    window.history.replaceState({}, "", "/register?plan=lite");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { message: "sent", plan: "lite" }),
    );
    await fillAndSubmit("password123");

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).plan).toBe("lite");
  });

  // ⬅️ ?plan=lite → ?plan=pro on 2026-10-21: LITE is off sale (owner: "Old
  // plans exactly"), so the cheapest card a visitor can choose is Pro.
  it("names the chosen tier so 'Choose Pro' does not silently become Max", async () => {
    window.history.replaceState({}, "", "/register?plan=pro");
    render(<RegisterPage />);
    expect(screen.getByText(/Pro it is/i)).toBeInTheDocument();
    // ⬅️ DAYS, NOT VIDEOS (2026-08-31). The line read "Your first 5 videos are
    // free on full Max", which named a bound the trial no longer has.
    expect(screen.getByText(/first 7 days/i)).toBeInTheDocument();
  });

  it("lands on that tier after verification", async () => {
    window.history.replaceState({}, "", "/register?plan=lite");
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { message: "sent", plan: "lite" }))
      .mockResolvedValueOnce(jsonResponse(200, { message: "Email verified" }));

    const user = await fillAndSubmit("password123");
    await user.type(await screen.findByLabelText(/6-digit code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fpricing%3Fplan%3Dlite"),
    );
  });

  it("follows the SERVER's echo, not the page's own query param", async () => {
    // The page asked for "enterprise"; the server validated it away to null.
    window.history.replaceState({}, "", "/register?plan=enterprise");
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { message: "sent", plan: null }))
      .mockResolvedValueOnce(jsonResponse(200, { message: "Email verified" }));

    const user = await fillAndSubmit("password123");
    await user.type(await screen.findByLabelText(/6-digit code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fdashboard"));
  });

  it("Google signup from a pricing card also carries the tier", async () => {
    window.history.replaceState({}, "", "/register?plan=pro");
    const user = userEvent.setup();
    render(<RegisterPage />);
    await user.click(screen.getByRole("button", { name: /sign up with google/i }));
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("google", {
        callbackUrl: "/auth/continue?next=%2Fpricing%3Fplan%3Dpro",
      }),
    );
  });

  // SPEC CHANGE 2026-10-23 (owner: "make sure lite plan is still a thing"):
  // this said a ?plan=lite link is not carried because Lite was off sale
  // (2026-10-21). Lite is a sold tier again, so "Choose Lite" names Lite.
  it("a ?plan=lite link is carried — Lite is a sold tier again", async () => {
    window.history.replaceState({}, "", "/register?plan=lite");
    render(<RegisterPage />);
    expect(screen.getByText(/Lite it is/i)).toBeInTheDocument();
  });

  it("a plain /register signup still goes to /dashboard", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { message: "sent", plan: null }))
      .mockResolvedValueOnce(jsonResponse(200, { message: "Email verified" }));

    const user = await fillAndSubmit("password123");
    await user.type(await screen.findByLabelText(/6-digit code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/auth/continue?next=%2Fdashboard"));
  });
});

describe("S2 — a verified account whose auto sign-in fails is not stranded", () => {
  it("sends them to sign-in instead of a form that now 409s forever", async () => {
    // The re-register path deliberately never rewrites passwordHash, so the
    // password typed here can be the WRONG one for the account that just got
    // verified. That used to surface as "Sign in failed after verification"
    // on a dead screen.
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { message: "sent", plan: null }))
      .mockResolvedValueOnce(jsonResponse(200, { message: "Email verified" }));
    mockSignIn.mockResolvedValue({ error: "CredentialsSignin" });

    const user = await fillAndSubmit("password123");
    await user.type(await screen.findByLabelText(/6-digit code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify & sign in/i }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/login?verified=1"),
    );
  });

  it("offers the standalone verify page from the code step", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { message: "sent", plan: null }),
    );
    await fillAndSubmit("password123");

    const link = await screen.findByRole("link", {
      name: /finish verifying here/i,
    });
    expect(link).toHaveAttribute("href", "/verify-email?email=a%40b.com");
  });
});

 it.each(["/become-editor", "/community-view/catalyst"])("checks the server offer after verification before callback %s", async callback => {
  window.history.replaceState({}, "", `/register?callbackUrl=${encodeURIComponent(callback)}`);
  fetchMock.mockResolvedValueOnce(jsonResponse(200,{message:"sent"})).mockResolvedValueOnce(jsonResponse(200,{message:"Email verified"}));
  const user=await fillAndSubmit("password123");
  await user.type(await screen.findByLabelText(/6-digit code/i),"123456");
  await user.click(screen.getByRole("button",{name:/verify & sign in/i}));
  await waitFor(()=>expect(mockPush).toHaveBeenCalledWith(`/auth/continue?next=${encodeURIComponent(callback)}`));
 });

 it("Google editor signup uses the same safe continuation", async () => {
  window.history.replaceState({}, "", "/register?callbackUrl=%2Fbecome-editor");
  const user = userEvent.setup();
  render(<RegisterPage />);
  await user.click(screen.getByRole("button", { name: /sign up with google/i }));
  await waitFor(()=>expect(mockSignIn).toHaveBeenCalledWith("google", { callbackUrl: "/auth/continue?next=%2Fbecome-editor" }));
 });
