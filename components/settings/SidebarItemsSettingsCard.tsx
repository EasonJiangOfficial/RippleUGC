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
 * `items` is the Creators-tab hideable set (see
 * BRAND_CREATOR_HIDEABLE_NAV_ITEMS / COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS).
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  OwnerOnlyBadge,
  OWNER_ONLY_TITLE,
  SAVE_BLOCKED_UNTIL_LOADED_TITLE,
} from "@/components/settings/OwnerOnlyBadge";
import { PanelLeft, Save } from "lucide-react";
import type { HideableNavItem } from "@/lib/org/hideable-nav-items";
import { withoutStaffNavItems } from "@/lib/org/hideable-nav-items";
import {
  MEMBER_BLOCK_KEYS,
  DASHBOARD_TOP_LEVEL_BLOCKS,
  childrenOf,
  type MemberBlockKey,
  type MemberBlockParent,
} from "@/lib/org/member-blocks";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";

interface SidebarItemsShape {
  hiddenNavItems?: unknown;
  hiddenMemberBlocks?: unknown;
  roadmapEnabled?: boolean;
  todosAndWeeklyGoalsEnabled?: boolean;
  opportunitiesEnabled?: boolean;
}

function normalizeHidden(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((v): v is string => typeof v === "string"));
}

function normalizeHiddenBlocks(raw: unknown): Set<MemberBlockKey> {
  if (!Array.isArray(raw)) return new Set();
  const out = new Set<MemberBlockKey>();
  for (const value of raw) {
    if (typeof value === "string" && MEMBER_BLOCK_KEYS.has(value as MemberBlockKey)) {
      out.add(value as MemberBlockKey);
    }
  }
  return out;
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
  matchCreatorSidebar = false,
  showOpportunities = false,
}: {
  endpoint: string;
  items: HideableNavItem[];
  disabled?: boolean;
  /** Skip the outer Card when this sits inside AudienceVisibilityCard. */
  embedded?: boolean;
  /**
   * Creators tab: list matches the live creator program sidebar
   * (Dashboard, Course, Roadmap, To-Dos, Weekly Goals, Resources).
   * Every tab is changeable. Opportunities only when it is on that sidebar.
   */
  matchCreatorSidebar?: boolean;
  /** Opportunities is on the community creator sidebar, not brand. */
  showOpportunities?: boolean;
}) {
  const toast = useToast();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hiddenBlocks, setHiddenBlocks] = useState<Set<MemberBlockKey>>(new Set());
  const [roadmapEnabled, setRoadmapEnabled] = useState(true);
  const [todosAndWeeklyGoalsEnabled, setTodosAndWeeklyGoalsEnabled] =
    useState(true);
  const [opportunitiesEnabled, setOpportunitiesEnabled] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  /**
   * The state defaults above are EMPTY/ON — they are placeholders, not data.
   * Saving them over a real row wipes it (a failed GET used to look exactly
   * like "nothing is hidden"), so Save stays locked until the GET resolves
   * SUCCESSFULLY. A failed load is surfaced and stays locked; it never
   * masquerades as a legitimate empty setting.
   */
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const creatorItems = withoutStaffNavItems(items);

  useEffect(() => {
    let cancelled = false;
    setLoadState("loading");
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<SidebarItemsShape>(r) : null))
      .then((raw) => {
        if (cancelled) return;
        // A non-ok response and an unparseable body are both FAILURES here.
        if (!raw) {
          setLoadState("error");
          return;
        }
        setHidden(normalizeHidden(raw.hiddenNavItems));
        setHiddenBlocks(normalizeHiddenBlocks(raw.hiddenMemberBlocks));
        setRoadmapEnabled(raw.roadmapEnabled ?? true);
        setTodosAndWeeklyGoalsEnabled(raw.todosAndWeeklyGoalsEnabled ?? true);
        setOpportunitiesEnabled(raw.opportunitiesEnabled ?? true);
        setLoadState("ready");
      })
      .catch(() => {
        if (!cancelled) setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    // defense in depth — the Save button is also disabled below.
    if (disabled || loadState !== "ready") return;
    setIsSaving(true);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          // `hiddenNavItems` is deliberately ABSENT from this branch: the
          // Creators tab renders no control for it (Course/Dashboard/
          // Resources are member BLOCKS here, and Team/Editors/VAs live on
          // the Team members tab), so echoing the field back could only ever
          // overwrite the staff keys that tab owns.
          matchCreatorSidebar
            ? {
                hiddenMemberBlocks: Array.from(hiddenBlocks),
                roadmapEnabled,
                todosAndWeeklyGoalsEnabled,
                ...(showOpportunities ? { opportunitiesEnabled } : {}),
              }
            : embedded
              ? {
                  hiddenNavItems: Array.from(hidden),
                  hiddenMemberBlocks: Array.from(hiddenBlocks),
                }
              : { hiddenNavItems: Array.from(hidden) },
        ),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as SidebarItemsShape;
      setHidden(normalizeHidden(raw.hiddenNavItems));
      if (embedded || matchCreatorSidebar) {
        setHiddenBlocks(normalizeHiddenBlocks(raw.hiddenMemberBlocks));
      }
      if (matchCreatorSidebar) {
        setRoadmapEnabled(raw.roadmapEnabled ?? roadmapEnabled);
        setTodosAndWeeklyGoalsEnabled(
          raw.todosAndWeeklyGoalsEnabled ?? todosAndWeeklyGoalsEnabled,
        );
        setOpportunitiesEnabled(raw.opportunitiesEnabled ?? opportunitiesEnabled);
      }
      toast.success("Sidebar items saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save sidebar items";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const setBlockVisible = (key: MemberBlockKey, visible: boolean) => {
    setHiddenBlocks((prev) => {
      const nextSet = new Set(prev);
      if (visible) nextSet.delete(key);
      else nextSet.add(key);
      return nextSet;
    });
  };

  const toggleCell =
    "min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0";

  const body = (
      <div className="space-y-4">
        {loadState === "error" && (
          <p
            data-testid="settings-load-error"
            role="alert"
            className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-caption text-[var(--color-danger)]"
          >
            We could not load these settings, so saving is off: a save now
            would overwrite what is stored. Reload the page to try again.
          </p>
        )}
        <section data-testid="creators-navbar-items" className="space-y-2">
          <div>
            <h3 className="text-body-sm font-semibold text-themed">Navbar items</h3>
            <p className="mt-0.5 text-caption text-themed-muted">
              {matchCreatorSidebar
                ? "The creator sidebar. Off hides that tab and stops its jobs and pages. Alerts is leader-only: set it on Team members."
                : embedded
                  ? "Sidebar tabs only. Team, Editors, and VAs are on the Team members tab."
                  : "Choose which nav items appear in your creator sidebar. Team, Editors, and VAs are on the Team members tab."}
            </p>
          </div>
          <div
            data-testid="settings-toggle-grid"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
        {matchCreatorSidebar ? (
          <>
            <Toggle
              checked={!hiddenBlocks.has("dashboard")}
              onChange={(next) => setBlockVisible("dashboard", next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-dashboard-toggle"
              label="Dashboard"
              description="Off hides Dashboard for creators and the page stops answering."
            />
            <Toggle
              checked={!hiddenBlocks.has("course")}
              onChange={(next) => setBlockVisible("course", next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-course-toggle"
              label="Course"
              description="The Course tab on each creator's community sidebar."
            />
            {/* Ordered right after Course on purpose — Recorded calls is the
                Course twin (#1341) and the two read as a pair in the nav, so
                they read as a pair here. Backed by the SAME member-block
                mechanism as Course (`recorded-calls`), not by a kill key. */}
            <Toggle
              checked={!hiddenBlocks.has("recorded-calls")}
              onChange={(next) => setBlockVisible("recorded-calls", next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-recorded-calls-toggle"
              label="Group calls"
              description="The Group calls tab on each creator's community sidebar."
            />
            <Toggle
              checked={roadmapEnabled}
              onChange={setRoadmapEnabled}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-roadmap-toggle"
              label="Roadmap"
              description="Off hides Roadmap for creators and stops roadmap emails and pages. Team members have their own toggle."
            />
            {showOpportunities && (
            <Toggle
              checked={opportunitiesEnabled}
              onChange={setOpportunitiesEnabled}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-opportunities-toggle"
              label="Opportunities"
              description="Off hides Opportunities for creators and stops apply and referrals."
            />
            )}
            <Toggle
              checked={todosAndWeeklyGoalsEnabled}
              onChange={setTodosAndWeeklyGoalsEnabled}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-todos-toggle"
              label="To-Dos"
              description="Off hides To-Dos for creators and stops to-do reminder emails."
            />
            <Toggle
              checked={todosAndWeeklyGoalsEnabled}
              onChange={setTodosAndWeeklyGoalsEnabled}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-weekly-goals-toggle"
              label="Weekly Goals"
              description="Off hides Weekly Goals for creators and stops weekly-goal reminder emails."
            />
            <Toggle
              checked={!hiddenBlocks.has("resources")}
              onChange={(next) => setBlockVisible("resources", next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="creator-sidebar-resources-toggle"
              label="Resources"
              description="Off hides Resources for creators and the library page stops answering."
            />
          </>
        ) : (
          creatorItems.map((item) => (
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
              size="sm"
              className={toggleCell}
              testId={`sidebar-item-${item.key}-toggle`}
              label={item.label}
            />
          ))
        )}
          </div>
        </section>

        {embedded && (
        <section data-testid="creators-dashboard-cards" className="space-y-2">
          <div>
            <h3 className="text-body-sm font-semibold text-themed">Dashboard</h3>
            <p className="mt-0.5 text-caption text-themed-muted">
              Cards on the creator/org dashboard page, not the sidebar.
            </p>
          </div>
          <div
            data-testid="settings-dashboard-toggle-grid"
            className="grid grid-cols-1 gap-2"
          >
          {DASHBOARD_TOP_LEVEL_BLOCKS.map((block) => {
            const childBlocks = childrenOf(block.key as MemberBlockParent);
            const nestTestId =
              block.key === "trends"
                ? "trend-card-toggles"
                : `${block.key}-card-toggles`;
            return (
            <div key={block.key} className="space-y-2">
              <Toggle
                checked={!hiddenBlocks.has(block.key)}
                onChange={(next) => setBlockVisible(block.key, next)}
                disabled={disabled}
                tone="blue"
                size="sm"
                className={toggleCell}
                testId={`member-block-${block.key}-toggle`}
                label={block.label}
                description={block.description}
              />
              {childBlocks.length > 0 && (
                <div
                  data-testid={nestTestId}
                  className="ml-3 space-y-2 border-l border-themed pl-3"
                >
                  {childBlocks.map((child) => (
                    <Toggle
                      key={child.key}
                      checked={!hiddenBlocks.has(child.key)}
                      onChange={(next) => setBlockVisible(child.key, next)}
                      disabled={disabled}
                      tone="blue"
                      size="sm"
                      className={toggleCell}
                      testId={`member-block-${child.key}-toggle`}
                      label={child.label}
                      description={child.description}
                    />
                  ))}
                </div>
              )}
            </div>
            );
          })}
          </div>
        </section>
        )}

        <div className="flex justify-end border-t border-themed pt-3">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled || loadState !== "ready"}
            title={
              disabled
                ? OWNER_ONLY_TITLE
                : loadState !== "ready"
                  ? SAVE_BLOCKED_UNTIL_LOADED_TITLE
                  : undefined
            }
            data-testid="audience-creators-save"
          >
            <Save className="h-4 w-4 mr-1.5" />
            {embedded ? "Save" : "Save Sidebar Items"}
          </Button>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <Card className="p-4">
      <SettingsCardHeader
        icon={PanelLeft}
        title="Sidebar Items"
        action={disabled ? <OwnerOnlyBadge /> : undefined}
      />
      {body}
    </Card>
  );
}
