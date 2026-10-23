"use client";

import { notFound } from "next/navigation";
import { Banknote, ShieldCheck, type LucideIcon } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { DiscordTrendingFeedSettings } from "@/components/alerts/DiscordTrendingFeedSettings";
import { AdminDiscordHealthCard } from "@/app/admin/components/AdminDiscordHealthCard";

/**
 * Visual-verification harness — the two Discord cards on the admin Settings
 * tab, driven by a dev-only fixture endpoint instead of the real admin API.
 *
 * ═══ WHY THIS PAGE EXISTS ══════════════════════════════════════════════════
 * The trending-feed card shipped INVISIBLE. Every label, control and button in
 * it was hardcoded `text-white` on a card that renders in LIGHT mode, so the
 * owner opened Settings and saw an empty white box. Nothing failed: the
 * elements were rendered, focusable and clickable. Only a human looking at a
 * light-mode screenshot could have caught it, and nobody could take one,
 * because `/admin` needs an admin session and the card's loaded state needs a
 * connected Discord.
 *
 * So both of those blockers are removed here. This is the REAL component,
 * fetching from `./fixture`, which means the channel picker, the cadence
 * select, the number inputs and the Save button all render in their LOADED
 * state — the exact pixels the owner sees.
 *
 * Judge, in BOTH themes and at 390px:
 *   - that every string on the trending card is legible against the card
 *     surface (this is the whole point: white-on-white reads as "empty");
 *   - that the health panel's three states (pass / fail / cannot tell) are
 *     distinguishable WITHOUT colour, because each carries its word;
 *   - that a failing row is the first thing your eye lands on.
 *
 * Gated out of production builds like every sibling harness page.
 */

function Group({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-start gap-3 border-b border-themed pb-4">
        <span
          className="flex h-9 w-9 items-center justify-center bg-[var(--surface-secondary)]"
          aria-hidden
        >
          <Icon className="h-4 w-4 text-themed-muted" />
        </span>
        <div>
          <h3 className="text-base font-semibold text-themed">{title}</h3>
          <p className="text-xs text-themed-muted">{hint}</p>
        </div>
      </div>
      {children}
    </Card>
  );
}

export default function DiscordAdminHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <ToastProvider>
      <div className="space-y-6">
        <h1 className="text-heading-2 text-themed">Admin Discord panel</h1>

        <Group
          icon={ShieldCheck}
          title="Discord health"
          hint="Live, read-only checks against Ripple's own Discord server"
        >
          <AdminDiscordHealthCard apiBase="/review/harness/discord-admin/fixture?kind=health" />
        </Group>

        <Group
          icon={Banknote}
          title="Discord trending drops"
          hint="The card that used to render white on white"
        >
          <DiscordTrendingFeedSettings
            apiBase="/review/harness/discord-admin/fixture"
            title="Platform trending feed (Ripple's own Discord)"
            description="Automatically post trending videos into a channel in Ripple's own Discord server. Off by default: nothing posts until you turn it on below. The kill switch above still gates every send."
            notConnectedMessage="Set the platform Discord bot's env vars to enable."
          />
        </Group>
      </div>
      <ToastWrapper />
    </ToastProvider>
  );
}
