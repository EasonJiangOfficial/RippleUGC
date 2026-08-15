"use client";

/**
 * The credit ledger, rendered. ONE table, TWO screens.
 *
 * The creator's statement (`/credits`) and the admin's ledger view
 * (`/admin?tab=manage` → Credits) render THIS component over rows from
 * `listCreditStatement` (lib/credits/statement.ts). One reader and one
 * renderer, so support and the customer cannot end up looking at the same
 * money described two different ways.
 *
 * ═══ DESIGN (docs/design/ripple-v2-visual-spec.md) ═════════════════════════
 * Built on `components/ui/Table` — the spec's Swiss-timetable table: raised
 * frame, one header rule at `border` weight, hairline row rules, no zebra,
 * hover tint, and horizontal scroll INSIDE the frame so the page never scrolls
 * sideways at 390px.
 *
 * DIRECTION IS TYPOGRAPHIC, NOT A PILL. Each row carries a 7px square dot plus
 * a micro mono caps label ("IN" / "OUT"), the spec's status recipe, matching
 * `components/posts/BoostedMark.tsx`. Radius 0 everywhere except the 2px the
 * spec allows on marks under 24px tall. No filled pill anywhere.
 *
 * ⚠️ NEVER COLOUR ALONE. The amount carries an explicit `+` or `-` sign, the
 * mark carries the WORD "IN" or "OUT", and the row's action is spelled out in
 * the What column. A reader who cannot distinguish the green from the red
 * loses nothing. `--chart-positive` / `--chart-negative` are the two semantic
 * figure colours, and both clear 4.5:1 in BOTH themes.
 *
 * ⚠️ `tabular-nums` ON EVERY FIGURE COLUMN. Amount and balance are columns of
 * money that must line up digit over digit; proportional numerals make a
 * column of figures unreadable and, worse, make a mis-typed magnitude hard to
 * see.
 */

import { Table } from "@/components/ui/Table";

/** Mirrors `CreditStatementEntry` (lib/credits/statement.ts) over the wire. */
export interface CreditLedgerRow {
  id: string;
  type: string;
  amountCredits: number;
  balanceAfterCredits: number;
  label: string;
  action: string | null;
  unitCount: number | null;
  memo: string | null;
  cycleKey: string | null;
  createdAt: string;
  manual: boolean;
}

/**
 * Credits, formatted for a column of figures.
 *
 * Always two decimals so the decimal points line up under `tabular-nums`, and
 * a half-credit (a single-platform premium post) reads as `0.50` rather than
 * `0.5`. Integer cents throughout — no `/ 100` into a float.
 */
export function formatLedgerCredits(amountCredits: number): string {
  const cents = Math.round(Math.abs(amountCredits) * 100);
  const fraction = cents % 100;
  const whole = (cents - fraction) / 100;
  return `${whole}.${String(fraction).padStart(2, "0")}`;
}

/** `12.5 -> "$12.50"`. The dollar figure beside the credit figure, because a
 *  credit IS a dollar and an operator moving money should see it said. */
export function formatLedgerDollars(amountCredits: number): string {
  return `$${formatLedgerCredits(amountCredits)}`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

/**
 * The direction mark — the spec's status recipe. 7px square dot + micro mono
 * caps label, 1px current-colour border, 2px radius, transparent fill.
 * NEVER a filled pill.
 */
function DirectionMark({ incoming }: { incoming: boolean }) {
  const color = incoming ? "var(--chart-positive)" : "var(--chart-negative)";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-micro font-mono uppercase"
      style={{ borderColor: color, color }}
    >
      <span
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0"
        style={{ backgroundColor: color }}
      />
      {incoming ? "In" : "Out"}
    </span>
  );
}

export interface CreditLedgerTableProps {
  rows: readonly CreditLedgerRow[];
  /**
   * Show each entry's memo under its label. On the ADMIN screen this is the
   * adjustment's audited reason and the operator needs it; on the creator's
   * statement it is the explanation they are owed for a manual correction, so
   * it defaults ON for both and exists as a prop only for a caller that
   * genuinely wants the compact form.
   */
  showMemo?: boolean;
  /** Rendered instead of the table when there is nothing yet. */
  emptyLabel?: string;
  "data-testid"?: string;
}

export function CreditLedgerTable({
  rows,
  showMemo = true,
  emptyLabel = "No credit activity yet.",
  "data-testid": testId,
}: CreditLedgerTableProps) {
  if (rows.length === 0) {
    return (
      <p
        className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-6 text-body-sm text-themed-muted"
        data-testid={testId ? `${testId}-empty` : undefined}
      >
        {emptyLabel}
      </p>
    );
  }

  return (
    <div data-testid={testId}>
      <Table<CreditLedgerRow>
        className="min-w-[520px]"
        rows={rows}
        rowKey={(row) => row.id}
        rowProps={(row) => ({
          "data-testid": "credit-ledger-row",
          "data-entry-type": row.type,
        })}
        columns={[
          {
            key: "when",
            header: "When",
            className: "font-mono tabular-nums whitespace-nowrap text-themed-muted",
            render: (row) => shortDate(row.createdAt),
          },
          {
            key: "what",
            header: "What",
            render: (row) => (
              <span className="block">
                <span className="text-themed">{row.label}</span>
                {showMemo && row.memo ? (
                  <span
                    className="mt-0.5 block text-body-sm text-themed-muted"
                    data-testid="credit-ledger-memo"
                  >
                    {row.memo}
                  </span>
                ) : null}
              </span>
            ),
          },
          {
            key: "direction",
            header: "Flow",
            render: (row) => <DirectionMark incoming={row.amountCredits > 0} />,
          },
          {
            key: "amount",
            header: "Credits",
            align: "right",
            className: "font-mono tabular-nums whitespace-nowrap",
            render: (row) => (
              <span
                style={{
                  color:
                    row.amountCredits > 0
                      ? "var(--chart-positive)"
                      : "var(--chart-negative)",
                }}
              >
                {/* The SIGN, always. Colour is the second signal, never the
                    only one. */}
                {row.amountCredits > 0 ? "+" : "-"}
                {formatLedgerCredits(row.amountCredits)}
              </span>
            ),
          },
          {
            key: "balance",
            header: "Balance",
            align: "right",
            className: "font-mono tabular-nums whitespace-nowrap text-themed-muted",
            render: (row) => formatLedgerCredits(row.balanceAfterCredits),
          },
        ]}
      />
    </div>
  );
}
