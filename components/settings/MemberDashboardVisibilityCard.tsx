"use client";

/**
 * Member-dashboard visibility card (2026-07-17 owner directive).
 *
 * TWO independent org toggles controlling what shows on a team member's own
 * /dashboard: the Roadmap tab (community/brand next-up card) and the
 * combined To-dos + Weekly-goals tabs. Deliberately kept separate from
 * FeaturesSettingsCard: those toggles (roadmapEnabled/alertsEnabled/
 * opportunitiesEnabled) are MASTER feature switches that take a whole
 * feature out of effect; these two only hide a dashboard block — the
 * underlying roadmap/to-dos/weekly-goals stay fully functional everywhere
 * else (community-view member tabs, notifications, progress tracking).
 *
 * AuthZ mirrors the Features card exactly (owner-only PATCH — see
 * app/api/{brand,community}/settings/route.ts) even though the visual
 * language borrows from VisibilitySettingsCard — this is a per-org,
 * program-wide decision, not a personal preference.
 *
 * A creator can ALSO self-hide either block for just themselves regardless
 * of this org setting (see the "Hide" affordance on CreatorWorkspaceHub,
 * persisted via PATCH /api/user/profile) — the org setting always wins the
 * OTHER direction (org-off supersedes a creator's own "on").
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
import { LayoutDashboard, Save } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TOP_LEVEL_MEMBER_BLOCKS,
  TREND_CARD_BLOCKS,
} from "@/lib/org/member-blocks";
import {
  STAFF_VISIBILITY_ROLES,
  encodeStaffVisibility,
  hiddenCardsForRole,
  hiddenNavForRole,
  staffNavbarItemsFor,
  type StaffVisibilityRole,
} from "@/lib/org/staff-role-visibility";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";

interface MemberDashboardVisibilityShape {
  showMemberDashboardRoadmap?: boolean;
  showMemberDashboardTodos?: boolean;
  showMemberCommunityAnalytics?: boolean;
  hiddenNavItems?: unknown;
  alertsEnabled?: boolean;
}

function normalizeHiddenNav(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string");
}

const ROLE_TABS: ReadonlyArray<{ id: StaffVisibilityRole; label: string }> = [
  // OWNERS ARE IN THIS GROUP. `staffRoleFromSeat` maps OWNER / role=BRAND /
  // MANAGER all to "manager", so these toggles change the owner's own nav. The
  // label has to say so — "Managers" is what made an owner think the VAs switch
  // could not possibly be the one affecting them.
  { id: "manager", label: "Owners & Managers" },
  { id: "editor", label: "Editors" },
  { id: "va", label: "VAs" },
];

function emptyRoleSets(): Record<StaffVisibilityRole, Set<string>> {
  return { manager: new Set(), editor: new Set(), va: new Set() };
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param disabled  Render read-only-in-effect (owner-only affordance). Every
 *                  field this card sends (showMemberDashboardRoadmap/
 *                  showMemberDashboardTodos/showMemberCommunityAnalytics) is
 *                  OWNER-only server-side on BOTH surfaces — the whole brand
 *                  route (requireBrandOwner) and the community route's
 *                  explicit owner-only field allowlist — so both mounts pass
 *                  `disabled={!isOwner}`.
 */
export function MemberDashboardVisibilityCard({
  endpoint,
  disabled = false,
  embedded = false,
  inert = false,
}: {
  endpoint: string;
  disabled?: boolean;
  embedded?: boolean;
  /** Brand has no member-facing view yet — note only, toggles still save. */
  inert?: boolean;
}) {
  const toast = useToast();
  const orgKind = endpoint.includes("/brand/") ? "brand" : "community";
  const [showRoadmap, setShowRoadmap] = useState(true);
  const [showTodos, setShowTodos] = useState(true);
  const [showAnalytics, setShowAnalytics] = useState(true);
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [pickedRole, setPickedRole] = useState<StaffVisibilityRole>("manager");
  const [otherHidden, setOtherHidden] = useState<string[]>([]);
  const [navByRole, setNavByRole] =
    useState<Record<StaffVisibilityRole, Set<string>>>(emptyRoleSets);
  const [cardsByRole, setCardsByRole] =
    useState<Record<StaffVisibilityRole, Set<string>>>(emptyRoleSets);
  const [isSaving, setIsSaving] = useState(false);
  /**
   * The state defaults above are EMPTY/ON — placeholders, not data. This card
   * OWNS every `staff:<role>:*` key on `hiddenNavItems`, so a Save before (or
   * after a failed) load would PATCH an empty array and destroy the whole
   * per-role visibility set. Save stays locked until the GET resolves
   * SUCCESSFULLY; a failed load is surfaced and stays locked.
   */
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );

  const hydrateStaff = (raw: MemberDashboardVisibilityShape) => {
    const hidden = normalizeHiddenNav(raw.hiddenNavItems);
    setOtherHidden(hidden.filter((value) => !value.startsWith("staff:")));
    const nextNav = emptyRoleSets();
    const nextCards = emptyRoleSets();
    for (const role of STAFF_VISIBILITY_ROLES) {
      // Per-role nav comes ONLY from the staff-prefixed keys this tab writes.
      // It deliberately does NOT seed from `showMemberDashboardRoadmap`: that
      // column was written by the CREATORS tab before #1331 re-pointed the
      // toggle to `roadmapEnabled`, so seeding from it applied a creator-
      // audience choice to managers, editors and VAs — and the next Save then
      // froze that wrong audience into real staff keys.
      nextNav[role] = hiddenNavForRole(hidden, role);
      // Per-role CARDS come ONLY from the staff keys this tab writes, for the
      // same cross-audience reason the ROADMAP seed above was removed. Seeding
      // `analytics` from `showMemberCommunityAnalytics` (a MEMBER-facing
      // column, per resolveHiddenDashboardCards) meant an owner who pressed
      // Save on this tab without touching the Analytics toggle persisted
      // `staff:manager:card:analytics` — and since owners and managers are now
      // one group, applyStaffDashboardCardHides then stripped the OWNER's own
      // totals, trends, own-stats and leaderboard off their leader dashboard.
      nextCards[role] = hiddenCardsForRole(hidden, role);
    }
    setNavByRole(nextNav);
    setCardsByRole(nextCards);
  };

  useEffect(() => {
    let cancelled = false;
    setLoadState("loading");
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<MemberDashboardVisibilityShape>(r) : null))
      .then((raw) => {
        if (cancelled) return;
        // A non-ok response and an unparseable body are both FAILURES here.
        if (!raw) {
          setLoadState("error");
          return;
        }
        setShowRoadmap(raw.showMemberDashboardRoadmap ?? true);
        setShowTodos(raw.showMemberDashboardTodos ?? true);
        setShowAnalytics(raw.showMemberCommunityAnalytics ?? true);
        setAlertsEnabled(raw.alertsEnabled ?? true);
        hydrateStaff(raw);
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
          embedded
            ? {
                hiddenNavItems: encodeStaffVisibility(
                  otherHidden,
                  navByRole,
                  cardsByRole,
                ),
                alertsEnabled,
              }
            : {
                showMemberDashboardRoadmap: showRoadmap,
                showMemberDashboardTodos: showTodos,
                showMemberCommunityAnalytics: showAnalytics,
              },
        ),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as MemberDashboardVisibilityShape;
      setShowRoadmap(raw.showMemberDashboardRoadmap ?? showRoadmap);
      setShowTodos(raw.showMemberDashboardTodos ?? showTodos);
      setShowAnalytics(raw.showMemberCommunityAnalytics ?? showAnalytics);
      setAlertsEnabled(raw.alertsEnabled ?? alertsEnabled);
      if (embedded) hydrateStaff(raw);
      toast.success("Member dashboard settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save dashboard settings";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const setRoleNavVisible = (key: string, visible: boolean) => {
    setNavByRole((prev) => {
      const next = new Set(prev[pickedRole]);
      if (visible) next.delete(key);
      else next.add(key);
      return { ...prev, [pickedRole]: next };
    });
  };

  const setRoleCardVisible = (key: string, visible: boolean) => {
    setCardsByRole((prev) => {
      const next = new Set(prev[pickedRole]);
      if (visible) next.delete(key);
      else next.add(key);
      return { ...prev, [pickedRole]: next };
    });
  };

  const toggleCell =
    "min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0";
  const roleNav = navByRole[pickedRole];
  const roleCards = cardsByRole[pickedRole];

  const loadErrorNote = loadState === "error" && (
    <p
      data-testid="settings-load-error"
      role="alert"
      className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-caption text-[var(--color-danger)]"
    >
      We could not load these settings, so saving is off: a save now would
      overwrite what is stored. Reload the page to try again.
    </p>
  );

  const body = (
      <div className="space-y-4">
        {loadErrorNote}
        <p
          data-testid="staff-owner-ungated-note"
          className="text-caption text-themed-muted"
        >
          Owners and managers are one group — switching an item off there
          hides it from your own sidebar too, and its pages stop opening.
          Editors and VAs are separate. Settings can never be hidden from
          owners and managers.
        </p>
        {inert && (
          <p
            data-testid="member-blocks-inert-note"
            className="surface-secondary border border-themed px-3 py-2 text-caption text-themed-muted"
          >
            Your creators reach you through a UGC deal, which has its own
            leaderboard — there is no member view into a brand yet. These
            settings save, but they take effect only on a community.
          </p>
        )}
        <div
          role="tablist"
          aria-label="Staff role visibility"
          className="flex flex-wrap gap-1 border-b border-themed"
        >
          {ROLE_TABS.map((item) => {
            const selected = pickedRole === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`staff-role-tab-${item.id}`}
                onClick={() => setPickedRole(item.id)}
                className={cn(
                  "min-h-11 cursor-pointer px-4 py-2.5 text-body-sm font-medium transition-colors",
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

        <section data-testid="team-navbar-items" className="space-y-2">
          <div>
            <h3 className="text-body-sm font-semibold text-themed">Navbar</h3>
            <p className="mt-0.5 text-caption text-themed-muted">
              Org sidebar for this role. A VA can have Roadmap off while an
              editor still has it on. Alerts is leader-only — one switch
              hides it and stops alert jobs.
            </p>
          </div>
          <div
            data-testid="settings-toggle-grid"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            <Toggle
              checked={alertsEnabled}
              onChange={setAlertsEnabled}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId="team-alerts-enabled-toggle"
              label="Alerts"
              description="Off hides Alerts for the org and stops alert emails and jobs."
            />
            {staffNavbarItemsFor(orgKind, pickedRole).map((item) => (
              <Toggle
                key={item.key}
                checked={!roleNav.has(item.key)}
                onChange={(next) => setRoleNavVisible(item.key, next)}
                disabled={disabled}
                tone="blue"
                size="sm"
                className={toggleCell}
                testId={`staff-${pickedRole}-nav-${item.key}-toggle`}
                label={item.label}
              />
            ))}
          </div>
        </section>

        <section data-testid="team-dashboard-cards" className="space-y-2">
          <div>
            <h3 className="text-body-sm font-semibold text-themed">Dashboard</h3>
            <p className="mt-0.5 text-caption text-themed-muted">
              Org dashboard cards for this role. Separate from creator cards.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2">
            <Toggle
              checked={!roleCards.has("analytics")}
              onChange={(next) => setRoleCardVisible("analytics", next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className={toggleCell}
              testId={`staff-${pickedRole}-card-analytics-toggle`}
              label="Community analytics"
              description="Totals, trend charts, and the peer leaderboard on the org dashboard."
            />
            {!roleCards.has("analytics") &&
              TOP_LEVEL_MEMBER_BLOCKS.map((block) => (
                <div key={block.key} className="space-y-2">
                  <Toggle
                    checked={!roleCards.has(block.key)}
                    onChange={(next) => setRoleCardVisible(block.key, next)}
                    disabled={disabled}
                    tone="blue"
                    size="sm"
                    className={toggleCell}
                    testId={`staff-${pickedRole}-card-${block.key}-toggle`}
                    label={block.label}
                    description={block.description}
                  />
                  {block.key === "trends" && !roleCards.has("trends") && (
                    <div className="ml-3 space-y-2 border-l border-themed pl-3">
                      {TREND_CARD_BLOCKS.map((child) => (
                        <Toggle
                          key={child.key}
                          checked={!roleCards.has(child.key)}
                          onChange={(next) =>
                            setRoleCardVisible(child.key, next)
                          }
                          disabled={disabled}
                          tone="blue"
                          size="sm"
                          className={toggleCell}
                          testId={`staff-${pickedRole}-card-${child.key}-toggle`}
                          label={child.label}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ))}
          </div>
        </section>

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
            data-testid="audience-members-save"
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save
          </Button>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <Card className="p-4">
      <SettingsCardHeader
        icon={LayoutDashboard}
        title="Member dashboard"
        action={disabled ? <OwnerOnlyBadge /> : undefined}
      />
      <div className="space-y-3">
        {loadErrorNote}
        <div
          data-testid="settings-toggle-grid"
          className="grid grid-cols-1 gap-2"
        >
          <Toggle
            checked={showRoadmap}
            onChange={setShowRoadmap}
            disabled={disabled}
            tone="blue"
            size="sm"
            className={toggleCell}
            testId="show-member-dashboard-roadmap-toggle"
            label="Show onboarding roadmap"
          />
          <Toggle
            checked={showTodos}
            onChange={setShowTodos}
            disabled={disabled}
            tone="blue"
            size="sm"
            className={toggleCell}
            testId="show-member-dashboard-todos-toggle"
            label="Show to-dos & weekly goals on team member dashboards"
          />
          <Toggle
            checked={showAnalytics}
            onChange={setShowAnalytics}
            disabled={disabled}
            tone="blue"
            size="sm"
            className={toggleCell}
            testId="show-member-community-analytics-toggle"
            label="Show community analytics to team members"
          />
        </div>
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
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}
