// @vitest-environment jsdom
/**
 * EscrowLedgerTable — typed, paginated ledger history (spec §4.2).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EscrowLedgerTable } from "@/components/brand/EscrowLedgerTable";
import type { EscrowLedgerEntryRow } from "@/components/brand/EscrowTypes";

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

const ENTRY: EscrowLedgerEntryRow = {
  id: "led_1",
  type: "DEPOSIT",
  amountCents: 500000,
  balanceAfterCents: 500000,
  currency: "USD",
  memo: "ACH bank transfer",
  refType: "DEPOSIT",
  refId: "dep_1",
  createdAt: "2026-07-20T14:02:00.000Z",
};

describe("EscrowLedgerTable", () => {
  it("shows the empty state with an Add funds CTA when there are no entries", () => {
    const onAddFunds = vi.fn();
    render(
      <EscrowLedgerTable
        entries={[]}
        currency="USD"
        hasMore={false}
        loading={false}
        loadingMore={false}
        onLoadMore={vi.fn()}
        onAddFunds={onAddFunds}
      />,
    );
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add funds" }));
    expect(onAddFunds).toHaveBeenCalledTimes(1);
  });

  it("renders a typed row with its human label, signed amount, and running balance", () => {
    render(
      <EscrowLedgerTable
        entries={[ENTRY]}
        currency="USD"
        hasMore={false}
        loading={false}
        loadingMore={false}
        onLoadMore={vi.fn()}
        onAddFunds={vi.fn()}
      />,
    );
    expect(screen.getByText("Deposit")).toBeInTheDocument();
    expect(screen.getByText("ACH bank transfer")).toBeInTheDocument();
    expect(screen.getByText("+$5,000.00")).toBeInTheDocument();
    expect(screen.getByText("$5,000.00")).toBeInTheDocument();
  });

  it("shows Load more only when hasMore is true, and wires the click", () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <EscrowLedgerTable
        entries={[ENTRY]}
        currency="USD"
        hasMore={false}
        loading={false}
        loadingMore={false}
        onLoadMore={onLoadMore}
        onAddFunds={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();

    rerender(
      <EscrowLedgerTable
        entries={[ENTRY]}
        currency="USD"
        hasMore
        loading={false}
        loadingMore={false}
        onLoadMore={onLoadMore}
        onAddFunds={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("shows a loading placeholder instead of the table while loading", () => {
    render(
      <EscrowLedgerTable
        entries={[]}
        currency="USD"
        hasMore={false}
        loading
        loadingMore={false}
        onLoadMore={vi.fn()}
        onAddFunds={vi.fn()}
      />,
    );
    expect(screen.getByText(/loading ledger/i)).toBeInTheDocument();
    expect(screen.queryByText("No activity yet")).not.toBeInTheDocument();
  });
});
