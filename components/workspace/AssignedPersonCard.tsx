"use client";
import { useRouter } from "next/navigation";
import { type LucideIcon } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";

export interface AssignedPersonStat { label: string; value: string | number; icon: LucideIcon; }
export interface AssignedPersonCardProps {
  id: string; name: string | null; email: string; image?: string | null;
  href: string; stats: AssignedPersonStat[];
}

/**
 * One assigned person (V2.1 · Signal · Grid · Klein). An interactive card:
 * flat by default, sharpening to the load-bearing border weight with a 2px
 * Klein top edge on hover, 1px press. No lift, no shadow, no radius.
 *
 * The `accentColor` prop is GONE — it painted a hardcoded indigo/amber rule
 * to colour-code editor vs VA, and role-as-hue is exactly the "Klein on every
 * interactive element" failure the spec rules out. One pigment, spent on
 * action and selection only.
 */
export function AssignedPersonCard({ name, email, image, href, stats }: AssignedPersonCardProps) {
  const router = useRouter();
  const displayName = name ?? email;
  const open = () => router.push(href);
  return (
    <div
      className="surface-card flex h-full min-h-[180px] cursor-pointer flex-col p-5 transition-[border-color,box-shadow] duration-state ease-state hover:border-[var(--border-strong)] hover:shadow-[inset_0_2px_0_var(--color-primary)] active:translate-y-px"
      tabIndex={0} role="button" aria-label={`Open ${displayName}`}
      onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }}
      onClick={open}>
      <div className="mb-5 flex items-start gap-3">
        <Avatar name={name} fallback={email} src={image} size={40} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-heading-3 text-themed">{displayName}</h3>
          {name && <p className="truncate font-mono text-micro text-themed-muted">{email}</p>}
        </div>
      </div>
      <div className="mt-auto divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
        {stats.map((stat) => { const Icon = stat.icon; return (
          <div key={stat.label} className="flex items-center gap-2 py-2 text-body-sm text-themed-muted">
            <Icon className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
            <span><span className="font-mono font-medium tabular-nums text-themed">{stat.value}</span> {stat.label}</span>
          </div>
        ); })}
      </div>
    </div>
  );
}
