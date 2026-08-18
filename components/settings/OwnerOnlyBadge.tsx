"use client";

/**
 * OwnerOnlyBadge — the discoverable "why is this disabled" affordance for
 * settings controls a MANAGER seat can see but not save server-side.
 *
 * Context (authorization-UX fix, 2026-07-22): sessionManagesBrandOrg /
 * sessionManagesCommunityOrg (lib/team/workspace.ts) widened the brand +
 * community settings groups to MANAGER seats to match the API layer
 * (requireOrgSession admits OWNER|MANAGER on the shared org routes). But
 * several cards' PATCH routes stay OWNER-only server-side (requireBrandOwner,
 * or the community route's explicit owner-only field allowlist) — those cards
 * must render disabled for a manager, not silently 403 on Save. This badge +
 * disabled-control pattern is the fix: DISABLE beats HIDE for discoverability
 * (a manager should see what exists and who to ask, not wonder if a feature
 * is missing) — mirrors the existing disabled+title pattern Button already
 * uses for the impersonation read-only lock (components/ui/Button.tsx).
 *
 * Pure presentational — callers decide what to disable; this never touches
 * authorization logic itself.
 */
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";

export function OwnerOnlyBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-themed px-2 py-0.5 text-[11px] font-medium text-themed-dim",
        className,
      )}
    >
      <Lock className="h-3 w-3" aria-hidden />
      Owner only
    </span>
  );
}

/** Shared tooltip text for disabled owner-only controls (title attribute). */
export const OWNER_ONLY_TITLE =
  "Owner only — ask your org owner to change this";

/**
 * Shared tooltip for a Save locked because the card's initial GET has not
 * resolved successfully. A settings card boots with EMPTY defaults, so a Save
 * before (or after a failed) load would PATCH those placeholders over the
 * stored row — the silent per-role visibility wipe.
 */
export const SAVE_BLOCKED_UNTIL_LOADED_TITLE =
  "Loading your current settings — saving now would overwrite them";
