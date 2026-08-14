import type { WorkspacePeriod } from "@/lib/workspace/period";

/**
 * Suffix a tile or chart title with the window it actually covers.
 *
 * ⚠️ ONE formatter for every windowed label on this page, on purpose. A prior
 * version hardcoded "Earned (30d)" while the VALUE followed the 7d/30d/90d
 * selector, so a 7-day figure rendered under a false "30d" heading (caught in
 * independent review). Every windowed title goes through here so a hardcoded
 * window cannot be reintroduced one label at a time.
 */
export function withPeriod(label: string, period: WorkspacePeriod): string {
  return `${label} (${period})`;
}

/** Time-of-day greeting. One copy — the editor and VA dashboards shared it verbatim. */
export function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

/** Human "2h 15m" / "8m" / "45s" from a duration in ms; `—` when null. */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 1) return `${Math.round(ms / 1000)}s`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Render a "YYYY-MM-DD" (UTC) day key as a readable label without TZ drift. */
export function formatDayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Short axis tick label from a YYYY-MM-DD key. */
export function formatDayTick(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Relative-ish timestamp for activity feed rows. */
export function formatActivityTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = Date.now();
  const diffMs = now - date.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
