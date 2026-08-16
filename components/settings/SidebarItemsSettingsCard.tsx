"use client";

/**
 * Sidebar Items settings card (leader-UX item 3) — lets an org owner hide
 * individual sidebar nav items (visibility only — the underlying page stays
 * reachable by direct URL; distinct from the roadmapEnabled/alertsEnabled/
 * opportunitiesEnabled MASTER toggles on FeaturesSettingsCard, which ALSO
 * take the feature out of effect).
 *
 * Follows the exact shape of FeaturesSettingsCard (same endpoint prop, same
 * GET-on-mount / PATCH-on-save contract): checked=SHOWN, which is the
 * INVERSE of the stored `hiddenNavItems` list — a toggle starts checked
 * (shown) unless its key is in the fetched array.
 *
 * `items` is BRAND_HIDEABLE_NAV_ITEMS or COMMUNITY_HIDEABLE_NAV_ITEMS (see
 * lib/org/hideable-nav-items.ts) — the single source of truth also consulted
 * by Sidebar.tsx's filterOrgNavByFeatureFlags, so this card can only ever
 * offer a key the filter is willing to act on.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { PanelLeft, Save } from "lucide-react";
import type { HideableNavItem } from "@/lib/org/hideable-nav-items";

interface SidebarItemsShape {
  hiddenNavItems?: unknown;
}

function normalizeHidden(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((v): v is string => typeof v === "string"));
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param items     The hideable item set for this org kind — pass
 *                  BRAND_HIDEABLE_NAV_ITEMS or COMMUNITY_HIDEABLE_NAV_ITEMS.
 * @param disabled  Render read-only-in-effect (owner-only affordance).
 *                  `hiddenNavItems` is OWNER-only server-side on BOTH surfaces
 *                  — the whole brand route (requireBrandOwner) and the
 *                  community route's explicit owner-only field allowlist —
 *                  so both mounts pass `disabled={!isOwner}`.
 */
export function SidebarItemsSettingsCard({
  endpoint,
  items,
  disabled = false,
  embedded = false,
}: {
  endpoint: string;
  items: HideableNavItem[];
  disabled?: boolean;
  /** Skip the outer Card when this sits inside AudienceVisibilityCard. */
  embedded?: boolean;
}) {
  const toast = useToast();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<SidebarItemsShape>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setHidden(normalizeHidden(raw.hiddenNavItems));
      })
      .catch(() => {
        /* leave defaults (nothing hidden); the parent surfaces load errors
           for its own fields */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    if (disabled) return; // defense in depth — the Save button is also disabled below.
    setIsSaving(true);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hiddenNavItems: Array.from(hidden) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as SidebarItemsShape;
      setHidden(normalizeHidden(raw.hiddenNavItems));
      toast.success("Sidebar items saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save sidebar items";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const body = (
      <div className="space-y-5">
        {!embedded && (
        <p className="-mt-2 text-xs text-themed-dim">
          Choose which nav items appear in your creator sidebar. Dashboard and
          Creators always stay visible. This list does not change what members
          see.
        </p>
        )}
        {embedded && (
        <p className="text-xs text-themed-dim">
          Choose which items appear in the creator sidebar. Dashboard and
          Creators always stay visible. This list does not change what members
          see.
        </p>
        )}

        {items.map((item) => (
          <Toggle
            key={item.key}
            checked={!hidden.has(item.key)}
            onChange={(next) =>
              setHidden((prev) => {
                const nextSet = new Set(prev);
                if (next) nextSet.delete(item.key);
                else nextSet.add(item.key);
                return nextSet;
              })
            }
            disabled={disabled}
            tone="blue"
            testId={`sidebar-item-${item.key}-toggle`}
            label={item.label}
          />
        ))}

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Sidebar Items
          </Button>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <Card className="p-5">
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <PanelLeft className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Sidebar Items</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>
      {body}
    </Card>
  );
}
