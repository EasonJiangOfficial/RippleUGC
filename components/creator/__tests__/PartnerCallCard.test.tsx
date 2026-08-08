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
import { PARTNER_CALL_SELF_ATTESTED_NOTE } from "@/lib/creator/partner-call";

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
      isSaving={false}
      onReload={vi.fn()}
      onAttest={vi.fn()}
      onUndoAttest={vi.fn()}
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
    expect(screen.getByTestId("partner-call-attest")).toBeInTheDocument();
  });

  it("says out loud that opening the calendar does not tick the step off", () => {
    // The whole honesty argument in one sentence: the marker is a claim the
    // creator makes, not something inferred from a click.
    view();
    expect(
      screen.getByText(/Opening the calendar doesn't tick this off/i),
    ).toBeInTheDocument();
  });

  it("clicking the booking LINK does not attest", () => {
    const onAttest = vi.fn();
    view({ onAttest });
    fireEvent.click(screen.getByTestId("partner-call-book-link"));
    expect(onAttest).not.toHaveBeenCalled();
  });

  it("clicking the attestation button attests", () => {
    const onAttest = vi.fn();
    view({ onAttest });
    fireEvent.click(screen.getByTestId("partner-call-attest"));
    expect(onAttest).toHaveBeenCalledTimes(1);
  });
});

describe("PartnerCallCardView — the attested state never claims verification", () => {
  it("renders the server's self-attested caveat verbatim", () => {
    view({
      status: status({
        satisfied: true,
        satisfiedBy: "self-attested",
        bookedAt: "2026-08-08T10:00:00.000Z",
      }),
    });
    expect(screen.getByTestId("partner-call-attested")).toBeInTheDocument();
    expect(screen.getByText(PARTNER_CALL_SELF_ATTESTED_NOTE)).toBeInTheDocument();
    // The heading attributes the claim to the creator, not to us.
    expect(screen.getByText(/You said you've booked your call/i)).toBeInTheDocument();
  });

  it("offers an undo, so a mis-tap is not permanent", () => {
    const onUndoAttest = vi.fn();
    view({
      status: status({ satisfied: true, satisfiedBy: "self-attested" }),
      onUndoAttest,
    });
    fireEvent.click(screen.getByTestId("partner-call-undo"));
    expect(onUndoAttest).toHaveBeenCalledTimes(1);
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

  it("POSTs the attestation with no body and no query", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(res(status()))
      .mockResolvedValueOnce(
        res(status({ satisfied: true, satisfiedBy: "self-attested" })),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<PartnerCallCard />);
    await waitFor(() =>
      expect(screen.getByTestId("partner-call-attest")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("partner-call-attest"));

    await waitFor(() =>
      expect(screen.getByTestId("partner-call-attested")).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenLastCalledWith("/api/creator/partner-call", {
      method: "POST",
    });
  });

  it("the undo sends the explicit confirm token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        res(status({ satisfied: true, satisfiedBy: "self-attested" })),
      )
      .mockResolvedValueOnce(res(status()));
    vi.stubGlobal("fetch", fetchMock);

    render(<PartnerCallCard />);
    await waitFor(() =>
      expect(screen.getByTestId("partner-call-undo")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("partner-call-undo"));

    await waitFor(() =>
      expect(screen.getByTestId("partner-call-book-link")).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/creator/partner-call",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ confirm: "NOT_BOOKED" }),
      }),
    );
  });
});
