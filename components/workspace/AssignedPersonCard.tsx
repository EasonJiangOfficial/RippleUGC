"use client";

import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { type LucideIcon } from "lucide-react";

export interface AssignedPersonStat {
  label: string;
  value: string | number;
  icon: LucideIcon;
}

export interface AssignedPersonCardProps {
  id: string;
  name: string | null;
  email: string;
  image?: string | null;
  href: string;
  stats: AssignedPersonStat[];
  accentColor?: string;
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export function AssignedPersonCard({
  name,
  email,
  image,
  href,
  stats,
  accentColor = "#6366f1",
}: AssignedPersonCardProps) {
  const router = useRouter();
  const displayName = name ?? email;
  const open = () => router.push(href);

  return (
    <GlassCard
      className="flex h-full min-h-[200px] cursor-pointer flex-col p-6 transition-colors hover:bg-[var(--surface-hover)]"
      tabIndex={0}
      role="button"
      aria-label={`Open ${displayName}`}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      }}
      onClick={open}
    >
      <div
        className="mb-5 h-1 w-full rounded-full opacity-80"
        style={{ backgroundColor: accentColor }}
      />
      <div className="mb-4 flex items-start gap-3">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={image}
            alt=""
            className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-black/5 dark:ring-white/10"
          />
        ) : (
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
            {initials(name, email)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-bold text-themed">{displayName}</h3>
          {name && (
            <p className="truncate text-xs text-[var(--glass-text-muted)]">{email}</p>
          )}
        </div>
      </div>
      <div className="mt-auto space-y-2">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="flex items-center gap-2 text-sm text-[var(--glass-text-muted)]"
            >
              <Icon className="h-4 w-4 shrink-0 text-[var(--glass-text-dim)]" />
              <span>
                <span className="font-semibold tabular-nums text-themed">
                  {stat.value}
                </span>{" "}
                {stat.label}
              </span>
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
}
