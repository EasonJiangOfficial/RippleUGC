// @vitest-environment jsdom
/**
 * components/editor/__tests__/editor-earnings-view.component.test.tsx
 *
 * THE EDITOR'S OWN MONEY SCREEN — rendered, not described.
 *
 * Owner, 2026-08-09: "dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though". Earlier
 * the same day: "minimum threshold is 10 credits".
 *
 * ═══ THE HEADLINE CONTRACT: THIS SCREEN MUST NEVER IMPLY MONEY IS SENDING ══
 * Requesting a withdrawal emails the owner; the owner PayPals the editor BY
 * HAND, whenever he gets to it. An editor who reads "withdraw" as "the money is
 * on its way" will chase a payment that was never scheduled — and will
 * reasonably conclude Ripple lost it. So the copy is asserted here, as text,
 * not as a class name.
 *
 * ═══ THE SECOND CONTRACT: BOTH UNITS, EVERY TIME ═══════════════════════════
 * 1 credit = $1.00, so "10.50" is ten dollars fifty — but an editor earns 3.5
 * CREDITS per edit and is paid DOLLARS. A bare figure is read in whichever unit
 * the reader already had in mind.
 *
 * ⚠️ NO NETWORK. `fetch` is stubbed; no route, no provider, no money.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  EditorEarningsView,
  type EditorWithdrawalSummaryDto,
} from "@/components/editor/EditorEarningsView";

function summary(
  overrides: Partial<EditorWithdrawalSummaryDto> = {},
): EditorWithdrawalSummaryDto {
  return {
    availableCents: 1400,
    availableCredits: "14.00",
    recordedCents: 1400,
    committedCents: 0,
    minimumCents: 1000,
    shortfallCents: 0,
    canRequest: true,
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    openRequest: null,
    ...overrides,
  };
}

function stubFetch(opts: {
  summary: () => EditorWithdrawalSummaryDto;
  postWithdrawal?: { status: number; body: Record<string, unknown> };
  putAccount?: { status: number; body: Record<string, unknown> };
}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });

    if (method === "GET") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(opts.summary()),
      });
    }
    if (method === "POST") {
      const r =
        opts.postWithdrawal ?? {
          status: 201,
          body: {
            request: {
              id: "wr_1",
              amountCents: 1400,
              amountCredits: "14.00",
              status: "REQUESTED",
              paypalEmailMasked: "ed****@example.com",
              requestedAt: "2026-08-09T12:00:00.000Z",
            },
            ownerNotified: true,
          },
        };
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }
    const r =
      opts.putAccount ?? {
        status: 200,
        body: { configured: true, paypalEmailMasked: "ne****@example.com" },
      };
    return Promise.resolve({
      ok: r.status < 300,
      status: r.status,
      json: () => Promise.resolve(r.body),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("the balance", () => {
  it("shows the amount in DOLLARS and in CREDITS, and names the rate", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(await screen.findByText("$14.00")).toBeTruthy();
    expect(screen.getByText(/14\.00 credits · 1 credit = \$1\.00/)).toBeTruthy();
  });

  it("NAMES THE SHORTFALL when the editor is under 10 credits", async () => {
    // "Below the minimum" makes the editor go and work out how much more they
    // need. The number is the whole content of the message.
    stubFetch({
      summary: () =>
        summary({
          availableCents: 700,
          availableCredits: "7.00",
          shortfallCents: 300,
          canRequest: false,
        }),
    });
    render(<EditorEarningsView />);
    expect(await screen.findByText("$7.00")).toBeTruthy();
    // The shortfall and the floor are both rendered.
    const card = screen.getByText(/more to go/i);
    expect(card.textContent).toContain("$10.00");
    expect(card.textContent).toContain("$3.00");
  });

  it("disables the request button below the minimum", async () => {
    stubFetch({
      summary: () =>
        summary({
          availableCents: 700,
          availableCredits: "7.00",
          shortfallCents: 300,
          canRequest: false,
        }),
    });
    render(<EditorEarningsView />);
    const button = await screen.findByRole("button", { name: /request \$7\.00/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables the request button when no PayPal address is on file", async () => {
    stubFetch({
      summary: () =>
        summary({ hasDestination: false, paypalEmailMasked: null, canRequest: false }),
    });
    render(<EditorEarningsView />);
    const button = await screen.findByRole("button", { name: /request/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("⛔ the copy never implies money is sending", () => {
  it("says requesting does not send money", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/Requesting does not send money/i),
    ).toBeTruthy();
    expect(screen.getByText(/pays your PayPal by hand/i)).toBeTruthy();
  });

  it("the confirmation says they have been ASKED to pay, and that it is not instant", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /request \$14\.00/i }));
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toMatch(/has been asked to pay you/i);
    expect(banner.textContent).toMatch(/not instant/i);
    // ⛔ And it must NOT claim the money is on its way.
    expect(banner.textContent).not.toMatch(/on its way|sending|sent to you/i);
  });

  it("an OPEN request explains the one-at-a-time rule instead of offering another", async () => {
    stubFetch({
      summary: () =>
        summary({
          openRequest: {
            id: "wr_1",
            amountCents: 1050,
            amountCredits: "10.50",
            status: "REQUESTED",
            paypalEmailMasked: "ed****@example.com",
            requestedAt: "2026-08-09T12:00:00.000Z",
          },
        }),
    });
    render(<EditorEarningsView />);
    expect(await screen.findByText(/You have asked for \$10\.50/)).toBeTruthy();
    expect(screen.getByText(/one request open at a time/i)).toBeTruthy();
    // No second "Request" button while one is open.
    expect(screen.queryByRole("button", { name: /^request /i })).toBeNull();
  });
});

describe("the payout destination", () => {
  it("shows the address MASKED, even to its owner", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(await screen.findByText("ed****@example.com")).toBeTruthy();
    // The full address is never in the DOM because the server never sends it.
    expect(document.body.textContent).not.toContain("editor@example.com");
  });

  it("PUTs the new address and reports the mask back", async () => {
    const { calls } = stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);

    fireEvent.click(await screen.findByRole("button", { name: /change/i }));
    fireEvent.change(screen.getByLabelText(/Your PayPal email/i), {
      target: { value: "new@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/editor/payout-account");
    expect(put?.body).toEqual({ paypalEmail: "new@example.com" });
    expect(await screen.findByText(/ne\*\*\*\*@example\.com/)).toBeTruthy();
  });

  it("⛔ the PUT body carries ONLY the address — no userId a server could trust", async () => {
    // The route ignores a body userId anyway (asserted in its own test), but a
    // client that never sends one cannot be the thing that teaches somebody to
    // start reading it.
    const { calls } = stubFetch({ summary: () => summary({ hasDestination: false, paypalEmailMasked: null }) });
    render(<EditorEarningsView />);
    fireEvent.change(await screen.findByLabelText(/Your PayPal email/i), {
      target: { value: "me@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(Object.keys(put?.body as object)).toEqual(["paypalEmail"]);
  });

  it("surfaces the SERVER's rejection instead of pretending it saved", async () => {
    // The browser's own `type="email"` check is not the gate — `parsePayPalEmail`
    // on the server is deliberately stricter (it refuses `a@b`, which the
    // browser accepts). So the case that matters is a value the browser lets
    // through and the server refuses.
    stubFetch({
      summary: () => summary(),
      putAccount: {
        status: 400,
        body: { error: "That does not look like an email address." },
      },
    });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /change/i }));
    fireEvent.change(screen.getByLabelText(/Your PayPal email/i), {
      target: { value: "someone@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(
      await screen.findByText(/does not look like an email address/i),
    ).toBeTruthy();
    // ⛔ And the form is still open — a rejected save must not look accepted.
    expect(screen.getByLabelText(/Your PayPal email/i)).toBeTruthy();
  });

  it("warns that a typo sends the money to somebody else", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/a typo\s*means somebody else gets your money/i),
    ).toBeTruthy();
  });
});

describe("failure handling", () => {
  it("surfaces a refused withdrawal rather than a silent no-op", async () => {
    stubFetch({
      summary: () => summary(),
      postWithdrawal: {
        status: 409,
        body: { error: "You already have a withdrawal request waiting to be paid." },
      },
    });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /request \$14\.00/i }));
    expect(await screen.findByText(/already have a withdrawal request/i)).toBeTruthy();
  });
});
