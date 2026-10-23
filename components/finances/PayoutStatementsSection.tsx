"use client";

import { Card } from "@/components/shadcn/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/shadcn/table";
import { Button } from "@/components/ui/Button";
import { FileText, Download } from "lucide-react";

/**
 * PayoutStatementsSection — PRESENTATIONAL SHELL ONLY (R3-W3, plan §6's
 * "new earnings/statements" scope addition under Finances).
 *
 * NOT wired to a real data source and NOT mounted anywhere in the app by
 * this wave. Plan §6 calls for a "payout statements" surface; the
 * underlying data exists in Prisma (PayCycle, PayCycleEntry,
 * PayoutTransfer, PaymentTransaction — see prisma/schema.prisma) but there
 * is no existing API route or query that assembles a creator-scoped
 * statement list, and no existing page/route for it. This wave's mandate
 * is presentational-only ("do NOT invent new backend/data features on your
 * own") — a genuinely new data source + route is out of scope here and
 * needs an orchestrator brief (flagged in the R3-W3 wave report).
 *
 * This component only ever renders what it's handed via the `statements`
 * prop (default `[]` → empty state) — it can never show fabricated numbers
 * even if it's accidentally mounted before the real data path lands. A
 * future wave wires: the API route, the data query, the page/route this
 * lives on, and nav placement.
 */
export interface PayoutStatement {
  id: string;
  /** Human label for the pay period, e.g. "June 2026". */
  periodLabel: string;
  /** ISO date strings bounding the period. */
  periodStart: string;
  periodEnd: string;
  totalAmount: number;
  /** null when no downloadable statement exists yet for this period. */
  downloadUrl: string | null;
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function PayoutStatementsSection({
  statements = [],
}: {
  statements?: PayoutStatement[];
}) {
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center gap-2">
        <FileText className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-heading-3 text-themed">Payout Statements</h2>
      </div>
      {statements.length === 0 ? (
        <p className="text-body-sm text-themed-dim">No statements yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Period</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Statement</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {statements.map((s) => (
              <TableRow key={s.id}>
                <TableCell>{s.periodLabel}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {fmtMoney(s.totalAmount)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!s.downloadUrl}
                    onClick={() => {
                      if (s.downloadUrl) {
                        window.open(s.downloadUrl, "_blank", "noopener,noreferrer");
                      }
                    }}
                  >
                    <Download className="w-3.5 h-3.5 mr-1.5" />
                    Download
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
