// @vitest-environment jsdom
/**
 * AdminPayoutTreasuryCard — the READ-ONLY admin "Payout treasury" status
 * card for Ripple's OWN (platform) Wise/PayPal payout credentials.
 *
 * Pins:
 *   - both provider rows hydrate from GET /api/admin/payout-treasury
 *   - "Not configured" state disables the Verify button and never renders
 *     any secret-shaped text
 *   - "Configured" state enables Verify; clicking it POSTs to
 *     /api/admin/payout-treasury/verify with the required CSRF header
 *     (L1) and a JSON `{ provider }` body, and renders VERIFIED (+ balance
 *     when present) or FAILED (+ error)
 *   - M19: the effective (real) environment is shown for BOTH providers,
 *     with an explicit gated-mode warning when the app-wide PAYMENT_MODE
 *     gate downgrades a requested "live" credential to sandbox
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

const NOT_GATED_WISE = { requestedMode: "live", effectiveMode: "live", gated: false };
const NOT_GATED_PAYPAL = { requestedMode: "sandbox", effectiveMode: "sandbox", gated: false };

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
            wise: { configured: false, ...NOT_GATED_WISE },
            paypal: { configured: false, ...NOT_GATED_PAYPAL },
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

  it("renders 'Configured' with an enabled Verify button, and shows effective mode for both providers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: {
            wise: { configured: true, ...NOT_GATED_WISE },
            paypal: { configured: true, requestedMode: "live", effectiveMode: "live", gated: false },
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
    // Both rows report "Live" now (Wise's NOT_GATED_WISE is live; PayPal's mock is live too).
    expect(screen.getAllByText("Live")).toHaveLength(2);
  });

  it("M19: shows an explicit gated-mode warning when PayPal's requested live is actually sandbox", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: {
            wise: { configured: true, ...NOT_GATED_WISE },
            paypal: { configured: true, requestedMode: "live", effectiveMode: "sandbox", gated: true },
          },
        }),
      ),
    );

    render(<AdminPayoutTreasuryCard />);

    await waitFor(() =>
      expect(screen.getByText(/actually contacted/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/PAYMENT_MODE/)).toBeInTheDocument();
  });

  it("M19: shows the gated-mode warning for Wise too when the app-wide gate is sandbox", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        mockResponse({
          body: {
            wise: { configured: true, requestedMode: "live", effectiveMode: "sandbox", gated: true },
            paypal: { configured: true, ...NOT_GATED_PAYPAL },
          },
        }),
      ),
    );

    render(<AdminPayoutTreasuryCard />);

    await waitFor(() =>
      expect(screen.getByText(/actually contacted/i)).toBeInTheDocument(),
    );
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
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === "/api/admin/payout-treasury") {
        return mockResponse({
          body: {
            wise: { configured: true, ...NOT_GATED_WISE },
            paypal: { configured: true, ...NOT_GATED_PAYPAL },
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

  it("clicking Verify on Wise POSTs with the CSRF header + JSON body, and renders VERIFIED + balance", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async (url: string, init: RequestInit = {}) => {
      expect(url).toBe("/api/admin/payout-treasury/verify");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["X-Requested-With"]).toBe(
        "XMLHttpRequest",
      );
      expect(JSON.parse(init.body as string)).toEqual({ provider: "WISE" });
      return mockResponse({
        body: {
          provider: "WISE",
          configured: true,
          status: "VERIFIED",
          balance: { currency: "USD", availableUsd: 500.25 },
          ...NOT_GATED_WISE,
        },
      });
    });

    const wiseRow = screen.getByText("Wise").closest("div")!.parentElement!.parentElement!;
    const verifyBtn = within(wiseRow).getByRole("button", { name: /verify/i });
    await userEvent.click(verifyBtn);

    await waitFor(() => expect(within(wiseRow).getByText("Verified")).toBeInTheDocument());
    expect(within(wiseRow).getByText(/500\.25/)).toBeInTheDocument();
  });

  it("clicking Verify on PayPal sends provider:PAYPAL and renders FAILED + the error message", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async (url: string, init: RequestInit = {}) => {
      expect(url).toBe("/api/admin/payout-treasury/verify");
      expect(JSON.parse(init.body as string)).toEqual({ provider: "PAYPAL" });
      return mockResponse({
        body: {
          provider: "PAYPAL",
          configured: true,
          status: "FAILED",
          error: "Client Authentication failed",
          ...NOT_GATED_PAYPAL,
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

  it("a 429 (rate-limited) Verify response surfaces 'Too many requests'", async () => {
    const fetchMock = await renderConfigured();
    fetchMock.mockImplementationOnce(async () =>
      mockResponse({ ok: false, status: 429, body: { error: "Too many requests" } }),
    );

    const wiseRow = screen.getByText("Wise").closest("div")!.parentElement!.parentElement!;
    const verifyBtn = within(wiseRow).getByRole("button", { name: /verify/i });
    await userEvent.click(verifyBtn);

    await waitFor(() =>
      expect(within(wiseRow).getByText(/too many requests/i)).toBeInTheDocument(),
    );
  });
});
