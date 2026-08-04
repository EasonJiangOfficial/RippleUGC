"use client";

/**
 * VaRunsheetHero — the "next task up" card at the top of /va/today: a live
 * countdown to the next PENDING warmup window + the one-line instruction naming
 * the exact Chrome profile, VPN region, and @handles to scroll together
 * (ultra-workflow-v2.md §3 Phase 2).
 *
 * V2.1: flat card, hairline, radius 0, an INSET left accent (depth is
 * structural, never a shadow). The countdown and the window time are figure
 * readouts, so they sit in the mono data voice with tabular numerals.
 */
import { useEffect, useState } from "react";
import { Flame } from "lucide-react";
import type { RunsheetRow } from "@/lib/va/runsheet";

function countdownLabel(targetIso: string, nowMs: number): string {
  const diffMs = new Date(targetIso).getTime() - nowMs;
  if (diffMs <= 0) return "now";
  const totalMin = Math.floor(diffMs / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `in ${h}h ${m}m`;
  const s = Math.floor((diffMs % 60_000) / 1000);
  if (m > 0) return `in ${m}m`;
  return `in ${s}s`;
}

export function VaRunsheetHero({
  task,
  timezone,
}: {
  task: RunsheetRow | null;
  timezone: string;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (!task) {
    return (
      <div className="surface-card flex items-center gap-3 p-5">
        <Flame className="h-6 w-6 text-themed-dim" />
        <div>
          <p className="text-body-sm font-medium text-themed">All caught up</p>
          <p className="text-body-sm text-themed-muted">
            No pending warmups right now.
          </p>
        </div>
      </div>
    );
  }

  const handles =
    task.platformHandles.length > 0
      ? task.platformHandles.map((h) => `@${h.handle}`).join(" + ")
      : "the creator's IG + TikTok";
  const vpn = task.vpnRegion ?? "the assigned region";
  const startTime = new Date(task.windowStart).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
  const verb = task.kind === "PRE" ? "Warm up" : "Engage";

  return (
    <div className="surface-card space-y-2 p-5 shadow-[inset_2px_0_0_var(--color-warning)]">
      <div className="flex items-center gap-2">
        <Flame className="h-5 w-5 text-[var(--color-warning)]" />
        <span className="font-mono text-micro uppercase text-[var(--color-warning)]">
          Next up · {verb}
        </span>
        <span className="ml-auto font-mono text-mono-data tabular-nums text-themed">
          {countdownLabel(task.windowStart, nowMs)}
        </span>
      </div>
      <p className="text-body text-themed">
        <span className="font-mono tabular-nums">{startTime}</span> — Open
        profile{" "}
        {/* The profile name is an identifier, not an action — mono carries the
            emphasis so Klein stays reserved for action/selection/focus/links. */}
        <span className="font-mono font-medium text-themed">
          {task.chromeProfileName}
        </span>
        , VPN <span className="font-medium">{vpn}</span>, scroll{" "}
        <span className="font-mono">{handles}</span> together ~5 min.
      </p>
      <p className="text-body-sm text-themed-muted">
        {task.creator.name ?? "Creator"} ·{" "}
        {task.campaign.brandName ?? task.campaign.name}
      </p>
    </div>
  );
}
