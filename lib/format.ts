// Shared display formatters for onboarding demo views and chart styling.

import { formatCompactCount } from "@/lib/format-views";

export function formatNumber(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

export function formatCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

export const chartTooltipStyle = {
  background: "var(--glass-bg)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--radius-card)",
  backdropFilter: "blur(12px)",
  color: "var(--glass-text)",
} as const;
