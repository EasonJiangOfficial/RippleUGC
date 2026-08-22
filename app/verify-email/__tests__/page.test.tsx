// @vitest-environment jsdom
/**
 * Component tests for app/verify-email/page.tsx — the standalone email
 * verification recovery page.
 *
 * This is an UNAUTHENTICATED account-recovery surface, so the assertions below
 * are as much about what the page refuses to say as what it shows:
 *
 *  - Every arrival state a real person hits (valid code, expired code, wrong
 *    or already-used code, no pending verification, no ?email at all) renders
 *    copy that says what happened and what to do next.
 *  - A resend for an unknown address is INDISTINGUISHABLE from one for a known
 *    address. The API returns one generic 200 for both, and the page must not
 *    invent a difference.
 *  - The 6-digit code never leaves the input: it is not rendered as page text
 *    and is never pushed into a URL.
 *  - The page renders with no session and no query string at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockPush = vi.hoisted(() => vi.fn());
const mockSearchParams = vi.hoisted(() => ({ value: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams.value,
}));

import VerifyEmailPage from "@/app/verify-email/page";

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
  mockSearchParams.value = new URLSearchParams();
  global.fetch = fetchMock as unknown as typeof fetch;
});

/** Fill both fields and submit. Returns the userEvent instance. */
async function submitCode(email: string, code: string) {
  const user = userEvent.setup();
  render(<VerifyEmailPage />);
  const emailField = screen.getByLabelText("Email address");
  if (!(emailField as HTMLInputElement).value) {
    await user.type(emailField, email);
  }
  await user.type(screen.getByLabelText("6-digit code"), code);
  await user.click(screen.getByRole("button", { name: "Verify email" }));
  return user;
}

describe("/verify-email", () => {
  it("renders with no session and no query params at all", async () => {
    render(<VerifyEmailPage />);
    expect(
      await screen.findByRole("heading", { name: "Verify your email" }),
    ).toBeTruthy();
    // Nothing was fetched just by landing — the page is inert until asked.
    expect(fetchMock).not.toHaveBeenCalled();
    // The email field is empty and editable, so a bookmark with no address
    // still gives the user somewhere to type one.
    expect((screen.getByLabelText("Email address") as HTMLInputElement).value).toBe("");
  });

  it("prefills the email from ?email= but leaves it editable", async () => {
    mockSearchParams.value = new URLSearchParams("email=jane%40example.com");
    const user = userEvent.setup();
    render(<VerifyEmailPage />);
    const field = () => screen.getByLabelText("Email address") as HTMLInputElement;
    await waitFor(() => expect(field().value).toBe("jane@example.com"));
    await user.clear(field());
    await user.type(field(), "other@example.com");
    expect(field().value).toBe("other@example.com");
  });

  it("verifies a good code and sends the user on to sign in, with no code in the URL", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { message: "Email verified" }));
    await submitCode("jane@example.com", "123456");

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/login?verified=1"));
    // The code is a secret: it must never be carried in a URL.
    for (const call of mockPush.mock.calls) {
      expect(String(call[0])).not.toContain("123456");
    }
  });

  it("explains an expired code and points at the resend, not at signing up again", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { error: "Code expired. Please sign up again." }),
    );
    await submitCode("jane@example.com", "123456");

    const err = await screen.findByTestId("verify-email-error");
    expect(err.textContent).toContain("run out");
    expect(err.textContent).toContain("Send a new one");
    // The API's own wording would send them back to /register, which cannot
    // work: register refuses to rewrite an existing account's password.
    expect(err.textContent).not.toContain("sign up again");
  });

  it("says a wrong or already-used code is wrong, and offers a fresh one", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: "Incorrect code" }));
    await submitCode("jane@example.com", "123456");

    const err = await screen.findByTestId("verify-email-error");
    expect(err.textContent).toContain("not right");
    expect(err.textContent).toContain("send a new code");
  });

  it("handles an already-verified or unknown address without saying which", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { error: "No pending verification" }),
    );
    await submitCode("jane@example.com", "123456");

    const err = await screen.findByTestId("verify-email-error");
    // Points at sign-in for the already-verified case...
    expect(err.textContent).toContain("already verified");
    // ...and at a resend for the not-yet-verified case, without ever claiming
    // to know whether the account exists.
    expect(err.textContent).toContain("send a new code");
    expect(err.textContent).not.toMatch(/no account|not registered|does not exist/i);
  });

  it("shows human copy for a rate-limited verify instead of the raw refusal", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(429, { error: "Too many requests. Try again in 42 seconds." }),
    );
    await submitCode("jane@example.com", "123456");

    const err = await screen.findByTestId("verify-email-error");
    expect(err.textContent).toContain("Too many tries");
    expect(err.textContent).not.toContain("429");
  });

  it("never renders the entered code as page text", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: "Incorrect code" }));
    await submitCode("jane@example.com", "987654");
    await screen.findByTestId("verify-email-error");

    // The code lives in the input's value only. It must appear nowhere in the
    // rendered text of the document.
    expect(document.body.textContent).not.toContain("987654");
  });

  it("gives a byte-identical resend notice for an unknown and a known address", async () => {
    const notices: string[] = [];

    for (const address of ["known@example.com", "nobody@example.com"]) {
      // The server returns the same generic 200 for both cases by design.
      fetchMock.mockResolvedValueOnce(
        jsonResponse(200, {
          message: "If that email needs verification, a new code was sent",
        }),
      );
      const user = userEvent.setup();
      const view = render(<VerifyEmailPage />);
      await user.type(screen.getByLabelText("Email address"), address);
      await user.click(screen.getByTestId("verify-email-resend"));
      const notice = await screen.findByTestId("verify-email-resend-notice");
      notices.push(notice.textContent ?? "");
      view.unmount();
    }

    expect(notices[0]).toBe(notices[1]);
    expect(notices[0]).not.toContain("known@example.com");
    expect(notices[0]).toMatch(/if that email needs verification/i);
  });

  it("surfaces a rate-limited resend as a wait, and holds the button for the server's window", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(429, { error: "Too many requests. Try again in 42 seconds." }),
    );
    const user = userEvent.setup();
    render(<VerifyEmailPage />);
    await user.type(screen.getByLabelText("Email address"), "jane@example.com");
    await user.click(screen.getByTestId("verify-email-resend"));

    const notice = await screen.findByTestId("verify-email-resend-notice");
    expect(notice.textContent).toContain("Please wait a moment");
    // The cooldown mirrors the server's own retry window rather than guessing.
    await waitFor(() =>
      expect(screen.getByTestId("verify-email-resend").textContent).toContain("42s"),
    );
  });

  it("does not arm a cooldown when the resend genuinely failed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "Internal server error" }));
    const user = userEvent.setup();
    render(<VerifyEmailPage />);
    await user.type(screen.getByLabelText("Email address"), "jane@example.com");
    await user.click(screen.getByTestId("verify-email-resend"));

    const notice = await screen.findByTestId("verify-email-resend-notice");
    expect(notice.textContent).toContain("could not send");
    // No cooldown: the user must be able to retry at once.
    const button = screen.getByTestId("verify-email-resend") as HTMLButtonElement;
    expect(button.textContent).toBe("Send a new code");
    expect(button.disabled).toBe(false);
  });

  it("cannot resend without an address, so it never posts an empty email", async () => {
    render(<VerifyEmailPage />);
    const button = screen.getByTestId("verify-email-resend") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
