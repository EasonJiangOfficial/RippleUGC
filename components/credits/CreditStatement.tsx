"use client";

/**
 * The creator's own credit statement — WHERE THE MONEY WENT.
 *
 * A credit is a dollar. Before this, a creator saw one number and nothing
 * behind it: the 4-credit edit, the per-platform premium post, the 50-credit
 * boost renewal, the refund from a cancelled edit, the monthly grant — all
 * invisible. Every "why did my balance drop?" was a support ticket.
 *
 * ═══ READ-ONLY, AND SCOPED BY THE SESSION ══════════════════════════════════
 * It fetches `GET /api/credits/ledger`, which takes NO user or account
 * parameter of any kind — the rows are the session's own by construction, not
 * by a filter this component passes. Nothing here can be pointed at another
 * user's history.
 *
 * The table itself is `CreditLedgerTable`, the SAME component the admin ledger
 * view renders, over the same `listCreditStatement` reader. The two screens
 * cannot disagree about what a row says.
 *
 * `RippleLoader` for the loading state — `animate-spin` is banned repo-wide.
 */

import { useCallback, useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  CreditLedgerTable,
  type CreditLedgerRow,
} from "@/components/credits/CreditLedgerTable";

interface LedgerResponse {
  metered: boolean;
  entries?: CreditLedgerRow[];
  hasMore?: boolean;
}

export function CreditStatement() {
  const [rows, setRows] = useState<CreditLedgerRow[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [metered, setMetered] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/credits/ledger", { cache: "no-store" });
      if (!res.ok) {
        setFailed(true);
        setRows([]);
        return;
      }
      const data = (await res.json()) as LedgerResponse;
      setMetered(Boolean(data.metered));
      setRows(data.entries ?? []);
      setHasMore(Boolean(data.hasMore));
    } catch {
      setFailed(true);
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Q8: a creator outside the credit system has no statement, and is shown no
  // figure at all rather than an empty table implying one exists.
  if (!metered) return null;

  return (
    <section
      className="border border-themed bg-[var(--surface)] p-5"
      data-testid="credit-statement"
      aria-label="Your credit statement"
    >
      <h2 className="text-body font-semibold text-themed">
        Where your credits went
      </h2>
      <p className="mt-1 text-body-sm text-themed-muted">
        Every credit added and every credit spent, newest first. One credit is
        one dollar of value.
      </p>

      <div className="mt-4">
        {rows === null ? (
          <div className="flex items-center gap-2 px-1 py-6 text-body-sm text-themed-muted">
            <RippleLoader variant="inline" hideLabel color="current" />
            Loading your statement
          </div>
        ) : failed ? (
          <p className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-6 text-body-sm text-themed-muted">
            We could not load your statement just now. Reload the page to try
            again.
          </p>
        ) : (
          <CreditLedgerTable
            rows={rows}
            data-testid="credit-statement-table"
            emptyLabel="Nothing yet. Your monthly credits and anything you spend will show up here."
          />
        )}
      </div>

      {hasMore && rows !== null && rows.length > 0 ? (
        <p className="mt-3 text-body-sm text-themed-dim">
          Showing your {rows.length} most recent entries.
        </p>
      ) : null}
    </section>
  );
}
