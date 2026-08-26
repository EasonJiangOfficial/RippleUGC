"use client";

/**
 * VaRunsheetHero — the "next task up" card at the top of /va/today: a live
 * countdown to the next PENDING warmup window + the one-line instruction naming
 * the exact Chrome profile, VPN region, and @handles to scroll together
 * (ultra-workflow-v2.md §3 Phase 2).
 */
import { useEffect, useState } from "react";
import { Flame } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { RunsheetRow } from "@/lib/va/runsheet";
import { formatHandle } from "@/lib/platform-display";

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
      <GlassCard className="flex items-center gap-3">
        <Flame className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
        <div>
          <p className="text-body-sm text-themed">All caught up</p>
          <p className="text-caption text-themed-muted">
            No pending warmups right now.
          </p>
        </div>
      </GlassCard>
    );
  }

  const handles =
    task.platformHandles.length > 0
      ? task.platformHandles.map((h) => `${formatHandle(h.handle)}`).join(" + ")
      : "the creator's IG + TikTok";
  const vpn = task.vpnRegion ?? "the assigned region";
  const startTime = new Date(task.windowStart).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
  const verb = task.kind === "PRE" ? "Warm up" : "Engage";

  return (
    /* RIPPLE x LINEAR redesign: the whole card used to be painted in the
       WARNING tone (left rule, glyph, eyebrow). The next scheduled task is
       not a warning, and spec §6 keeps a hue for state; a strong hairline is
       what marks the focal card. The Chrome profile name is an IDENTIFIER,
       so it takes the mono face (§3) rather than the action blue. */
    <GlassCard className="space-y-2 border-l-2 border-themed-strong">
      <div className="flex items-center gap-2">
        <Flame className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
        <span className="text-micro uppercase text-themed-muted">
          Next up · {verb}
        </span>
        <span className="nums text-body-sm ml-auto text-themed">
          {countdownLabel(task.windowStart, nowMs)}
        </span>
      </div>
      <p className="text-caption leading-[1.55] text-themed-body">
        <span className="nums text-themed">{startTime}</span> · Open profile{" "}
        <span className="text-mono-data text-themed">
          {task.chromeProfileName}
        </span>
        , VPN <span className="text-themed">{vpn}</span>, scroll{" "}
        <span className="text-themed">{handles}</span> together ~5 min.
      </p>
      <p className="text-label text-themed-dim">
        {task.creator.name ?? "Creator"} ·{" "}
        {task.campaign.brandName ?? task.campaign.name}
      </p>
    </GlassCard>
  );
}
