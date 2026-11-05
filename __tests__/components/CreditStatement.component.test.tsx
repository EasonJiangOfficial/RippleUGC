// @vitest-environment jsdom
/**
 * The creator's credit statement, and the ledger table both screens share.
 *
 * Two classes of assertion here:
 *   1. BEHAVIOUR — the statement renders what the route sent, says something
 *      useful when there is nothing yet, and disappears entirely for a creator
 *      outside the credit system (Q8, enforced on screen as well as on the
 *      wire).
 *   2. DESIGN, because these are money columns and the spec's rules about them
 *      are functional, not decorative: `tabular-nums` on every figure column so
 *      a mis-typed magnitude is visible, an explicit +/- sign so direction is
 *      never carried by colour alone, and the status recipe as a 7px square dot
 *      plus a micro caps label rather than a filled pill. Inter, never mono
 *      (owner 2026-11-04: DESIGN.md § Type, Mono rule).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  CreditLedgerTable,
  formatLedgerCredits,
  formatLedgerDollars,
  type CreditLedgerRow,
} from "@/components/credits/CreditLedgerTable";
import { CreditStatement } from "@/components/credits/CreditStatement";

const ROWS: CreditLedgerRow[] = [
  {
    id: "e3",
    type: "ADJUSTMENT",
    amountCredits: 8,
    balanceAfterCredits: 94,
    label: "Adjustment by Ripple",
    action: null,
    unitCount: null,
    memo: "Apology for the failed boost renewal",
    cycleKey: "2026-07",
    createdAt: "2026-07-20T10:00:00.000Z",
    manual: true,
  },
  {
    id: "e2",
    type: "DEBIT",
    amountCredits: -4,
    balanceAfterCredits: 86,
    label: "Video edit",
    action: "EDIT",
    unitCount: 1,
    memo: null,
    cycleKey: "2026-07",
    createdAt: "2026-07-10T10:00:00.000Z",
    manual: false,
  },
  {
    id: "e1",
    type: "GRANT",
    amountCredits: 90,
    balanceAfterCredits: 90,
    label: "Monthly plan credits",
    action: null,
    unitCount: null,
    memo: null,
    cycleKey: "2026-07",
    createdAt: "2026-07-01T10:00:00.000Z",
    manual: false,
  },
];

function mockLedger(body: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("formatting", () => {
  it("always renders two decimals so a column of figures lines up", () => {
    expect(formatLedgerCredits(90)).toBe("90.00");
    expect(formatLedgerCredits(0.5)).toBe("0.50");
    expect(formatLedgerCredits(-4)).toBe("4.00");
    expect(formatLedgerDollars(12.5)).toBe("$12.50");
  });
});

describe("the shared ledger table", () => {
  beforeEach(() => {
    render(<CreditLedgerTable rows={ROWS} data-testid="t" />);
  });

  it("renders every row with its label and running balance", () => {
    expect(screen.getAllByTestId("credit-ledger-row")).toHaveLength(3);
    expect(screen.getByText("Monthly plan credits")).toBeInTheDocument();
    expect(screen.getByText("Video edit")).toBeInTheDocument();
    expect(screen.getByText("Adjustment by Ripple")).toBeInTheDocument();
  });

  it("shows an adjustment's REASON, so a manual correction is never unexplained", () => {
    expect(screen.getByTestId("credit-ledger-memo")).toHaveTextContent(
      "Apology for the failed boost renewal",
    );
  });

  it("⚠️ NEVER COLOUR ALONE: every amount carries an explicit + or - sign", () => {
    expect(screen.getByText("+90.00")).toBeInTheDocument();
    expect(screen.getByText("-4.00")).toBeInTheDocument();
    expect(screen.getByText("+8.00")).toBeInTheDocument();
  });

  it("⚠️ STATUS IS TYPOGRAPHIC: a 7px square dot plus a micro caps word in Inter, never a filled pill", () => {
    const marks = screen.getAllByText(/^(In|Out)$/);
    expect(marks.length).toBe(3);
    for (const mark of marks) {
      // The spec's tag variant: 1px current-colour border, 2px radius,
      // transparent fill, micro caps, Inter (the 2026-11-04 Mono rule).
      expect(mark.className).toContain("text-micro");
      expect(mark.className).not.toContain("font-mono");
      expect(mark.className).toContain("uppercase");
      expect(mark.className).toContain("rounded-sm");
      // A pill is banned outright.
      expect(mark.className).not.toContain("rounded-full");
      // And the 7px square dot is really there.
      const dot = mark.querySelector('[aria-hidden="true"]');
      expect(dot).not.toBeNull();
      expect(dot!.className).toContain("h-[7px]");
      expect(dot!.className).toContain("w-[7px]");
    }
  });

  it("⚠️ FIGURE COLUMNS USE tabular-nums, so digits line up under each other", () => {
    const cells = screen
      .getAllByTestId("credit-ledger-row")
      .flatMap((row) => Array.from(row.querySelectorAll("td")));
    const numeric = cells.filter((c) => c.className.includes("tabular-nums"));
    // When, Credits, Balance on each of three rows.
    expect(numeric.length).toBe(9);
    // Inter with tabular numerals, never mono for alignment (2026-11-04).
    for (const cell of numeric) {
      expect(cell.className).not.toContain("font-mono");
    }
  });
});

describe("the empty state", () => {
  it("says there is nothing rather than rendering an empty table", () => {
    render(<CreditLedgerTable rows={[]} data-testid="empty" />);
    expect(screen.getByTestId("empty-empty")).toHaveTextContent(
      "No credit activity yet.",
    );
  });

  it("the creator's statement explains what WILL appear, which a bare 'none' does not", async () => {
    mockLedger({ metered: true, entries: [], hasMore: false });
    render(<CreditStatement />);
    expect(
      await screen.findByTestId("credit-statement-table-empty"),
    ).toHaveTextContent(/will show up here/i);
  });

  // SPEC CHANGE 2026-10-23: plans grant no credits, so the empty statement
  // must not promise monthly credits.
  it("never promises monthly plan credits", async () => {
    mockLedger({ metered: true, entries: [], hasMore: false });
    render(<CreditStatement />);
    const empty = await screen.findByTestId("credit-statement-table-empty");
    expect(empty).not.toHaveTextContent(/monthly/i);
    expect(empty).toHaveTextContent(/credit packs you buy/i);
  });
});

describe("the creator statement", () => {
  it("renders the rows the route sent", async () => {
    mockLedger({ metered: true, entries: ROWS, hasMore: false });
    render(<CreditStatement />);

    expect(await screen.findByTestId("credit-statement")).toBeInTheDocument();
    expect(await screen.findByText("Video edit")).toBeInTheDocument();
    expect(screen.getByText(/where your credits went/i)).toBeInTheDocument();
  });

  it("⚠️ Q8: a creator outside the credit system gets NO statement at all", async () => {
    mockLedger({ metered: false, plan: "LITE" });
    const { container } = render(<CreditStatement />);
    // Not an empty table, not a zero: nothing.
    await vi.waitFor(() => expect(container.querySelector("section")).toBeNull());
    expect(screen.queryByTestId("credit-statement")).toBeNull();
  });

  it("says so when the fetch fails, instead of implying there is no history", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    render(<CreditStatement />);
    expect(await screen.findByText(/could not load your statement/i)).toBeInTheDocument();
  });
});
