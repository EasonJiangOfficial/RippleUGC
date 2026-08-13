/**
 * CSV cell/row builders shared by the brand export route. Extracted out of
 * `app/api/brand/export/route.ts` — a `route.ts` may only export HTTP verb
 * handlers + segment config (Next's generated `.next/dev/types` type-guard
 * enforces this; see `app/__tests__/page-module-export-surface.test.ts`) — so
 * these live here and are imported back into the route and
 * `app/api/brand/export/__tests__/edge-cases.test.ts`.
 */
import { neutralizeCsvFormula } from "@/lib/finances/earnings-report";

export function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  // Only string cells can carry attacker/user text (names, emails) — the
  // formula-injection guard only applies to those; numeric cells (view
  // counts, money amounts) are computed and a leading "-" there is just a
  // legitimate value, not an injection vector. See neutralizeCsvFormula.
  const str =
    typeof value === "string" ? neutralizeCsvFormula(value) : String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCSV(headers: string[], rows: (string | number)[][]): string {
  const lines = [headers.map(escapeCSV).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCSV).join(","));
  }
  return lines.join("\n");
}
