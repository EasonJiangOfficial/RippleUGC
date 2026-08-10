"use client";

/**
 * CampaignsPageContent — the campaigns index body (Ripple V2.1 · Signal · Grid
 * · Klein). Rendered by `/campaigns` and mounted as the Auto Poster's third tab
 * (`hideHeading`).
 *
 * Plan unit 3.4 — CONSOLIDATION FIRST, then the restyle:
 *
 *   1. `CampaignCard` and `CampaignSection` were defined INLINE here while
 *      `components/campaigns/` already held nine extracted pieces. Both now
 *      live in their own files; the `Campaign` type travels with the card.
 *   2. The whole charting apparatus was DEAD. `buildChartData`, `CustomTooltip`,
 *      the `recharts` + `date-fns` imports, the `TimeRange` / `ChartPlatform` /
 *      `GraphEntry` / `Post` types, the `posts` + `graphEntries` + `timeRange` +
 *      `chartPlatform` state and the `chartData` memo were all still here, and
 *      nothing had rendered a chart since the stat/graph row was cut (UI cleanup
 *      batch 2). With them go the two fetches that fed them — `/api/posts` and
 *      `/api/posts/graph-data` — which this surface requested on every mount and
 *      never displayed. That also takes `recharts` out of this route's bundle
 *      (see the deep-link flake note in `e2e/visual/capture.ts`).
 *   3. The three modals were three copies of the same overlay + panel shell.
 *      One local `CampaignModal` now draws it, wearing the spec's frame (a
 *      load-bearing border plus an offset hairline, like a drawing's
 *      registration frame) instead of a blurred backdrop and a drop shadow.
 *
 * Primitives adopted: `ui/PageHeader` (the title block), `ui/EmptyState` (the
 * one poster moment), `ui/Tabs` (the Join/Create switch — it was a local tab
 * strip), `ui/Avatar` (the joinable rows' ad-hoc initials plate).
 */
import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { motion, AnimatePresence } from "framer-motion";
import { Folders, Plus, X, TriangleAlert, Link2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/lib/toast-context";
import { categorizeCampaigns } from "@/lib/campaign-categories";
import { CampaignSection } from "@/components/campaigns/CampaignSection";
import type { Campaign } from "@/components/campaigns/CampaignCard";

interface JoinableCampaign {
  id: string;
  name: string;
  description: string | null;
  color: string;
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  viewBonuses: { views: number; bonus: number }[];
}

type CreateTab = "join" | "create";

const CREATE_TABS: readonly TabItem<CreateTab>[] = [
  { id: "join", label: "Join a campaign" },
  { id: "create", label: "Create your own" },
];

/** Compact view count for join-card pay blocks (100000 → 100K). */
function fmtJoinViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

/** One-line payment summary for a joinable campaign's Payment block. */
function joinPaySummary(j: JoinableCampaign): string {
  if (j.cpmRate != null) {
    const cap = j.cpmCapViews ? ` · cap ${fmtJoinViews(j.cpmCapViews)}` : "";
    return `$${j.cpmRate} per ${fmtJoinViews(j.cpmViewUnit)} views${cap}`;
  }
  if (j.paymentPerVideo != null) {
    const min =
      j.basePayMinViews > 0 ? ` · min ${fmtJoinViews(j.basePayMinViews)} views` : "";
    return `$${j.paymentPerVideo}/video${min}`;
  }
  return "No base pay set";
}

const MICRO_LABEL = "font-mono text-micro uppercase text-themed-muted";

/**
 * The overlay + panel shell the three modals on this page shared verbatim.
 *
 * V2.1: the scrim is `--scrim` (no `backdrop-blur` — blur is on the kill list),
 * and the panel wears the frame — a load-bearing 1px border plus a second
 * hairline at `outline-offset: 5px` — instead of the shadow the shadcn Card
 * ships with. `modal-panel` is the house height cap, so a tall panel scrolls
 * inside itself rather than overflowing the viewport.
 */
function CampaignModal({
  open,
  onClose,
  width,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Tailwind max-width class for the panel. */
  width: string;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4"
          onClick={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.2 }}
            className={cn("w-full", width)}
          >
            <Card className="modal-panel overflow-y-auto border-[var(--border-strong)] bg-[var(--surface)] p-6 shadow-none outline outline-1 outline-offset-[5px] outline-[var(--hairline)]">
              {children}
            </Card>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Modal title row — heading plus the close affordance. */
function ModalHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mb-6 flex items-center justify-between gap-4">
      <h2 className="text-heading-2 text-themed">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="p-2 text-themed-dim transition-colors duration-state ease-state hover:text-themed"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );
}

export interface CampaignsPageContentProps {
  /**
   * Drop the "Campaigns" title + subtitle block, keeping the action buttons.
   *
   * Set by the Auto Poster, which mounts this component as its third tab and
   * already renders an `<h1>Auto Poster</h1>` — two `<h1>`s on one page is a
   * real screen-reader problem, and a second page title inside a tab panel
   * reads as a nested page. Same shape as `AccountsContent`'s `hideHeading`,
   * for the same reason. `/campaigns` (the standalone route) passes nothing.
   */
  readonly hideHeading?: boolean;
}

export function CampaignsPageContent({
  hideHeading = false,
}: CampaignsPageContentProps = {}) {
  const router = useRouter();
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  // Deactivated (soft-archived) campaigns — shown read-only in their own section
  // so a creator can still find their past data (and reactivate from the detail).
  const [archivedCampaigns, setArchivedCampaigns] = useState<Campaign[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoinBrand, setShowJoinBrand] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinMessage, setJoinMessage] = useState("");

  // "New Campaign" modal — Join-vs-Create tabs (campaign overhaul Phase 2).
  const [createTab, setCreateTab] = useState<CreateTab>("join");
  const [joinable, setJoinable] = useState<JoinableCampaign[]>([]);
  const [joinableLoading, setJoinableLoading] = useState(false);
  const [joinSearch, setJoinSearch] = useState("");
  const [joiningId, setJoiningId] = useState<string | null>(null);

  // Delete confirmation modal
  const [campaignToDelete, setCampaignToDelete] = useState<Campaign | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Plan campaign cap (null = unlimited). Drives the "{used}/{limit}" label and
  // disables the create button at the limit. Fetched from /api/campaigns/limit
  // so it reflects the user's actual plan (Free 1, Pro 3, Max 10) — never a
  // hardcoded number.
  const [campaignLimit, setCampaignLimit] = useState<number | null>(null);

  // Load the OPEN (admin-flagged joinable) campaigns whenever the New
  // Campaign modal opens; default back to the Join tab each time.
  useEffect(() => {
    if (!showCreate) return;
    setCreateTab("join");
    setJoinableLoading(true);
    fetch("/api/campaigns/joinable")
      .then((r) => (r.ok ? r.json() : { campaigns: [] }))
      .then((d) => setJoinable(Array.isArray(d?.campaigns) ? d.campaigns : []))
      .catch(() => setJoinable([]))
      .finally(() => setJoinableLoading(false));
  }, [showCreate]);

  // Joining an OPEN campaign now routes into the guided JOIN wizard
  // (/campaigns/join?master=<id>) instead of a one-click POST + toast. The
  // wizard does the actual join at its entry (link-or-create the replica),
  // then lets the joiner SEE the prefilled defaults and edit what's theirs to
  // edit (brand-fixed lanes are shown read-only) before committing. Routing —
  // not fetching — keeps this handler thin; the wizard owns the join response
  // handling (created / already-linked / plan-cap / name-conflict / not-creator).
  const handleJoinOpenCampaign = (target: JoinableCampaign) => {
    if (joiningId) return;
    setJoiningId(target.id);
    setShowCreate(false);
    router.push(`/campaigns/join?master=${encodeURIComponent(target.id)}`);
  };

  useEffect(() => {
    Promise.allSettled([
      // excludeCommunities=1: brands only (nav restructuring) — communities
      // are reachable exclusively through the Sidebar's Communities section
      // now, so the server stops returning them to this surface.
      fetch("/api/campaigns?excludeCommunities=1").then((r) => r.json()),
      fetch("/api/campaigns/limit").then((r) => r.json()),
      fetch("/api/campaigns?archived=1&excludeCommunities=1").then((r) => r.json()),
    ])
      .then(([campaignsResult, limitResult, archivedResult]) => {
        if (
          archivedResult.status === "fulfilled" &&
          Array.isArray(archivedResult.value)
        ) {
          setArchivedCampaigns(archivedResult.value);
        }
        if (
          limitResult.status === "fulfilled" &&
          limitResult.value &&
          (typeof limitResult.value.limit === "number" ||
            limitResult.value.limit === null)
        ) {
          setCampaignLimit(limitResult.value.limit);
        }
        if (
          campaignsResult.status === "fulfilled" &&
          Array.isArray(campaignsResult.value)
        ) {
          setCampaigns(campaignsResult.value);
        } else if (campaignsResult.status === "rejected") {
          toast.error("Some data failed to load");
        }
      })
      .catch(() => {
        toast.error("Failed to load campaigns");
      })
      .finally(() => setIsLoading(false));
  }, []);

  // Split the flat list into own campaigns and external partnered brands.
  // Server-side excludeCommunities already keeps community campaigns out of
  // `campaigns`, but categorizeCampaigns is reused as-is (the third
  // `communities` bucket is simply never rendered below — the Communities
  // section moved to the Sidebar's nav dropdown). Derived (immutable) —
  // never mutates state.
  const { own, partneredBrands } = useMemo(
    () => categorizeCampaigns(campaigns),
    [campaigns]
  );

  const handleConfirmDelete = async () => {
    if (!campaignToDelete) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignToDelete.id}`, { method: "DELETE" });
      if (res.ok) {
        setCampaigns((prev) => prev.filter((c) => c.id !== campaignToDelete.id));
        toast.success("Campaign deleted");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to delete campaign");
      }
    } catch {
      toast.error("Failed to delete campaign");
    } finally {
      setIsDeleting(false);
      setCampaignToDelete(null);
    }
  };

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  // Plan cap reached? (null limit = unlimited, never at limit.)
  const atCampaignLimit =
    campaignLimit !== null && campaigns.length >= campaignLimit;
  const campaignsRemaining =
    campaignLimit === null ? null : Math.max(0, campaignLimit - campaigns.length);

  const headerActions = (
    <>
      <Button variant="secondary" onClick={() => setShowJoinBrand(true)}>
        <Link2 className="mr-2 h-4 w-4 shrink-0" />
        Join Brand/Community
      </Button>
      <Button
        data-tutorial="new-campaign-btn"
        variant="primary"
        onClick={() => setShowCreate(true)}
        disabled={atCampaignLimit}
        title={
          atCampaignLimit
            ? "Campaign limit reached. Upgrade your plan to add more"
            : undefined
        }
      >
        <Plus className="mr-2 h-4 w-4 shrink-0" />
        New Campaign
      </Button>
    </>
  );

  return (
    <div className="space-y-8">
      {/* Header. The Auto Poster mounts this as a tab panel under its own <h1>,
          so `hideHeading` keeps the actions and drops the title block. */}
      {hideHeading ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {headerActions}
        </div>
      ) : (
        <PageHeader
          title="UGC Deals"
          description="Track your posts and manage your campaigns."
          actions={headerActions}
        />
      )}

      {/* Campaign count — a figure readout, so mono caps with tabular numerals. */}
      <div className="flex flex-wrap items-center gap-2 font-mono text-micro uppercase">
        <span
          className={cn(
            "tabular-nums",
            atCampaignLimit ? "text-[var(--color-danger)]" : "text-themed-muted",
          )}
        >
          {campaigns.length}/{campaignLimit ?? "∞"} campaigns used
        </span>
        {campaignsRemaining === 1 && (
          <span className="text-[var(--color-warning)]">(1 remaining)</span>
        )}
        {atCampaignLimit && (
          <span className="text-[var(--color-danger)]">(limit reached)</span>
        )}
      </div>

      {/* ── Campaign sections ── */}
      {campaigns.length === 0 ? (
        // The dashed-border placeholder becomes the display surface — the one
        // poster moment in the workspace. It carries NO CTA of its own: the
        // spec allows one Klein primary per view and the header's "New
        // Campaign" already is it, opening the very modal the old inline
        // "Create your first campaign →" link opened. Two primaries a thumb
        // apart was the duplication, not a feature.
        <div data-tutorial="campaign-list">
          <EmptyState
            icon={Folders}
            title="No campaigns yet"
            description="Create one to organize your posts and accounts, then track everything you publish in one place."
          />
        </div>
      ) : (
        <div data-tutorial="campaign-list" className="space-y-10">
          {/* Campaigns — the creator's own campaigns. The tutorial marker lives
              on this always-rendered container so it survives even when the user
              has no OWN campaigns (only communities / partnered brands). */}
          {own.length > 0 && (
            <CampaignSection
              title="UGC Deals"
              campaigns={own}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Partnered Brands — campaigns from external partner brands.
              Communities moved to the Sidebar's Communities nav section — this
              page is brands only (nav restructuring). */}
          {partneredBrands.length > 0 && (
            <CampaignSection
              title="Partnered Brands"
              campaigns={partneredBrands}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Archived — deactivated campaigns. No new daily rows accrue and they
              drop out of the active pickers, but their posts + earnings are kept;
              open one to view its data or Reactivate it. The section used to be
              wrapped in `opacity-75`, which dropped its muted body copy under
              the 4.5:1 floor — the heading carries the distinction instead. */}
          {archivedCampaigns.length > 0 && (
            <CampaignSection
              title="Archived"
              campaigns={archivedCampaigns}
              onDeleteRequest={setCampaignToDelete}
            />
          )}
        </div>
      )}

      {/* Delete confirmation modal */}
      <CampaignModal
        open={campaignToDelete !== null}
        onClose={() => setCampaignToDelete(null)}
        width="max-w-sm"
      >
        {campaignToDelete && (
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="flex h-12 w-12 items-center justify-center border border-[var(--color-danger)]">
              <TriangleAlert className="h-6 w-6 text-[var(--color-danger)]" />
            </div>
            <div>
              <h2 className="text-heading-3 text-themed">Delete Campaign?</h2>
              <p className="mt-2 text-body-sm text-themed-muted">
                <span className="font-medium text-themed">&ldquo;{campaignToDelete.name}&rdquo;</span> will be permanently deleted.
              </p>
              {campaignToDelete.connectedAccounts.length > 0 && (
                <div className="mt-3 border border-[var(--color-warning)] p-3 text-left">
                  <p className="mb-1.5 font-mono text-micro uppercase text-[var(--color-warning)]">
                    Connected accounts will be unlinked
                  </p>
                  {campaignToDelete.connectedAccounts.map((a) => (
                    <p key={a.id} className="font-mono text-mono-data text-themed-muted">
                      @{a.username} ({a.platform})
                    </p>
                  ))}
                </div>
              )}
              <p className="mt-3 text-body-sm text-themed-dim">This action cannot be undone.</p>
            </div>
            <div className="flex w-full gap-3 pt-1">
              <Button
                type="button"
                variant="ghost"
                className="flex-1"
                onClick={() => setCampaignToDelete(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                className="flex-1"
                isLoading={isDeleting}
                onClick={handleConfirmDelete}
              >
                Delete
              </Button>
            </div>
          </div>
        )}
      </CampaignModal>

      {/* Create campaign modal */}
      <CampaignModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        width="max-w-2xl"
      >
        <ModalHeader title="New Campaign" onClose={() => setShowCreate(false)} />

        {/* Join-vs-Create switch (Phase 2): joining an OPEN campaign needs no
            invite code — private brand campaigns keep the separate invite-code
            modal. This was a local tab strip; it is now ui/Tabs. */}
        <Tabs
          items={CREATE_TABS}
          value={createTab}
          onChange={setCreateTab}
          variant="segmented"
          label="New campaign mode"
          className="mb-6"
        />

        {createTab === "join" ? (
          <div className="space-y-3">
            {!joinableLoading && joinable.length > 0 && (
              <input
                type="search"
                value={joinSearch}
                onChange={(e) => setJoinSearch(e.target.value)}
                placeholder="Search by campaign, brand, or niche…"
                className="glass-input w-full px-3 py-2 text-body-sm focus:outline-none"
              />
            )}
            {joinableLoading ? (
              <p className="py-6 text-center text-body-sm text-themed-muted">
                Loading open campaigns…
              </p>
            ) : joinable.length === 0 ? (
              <div className="space-y-2 py-6 text-center">
                <p className="text-body-sm text-themed-muted">
                  No open campaigns right now.
                </p>
                <p className="text-body-sm text-themed-dim">
                  Have an invite code from a brand? Use &ldquo;Join brand
                  campaign&rdquo; instead — or create your own.
                </p>
              </div>
            ) : (() => {
              const q = joinSearch.trim().toLowerCase();
              const filtered = q
                ? joinable.filter(
                    (j) =>
                      j.name.toLowerCase().includes(q) ||
                      j.brandLabel.toLowerCase().includes(q) ||
                      (j.niche?.toLowerCase().includes(q) ?? false),
                  )
                : joinable;
              if (filtered.length === 0) {
                return (
                  <p className="py-6 text-center text-body-sm text-themed-muted">
                    No campaigns match &ldquo;{joinSearch.trim()}&rdquo;.
                  </p>
                );
              }
              return filtered.map((j) => (
                <div
                  key={j.id}
                  className="space-y-2.5 border border-[var(--hairline)] p-3 transition-colors duration-state ease-state hover:border-[var(--border-strong)]"
                >
                  <div className="flex items-center gap-3">
                    {/* Logo, with the ui/Avatar initials plate as the fallback. */}
                    <Avatar src={j.logoUrl} name={j.name} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-body-sm font-medium text-themed">
                          {j.name}
                        </p>
                        {j.niche && (
                          <span className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--color-success)]">
                            {j.niche}
                          </span>
                        )}
                      </div>
                      <p className="truncate font-mono text-mono-data text-themed-muted">
                        {j.brandLabel}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleJoinOpenCampaign(j)}
                      isLoading={joiningId === j.id}
                    >
                      Join
                    </Button>
                  </div>

                  {/* Payment + View-bonus blocks */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                      <p className={MICRO_LABEL}>Payment</p>
                      <p className="mt-0.5 font-mono text-mono-data tabular-nums text-themed">
                        {joinPaySummary(j)}
                      </p>
                    </div>
                    <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                      <p className={MICRO_LABEL}>View bonuses</p>
                      {j.viewBonuses.length > 0 ? (
                        <p className="mt-0.5 font-mono text-mono-data tabular-nums text-themed">
                          {j.viewBonuses
                            .map((b) => `${fmtJoinViews(b.views)} → +$${b.bonus}`)
                            .join(" · ")}
                        </p>
                      ) : (
                        <p className="mt-0.5 font-mono text-mono-data text-themed-dim">None</p>
                      )}
                    </div>
                  </div>
                </div>
              ));
            })()}
          </div>
        ) : (
          // Create-your-own routes into the guided multi-screen wizard (the
          // STANDARD creator campaign-creation flow, owner feature #70) instead
          // of the old one-shot name+color form.
          <div className="space-y-5 py-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center border border-[var(--hairline)] bg-[var(--sel)]">
              <Plus className="h-6 w-6 text-[var(--color-primary)]" />
            </div>
            <div className="space-y-1.5">
              <p className="text-body font-medium text-themed">
                Set up your campaign step by step
              </p>
              <p className="mx-auto max-w-sm text-body-sm text-themed-muted">
                Name and color, default hashtags, daily posting cadence,
                pay structure, and connected accounts — one screen at a
                time. You can change any of it later.
              </p>
            </div>
            <div className="flex gap-3 pt-1">
              <Button
                type="button"
                variant="ghost"
                className="flex-1"
                onClick={() => setShowCreate(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                className="flex-1"
                onClick={() => router.push("/campaigns/new")}
              >
                Start setup
              </Button>
            </div>
          </div>
        )}
      </CampaignModal>

      {/* Join Brand modal */}
      <CampaignModal
        open={showJoinBrand}
        onClose={() => setShowJoinBrand(false)}
        width="max-w-md"
      >
        <ModalHeader
          title="Join a Brand or Community"
          onClose={() => { setShowJoinBrand(false); setJoinMessage(""); setInviteCode(""); }}
        />
        <p className="mb-4 text-body-sm text-themed-muted">
          Enter the invite code shared by your brand or community to link their campaign.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setJoinLoading(true);
            setJoinMessage("");
            try {
              const res = await fetch("/api/campaigns/connect", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ inviteCode: inviteCode.trim() }),
              });
              const data = await res.json();
              if (!res.ok) throw new Error(data.error || "Failed to join");
              // Refresh the campaigns list, then CLOSE the modal (bug fix: it
              // used to set the success text and leave the modal open).
              // Confirmation shows as a toast instead — matching
              // handleJoinOpenCampaign.
              const refreshed = await fetch("/api/campaigns?excludeCommunities=1").then((r) => r.json());
              if (Array.isArray(refreshed)) setCampaigns(refreshed);
              // The joined org may be a community — this page never shows
              // those (excludeCommunities=1 above), but the Sidebar's
              // Communities section (CreatorProgramNav) persists across
              // client-side navigation and only fetches on mount, so it needs
              // an explicit nudge to pick up a brand-new membership without a
              // full reload (mirrors the settings pages' "brand-logo-updated"
              // → Sidebar event).
              window.dispatchEvent(new CustomEvent("ripple:creator-programs-refresh"));
              toast.success(data.message || "Joined!");
              setShowJoinBrand(false);
              setInviteCode("");
              setJoinMessage("");
            } catch (err: any) {
              setJoinMessage(err.message || "Failed to join campaign");
            } finally {
              setJoinLoading(false);
            }
          }}
          className="space-y-4"
        >
          <Input
            type="text"
            placeholder="Paste invite code"
            aria-label="Invite code"
            icon={Link2}
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            required
          />
          {joinMessage && (
            <p
              className={cn(
                "text-body-sm",
                joinMessage.includes("Failed") || joinMessage.includes("Invalid")
                  ? "text-[var(--color-danger)]"
                  : "text-[var(--color-success)]",
              )}
            >
              {joinMessage}
            </p>
          )}
          <Button type="submit" variant="primary" className="w-full" isLoading={joinLoading}>
            Join Campaign
          </Button>
        </form>
      </CampaignModal>
    </div>
  );
}
