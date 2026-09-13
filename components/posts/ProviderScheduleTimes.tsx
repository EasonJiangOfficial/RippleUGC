"use client";

import { FacebookIcon, InstagramIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { Info } from "lucide-react";
import { useId, useState } from "react";

export function providerScheduleLabel(target: { connectedAccount?: { platform: string; username?: string | null } | null; igFacebookCrosspost?: boolean | null }) {
  const account = target.connectedAccount;
  if (!account) return undefined;
  const platform = account.platform === "INSTAGRAM" && target.igFacebookCrosspost === true ? "INSTAGRAM + FACEBOOK (shared time)" : account.platform;
  return `${platform}${account.username ? ` · @${account.username}` : ""}`;
}

export function ProviderTimeChangeNotice() {
  return <p role="status" className="text-xs text-[var(--color-warning)]">Last change request was not confirmed in the response. The times above are the latest returned observations, not confirmation of this change.</p>;
}

export function ScheduleTimingInfo() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <span className="relative inline-flex">
    <button type="button" aria-label="About platform schedule times" aria-describedby={open ? id : undefined} onClick={() => setOpen(true)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} className="rounded-full p-1 text-themed-dim hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"><Info className="h-3.5 w-3.5" /></button>
    {open && <span id={id} role="tooltip" className="absolute right-0 top-full z-20 mt-1 w-64 rounded-lg border border-themed bg-[var(--surface)] p-2 text-xs leading-relaxed text-themed shadow-lg">Boosted posts may go live at slightly different times on each platform. These are the scheduled times for your post.</span>}
  </span>;
}

/** Presentation only. A returned time never grants permission to edit/cancel. */
export function ProviderScheduleTimes({ times }: { times: readonly { time: string; label?: string; status?: string | null; permalink?: string | null; facebookCrosspost?: boolean }[]; compact?: boolean }) {
  const seen = new Set<string>();
  const valid = times.filter(item => {
    if (!Number.isFinite(Date.parse(item.time))) return false;
    const key = `${item.label ?? ""}\0${item.time}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  if (!valid.length) return null;
  const formatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const shortFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const icon = (label = "") => {
    const key = label.toUpperCase();
    return <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {key.includes("INSTAGRAM") && <InstagramIcon className="h-3.5 w-3.5 text-[var(--color-instagram)]" />}
      {key.includes("FACEBOOK") && <FacebookIcon className="h-3.5 w-3.5 text-[#1877F2]" />}
      {key.includes("TIKTOK") && <TikTokIcon className="h-3.5 w-3.5 text-themed" />}
      {key.includes("YOUTUBE") && <YouTubeIcon className="h-3.5 w-3.5" />}
    </span>;
  };
  return (
    <div className="min-w-0" aria-label="Provider schedule">
      <div className="flex flex-wrap items-center gap-1.5">
        {valid.map(item => (
          <span key={`${item.label ?? ""}\0${item.time}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed-muted" aria-label={`${item.label ? `${item.label}, ` : ""}${formatter.format(new Date(item.time))}${item.status ? `, ${item.status}` : ""}`}>
            {icon(item.label)}
            <time dateTime={item.time}>{shortFormatter.format(new Date(item.time))}</time>
            {item.status && <span>· {item.status}</span>}
            {item.status === "posted" && item.permalink && <a href={item.permalink} target="_blank" rel="noopener noreferrer" className="ml-2 text-[var(--link)] underline focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{item.facebookCrosspost ? "View Instagram post" : "View post"}</a>}
            {item.facebookCrosspost && <span>· Scheduled via Instagram</span>}
          </span>
        ))}
        <ScheduleTimingInfo />
      </div>
    </div>
  );
}
