"use client";

/**
 * The public invite frame — one centred card on the ground (Ripple V2.1 ·
 * Signal · Grid · Klein).
 *
 * Shared by all four accept pages: `/invite/[code]`, `/invites/[token]`,
 * `/team-invite/[token]`, `/va-invite/[token]`. Before this, every page
 * hand-rolled the same wrapper markup AND the same "Loading invite…" card
 * (four copies, each animated with `animate-pulse` — an infinite decorative
 * animation, which the loader motif replaces).
 *
 * The terminal states (not found / expired / already accepted / cancelled)
 * were nine near-identical icon+title+body+button blocks; they are now the
 * `EmptyState` display surface, so there is no status component here.
 *
 * These pages render LOGGED OUT. Nothing in this file may touch a session.
 */

import type { ReactNode } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

export function InviteShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}

/** Waiting on the invite fetch. The ripple mark is the system's only loader. */
export function InviteLoading() {
  return (
    <InviteShell>
      <GlassCard
        variant="glass"
        className="flex items-center justify-center gap-2.5"
      >
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading invite"
          size={14}
        />
        <span className="text-body text-themed-muted">Loading invite…</span>
      </GlassCard>
    </InviteShell>
  );
}
