// @vitest-environment jsdom
/**
 * EscrowPointerCard — the compact Balance-page pointer PaymentIntegrationsCard
 * swaps in for an escrow-enabled brand.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { EscrowPointerCard } from "@/components/brand/EscrowPointerCard";

vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          (_t, tag: string) =>
          ({ children, ...props }: Record<string, unknown>) => {
            const { initial: _i, animate: _a, exit: _e, transition: _tr, whileTap: _wt, ...rest } =
              props as Record<string, unknown>;
            return React.createElement(tag, rest, children as never);
          },
      },
    ),
  };
});

describe("EscrowPointerCard", () => {
  it("renders the Payment Integrations heading, the explainer copy, and a link to the Balance page", () => {
    render(<EscrowPointerCard />);

    expect(screen.getByText("Payment Integrations")).toBeInTheDocument();
    expect(
      screen.getByText(
        /creator payouts are handled by ripple — you don.t need to connect any payment accounts\. fund your balance and creators get paid on their chosen method\./i,
      ),
    ).toBeInTheDocument();

    const link = screen.getByRole("link", { name: /go to your balance/i });
    expect(link).toHaveAttribute("href", "/brand/balance");
  });

  it("never mentions connecting a specific provider (PayPal / Wise / Stripe)", () => {
    render(<EscrowPointerCard />);
    expect(screen.queryByText(/paypal/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bwise\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bstripe\b/i)).not.toBeInTheDocument();
    // Exactly one CTA — the Balance-page link — no provider connect buttons.
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
