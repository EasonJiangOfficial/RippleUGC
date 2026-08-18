"use client";

/**
 * One visibility section with Creators | Team members tabs.
 *
 * Page-level Settings tabs (Creator / Community / Brand) stay on
 * app/settings/page.tsx. This is a SECOND tab bar inside the org facet:
 * creator sidebar vs team-member dashboard + staff chrome + member blocks.
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { OwnerOnlyBadge } from "@/components/settings/OwnerOnlyBadge";
import { SidebarItemsSettingsCard } from "@/components/settings/SidebarItemsSettingsCard";
import { MemberDashboardVisibilityCard } from "@/components/settings/MemberDashboardVisibilityCard";
import { Eye } from "lucide-react";
import { cn } from "@/lib/utils";
import { withoutStaffNavItems } from "@/lib/org/hideable-nav-items";
import type { HideableNavItem } from "@/lib/org/hideable-nav-items";

type AudienceTab = "creators" | "members";

export function AudienceVisibilityCard({
  endpoint,
  items,
  disabled = false,
  memberBlocksInert = false,
}: {
  endpoint: string;
  items: HideableNavItem[];
  disabled?: boolean;
  memberBlocksInert?: boolean;
}) {
  const [tab, setTab] = useState<AudienceTab>("creators");

  return (
    <Card className="p-4" data-testid="audience-visibility-card">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <Eye className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">What people see</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>
      {/* One line per tab, each naming WHO it changes. The old copy said
          "Owner always sees everything", which is no longer true of the Team
          members tab and was the reason an owner read the VAs switch as
          broken. */}
      <div
        data-testid="audience-visibility-note"
        className="mb-3 space-y-1 text-xs text-themed-dim"
      >
        <p>
          <span className="font-medium text-themed">Creators</span>{" "}
          — the live creator sidebar. Changes what your creators see, not your
          own nav.
        </p>
        <p>
          <span className="font-medium text-themed">Team members</span>{" "}
          — pick Owners &amp; Managers, Editors or VAs. Owners and managers are
          one group, so that one changes your own nav too.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Creator or team member visibility"
        className="mb-3 flex flex-wrap gap-1 border-b border-themed"
      >
        {(
          [
            { id: "creators", label: "Creators" },
            { id: "members", label: "Team members" },
          ] as const
        ).map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`audience-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={cn(
                "min-h-11 cursor-pointer px-4 py-2.5 text-sm font-medium transition-colors",
                selected
                  ? "border-b-2 border-[var(--color-primary)] text-themed"
                  : "border-b-2 border-transparent text-themed-muted hover:text-themed",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === "creators" && (
        <SidebarItemsSettingsCard
          endpoint={endpoint}
          items={withoutStaffNavItems(items)}
          disabled={disabled}
          embedded
          matchCreatorSidebar
          showOpportunities={!memberBlocksInert}
        />
      )}
      {tab === "members" && (
        <MemberDashboardVisibilityCard
          endpoint={endpoint}
          disabled={disabled}
          embedded
          inert={memberBlocksInert}
        />
      )}
    </Card>
  );
}
