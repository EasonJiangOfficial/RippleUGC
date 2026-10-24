"use client";

/**
 * The quiet "Change default in Settings" link that sits under every "Require
 * approval before publishing" switch (owner 2026-10-23: "have a thing that
 * links to settings to change it"). It deep-links to Settings -> My planner ->
 * "Require approval by default"; the Settings page scrolls to and focuses it.
 *
 * Stops click and Enter/Space propagation so a row or slide-out it sits in does
 * not also act on it.
 */
import Link from "next/link";
import { REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF } from "@/lib/posts/new-post-defaults";

export function ApprovalDefaultSettingsLink({ className }: { readonly className?: string }) {
  return (
    <Link
      href={REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      }}
      data-testid="approval-default-settings-link"
      className={`w-fit rounded text-xs text-themed-dim underline-offset-2 transition-colors hover:text-themed hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${className ?? ""}`}
    >
      Change default in Settings
    </Link>
  );
}
