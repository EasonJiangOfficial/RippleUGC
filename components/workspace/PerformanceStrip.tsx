"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { type LucideIcon } from "lucide-react";

export interface PerformanceStat {
  label: string;
  value: string | number;
  icon: LucideIcon;
  colorClass?: string;
}

export interface PerformanceStripProps {
  stats: PerformanceStat[];
  loading?: boolean;
}

export function PerformanceStrip({ stats, loading }: PerformanceStripProps) {
  if (loading) {
    return (
      <GlassCard className="p-4">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 animate-pulse rounded-lg bg-[var(--surface-secondary)]"
            />
          ))}
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard className="p-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="flex items-center gap-3 rounded-lg bg-[var(--surface-secondary)] p-4"
            >
              <div className={`shrink-0 ${stat.colorClass ?? "text-themed"}`}>
                <Icon className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs text-[var(--glass-text-dim)]">{stat.label}</p>
                <p className="text-xl font-semibold tabular-nums text-themed">
                  {stat.value}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
}
