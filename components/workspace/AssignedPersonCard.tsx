"use client";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { type LucideIcon } from "lucide-react";

export interface AssignedPersonStat { label: string; value: string | number; icon: LucideIcon; }
export interface AssignedPersonCardProps {
  id: string; name: string | null; email: string; image?: string | null;
  href: string; stats: AssignedPersonStat[]; accentColor?: string;
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

/**
 * RIPPLE x LINEAR redesign: the card opened with a 4px bar in a HARDCODED hex
 * (#6366f1 here, #f59e0b from the VA lens), which never flipped with the theme
 * and put a chromatic band on every row of a roster. `accentColor` stays in
 * the props for call sites; it no longer paints anything.
 */
export function AssignedPersonCard({ name, email, image, href, stats }: AssignedPersonCardProps) {
  const router = useRouter();
  const displayName = name ?? email;
  const open = () => router.push(href);
  return (
    <GlassCard className="flex h-full min-h-[176px] cursor-pointer flex-col p-4 transition-colors hover:bg-[var(--surface-hover)]"
      tabIndex={0} role="button" aria-label={`Open ${displayName}`}
      onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }}
      onClick={open}>
      <div className="mb-4 flex items-start gap-3">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--glass-border)]" />
        ) : (
          <div className="text-caption flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-themed bg-[var(--surface-hover)] text-themed-muted">{initials(name, email)}</div>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="text-body-sm truncate text-themed">{displayName}</h3>
          {name && <p className="text-label truncate text-themed-muted">{email}</p>}
        </div>
      </div>
      <div className="mt-auto space-y-2">
        {stats.map((stat) => { const Icon = stat.icon; return (
          <div key={stat.label} className="text-caption flex items-center gap-2 text-themed-muted">
            <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
            <span><span className="nums text-themed">{stat.value}</span> {stat.label}</span>
          </div>
        ); })}
      </div>
    </GlassCard>
  );
}
