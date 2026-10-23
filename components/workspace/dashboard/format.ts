import type { Translator } from "@/lib/i18n/catalogue";
import type { WorkspacePeriod } from "@/lib/workspace/period";

export function withPeriod(label: string, period: WorkspacePeriod): string {
  return `${label} (${period})`;
}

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
export function formatActivityTime(
  iso: string,
  /**
   * ⚠️ OPTIONAL. Without it the English literals below are the answer, which
   * is what every caller outside `EditorLocaleProvider` wants. The DATE branch
   * at the end is still en-US: month names come from `toLocaleDateString`, not
   * from this catalogue, and localising them is a separate change to every
   * date on the surface rather than a string swap here.
   */
  t?: Translator<"workspace">,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = Date.now();
  const diffMs = now - date.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return t ? t("activity.justNow") : "Just now";
  if (mins < 60)
    return t ? t("activity.minutesAgo", { count: mins }) : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)
    return t ? t("activity.hoursAgo", { count: hrs }) : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7)
    return t ? t("activity.daysAgo", { count: days }) : `${days}d ago`;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
