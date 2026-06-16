// @vitest-environment jsdom
/**
 * Brand "Connect bank (ACH)" card (components/brand/ConnectBankCard) + the
 * BrandFundingSection swap.
 *
 *  1. Flag OFF: the funding-source endpoint 404s →
 *     - ConnectBankCard renders NOTHING;
 *     - BrandFundingSection falls back to the greyed PaymentIntegrationsCard.
 *  2. Status states: Not connected / Verifying / Active (+ bank last4).
 *  3. The mandate checkbox gates the Connect button; the happy path drives
 *     Stripe.js collect+confirm, POSTs /confirm, and shows Active.
 *
 * Stripe.js is mocked via getBrowserStripe; all network is stubbed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function M({ children, ...props }: Record<string, unknown>) {
        const { initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, ...rest } =
          props as Record<string, unknown>;
        return React.createElement(tag, rest, children as React.ReactNode);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, k: string) => passthrough(String(k)) }),
  };
});

// Stub the browser Stripe loader so the test never injects a CDN script.
const collectMock = vi.fn();
const confirmSetupMock = vi.fn();
vi.mock("@/lib/stripe/stripe-browser", () => ({
  getBrowserStripe: () =>
    Promise.resolve({
      collectBankAccountForSetup: (...a: unknown[]) => collectMock(...a),
      confirmUsBankAccountSetup: (...a: unknown[]) => confirmSetupMock(...a),
    }),
}));

// The greyed legacy card is mounted by BrandFundingSection on the flag-off
// path; stub it to a sentinel so the swap is observable without its internals.
vi.mock("@/components/brand/PaymentIntegrationsCard", () => ({
  PaymentIntegrationsCard: () => <div data-testid="legacy-integrations" />,
}));

import { ConnectBankCard } from "@/components/brand/ConnectBankCard";
import { BrandFundingSection } from "@/components/brand/BrandFundingSection";

type Body = Record<string, unknown>;

function okJson(body: Body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response);
}

function sourceBody(over: Body = {}): Body {
  return {
    status: "NOT_STARTED",
    bankLast4: null,
    accountHolderType: null,
    mandateAcceptedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ConnectBankCard — flag gating", () => {
  it("renders nothing when the funding-source endpoint 404s (flag off)", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => okJson({ error: "Not found" }, 404));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<ConnectBankCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container.firstChild).toBeNull());
  });

  it("BrandFundingSection shows the greyed legacy card when the flag is off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson({ error: "Not found" }, 404)),
    );
    render(<BrandFundingSection />);
    expect(await screen.findByTestId("legacy-integrations")).toBeInTheDocument();
  });

  it("BrandFundingSection shows the ConnectBankCard when the flag is on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<BrandFundingSection />);
    expect(await screen.findByText("Funding source")).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-integrations")).not.toBeInTheDocument();
  });
});

describe("ConnectBankCard — status states", () => {
  it("NOT_STARTED shows Not connected + a disabled-until-consent Connect button", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<ConnectBankCard />);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /connect bank/i });
    expect(btn).toBeDisabled();
  });

  it("VERIFYING shows the verifying badge", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() =>
          okJson(sourceBody({ status: "VERIFYING", bankLast4: "6789" })),
        ),
    );
    render(<ConnectBankCard />);
    expect(await screen.findByText("Verifying")).toBeInTheDocument();
    expect(screen.getByText(/6789/)).toBeInTheDocument();
  });

  it("ACTIVE shows the active badge + bank last4 and no Connect button", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() =>
          okJson(
            sourceBody({
              status: "ACTIVE",
              bankLast4: "1111",
              accountHolderType: "company",
            }),
          ),
        ),
    );
    render(<ConnectBankCard />);
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.getByText(/1111/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /connect bank|reconnect/i }),
    ).not.toBeInTheDocument();
  });
});

describe("ConnectBankCard — connect flow", () => {
  it("requires the mandate checkbox, then collects+confirms and persists", async () => {
    const calls: { url: string; method?: string }[] = [];
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      if (url.endsWith("/funding-source/setup")) {
        return okJson({ setupIntentId: "seti_1", clientSecret: "seti_1_secret" });
      }
      if (url.endsWith("/funding-source/confirm")) {
        return okJson(sourceBody({ status: "ACTIVE", bankLast4: "4242" }));
      }
      return okJson(sourceBody()); // initial GET
    });
    vi.stubGlobal("fetch", fetchMock);

    collectMock.mockResolvedValue({ setupIntent: { id: "seti_1", status: "requires_confirmation" } });
    confirmSetupMock.mockResolvedValue({ setupIntent: { id: "seti_1", status: "succeeded" } });

    render(<ConnectBankCard />);

    // Button disabled until consent.
    const btn = await screen.findByRole("button", { name: /connect bank/i });
    expect(btn).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: /authorize ach debits/i }));
    expect(btn).toBeEnabled();

    fireEvent.click(btn);

    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith("/funding-source/confirm"))).toBe(true),
    );
    expect(collectMock).toHaveBeenCalledTimes(1);
    expect(confirmSetupMock).toHaveBeenCalledWith("seti_1_secret");
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.getByText(/4242/)).toBeInTheDocument();
  });
});
