/**
 * Guard on `20260803090000_user_stripe_price_amount` — the columns that record
 * WHAT A SUBSCRIBER ACTUALLY PAYS.
 *
 * WHY: revenue used to be computed from the tier's CURRENT list price, so a
 * grandfathered subscriber on a RETIRED Stripe price (spec P4 keeps them there
 * permanently) was reported at the new list price — $349/mo for someone paying
 * the early-bird $49/mo — poisoning their margin and the platform MRR total.
 *
 * The properties pinned here are the ones whose violation is SILENT:
 *   1. NULLABLE with NO DEFAULT. A `DEFAULT 0` would read as "this customer
 *      pays nothing" — a confident wrong number, which is the exact class of
 *      bug these columns exist to end. NULL must keep meaning UNKNOWN.
 *   2. NO BACKFILL / no inferred amount. The migration must not invent a
 *      historical price; only a read of Stripe can supply one.
 *   3. Additive only — it must not rewrite or drop anything on a hot table.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const MIG = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260803090000_user_stripe_price_amount",
  "migration.sql",
);

/** Comments are prose, not statements — strip before matching. */
function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

describe("user_stripe_price_amount migration", () => {
  it("exists", () => {
    expect(existsSync(MIG)).toBe(true);
  });

  const sql = stripSqlComments(readFileSync(MIG, "utf8"));

  it("adds both columns to User", () => {
    expect(sql).toMatch(/ALTER\s+TABLE\s+"User"\s+ADD\s+COLUMN\s+"stripePriceAmountCents"\s+INTEGER/i);
    expect(sql).toMatch(/ALTER\s+TABLE\s+"User"\s+ADD\s+COLUMN\s+"stripePriceInterval"\s+TEXT/i);
  });

  it("declares NO DEFAULT and NO NOT NULL — null must keep meaning UNKNOWN, never $0", () => {
    expect(sql).not.toMatch(/DEFAULT/i);
    expect(sql).not.toMatch(/NOT\s+NULL/i);
  });

  it("infers no historical price — no UPDATE/backfill of any kind", () => {
    // A guessed amount is worse than a visibly-unknown one: it renders as a
    // fact. Amounts may only arrive from Stripe
    // (scripts/backfill-stripe-price-amounts.ts) or a live subscription event.
    expect(sql).not.toMatch(/\bUPDATE\b/i);
    expect(sql).not.toMatch(/\bINSERT\b/i);
  });

  it("is additive — drops and type changes would rewrite a hot table", () => {
    expect(sql).not.toMatch(/DROP\s+(COLUMN|TABLE)/i);
    expect(sql).not.toMatch(/ALTER\s+COLUMN/i);
  });
});
