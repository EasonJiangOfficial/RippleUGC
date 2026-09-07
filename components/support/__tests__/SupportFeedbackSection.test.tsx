// @vitest-environment jsdom
/**
 * `/support`'s feedback block — the door that replaces the one the floating
 * HelpWidget is taking with it.
 *
 * What is worth asserting here is NOT the form's internals (those belong to
 * `components/help/FeedbackForm.tsx`, which this section imports rather than
 * copies). It is the three things that would silently rot:
 *
 *   1. the form is actually MOUNTED here — the whole point of the move, and
 *      exactly the kind of thing that breaks with no error and no grep hit,
 *   2. all three honest states survive the re-mount outside the glass panel:
 *      submitting, submitted, failed. A bug report that silently fails to send
 *      is worse than no form, because the user believes they told us, and
 *   3. "ask for help" leaves for Discord instead of the widget's chat tab.
 *
 * Nothing here reaches a real destination: `fetch` is a fake, and `window.open`
 * is a spy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SupportFeedbackSection } from "@/components/support/SupportFeedbackSection";
import type { SupportAction } from "@/lib/discord/support-link";

const CHANNEL: SupportAction = {
  kind: "channel",
  href: "https://discord.com/channels/1/2",
  label: "Open your support channel",
  external: true,
};

/** Long enough to clear the form's own 10-character minimum. */
const REPORT = "The publish button does nothing on Safari.";

let openSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  openSpy = vi.fn();
  vi.stubGlobal("open", openSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function fillAndSubmit() {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), REPORT);
  await user.click(screen.getByRole("button", { name: "Submit Feedback" }));
  return user;
}

describe("SupportFeedbackSection", () => {
  it("mounts the shared FeedbackForm, with its own type selector", () => {
    render(<SupportFeedbackSection ask={CHANNEL} />);

    expect(screen.getByTestId("support-feedback-form")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit Feedback" })).toBeTruthy();
    // The form's categories are reused as the bug/feedback distinction; there
    // is no forked selector in this section.
    for (const label of ["Bug", "Feature Request", "Usability", "Other"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it("shows a submitting state, then the submitted state", async () => {
    let release!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await pending;
        return { ok: true, json: async () => ({ ok: true }) } as unknown as Response;
      }),
    );

    render(<SupportFeedbackSection ask={CHANNEL} />);
    await fillAndSubmit();

    // Submitting.
    expect(await screen.findByText("Submitting...")).toBeTruthy();

    release(null);

    // Submitted.
    expect(await screen.findByText("Thanks for your feedback!")).toBeTruthy();
    expect(screen.queryByText("Submitting...")).toBeNull();
  });

  it("surfaces a failed submission instead of pretending it sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: false,
            json: async () => ({ error: "Feedback rate limit reached. Try again later." }),
          }) as unknown as Response,
      ),
    );

    render(<SupportFeedbackSection ask={CHANNEL} />);
    await fillAndSubmit();

    expect(
      await screen.findByText("Feedback rate limit reached. Try again later."),
    ).toBeTruthy();
    // The success screen must NOT be reachable on a failure.
    expect(screen.queryByText("Thanks for your feedback!")).toBeNull();
    // And the report is still in the box, so it is not lost.
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(REPORT);
  });

  it("also surfaces a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    render(<SupportFeedbackSection ask={CHANNEL} />);
    await fillAndSubmit();

    expect(
      await screen.findByText("Failed to submit feedback. Please try again."),
    ).toBeTruthy();
    expect(screen.queryByText("Thanks for your feedback!")).toBeNull();
  });

  it("sends 'ask for help' to the resolved Discord destination", async () => {
    const user = userEvent.setup();
    render(<SupportFeedbackSection ask={CHANNEL} />);

    await user.click(screen.getByTestId("support-feedback-ask"));

    expect(openSpy).toHaveBeenCalledWith(
      CHANNEL.href,
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("routes the form's own 'Ask a question' button to Discord too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }) as unknown as Response),
    );

    render(<SupportFeedbackSection ask={CHANNEL} />);
    const user = await fillAndSubmit();

    await waitFor(() => screen.getByText("Thanks for your feedback!"));
    await user.click(screen.getByRole("button", { name: "Ask a question" }));

    expect(openSpy).toHaveBeenCalledWith(CHANNEL.href, "_blank", "noopener,noreferrer");
  });
});
