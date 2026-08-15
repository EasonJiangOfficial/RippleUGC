/** Formatting helpers for the per-user costs table (app/admin/components/costs). */

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const dollars = Math.abs(cents) / 100;
  return `${sign}$${dollars.toFixed(2)}`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Format a decimal-string byte count (as returned by the API) for display. */
export function formatBytes(bytesStr: string): string {
  let bytes: number;
  try {
    bytes = Number(BigInt(bytesStr));
  } catch {
    return "—";
  }
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${BYTE_UNITS[unitIndex]}`;
}

/** Format a decimal-string quantity (BigInt-as-string from the API) with thousands separators. */
export function formatQuantity(qtyStr: string): string {
  try {
    return BigInt(qtyStr).toLocaleString("en-US");
  } catch {
    return qtyStr;
  }
}

/** "2026-07" -> "July 2026". Falls back to the raw string on parse failure. */
export function formatMonthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const [, y, m] = match;
  const d = new Date(Date.UTC(Number(y), Number(m) - 1, 1));
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
}

/** ISO instant -> "12 Aug 2026". "—" for null/unparseable — never "Invalid Date". */
export function formatDateShort(iso: string | null): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** True when `month` (YYYY-MM) is strictly before `coverageStartsAt` (YYYY-MM-DD)'s month. */
export function isBeforeCoverage(month: string, coverageStartsAt: string): boolean {
  const coverageMonth = coverageStartsAt.slice(0, 7);
  return month < coverageMonth;
}
