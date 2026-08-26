"use client";

/**
 * VaRunsheetList — the DEFAULT /va/today view: one chronological list of the
 * VA's scheduled posts across ALL assigned creators (ultra-workflow-v2.md §3
 * Phase 2 / §4a). Each post shows an actionable WARMUP (PRE) + ENGAGE (POST)
 * task and the informational auto-publish moment. Lunch divider + red
 * tight-spacing badge (< VA_MIN_GAP between two posts' warmups).
 */
import { AlertTriangle, Clock, Globe, MonitorSmartphone, Utensils } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { InstagramIcon, TikTokIcon } from "@/components/ui/PlatformIcon";
import { RunsheetTaskRow } from "@/components/va/RunsheetTaskRow";
import type { RunsheetRow, VaRunsheet } from "@/lib/va/runsheet";
import { formatHandle } from "@/lib/platform-display";

interface PostGroup {
  postId: string;
  scheduledAt: string;
  head: RunsheetRow;
  pre: RunsheetRow | null;
  engage: RunsheetRow | null;
  tightSpacing: boolean;
}

function groupByPost(rows: readonly RunsheetRow[]): PostGroup[] {
  const map = new Map<string, PostGroup>();
  for (const r of rows) {
    let g = map.get(r.postId);
    if (!g) {
      g = {
        postId: r.postId,
        scheduledAt: r.scheduledAt,
        head: r,
        pre: null,
        engage: null,
        tightSpacing: false,
      };
      map.set(r.postId, g);
    }
    if (r.kind === "PRE") g.pre = r;
    else g.engage = r;
    if (r.tightSpacing) g.tightSpacing = true;
  }
  return [...map.values()].sort(
    (a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
  );
}

function fmtTime(iso: string, tz: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: tz,
  });
}

function HandleGlyph({ platform }: { platform: "INSTAGRAM" | "TIKTOK" }) {
  return platform === "INSTAGRAM" ? (
    <InstagramIcon className="h-3.5 w-3.5 text-[var(--color-instagram)]" />
  ) : (
    <TikTokIcon className="h-3.5 w-3.5 text-themed" />
  );
}

export function VaRunsheetList({
  runsheet,
  onChanged,
}: {
  runsheet: VaRunsheet;
  onChanged: () => Promise<void>;
}) {
  const groups = groupByPost(runsheet.rows);
  const tz = runsheet.timezone;

  // Lunch dividers: render each lunch window once, before the first group whose
  // warmup opens at/after its start.
  const lunches = [...runsheet.lunch].sort(
    (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime(),
  );
  const shownLunch = new Set<number>();

  return (
    <div className="space-y-3">
      {groups.map((g) => {
        const dividers: React.ReactNode[] = [];
        const anchorMs = new Date(g.pre?.windowStart ?? g.scheduledAt).getTime();
        lunches.forEach((l, i) => {
          if (!shownLunch.has(i) && anchorMs >= new Date(l.start).getTime()) {
            shownLunch.add(i);
            dividers.push(
              <div
                key={`lunch-${i}`}
                className="flex items-center gap-2 py-1 text-xs text-[var(--glass-text-dim)]"
              >
                <Utensils className="h-3.5 w-3.5" />
                <span>Lunch {fmtTime(l.start, tz)}–{fmtTime(l.end, tz)}</span>
                <span className="ml-1 h-px flex-1 bg-[var(--glass-border)]" />
              </div>,
            );
          }
        });

        return (
          <div key={g.postId}>
            {dividers}
            <GlassCard id={`task-${g.postId}`} className="space-y-2 scroll-mt-20">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: g.head.campaign.color }}
                />
                <span className="text-sm font-semibold text-themed">
                  {g.head.creator.name ?? "Creator"}
                </span>
                <span className="text-xs text-[var(--glass-text-muted)]">
                  {g.head.campaign.brandName ?? g.head.campaign.name}
                </span>
                {g.tightSpacing && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-danger)]">
                    <AlertTriangle className="h-3 w-3" />
                    Tight spacing
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--glass-text-muted)]">
                <span className="inline-flex items-center gap-1">
                  <MonitorSmartphone className="h-3.5 w-3.5" />
                  <span className="font-medium text-[var(--color-primary)]">
                    {g.head.chromeProfileName}
                  </span>
                </span>
                {g.head.vpnRegion && (
                  <span className="inline-flex items-center gap-1">
                    <Globe className="h-3.5 w-3.5" />
                    {g.head.vpnRegion}
                  </span>
                )}
                {g.head.platformHandles.map((h) => (
                  <span key={`${h.platform}:${h.handle}`} className="inline-flex items-center gap-1">
                    <HandleGlyph platform={h.platform} />{formatHandle(h.handle)}
                  </span>
                ))}
              </div>

              {g.pre && (
                <RunsheetTaskRow task={g.pre} label="Warm up" timezone={tz} onChanged={onChanged} />
              )}
              <div className="flex items-center gap-2 rounded-lg bg-[var(--surface)] px-3 py-2 text-xs text-[var(--glass-text-muted)]">
                <Clock className="h-3.5 w-3.5" />
                <span>Post</span>
                <span className="tabular-nums">{fmtTime(g.scheduledAt, tz)}</span>
                <span className="ml-auto text-[10px] uppercase tracking-wide">
                  Auto
                </span>
              </div>
              {g.engage && (
                <RunsheetTaskRow task={g.engage} label="Engage" timezone={tz} onChanged={onChanged} />
              )}
            </GlassCard>
          </div>
        );
      })}
    </div>
  );
}
