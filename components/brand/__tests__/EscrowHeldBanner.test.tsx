// @vitest-environment jsdom
/**
 * EscrowHeldBanner — the HELD-cycle "fund your balance" banner (spec §3.3/§4.2).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EscrowHeldBanner } from "@/components/brand/EscrowHeldBanner";

vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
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

describe("EscrowHeldBanner", () => {
  it("renders nothing when there are no held cycles", () => {
    const { container } = render(
      <EscrowHeldBanner
        heldCycles={[]}
        currency="USD"
        onAddFunds={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("sums the shortfall across multiple held cycles and names each one", () => {
    render(
      <EscrowHeldBanner
        heldCycles={[
          { payCycleId: "c1", campaignName: "Summer Launch", shortfallCents: 158000, periodEnd: "2026-07-20T00:00:00.000Z" },
          { payCycleId: "c2", campaignName: "UGC Ambassadors", shortfallCents: 32000, periodEnd: "2026-07-18T00:00:00.000Z" },
        ]}
        currency="USD"
        onAddFunds={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(/short by \$1,900\.00/i)).toBeInTheDocument();
    expect(screen.getByText("Summer Launch")).toBeInTheDocument();
    expect(screen.getByText("UGC Ambassadors")).toBeInTheDocument();
    expect(screen.getByText(/2 pay cycles are waiting/i)).toBeInTheDocument();
  });

  it("singular copy for exactly one held cycle", () => {
    render(
      <EscrowHeldBanner
        heldCycles={[
          { payCycleId: "c1", campaignName: "Solo Cycle", shortfallCents: 1000, periodEnd: "2026-07-20T00:00:00.000Z" },
        ]}
        currency="USD"
        onAddFunds={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(/1 pay cycle is waiting/i)).toBeInTheDocument();
  });

  it("calls onAddFunds from the header CTA", () => {
    const onAddFunds = vi.fn();
    render(
      <EscrowHeldBanner
        heldCycles={[
          { payCycleId: "c1", campaignName: "Solo Cycle", shortfallCents: 1000, periodEnd: "2026-07-20T00:00:00.000Z" },
        ]}
        currency="USD"
        onAddFunds={onAddFunds}
        onRetry={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add funds" }));
    expect(onAddFunds).toHaveBeenCalledTimes(1);
  });

  it("calls onRetry with the clicked cycle's id, not another cycle's", () => {
    const onRetry = vi.fn();
    render(
      <EscrowHeldBanner
        heldCycles={[
          { payCycleId: "c1", campaignName: "First", shortfallCents: 1000, periodEnd: "2026-07-20T00:00:00.000Z" },
          { payCycleId: "c2", campaignName: "Second", shortfallCents: 2000, periodEnd: "2026-07-18T00:00:00.000Z" },
        ]}
        currency="USD"
        onAddFunds={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const retryButtons = screen.getAllByRole("button", { name: /Retry close/i });
    fireEvent.click(retryButtons[1]);
    expect(onRetry).toHaveBeenCalledWith("c2");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a loading state only on the retrying cycle's button", () => {
    render(
      <EscrowHeldBanner
        heldCycles={[
          { payCycleId: "c1", campaignName: "First", shortfallCents: 1000, periodEnd: "2026-07-20T00:00:00.000Z" },
          { payCycleId: "c2", campaignName: "Second", shortfallCents: 2000, periodEnd: "2026-07-18T00:00:00.000Z" },
        ]}
        currency="USD"
        onAddFunds={vi.fn()}
        onRetry={vi.fn()}
        retryingId="c2"
      />,
    );
    const retryButtons = screen.getAllByRole("button", { name: /Retry close/i });
    expect(retryButtons[0]).not.toBeDisabled();
    expect(retryButtons[1]).toBeDisabled();
  });
});
