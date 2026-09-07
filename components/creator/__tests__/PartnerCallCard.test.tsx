// @vitest-environment jsdom
/**
 * components/creator/__tests__/PartnerCallCard.test.tsx
 *
 * The card is the ONLY entry point to the forced partner-call step, so the two
 * things tested hardest are:
 *   1. IT DOES NOT EXIST for anyone the gate does not apply to. A LITE creator,
 *      a brand owner, or a deployment with the booking URL blanked must see
 *      nothing at all — not a disabled card, not an empty shell.
 *   2. IT NEVER CLAIMS A VERIFIED BOOKING. Opening the calendar does not tick
 *      the step off, and the attested state always renders the server's own
 *      self-attested caveat.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  PartnerCallCard,
  PartnerCallCardView,
  type PartnerCallStatus,
} from "@/components/creator/PartnerCallCard";
import {
  PARTNER_CALL_PARTNER_MARKS_COPY,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
} from "@/lib/creator/partner-call";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

function status(over: Partial<PartnerCallStatus> = {}): PartnerCallStatus {
  return {
    required: true,
    satisfied: false,
    satisfiedBy: null,
    bookedAt: null,
    bookingUrl: BOOKING_URL,
    selfAttestedNote: PARTNER_CALL_SELF_ATTESTED_NOTE,
    ...over,
  };
}

function view(over: Partial<React.ComponentProps<typeof PartnerCallCardView>> = {}) {
  return render(
    <PartnerCallCardView
      status={status()}
      isLoading={false}
      loadFailed={false}
      onReload={vi.fn()}
      {...over}
    />,
  );
}

describe("PartnerCallCardView — self-hiding", () => {
  it("renders NOTHING when the gate does not apply", () => {
    const { container } = view({ status: status({ required: false, satisfied: true }) });
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("partner-call-card")).toBeNull();
  });

  it("renders nothing when the status is unknown and not loading (no empty shell)", () => {
    const { container } = view({ status: null, isLoading: false, loadFailed: false });
    expect(container.firstChild).toBeNull();
  });

  it("DOES render while loading, so a required card cannot flash in late", () => {
    view({ status: null, isLoading: true });
    expect(screen.getByTestId("partner-call-card")).toBeInTheDocument();
  });

  it("renders a retry when the status could not be read", () => {
    view({ status: null, loadFailed: true });
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("PartnerCallCardView — the unbooked state", () => {
  it("offers the booking link and a SEPARATE attestation button", () => {
    view();
    const link = screen.getByTestId("partner-call-book-link");
    expect(link).toHaveAttribute("href", BOOKING_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    // ⛔ RE-EXPRESSED 2026-08-26: there is no attest button any more. Owner:
    // *"on the creator side you cant mark the call as booked from creator
    // side, the admin partner can only do that"*.
    expect(screen.queryByTestId("partner-call-attest")).toBeNull();
  });

  it("says out loud that the PARTNER marks the call, not the creator", () => {
    view();
    expect(
      screen.getByTestId("partner-call-partner-marks").textContent,
    ).toBe(PARTNER_CALL_PARTNER_MARKS_COPY);
  });

  it("offers no creator-side way to tick the call off", () => {
    view();
    // The booking link is the ONLY action on this state.
    expect(screen.getByTestId("partner-call-book-link")).toBeInTheDocument();
    expect(screen.queryByTestId("partner-call-attest")).toBeNull();
    expect(screen.queryByTestId("partner-call-undo")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("PartnerCallCardView — the attested state never claims verification", () => {
  it("renders the server's booked caveat verbatim", () => {
    view({
      status: status({
        satisfied: true,
        satisfiedBy: "self-attested",
        bookedAt: "2026-08-08T10:00:00.000Z",
      }),
    });
    expect(screen.getByTestId("partner-call-attested")).toBeInTheDocument();
    expect(screen.getByText(PARTNER_CALL_SELF_ATTESTED_NOTE)).toBeInTheDocument();
    // The heading no longer attributes the claim to the creator.
    expect(screen.getByText(/Your partner call is marked as booked/i)).toBeInTheDocument();
    expect(screen.queryByText(/You said you've booked/i)).toBeNull();
  });

  // RE-EXPRESSED, not deleted. The undo was the creator taking their own
  // attestation back. There is no creator attestation to take back now, so the
  // invariant became "the booked state offers the creator no write at all".
  it("offers the creator no undo, because they did not set it", () => {
    view({ status: status({ satisfied: true, satisfiedBy: "self-attested" }) });
    expect(screen.queryByTestId("partner-call-undo")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the ALREADY-ATTACHED state explains itself instead of vanishing", () => {
    // An existing creator satisfies the gate through their accounts. Rendering
    // nothing would leave them wondering where a step the checklist mentioned
    // went; this tells them.
    view({
      status: status({ satisfied: true, satisfiedBy: "accounts-already-attached" }),
    });
    expect(screen.getByTestId("partner-call-accounts-already")).toBeInTheDocument();
    expect(screen.getByText(/already attached/i)).toBeInTheDocument();
    expect(screen.queryByTestId("partner-call-attest")).toBeNull();
  });
});

/**
 * A fetch Response stub. `text`, not `json`: the card reads bodies through
 * `lib/safe-json`, which calls `res.text()` so an empty body can never throw a
 * raw SyntaxError into a toast. A `json`-only stub would pass a test the real
 * component fails.
 */
function res(body: PartnerCallStatus) {
  return { ok: true, text: async () => JSON.stringify(body) };
}

describe("PartnerCallCard — container", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches the status on mount and renders the required card", async () => {
    const fetchMock = vi.fn().mockResolvedValue(res(status()));
    vi.stubGlobal("fetch", fetchMock);

    render(<PartnerCallCard />);
    await waitFor(() =>
      expect(screen.getByTestId("partner-call-book-link")).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/creator/partner-call",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
  });

  it("disappears entirely when the API says the gate does not apply", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(res(status({ required: false, satisfied: true }))),
    );
    const { container } = render(<PartnerCallCard />);
    await waitFor(() => expect(container.firstChild).toBeNull());
  });

  // RE-EXPRESSED 2026-08-26. These two used to prove the container POSTed the
  // attestation and DELETEd the undo. The container issues neither now, and
  // that is the property worth pinning: this card is READ-ONLY against the
  // partner-call API, so a creator session can never write the marker even if
  // the route gate were misconfigured.
  it("never writes to the partner-call API, on any state", async () => {
    for (const s of [
      status(),
      status({ satisfied: true, satisfiedBy: "self-attested" }),
      status({ satisfied: true, satisfiedBy: "accounts-already-attached" }),
    ]) {
      const fetchMock = vi.fn().mockResolvedValue(res(s));
      vi.stubGlobal("fetch", fetchMock);
      const { unmount } = render(<PartnerCallCard />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      for (const call of fetchMock.mock.calls) {
        const init = call[1] as { method?: string } | undefined;
        expect(init?.method ?? "GET").toBe("GET");
      }
      unmount();
    }
  });
});
