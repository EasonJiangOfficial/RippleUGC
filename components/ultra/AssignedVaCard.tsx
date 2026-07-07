"use client";

import { GlassCard } from "@/components/ui/GlassCard";

interface AssignedVa {
  name: string | null;
  email: string;
  image: string | null;
}

export function AssignedVaCard({ va }: { va: AssignedVa }) {
  const label = va.name?.trim() || va.email;
  const initials = label
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  return (
    <GlassCard className="max-w-lg mx-auto border border-green-500/20 bg-green-500/5">
      <p className="text-xs font-semibold uppercase tracking-wide text-green-600 dark:text-green-400 mb-3">Your VA</p>
      <div className="flex items-center gap-3">
        {va.image ? (
          <img src={va.image} alt="" className="h-12 w-12 rounded-full object-cover" />
        ) : (
          <div className="h-12 w-12 rounded-full bg-indigo-500/20 text-indigo-600 flex items-center justify-center font-semibold">
            {initials}
          </div>
        )}
        <div className="min-w-0">
          <p className="font-semibold text-themed truncate">{label}</p>
          <p className="text-sm text-themed-muted truncate">{va.email}</p>
        </div>
      </div>
      <p className="text-sm text-themed-muted mt-4">
        Your VA can access the VA workspace to manage your posting and warmup schedule.
      </p>
    </GlassCard>
  );
}
