"use client";

/** Presentation only. A returned time never grants permission to edit/cancel. */
export function ProviderScheduleTimes({ times, compact = false }: { times: readonly { time: string; label?: string; status?: string | null; permalink?: string | null }[]; compact?: boolean }) {
  const seen = new Set<string>();
  const valid = times.filter(item => {
    if (!Number.isFinite(Date.parse(item.time))) return false;
    const key = `${item.label ?? ""}\0${item.time}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  if (!valid.length) return null;
  const formatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return (
    <div className={compact ? "min-w-0 space-y-1" : "space-y-2"} aria-label="Provider schedule">
      <p className="text-xs font-medium text-themed-muted">{compact ? "Swello scheduled" : "Provider-chosen times"}</p>
      <div className={compact ? "space-y-1" : "flex flex-wrap gap-2"}>
        {valid.map(item => (
          <span key={`${item.label ?? ""}\0${item.time}`} className={compact ? "block max-w-full break-words text-micro text-themed-muted" : "max-w-full break-words rounded-lg border border-themed bg-[var(--surface-secondary)] px-2.5 py-1.5 text-xs text-themed-muted"}>
            {item.label && <span className="mr-1 font-medium text-themed">{item.label} ·</span>}
            <time dateTime={item.time}>{formatter.format(new Date(item.time))}</time>
            {item.status && <span className="ml-1">· {item.status}</span>}
            {item.status === "posted" && item.permalink && <a href={item.permalink} target="_blank" rel="noopener noreferrer" className="ml-2 text-[var(--link)] underline focus-visible:ring-2 focus-visible:ring-[var(--ring)]">View post</a>}
          </span>
        ))}
      </div>
    </div>
  );
}
