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

describe("BrandFundingSection — Wise connect reachability (circular-trap fix)", () => {
  it("reveals the Wise/PayPal integrations card alongside the bank card when showWiseConnect is set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<BrandFundingSection showWiseConnect />);
    // The Stripe brand's own bank card stays primary…
    expect(await screen.findByText("Funding source")).toBeInTheDocument();
    // …and the Wise connect card is now reachable. Pre-fix, a Stripe-selected,
    // Wise-unconnected brand had NO path to it (circular trap): the WISE rail
    // needed a connected Wise integration whose connect UI only rendered once
    // the brand was already on WISE.
    expect(screen.getByTestId("legacy-integrations")).toBeInTheDocument();
  });

  it("keeps the default Stripe view uncluttered (no integrations card until revealed)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<BrandFundingSection />);
    expect(await screen.findByText("Funding source")).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-integrations")).not.toBeInTheDocument();
  });
});

describe("BrandFundingSection — Stripe connect reachability (mirror fix, owner request 2026-07-23)", () => {
  it("a WISE-routed brand sees only the Wise/PayPal card by default (no bank card mounted)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<BrandFundingSection payoutMethod="WISE" />);
    expect(await screen.findByTestId("legacy-integrations")).toBeInTheDocument();
    // No Connect probe fires for a WISE brand, and no bank card renders —
    // PaymentIntegrationsCard's own Stripe row is what carries reachability now.
    expect(screen.queryByText("Funding source")).not.toBeInTheDocument();
  });

  it("reveals the real ConnectBankCard alongside the Wise/PayPal card when showStripeConnect is set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(sourceBody())),
    );
    render(<BrandFundingSection payoutMethod="WISE" showStripeConnect />);
    // The Wise/PayPal card (whose Stripe row triggered this) stays mounted…
    expect(await screen.findByTestId("legacy-integrations")).toBeInTheDocument();
    // …and the real bank-connect card — the existing flow, never
    // reimplemented — is now reachable. Pre-fix, a WISE-selected brand had NO
    // path to it at all: BrandFundingSection rendered only the Wise card.
    expect(screen.getByText("Funding source")).toBeInTheDocument();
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

describe("ConnectBankCard — mandate checkbox seeding from server", () => {
  it("seeds CHECKED + enables the button when source.mandateAcceptedAt is set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(
          sourceBody({
            status: "VERIFYING",
            bankLast4: "6789",
            mandateAcceptedAt: "2026-07-01T00:00:00.000Z",
          }),
        ),
      ),
    );
    render(<ConnectBankCard />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    await waitFor(() => expect(checkbox).toBeChecked());
    const btn = screen.getByRole("button", { name: /update bank account/i });
    expect(btn).toBeEnabled();
  });

  it("seeds UNCHECKED + disables the button when mandateAcceptedAt is null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(sourceBody({ status: "VERIFYING", bankLast4: "6789" })),
      ),
    );
    render(<ConnectBankCard />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    expect(checkbox).not.toBeChecked();
    const btn = screen.getByRole("button", { name: /update bank account/i });
    expect(btn).toBeDisabled();
  });

  it("seeds UNCHECKED + disables the button when mandateAcceptedAt is undefined", async () => {
    const body = sourceBody({ status: "PENDING", bankLast4: "6789" });
    delete (body as { mandateAcceptedAt?: unknown }).mandateAcceptedAt;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => okJson(body)));
    render(<ConnectBankCard />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    expect(checkbox).not.toBeChecked();
  });

  it("user unchecking a seeded-checked box disables the button and stays unchecked across an unrelated rerender (no re-check loop on the same payload)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(
          sourceBody({
            status: "VERIFYING",
            bankLast4: "6789",
            mandateAcceptedAt: "2026-07-01T00:00:00.000Z",
          }),
        ),
      ),
    );
    const { rerender } = render(<ConnectBankCard onFundingChanged={() => {}} />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    await waitFor(() => expect(checkbox).toBeChecked());

    fireEvent.click(checkbox); // user unchecks
    expect(checkbox).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: /update bank account/i }),
    ).toBeDisabled();

    // Rerender with a NEW prop reference — forces a React rerender without
    // any new fetch/setSource call. The seeded payload is unchanged, so the
    // sync effect must not re-fire and re-check the box.
    rerender(<ConnectBankCard onFundingChanged={() => {}} />);
    expect(checkbox).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: /update bank account/i }),
    ).toBeDisabled();
  });

  it("a connect flow whose confirm response newly sets mandateAcceptedAt checks the box (server value flips to set)", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith("/funding-source/setup")) {
        return okJson({ setupIntentId: "seti_2", clientSecret: "seti_2_secret" });
      }
      if (url.endsWith("/funding-source/confirm")) {
        // Confirm succeeds but verification is still pending — checkbox +
        // button block stays rendered, now with a server-side mandate.
        return okJson(
          sourceBody({
            status: "VERIFYING",
            bankLast4: "4242",
            mandateAcceptedAt: "2026-07-18T00:00:00.000Z",
          }),
        );
      }
      return okJson(sourceBody()); // initial GET: no mandate yet
    });
    vi.stubGlobal("fetch", fetchMock);
    collectMock.mockResolvedValue({
      setupIntent: { id: "seti_2", status: "requires_confirmation" },
    });
    confirmSetupMock.mockResolvedValue({
      setupIntent: { id: "seti_2", status: "succeeded" },
    });

    render(<ConnectBankCard />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: /connect bank/i }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((c) =>
          String(c[0]).endsWith("/funding-source/confirm"),
        ),
      ).toBe(true),
    );
    // The component itself resets mandateAccepted to false right after a
    // successful confirm; the seeding effect then re-derives it from the
    // new source.mandateAcceptedAt and settles on checked.
    await waitFor(() => expect(checkbox).toBeChecked());
  });

  it("a disconnect that clears mandateAcceptedAt unchecks the box when the user hadn't interacted with it", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return okJson(sourceBody({ status: "NOT_STARTED", mandateAcceptedAt: null }));
      }
      return okJson(
        sourceBody({
          status: "VERIFYING",
          bankLast4: "6789",
          mandateAcceptedAt: "2026-07-01T00:00:00.000Z",
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ConnectBankCard />);
    const checkbox = await screen.findByRole("checkbox", {
      name: /authorize ach debits/i,
    });
    await waitFor(() => expect(checkbox).toBeChecked());

    fireEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    fireEvent.click(screen.getByRole("button", { name: /^disconnect$/i }));

    await waitFor(() => expect(screen.getByText("Not connected")).toBeInTheDocument());
    expect(
      screen.getByRole("checkbox", { name: /authorize ach debits/i }),
    ).not.toBeChecked();
  });

  it("status variants VERIFYING/PENDING both seed CHECKED the same way when mandateAcceptedAt is set (seeding is status-independent)", async () => {
    for (const status of ["VERIFYING", "PENDING"] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(() =>
          okJson(
            sourceBody({
              status,
              bankLast4: "6789",
              mandateAcceptedAt: "2026-07-01T00:00:00.000Z",
            }),
          ),
        ),
      );
      const { unmount } = render(<ConnectBankCard />);
      const checkbox = await screen.findByRole("checkbox", {
        name: /authorize ach debits/i,
      });
      await waitFor(() => expect(checkbox).toBeChecked());
      unmount();
    }
  });

  it("ACTIVE status renders no checkbox regardless of mandateAcceptedAt (unaffected by the seeding change)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(
          sourceBody({
            status: "ACTIVE",
            bankLast4: "1111",
            mandateAcceptedAt: "2026-07-01T00:00:00.000Z",
          }),
        ),
      ),
    );
    render(<ConnectBankCard />);
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: /authorize ach debits/i }),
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
