"use client";

/**
 * BoostEndedNotice — the in-app prompt on a UGC Deal that was boosted before
 * boosted posting ended (owner 2026-10-21: boosted deals = "Convert + in-app
 * prompt"). The data migration turned every BOOSTED deal into a NORMAL one;
 * the server marks the ones that still have no account of the creator's own
 * as `boostEnded` (GET /api/campaigns, GET /api/campaigns/[id]).
 *
 * It is the existing PlanRefusalNotice render with the existing connect flow
 * as its action: the platform menu calls the host page's `startConnect`, the
 * same gated entry point every other Connect button uses.
 */

import { ChevronDown, Instagram } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";
import { FacebookIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";

/** Exact owner-approved copy (shared seam S6). */
export const BOOST_ENDED_PROMPT =
  "Boosted posting has ended. Connect your own accounts to keep posting.";

export type BoostEndedConnectPlatform = "instagram" | "tiktok" | "youtube" | "facebook";

const PLATFORMS: ReadonlyArray<{
  readonly value: BoostEndedConnectPlatform;
  readonly label: string;
  readonly icon: React.ReactNode;
}> = [
  { value: "instagram", label: "Instagram", icon: <Instagram className="h-4 w-4 text-instagram" /> },
  { value: "tiktok", label: "TikTok", icon: <TikTokIcon className="h-4 w-4" /> },
  { value: "youtube", label: "YouTube", icon: <YouTubeIcon className="h-4 w-4" /> },
  { value: "facebook", label: "Facebook", icon: <FacebookIcon className="h-4 w-4" /> },
];

export interface BoostEndedNoticeProps {
  /** Starts the host page's connect flow for one platform. */
  readonly onConnect: (platform: BoostEndedConnectPlatform) => void;
  /** Names the deal when several notices can stack (the accounts page). */
  readonly dealName?: string;
  readonly className?: string;
}

export function BoostEndedNotice({ onConnect, dealName, className }: BoostEndedNoticeProps) {
  return (
    <PlanRefusalNotice
      testId="boost-ended-notice"
      label={dealName ?? "Action needed"}
      title={BOOST_ENDED_PROMPT}
      action={null}
      className={className}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="boost-ended-connect"
            className="group/connect inline-flex min-h-11 items-center gap-2 rounded-md border border-themed-strong bg-transparent px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] data-[state=open]:bg-[var(--surface-hover)] sm:min-h-9"
          >
            Connect account
            <ChevronDown
              className="h-4 w-4 text-themed-dim transition-transform group-data-[state=open]/connect:rotate-180"
              aria-hidden
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          {PLATFORMS.map((p) => (
            <DropdownMenuItem key={p.value} className="gap-2" onSelect={() => onConnect(p.value)}>
              {p.icon}
              {p.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </PlanRefusalNotice>
  );
}
