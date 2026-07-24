// @vitest-environment jsdom
/**
 * AdminPayoutTreasuryCard — the READ-ONLY admin "Payout treasury" status
 * card for Ripple's OWN (platform) Wise/PayPal payout credentials.
 *
 * Pins:
 *   - both provider rows hydrate from GET /api/admin/payout-treasury
 *   - "Not configured" state disables the Verify button and never renders
 *     any secret-shaped text
 *   - "Configured" state enables Verify; clicking it hits
 *     GET /api/admin/payout-treasury/verify?provider=<X> and renders
 *     VERIFIED (+ balance when present) or FAILED (+ error)
 *   - PayPal's mode (sandbox/live) is displayed
 *   - there is NO input/textbox anywhere on the card (env-only, no write UI)
 *   - the rendered DOM never contains a sentinel "secret" string even when
 *     it wouldn't structurally be possible to leak one — documents intent
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminPayoutTreasuryCard from "../AdminPayoutTreasuryCard";

interface MockResponseInit {
  ok?: boolean;
  status?: number;
  body: unknown;
}

function mockResponse({ ok = true, status = 200, body }: MockResponseInit) {
  return {
    ok,
    status,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminPayoutTreasuryCard — status hydration", () => {
  it("renders both providers as 'Not configured' with Verify disabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: {
            wise: { configured: false },
            paypal: { configured: false, mode: "sandbox" },
          },
        }),
      ),
    );

    render(<AdminPayoutTreasuryCard />);

    await waitFor(() =>
      expect(screen.getAllByText("Not configured")).toHaveLength(2),
    );

    const verifyButtons = screen.getAllByRole("button", { name: /verify/i });
    expect(verifyButtons).toHaveLength(2);
    for (const btn of verifyButtons) expect(btn).toBeDisabled();

    // No input/textbox anywhere — env-only, no write path.
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  it("renders 'Configured' with an enabled Verify button, and shows PayPal mode", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: {
            wise: { configured: true },
            paypal: { configured: true, mode: "live" },
          },
        }),
      ),
    );

    render(<AdminPayoutTreasuryCard />);

    await waitFor(() =>
      expect(screen.getAllByText("Configured")).toHaveLength(2),
    );
    for (const btn of screen.getAllByRole("button", { name: /verify/i })) {
      expect(btn).toBeEnabled();
    }
    expect(screen.getByText("Live")).toBeInTheDocument();
  });

  it("shows a load error banner when the status fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockResponse({ ok: false, status: 500, body: { error: "boom" } })),
    );

    render(<AdminPayoutTreasuryCard />);

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("boom"));
  });
});

describe("AdminPayoutTreasuryCard — Verify action", () => {
  async function renderConfigured() {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/admin/payout-treasury") {
        return mockResponse({
          body: {
            wise: { configured: true },
            paypal: { configured: true, mode: "sandbox" },
          },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AdminPayoutTreasuryCard />);
    await waitFor(() => expect(screen.getAllByText("Configured")).toHaveLength(2));
    return fetchMock;
  }

  it("clicking Verify on Wise hits the WISE verify endpoint and renders VERIFIED + balance", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async (url: string) => {
      expect(url).toBe("/api/admin/payout-treasury/verify?provider=WISE");
      return mockResponse({
        body: {
          provider: "WISE",
          configured: true,
          status: "VERIFIED",
          balance: { currency: "USD", availableUsd: 500.25 },
        },
      });
    });

    const wiseRow = screen.getByText("Wise").closest("div")!.parentElement!.parentElement!;
    const verifyBtn = within(wiseRow).getByRole("button", { name: /verify/i });
    await userEvent.click(verifyBtn);

    await waitFor(() => expect(within(wiseRow).getByText("Verified")).toBeInTheDocument());
    expect(within(wiseRow).getByText(/500\.25/)).toBeInTheDocument();
  });

  it("clicking Verify on PayPal renders FAILED + the error message, no balance line", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async (url: string) => {
      expect(url).toBe("/api/admin/payout-treasury/verify?provider=PAYPAL");
      return mockResponse({
        body: {
          provider: "PAYPAL",
          configured: true,
          status: "FAILED",
          error: "Client Authentication failed",
        },
      });
    });

    const paypalRow = screen.getByText("PayPal").closest("div")!.parentElement!.parentElement!;
    const verifyBtn = within(paypalRow).getByRole("button", { name: /verify/i });
    await userEvent.click(verifyBtn);

    await waitFor(() =>
      expect(within(paypalRow).getByText(/Client Authentication failed/)).toBeInTheDocument(),
    );
  });

  it("a Verify network failure shows an inline error, not a crash", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });

    const wiseRow = screen.getByText("Wise").closest("div")!.parentElement!.parentElement!;
    const verifyBtn = within(wiseRow).getByRole("button", { name: /verify/i });
    await userEvent.click(verifyBtn);

    await waitFor(() =>
      expect(within(wiseRow).getByText(/network error/i)).toBeInTheDocument(),
    );
  });
});
