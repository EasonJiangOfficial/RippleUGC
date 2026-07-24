// @vitest-environment jsdom
/**
 * EscrowBalanceHeader — the tri-bucket (Available/Pending/Reserved) display.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { EscrowBalanceHeader } from "@/components/brand/EscrowBalanceHeader";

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

describe("EscrowBalanceHeader", () => {
  it("renders each bucket's amount in the right bucket", () => {
    render(
      <EscrowBalanceHeader
        availableCents={512340}
        pendingCents={100}
        reservedCents={180000}
        currency="USD"
        status="ACTIVE"
        lifetimeDepositedCents={2500000}
        lifetimePaidOutCents={1820000}
      />,
    );
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.getByText("$5,123.40")).toBeInTheDocument();
    expect(screen.getByText("$1.00")).toBeInTheDocument();
    expect(screen.getByText("$1,800.00")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("shows the frozen banner + badge only when status is FROZEN", () => {
    const { rerender } = render(
      <EscrowBalanceHeader
        availableCents={0}
        pendingCents={0}
        reservedCents={0}
        currency="USD"
        status="ACTIVE"
        lifetimeDepositedCents={0}
        lifetimePaidOutCents={0}
      />,
    );
    expect(screen.queryByText(/frozen/i)).not.toBeInTheDocument();

    rerender(
      <EscrowBalanceHeader
        availableCents={0}
        pendingCents={0}
        reservedCents={0}
        currency="USD"
        status="FROZEN"
        lifetimeDepositedCents={0}
        lifetimePaidOutCents={0}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/balance is frozen/i);
    expect(screen.getByText("Frozen")).toBeInTheDocument();
  });

  it("formats lifetime rollups", () => {
    render(
      <EscrowBalanceHeader
        availableCents={0}
        pendingCents={0}
        reservedCents={0}
        currency="USD"
        status="ACTIVE"
        lifetimeDepositedCents={2500000}
        lifetimePaidOutCents={1820000}
      />,
    );
    expect(screen.getByText("$25,000.00")).toBeInTheDocument();
    expect(screen.getByText("$18,200.00")).toBeInTheDocument();
  });
});
