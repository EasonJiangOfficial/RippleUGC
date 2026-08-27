"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  Tags,
  Star,
  TrendingUp,
  Users,
  Plus,
  Trash2,
  RefreshCw,
  Save,
  Pencil,
  X,
  Check,
  AlertCircle,
  Sparkles,
  Database,
  Wand2,
  UserCheck,
  ArrowDownCircle,
  Ban,
  ExternalLink,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { AdminPublicCreatorsCard } from "./AdminPublicCreatorsCard";
import { AllCreatorsSection } from "@/components/inspiration/AllCreatorsSection";
import { useExampleVideoPolling } from "@/lib/hooks/useExampleVideoPolling";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";
import {
  detectTransitions,
  shortError,
  videoLabel,
  type ExampleVideoStatusSnapshot,
} from "@/lib/inspiration/example-video-status";
import type { TrendingFormatView } from "@/lib/inspiration/trending-formats";
import { hasManuallySetNiche } from "@/lib/inspiration/niche-provenance";
import { formatHandle } from "@/lib/platform-display";
import { UserAvatar } from "@/components/ui/UserAvatar";

// ─── Types ──────────────────────────────────────────────────────────────────

interface Niche {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  popularCreatorCount: number;
  trendingFormatCount: number;
}

interface AdminCreator {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  followerCount: number | null;
  isPopular: boolean;
  popularNicheId: string | null;
  // Persisted campaign provenance from the "Assign to campaign…" shortcut
  // (setCreatorPopular's `campaignId` input). Provenance only — popularNicheId
  // (derived from it at assign time) is what actually drives visibility. Null
  // when the creator has no campaign assignment, isPopular is false, or the
  // niche was picked manually instead. The admin UI binds the campaign
  // <select> to this so a successful assignment survives the next render.
  popularCampaignId: string | null;
  // Auto-suggested niche, derived server-side from the campaign this creator is
  // an inspiration source for (InspirationSource → Campaign.nicheId). Only set
  // when `popularNicheId` is null — a manual niche always wins. The dropdown
  // defaults to it so competitor creators land in the right niche automatically.
  derivedNicheId: string | null;
  derivedCampaignId: string | null;
  derivedCampaignName: string | null;
  // Whether `derivedCampaignName` names a COMMUNITY's program or an ordinary
  // campaign. The owner misread this tag himself — "some popular creators have
  // community tags, communities arent the same thing as campaigns" — so the
  // kind is rendered next to the name instead of leaving one blue word to
  // guess at. Null when nothing was derived.
  derivedCampaignKind: "COMMUNITY" | "CAMPAIGN" | null;
  popularRank: number;
  videoCount: number;
  lastScrapedAt: string | null;
  scrapeError: string | null;
  // Provenance — "PLATFORM" rows were auto-created by the connected-account
  // reconciler (lib/inspiration/connected-account-popular-sync.ts) from a
  // creator's own connected social account, not hand-curated by an admin.
  source: "ADMIN" | "PLATFORM";
  // PLATFORM rows only: false once the backing connected account is gone,
  // which forces a promoted row off the page until it reconnects.
  autoActive: boolean;
  // True once an admin REMOVED this row. Permanent: the popularity derivation
  // refuses it and the review queue never suggests it again.
  excludedByAdmin: boolean;
  // True once an admin PROMOTED this row. Since 2026-07-26 this is the only
  // input that makes a creator popular. Mutually exclusive with
  // excludedByAdmin — see prisma/schema.prisma.
  promotedByAdmin: boolean;
  // Denormalized MAX(video viewCount) — context for the decision, and the
  // number the review queue's bar is measured against.
  maxVideoViews: number;
}

/**
 * The review bar, mirrored from lib/inspiration/popular-view-threshold.ts.
 * Display only. It no longer promotes anyone — crossing it just puts a
 * creator in the admin review queue.
 */
const POPULAR_VIEW_THRESHOLD_DISPLAY = 10_000;

/**
 * The SELECTED state of the two niche-chip rows in the niche editor. Exported
 * so the visual harness (`/review/harness/contrast-sev1`) renders the REAL
 * class strings — the editor sits behind a fetch and several clicks, and a
 * copy would drift. Both used to hardcode `text-white` on a token that flips
 * light in Night (1.97:1 / 1.75:1), so an admin could not see which niches
 * were on.
 */
export const NICHE_CHIP_ON = {
  current: "bg-[var(--success-fill)] border-[var(--success-fill)] text-[var(--success-fill-label)]",
  experimental: "bg-[var(--warning-fill)] border-[var(--warning-fill)] text-[var(--warning-fill-label)]",
} as const;

type PopularOverride = "PROMOTE" | "DEMOTE" | "EXCLUDE";

/**
 * The state chip for one row, in plain words.
 *
 * There used to be four states, two of which ("Auto-qualified", "Below bar")
 * described an automatic rule that no longer exists. What is left is what an
 * admin actually did: promoted it, removed it, or neither.
 */
function popularState(c: AdminCreator): {
  label: string;
  title: string;
  className: string;
} {
  if (c.promotedByAdmin && !c.isPopular) {
    // Only reachable for a connected-account row whose account went away —
    // the promotion is intact and resumes on reconnect, so saying "Popular"
    // would be a lie and saying "Not popular" would look like data loss.
    return {
      label: "Paused",
      title:
        "You promoted this creator, but the connected account behind it was disconnected, so it is off the Inspiration page for now. It comes back by itself if the account reconnects.",
      className: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
    };
  }
  if (c.isPopular) {
    return {
      label: "Popular",
      title:
        "You promoted this creator. It shows on the Inspiration page and stays there until you demote or remove it.",
      className: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
    };
  }
  if (c.excludedByAdmin) {
    return {
      label: "Removed",
      title:
        "You removed this creator. It will never be suggested again — promoting it here is the only way back.",
      className: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
    };
  }
  return {
    label: "Not popular",
    title:
      "In the library, but not shown on the Inspiration page. Promote it any time.",
    className: "surface-secondary text-themed/50 border-themed",
  };
}

// The admin Trending Formats view uses the server's TrendingFormatView shape
// directly (re-exported from the trending-formats service). The local alias
// preserves the original prop spelling used elsewhere in this file.
type TrendingFormat = TrendingFormatView;

type SubView = "niches" | "popular" | "review" | "formats" | "all-creators";

/** The subset of the loaded `campaigns` list the campaign <select> needs. */
type JoinableCampaign = { id: string; name: string; nicheName: string | null };
// Name is historical — these are assignable brand masters (niche required),
// not necessarily isJoinable/open.

/**
 * What the campaign <select> should show for one row — persisted wins
 * outright; otherwise fall back to the server-derived campaign IF it's one of
 * the currently-loaded joinable masters (mirrors the niche select's
 * "auto-derived, not yet persisted" treatment at the select below it). A
 * stored OR derived id that isn't actually rendered as an <option> must never
 * be selected — same guarantee the persisted-only version of this check used
 * to make alone, just widened to cover the derived case too.
 */
function campaignSelectState(
  c: Pick<AdminCreator, "popularCampaignId" | "derivedCampaignId">,
  campaigns: JoinableCampaign[],
): { value: string; derived: boolean } {
  if (
    c.popularCampaignId &&
    campaigns.some((cp) => cp.id === c.popularCampaignId)
  ) {
    return { value: c.popularCampaignId, derived: false };
  }
  if (
    c.derivedCampaignId &&
    campaigns.some((cp) => cp.id === c.derivedCampaignId)
  ) {
    return { value: c.derivedCampaignId, derived: true };
  }
  return { value: "", derived: false };
}

/** Why a bulk-assign candidate was skipped instead of assigned. */
type BulkAssignSkipReason =
  | "notPromoted"
  | "manualNiche"
  | "campaignNotJoinable";

/**
 * The bulk "assign all derived campaigns" action, classified: who it will
 * actually assign, and who it leaves alone and why.
 *
 * Scope is deliberately narrow — "every creator where derivedCampaignId is
 * set and popularCampaignId is null" (owner: "auto assign all of them that
 * have a campaign attached alraedy"). A creator without a derived campaign,
 * or one that's already assigned, isn't part of this action at all: there is
 * nothing to do for them, so they are not counted as "skipped" either — that
 * word is reserved for candidates the action actively declined to touch.
 */
function classifyBulkAssignCandidates(
  creators: AdminCreator[],
  campaigns: JoinableCampaign[],
): {
  eligible: { creator: AdminCreator; campaignId: string }[];
  skipped: Record<BulkAssignSkipReason, number>;
} {
  const skipped: Record<BulkAssignSkipReason, number> = {
    notPromoted: 0,
    manualNiche: 0,
    campaignNotJoinable: 0,
  };
  const eligible: { creator: AdminCreator; campaignId: string }[] = [];
  for (const c of creators) {
    if (!c.derivedCampaignId || c.popularCampaignId) continue;
    if (!c.isPopular) {
      // The per-row select is disabled until a creator is promoted —
      // assigning implies "show this creator to that campaign's members",
      // which is meaningless before that. The bulk action must not promote
      // anyone as a side effect, so it just skips.
      skipped.notPromoted++;
      continue;
    }
    // #112: a manually-set niche is preserved by setCreatorPopular
    // (fill-if-null, via the SAME hasManuallySetNiche predicate the
    // single-row assign path now uses), so bulk-assigning here would no
    // longer clobber it — but attaching campaign provenance to a row the
    // admin has already niche-curated by hand is still not something a bulk
    // action should do silently. Leave it for a deliberate per-row pick.
    if (hasManuallySetNiche(c.popularNicheId)) {
      skipped.manualNiche++;
      continue;
    }
    if (!campaigns.some((cp) => cp.id === c.derivedCampaignId)) {
      // Mirrors the select's own coercion (campaignSelectState above): only
      // campaigns the dropdown actually offers (open masters with a niche)
      // are ones the per-row path could ever assign to, so that's the only
      // set the bulk path reuses too.
      skipped.campaignNotJoinable++;
      continue;
    }
    eligible.push({ creator: c, campaignId: c.derivedCampaignId });
  }
  return { eligible, skipped };
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminInspirationTab() {
  const [subView, setSubView] = useState<SubView>("niches");
  const [niches, setNiches] = useState<Niche[]>([]);
  // Count of creators waiting for an approve/reject decision. Owned here (not
  // inside the review view) because the BADGE has to be visible from every
  // sub-view — "notify me in admin page" is the whole point, and a notice you
  // only see once you've navigated to it isn't a notice.
  const [reviewCount, setReviewCount] = useState(0);

  const loadNiches = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/niches");
      if (res.ok) {
        const data = await res.json();
        setNiches(data.niches ?? []);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const loadReviewCount = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/inspiration/popular-review");
      if (!res.ok) return;
      const data = (await res.json()) as { count?: number };
      setReviewCount(data.count ?? 0);
    } catch {
      /* non-fatal — the badge just stays at its last value */
    }
  }, []);

  useEffect(() => {
    loadNiches();
  }, [loadNiches]);

  useEffect(() => {
    loadReviewCount();
  }, [loadReviewCount]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      {/* Public-creator corpus tools — MOVED here from the admin Stats tab
          (owner ask 2026-08-20). Above the switcher rather than as a sixth
          sub-view: the counters describe the whole corpus that every sub-view
          below slices, and "Add Public Creator" belongs to none of them.
          See app/admin/components/AdminPublicCreatorsCard.tsx. */}
      <AdminPublicCreatorsCard />

      {/* Sub-view switcher */}
      <div className="flex flex-wrap gap-1 surface-secondary rounded-xl p-1 w-fit">
        {(
          [
            { id: "niches", label: "Niches", icon: Tags },
            { id: "popular", label: "Popular Creators", icon: Star },
            { id: "review", label: "To review", icon: UserCheck },
            { id: "formats", label: "Trending Formats", icon: TrendingUp },
            { id: "all-creators", label: "All Creators", icon: Users },
          ] as const
        ).map((v) => (
          <button
            key={v.id}
            onClick={() => setSubView(v.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              subView === v.id
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <v.icon className="w-4 h-4 inline mr-1.5" />
            {v.label}
            {/* Count badge. It used to be `bg-[var(--color-warning)]` with
                `text-black`, which is black ink on the LIGHT theme's warning
                token #984608 — a dark brown chosen to be readable AS TEXT on a
                light ground, never to be a plate. Black on it measures 3.21:1,
                which is why the owner reported it "barely visible". It is now
                the same 15%-self-tint plate the rest of the app uses for a
                status token, the exact worst case
                __tests__/design/palette-contrast.test.ts already pins at
                4.96:1 light / 6.38:1 dark. Guarded for this badge specifically
                by __tests__/design/review-badge-contrast.test.ts. */}
            {v.id === "review" && reviewCount > 0 && (
              <span
                className="ml-1.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--color-warning)]"
                aria-label={`${reviewCount} creators waiting for review`}
              >
                {reviewCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {subView === "niches" && (
        <NichesView niches={niches} onChanged={loadNiches} />
      )}
      {subView === "popular" && <PopularCreatorsView niches={niches} />}
      {subView === "review" && (
        <PopularReviewQueueView onCountChange={setReviewCount} />
      )}
      {subView === "formats" && <TrendingFormatsView niches={niches} />}
      {/* Consolidated creators hub — every account in the corpus (connected
          + external), with the refresh/delete tools. Moved here (owner ask
          2026-07-24, then a placement correction 2026-07-25) from a stint on
          the public /inspiration page, which put an admin tool in front of
          Pro users. Self-contained: it owns its own fetch, admin probe, and
          layout, so it's rendered as its own sub-view rather than threaded
          into one of the views above. */}
      {subView === "all-creators" && <AllCreatorsSection />}
    </motion.div>
  );
}

// ─── Niches view ────────────────────────────────────────────────────────────

function NichesView({
  niches,
  onChanged,
}: {
  niches: Niche[];
  onChanged: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const addNiche = async () => {
    if (!newName.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/niches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(typeof data.error === "string" ? data.error : "Failed to add");
        return;
      }
      setNewName("");
      onChanged();
    } finally {
      setAdding(false);
    }
  };

  const renameNiche = async (id: string) => {
    if (!editName.trim()) return;
    setBusyId(id);
    try {
      const res = await fetch("/api/admin/niches", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name: editName.trim() }),
      });
      if (res.ok) {
        setEditingId(null);
        onChanged();
      }
    } finally {
      setBusyId(null);
    }
  };

  const deleteNiche = async (id: string) => {
    if (
      !confirm(
        "Delete this niche? Popular-creator links are cleared and trending-format tags removed.",
      )
    )
      return;
    setBusyId(id);
    try {
      const res = await fetch("/api/admin/niches", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (res.ok) onChanged();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Add */}
      <div className="flex items-center gap-2">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addNiche()}
          placeholder="New niche name (e.g. Fitness)"
          className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
        />
        <button
          onClick={addNiche}
          disabled={adding || !newName.trim()}
          className="flex items-center gap-1 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
        >
          {adding ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Adding" size={16} />
          ) : (
            <Plus className="w-4 h-4" />
          )}
          Add
        </button>
      </div>
      {error && <p className="text-xs text-[var(--color-danger)]">{error}</p>}

      {/* List */}
      {niches.length === 0 ? (
        <p className="text-sm text-themed/40 py-6 text-center">
          No niches yet. Add one above.
        </p>
      ) : (
        <div className="space-y-2">
          {niches.map((n) => (
            <div
              key={n.id}
              className="flex items-center gap-3 surface-card rounded-lg px-3 py-2.5"
            >
              {editingId === n.id ? (
                <>
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && renameNiche(n.id)}
                    className="flex-1 surface-secondary border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    autoFocus
                  />
                  <button
                    onClick={() => renameNiche(n.id)}
                    disabled={busyId === n.id}
                    className="text-[var(--color-success)] hover:text-[color-mix(in_srgb,var(--color-success)_78%,var(--foreground))]"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setEditingId(null)}
                    className="text-themed/40 hover:text-themed"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-sm font-medium text-themed">
                    {n.name}
                  </span>
                  <span className="text-xs text-themed/40">
                    {n.popularCreatorCount} creators · {n.trendingFormatCount}{" "}
                    formats
                  </span>
                  <button
                    onClick={() => {
                      setEditingId(n.id);
                      setEditName(n.name);
                    }}
                    className="text-themed/40 hover:text-[var(--color-primary)]"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => deleteNiche(n.id)}
                    disabled={busyId === n.id}
                    className="text-themed/40 hover:text-[var(--color-danger)]"
                  >
                    {busyId === n.id ? (
                      <RippleLoader variant="inline" hideLabel color="current" label="Deleting" size={16} />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Popular creators view ──────────────────────────────────────────────────

function PopularCreatorsView({ niches }: { niches: Niche[] }) {
  const toast = useToast();
  const [creators, setCreators] = useState<AdminCreator[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rescrapingId, setRescrapingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [showPopularOnly, setShowPopularOnly] = useState(true);

  // Add-creator form state.
  const [addInput, setAddInput] = useState("");
  const [addPlatform, setAddPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE"
  >("INSTAGRAM");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Brand master campaigns with a niche for the "assign to campaign"
  // shortcut. Inspiration assignment is NOT limited to open/joinable
  // campaigns (owner 2026-07-28) — any brand master with a niche qualifies.
  // Communities are already filtered out by GET /api/admin/campaigns.
  // Loaded once; an empty list simply hides the dropdown.
  const [campaigns, setCampaigns] = useState<
    { id: string; name: string; nicheName: string | null }[]
  >([]);

  // Bulk "assign all derived campaigns" — busy flag for the one control, not
  // per-row (it can touch many rows at once, unlike busyId).
  const [bulkAssigning, setBulkAssigning] = useState(false);

  const { eligible: bulkAssignEligible, skipped: bulkAssignSkipped } = useMemo(
    () => classifyBulkAssignCandidates(creators, campaigns),
    [creators, campaigns],
  );

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = q ? `?search=${encodeURIComponent(q)}` : "";
      const res = await fetch(`/api/admin/inspiration/popular${qs}`);
      const data = await readAdminApiResponse<{ creators?: AdminCreator[] }>(
        res,
      );
      setCreators(data?.creators ?? []);
    } catch (err) {
      // Surface the real reason instead of silently leaving an empty list,
      // which used to be indistinguishable from "no creators yet".
      setLoadError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load("");
  }, [load]);

  // Load brand masters once for the assign-to-campaign shortcut. Niche is
  // still required (setCreatorPopular derives visibility from it); isJoinable
  // is NOT — inspiration can target closed brand campaigns too.
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/admin/campaigns");
        if (!res.ok) return;
        const data = (await res.json()) as {
          masters?: {
            id: string;
            name: string;
            isJoinable: boolean;
            niche: { id: string; name: string } | null;
          }[];
        };
        setCampaigns(
          (data.masters ?? [])
            .filter((m) => m.niche)
            .map((m) => ({
              id: m.id,
              name: m.name,
              nicheName: m.niche?.name ?? null,
            })),
        );
      } catch {
        // Non-fatal — the dropdown just stays hidden.
      }
    })();
  }, []);

  // ── Add a new creator (by URL or @handle + platform) ──
  const addCreator = async () => {
    const trimmed = addInput.trim();
    if (!trimmed) {
      setAddError("Paste a URL or @handle first.");
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const looksLikeUrl =
        /^https?:\/\//i.test(trimmed) || /\.(com|net|org)/i.test(trimmed);
      const payload = looksLikeUrl
        ? { url: trimmed, platform: addPlatform }
        : { handle: trimmed, platform: addPlatform };
      const res = await fetch("/api/admin/inspiration", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      // Helper surfaces the server's `{ error }` body verbatim instead of
      // collapsing every non-2xx into a generic "Network error".
      await readAdminApiResponse(res);
      setAddInput("");
      // Refresh the list so the new row shows up with its scrape status.
      await load("");
    } catch (err) {
      setAddError(describeAdminApiError(err));
    } finally {
      setAdding(false);
    }
  };

  // ── Set the niche on an already-popular creator ──
  //
  // Only offered for popular rows (the <select> is disabled otherwise): the
  // niche decides which members see the creator on the Inspiration page, so it
  // is meaningless for a creator that isn't on it. That also removes the old
  // "pick a niche locally, then tick the box to persist it" dance, which was
  // the only reason niche edits used to be held in component state and
  // silently lost if you never ticked the box.
  const setNiche = async (
    creator: AdminCreator,
    popularNicheId: string | null,
  ) => {
    const effectiveNiche = popularNicheId ?? creator.derivedNicheId ?? null;
    if (!effectiveNiche) {
      toast.error("Pick a niche — there is no UGC deal-derived one to fall back on.");
      return;
    }
    setBusyId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId: creator.id,
          isPopular: true,
          popularNicheId: effectiveNiche,
        }),
      });
      await readAdminApiResponse(res);
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id
            ? {
                ...c,
                popularNicheId: effectiveNiche,
                // A hand-picked niche has no campaign backing it, and the
                // server persists popularCampaignId: null for this save —
                // mirror that so the campaign <select> doesn't keep showing a
                // campaign that no longer matches.
                popularCampaignId: null,
              }
            : c,
        ),
      );
    } catch (err) {
      toast.error(
        `Couldn't set the niche for ${formatHandle(creator.username)}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── The three curation decisions: promote / demote / remove ──
  //
  // All three route to POST because they are pure curation: no niche needed,
  // and no view bar involved. The server writes the durable `promotedByAdmin`
  // / `excludedByAdmin` columns the popularity derivation reads, so every one
  // of them survives the next sync and the daily reconcile pass rather than
  // being silently rewritten by them.
  const setOverride = async (
    creator: AdminCreator,
    override: PopularOverride,
  ) => {
    setBusyId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId: creator.id, override }),
      });
      const data = await readAdminApiResponse<{
        creator?: {
          isPopular: boolean;
          promotedByAdmin: boolean;
          excludedByAdmin: boolean;
        };
      }>(res);
      // Mirror the SERVER's resolved state, never an optimistic guess — a
      // PROMOTE on a disconnected connected-account row keeps the stamp but
      // does NOT go live, and only the server knows that.
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id && data?.creator
            ? {
                ...c,
                isPopular: data.creator.isPopular,
                promotedByAdmin: data.creator.promotedByAdmin,
                excludedByAdmin: data.creator.excludedByAdmin,
                // DEMOTE and EXCLUDE both clear niche/campaign/rank
                // server-side — mirror it so a stale assignment doesn't
                // linger in the dropdowns.
                ...(override === "PROMOTE"
                  ? {}
                  : {
                      popularNicheId: null,
                      popularCampaignId: null,
                      popularRank: 0,
                    }),
              }
            : c,
        ),
      );
      toast.success(
        override === "PROMOTE"
          ? `${formatHandle(creator.username)} is now a Popular Creator.`
          : override === "DEMOTE"
            ? `${formatHandle(creator.username)} is no longer popular. It stays in the library — promote it again any time.`
            : `${formatHandle(creator.username)} removed. It won't be suggested for review again.`,
      );
    } catch (err) {
      toast.error(
        `Couldn't update ${formatHandle(creator.username)}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── Assign a creator to a brand campaign (always syncs the niche) ──
  //
  // Pick the campaign and the server sets popularNicheId from it — overwriting
  // any prior niche so the assignment and the niche stay in sync. The campaign
  // itself is persisted too (popularCampaignId) so the dropdown reflects the
  // assignment on the next render.
  // Shared PATCH — the ONE server path both the per-row select and the bulk
  // action (below) use to assign a campaign: setCreatorPopular's `campaignId`
  // input. Returns the resolved niche/campaign so callers can update local
  // state without re-deriving it, and throws on failure so each caller
  // decides how to report that (a toast per row here, an aggregated count in
  // the bulk action).
  const patchCampaignAssignment = useCallback(
    async (
      creator: AdminCreator,
      campaignId: string | null,
    ): Promise<{
      popularNicheId: string | null;
      popularCampaignId: string | null;
    }> => {
      // Clear path: campaignId null keeps them popular under their existing
      // niche (refine requires popularNicheId or campaignId when isPopular).
      // Assign path: campaignId alone — server stamps niche from the campaign.
      const body: {
        creatorId: string;
        isPopular: true;
        campaignId: string | null;
        popularNicheId?: string;
      } = {
        creatorId: creator.id,
        isPopular: true,
        campaignId,
      };
      if (!campaignId) {
        const nicheToKeep =
          creator.popularNicheId ?? creator.derivedNicheId ?? null;
        if (!nicheToKeep) {
          throw new Error(
            "Pick a niche first — clearing the UGC deal still needs one so they stay on Inspiration.",
          );
        }
        body.popularNicheId = nicheToKeep;
      }
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await readAdminApiResponse<{
        creator?: {
          popularNicheId: string | null;
          popularCampaignId?: string | null;
        };
      }>(res);
      return {
        popularNicheId: data?.creator?.popularNicheId ?? creator.popularNicheId,
        // Persist the assignment locally from the server's response (falling
        // back to the campaignId we just sent, in case an older server build
        // doesn't echo it back) — this is the actual fix for the reported
        // bug: previously nothing updated popularCampaignId, so the <select>
        // reset to the placeholder right after the success toast.
        popularCampaignId:
          data?.creator?.popularCampaignId !== undefined
            ? data.creator.popularCampaignId
            : campaignId,
      };
    },
    [],
  );

  const assignToCampaign = async (creator: AdminCreator, campaignId: string) => {
    // Empty select value = clear popularCampaignId ("No campaign"). Previously
    // this early-returned, so the placeholder option was a no-op.
    const nextCampaignId = campaignId || null;
    setBusyId(creator.id);
    try {
      const { popularNicheId, popularCampaignId } =
        await patchCampaignAssignment(creator, nextCampaignId);
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id
            ? { ...c, isPopular: true, popularNicheId, popularCampaignId }
            : c,
        ),
      );
      if (!nextCampaignId) {
        toast.success(
          `${formatHandle(creator.username)} unassigned from UGC deal — still popular under their niche.`,
        );
        return;
      }
      const camp = campaigns.find((x) => x.id === nextCampaignId);
      toast.success(
        `${formatHandle(creator.username)} now inspires ${camp?.name ?? "the UGC deal"}${
          camp?.nicheName ? ` (niche: ${camp.nicheName})` : ""
        }. Its members will see them automatically.`,
      );
    } catch (err) {
      toast.error(
        `Couldn't ${nextCampaignId ? "assign" : "unassign"} ${formatHandle(creator.username)}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── Bulk "assign all derived campaigns" ──
  //
  // Owner's ask, verbatim: "can you auto assign all of them" … "that have a
  // campaign attached alraedy". Reuses patchCampaignAssignment (the exact
  // same setCreatorPopular campaignId path the per-row select uses) for every
  // creator classifyBulkAssignCandidates found eligible, and reports the
  // outcome honestly — including the skip reasons — rather than a silent
  // "done" that may have assigned nothing.
  const bulkAssignDerivedCampaigns = async () => {
    if (bulkAssignEligible.length === 0 || bulkAssigning) return;
    setBulkAssigning(true);
    let assigned = 0;
    const failed: string[] = [];
    try {
      for (const { creator, campaignId } of bulkAssignEligible) {
        try {
          const { popularNicheId, popularCampaignId } =
            await patchCampaignAssignment(creator, campaignId);
          setCreators((prev) =>
            prev.map((c) =>
              c.id === creator.id
                ? { ...c, isPopular: true, popularNicheId, popularCampaignId }
                : c,
            ),
          );
          assigned++;
        } catch (err) {
          failed.push(`${formatHandle(creator.username)} (${describeAdminApiError(err)})`);
        }
      }
    } finally {
      setBulkAssigning(false);
    }

    const skipParts = [
      bulkAssignSkipped.notPromoted > 0
        ? `${bulkAssignSkipped.notPromoted} not promoted`
        : null,
      bulkAssignSkipped.manualNiche > 0
        ? `${bulkAssignSkipped.manualNiche} with a manually-set niche`
        : null,
      bulkAssignSkipped.campaignNotJoinable > 0
        ? `${bulkAssignSkipped.campaignNotJoinable} whose derived UGC deal isn't assignable here`
        : null,
    ].filter((s): s is string => s !== null);
    const skipSummary =
      skipParts.length > 0 ? ` Skipped ${skipParts.join(", ")}.` : "";

    if (failed.length > 0) {
      toast.error(
        `Assigned ${assigned} of ${bulkAssignEligible.length} creators to their derived UGC deal.${skipSummary} ${failed.length} failed: ${failed.join("; ")}`,
      );
      return;
    }
    toast.success(
      `Assigned ${assigned} creator${assigned === 1 ? "" : "s"} to ${assigned === 1 ? "its" : "their"} derived UGC deal.${skipSummary}`,
    );
  };

  // ── Remove a creator (the HARD option) ──
  //
  // Distinct from Demote in exactly one way, and it is the difference the
  // owner asked for: this stamps `excludedByAdmin`, so the creator is not just
  // off the page — it will never be offered in the review queue again either.
  // Confirmed, because it is the irreversible-feeling one; Demote is not,
  // because it isn't. The PublicCreator row and its videos are kept, so a
  // later Promote brings it straight back.
  const removeFromInspiration = async (creator: AdminCreator) => {
    if (
      !confirm(
        `Remove ${formatHandle(creator.username)}?\n\nThey come off the Inspiration page AND stop being suggested for review — permanently, until you promote them by hand.\n\nIf you only want them off the page for now, use Demote instead.`,
      )
    ) {
      return false;
    }
    setRemovingId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId: creator.id }),
      });
      await readAdminApiResponse(res);
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id
            ? {
                ...c,
                isPopular: false,
                popularNicheId: null,
                // Mirrors removeCreatorFromInspiration's server-side clear —
                // no longer popular means no campaign provenance either, so
                // a stale assignment doesn't linger in the campaign <select>.
                popularCampaignId: null,
                popularRank: 0,
                // The removal is a durable admin exclusion for EVERY source
                // as of 2026-07-26, not just PLATFORM rows.
                promotedByAdmin: false,
                excludedByAdmin: true,
              }
            : c,
        ),
      );
      toast.success(
        `Removed ${formatHandle(creator.username)}. They won't be suggested for review again.`,
      );
      return true;
    } catch (err) {
      toast.error(
        `Couldn't remove ${formatHandle(creator.username)}: ${describeAdminApiError(err)}`,
      );
      return false;
    } finally {
      setRemovingId(null);
    }
  };

  // ── Enqueue an async rescrape for a single creator ──
  //
  // The PATCH endpoint enqueues a BullMQ job and returns
  // `{ queued: true, creatorId }`. It does NOT scrape synchronously, so the
  // toast reflects "queued" rather than "synced". The Railway worker logs
  // the actual scrape errors (429s, invalid Graph token, etc.) onto the
  // creator's `scrapeError` field — visible by refreshing the list.
  const rescrape = async (creator: AdminCreator) => {
    setRescrapingId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId: creator.id }),
      });
      await readAdminApiResponse<{ queued?: boolean; creatorId?: string }>(res);
      toast.info(
        `Sync queued for ${formatHandle(creator.username)}. Refresh the list in a couple of minutes to see the result.`,
      );
    } catch (err) {
      toast.error(
        `Sync failed for ${formatHandle(creator.username)}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setRescrapingId(null);
    }
  };

  // NOTE — the "Sync groups" button that used to live here is gone (owner
  // 2026-07-26: "I dont even understand all these actions in the admin
  // dashboard ... or what this means"). It POSTed to
  // /api/admin/inspiration/sync-group-inspiration, which runs
  // `reconcileAllGroupInspirations` — a backfill of the inspiration links
  // between creators who share a master campaign. That reconcile is ALREADY
  // automatic on both ends: worker/index.ts schedules it daily, and
  // /api/campaigns/[id]/accounts (+ .../[accountId]) run it on every account
  // add and remove, which is when the links actually change. The button could
  // therefore only ever make a scheduled job happen a few hours early. The
  // ROUTE is deliberately left in place — it is a useful one-off ops lever
  // via curl and costs nothing sitting there; it just no longer needs a
  // button nobody can explain.

  const formatLastScraped = (iso: string | null): string => {
    if (!iso) return "never scraped";
    const date = new Date(iso);
    const diff = Date.now() - date.getTime();
    if (diff < 60_000) return "just now";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    return `${Math.floor(diff / 86_400_000)}d ago`;
  };

  return (
    <div className="space-y-4">
      {/* Corpus tools — refresh now, plus the advanced repair levers */}
      <CorpusToolsPanel niches={niches} />

      {/* Add creator form — paste any IG/TikTok/YouTube URL or @handle */}
      <div className="surface-card rounded-xl p-4 space-y-2">
        <p className="text-xs uppercase tracking-wider text-themed/40">
          Add a public creator
        </p>
        {/* `flex-wrap` + a min-width on the input: PRE-EXISTING mobile bug,
            not introduced by the curation work — at 390px the un-wrapped row
            pushed "Add & scrape" past the card's right edge, clipping it.
            Caught by the 390px visual pass on the adjacent panel. */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !adding && addCreator()}
            placeholder="Paste a profile URL or type @handle (e.g. https://instagram.com/babblershii or @khaby.lame)"
            className="flex-1 min-w-[12rem] surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            disabled={adding}
          />
          <select
            value={addPlatform}
            onChange={(e) =>
              setAddPlatform(
                e.target.value as "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
              )
            }
            disabled={adding}
            className="surface-secondary border border-themed rounded-lg px-2 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            title="Used when only a bare @handle is entered. URLs override this."
          >
            <option value="INSTAGRAM">Instagram</option>
            <option value="TIKTOK">TikTok</option>
            <option value="YOUTUBE">YouTube</option>
          </select>
          <button
            onClick={addCreator}
            disabled={adding || !addInput.trim()}
            className="flex items-center gap-1 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
          >
            {adding ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Adding" size={16} />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            Add &amp; scrape
          </button>
        </div>
        {addError && (
          <p className="flex items-start gap-1.5 text-xs text-[var(--color-danger)]">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>{addError}</span>
          </p>
        )}
        <p className="text-[11px] text-themed/40">
          The creator does NOT need a Ripple account. Scraping runs in the
          background and may take a couple minutes. Refresh the list to see
          updated status.
        </p>
      </div>

      {/* Search + filter */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && load(search.trim())}
          placeholder="Search existing creators by username…"
          className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
        />
        <button
          onClick={() => load(search.trim())}
          className="bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
        >
          Search
        </button>
        <button
          onClick={() => load("")}
          className="surface-secondary border border-themed text-themed-muted px-3 py-2 rounded-lg text-sm"
          title="Refresh list (e.g. after a scrape finishes)"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
        <label className="flex items-center gap-2 ml-auto text-xs text-themed-muted cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showPopularOnly}
            onChange={(e) => setShowPopularOnly(e.target.checked)}
            className="w-3.5 h-3.5 accent-[var(--color-primary)]"
          />
          Popular only
        </label>
      </div>

      {/* Bulk-assign the campaign Ripple already derived for a creator — the
          owner's "auto assign all of them that have a campaign attached
          alraedy" ask. The eligible count is shown up front (never a
          surprise), and the control is a no-op at zero rather than hidden, so
          it's always clear what would happen. */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-themed surface-secondary px-3 py-2.5">
        <Wand2 className="w-4 h-4 text-[var(--color-primary)] shrink-0" />
        <p className="flex-1 min-w-[220px] text-[11px] leading-relaxed text-themed-muted">
          <span className="font-semibold text-themed">
            {bulkAssignEligible.length}
          </span>{" "}
          promoted creator{bulkAssignEligible.length === 1 ? "" : "s"} already{" "}
          {bulkAssignEligible.length === 1 ? "has" : "have"} a derived UGC deal
          and {bulkAssignEligible.length === 1 ? "isn't" : "aren't"} assigned
          yet.
          {bulkAssignSkipped.notPromoted +
            bulkAssignSkipped.manualNiche +
            bulkAssignSkipped.campaignNotJoinable >
          0
            ? ` (${
                bulkAssignSkipped.notPromoted +
                bulkAssignSkipped.manualNiche +
                bulkAssignSkipped.campaignNotJoinable
              } more have a derived UGC deal but are excluded — not promoted, a manual niche, or the UGC deal isn't currently open.)`
            : ""}
        </p>
        <button
          onClick={bulkAssignDerivedCampaigns}
          disabled={bulkAssignEligible.length === 0 || bulkAssigning}
          title={
            bulkAssignEligible.length === 0
              ? "No promoted creator currently has an unassigned, open derived UGC deal."
              : "Assign every eligible creator to the UGC deal Ripple already derived for them — same as picking it by hand in the UGC deal dropdown."
          }
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {bulkAssigning ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Assigning" size={14} />
          ) : (
            <Wand2 className="h-3.5 w-3.5" />
          )}
          Assign {bulkAssignEligible.length} derived UGC deal
          {bulkAssignEligible.length === 1 ? "" : "s"}
        </button>
      </div>

      {/* What the two removal-ish actions actually do. Spelled out here rather
          than left to hover text: the owner asked for Demote precisely because
          he could not tell what the single existing button would do. */}
      <div className="rounded-lg border border-themed surface-secondary px-3 py-2.5 text-[11px] leading-relaxed text-themed-muted">
        <span className="font-semibold text-themed">Demote</span> takes a
        creator off the Inspiration page but keeps them in your library. You
        can promote them again whenever you like.{" "}
        <span className="font-semibold text-themed">Remove</span> does that{" "}
        <em>and</em> blocks them: they will never appear in{" "}
        <span className="font-semibold text-themed">To review</span> again
        unless you promote them by hand. Nothing here deletes a creator or
        their videos.
      </div>

      {loadError && (
        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load creators: {loadError}
          </span>
          <button
            onClick={() => load(search.trim())}
            className="text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] underline"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="relative flex h-32 items-center justify-center overflow-hidden">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      ) : creators.length === 0 ? (
        <p className="text-sm text-themed/40 py-6 text-center">
          No creators yet. Add one above by URL or @handle.
        </p>
      ) : (() => {
          const visible = showPopularOnly
            ? creators.filter((c) => c.isPopular)
            : creators;
          if (visible.length === 0) {
            return (
              <p className="text-sm text-themed/40 py-6 text-center">
                No popular creators right now. Uncheck &ldquo;Popular only&rdquo; to
                browse all scraped creators, or add one above.
              </p>
            );
          }
          return (
        <div className="space-y-2">
          {visible.map((c) => (
            <div
              key={c.id}
              className="surface-card rounded-lg px-3 py-2.5 space-y-1"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="flex-1 min-w-0 basis-full sm:basis-auto">
                  <span className="text-sm font-medium text-themed">
                    {formatHandle(c.username)}
                  </span>
                  {c.source === "PLATFORM" && (
                    <span
                      className="ml-2 inline-flex items-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                      title="Auto-joined from a creator's own connected social account. (Externally-curated rows have no chip.)"
                    >
                      Connected
                    </span>
                  )}
                  {/* Curation state — what an admin DID, in plain words.
                      Provenance ("Connected") and curation are orthogonal:
                      a connected-account row can be in any curation state. */}
                  {(() => {
                    const s = popularState(c);
                    return (
                      <span
                        className={`ml-2 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${s.className}`}
                        title={s.title}
                      >
                        {s.label}
                      </span>
                    );
                  })()}
                  <span className="ml-2 text-xs text-themed/40">
                    {c.platform} · {c.videoCount} videos ·{" "}
                    <span
                      className="tabular-nums"
                      title={`Best single video's view count. Crossing ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()} is what puts a creator in "To review". It never promotes anyone on its own.`}
                    >
                      {c.maxVideoViews.toLocaleString()} top views
                    </span>{" "}
                    · {formatLastScraped(c.lastScrapedAt)}
                  </span>
                  {/* The blue tag the owner misread. It is NOT the campaign
                      assignment (that's the dropdown on the right) — it is
                      just "who already tracks this creator", and it is very
                      often a COMMUNITY's programme rather than a campaign.
                      So the kind is spelled out and the tag is visually
                      separated from the assignment control. */}
                  {c.derivedCampaignName ? (
                    <span
                      className={`ml-2 inline-flex max-w-full items-center gap-1 truncate rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        c.derivedCampaignKind === "COMMUNITY"
                          ? "border-themed bg-[var(--surface-hover)] text-themed-muted"
                          : "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                      }`}
                      title={
                        c.derivedCampaignKind === "COMMUNITY"
                          ? `Already tracked by the community programme "${c.derivedCampaignName}". A community is not a UGC deal — this does NOT assign the creator to anything. Use the UGC deal dropdown for that.`
                          : `This handle's connected account is attached to open UGC deal "${c.derivedCampaignName}". Auto-assign uses only that attachment — not other UGC deals the same Ripple user joined.`
                      }
                    >
                      {c.derivedCampaignKind === "COMMUNITY"
                        ? "Community"
                        : "UGC Deal"}
                      :&nbsp;{c.derivedCampaignName}
                    </span>
                  ) : null}
                </div>
                {campaigns.length > 0 &&
                  (() => {
                    // Bound to the persisted assignment, falling back to the
                    // server-derived campaign when nothing is persisted yet —
                    // see campaignSelectState's doc comment. Either way, an
                    // id that isn't one of the currently-loaded joinable
                    // master campaigns (e.g. since closed/archived) coerces
                    // to "" so the select never shows an option that isn't
                    // actually rendered.
                    const { value, derived } = campaignSelectState(c, campaigns);
                    return (
                      <select
                        value={value}
                        onChange={(e) => assignToCampaign(c, e.target.value)}
                        // Assigning implies "show this creator to that
                        // campaign's members", which only means anything once
                        // the creator is actually on the page. Promote first.
                        disabled={busyId === c.id || !c.isPopular}
                        title={
                          !c.isPopular
                            ? "Promote this creator first, then assign a UGC deal."
                            : derived
                              ? "UGC Deal auto-derived from this creator's inspiration link — not yet persisted. Pick it (or another) to save the assignment."
                              : "Assign a UGC deal (sets niche from it) or No UGC deal to clear — they stay popular under their niche"
                        }
                        className={`surface-secondary border rounded-lg px-2 py-1.5 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${
                          derived ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]" : "border-themed"
                        }`}
                      >
                        <option value="">No UGC deal</option>
                        {campaigns.map((cp) => (
                          <option key={cp.id} value={cp.id}>
                            {cp.name}
                          </option>
                        ))}
                      </select>
                    );
                  })()}
                <select
                  value={c.popularNicheId ?? ""}
                  onChange={(e) => setNiche(c, e.target.value || null)}
                  disabled={busyId === c.id || !c.isPopular}
                  title={
                    !c.isPopular
                      ? "Promote this creator first: the niche only decides who sees them on the Inspiration page."
                      : !c.popularNicheId && c.derivedNicheId
                        ? "Niche auto-derived from the UGC deal this creator inspires. Pick a niche to override."
                        : undefined
                  }
                  className={`surface-secondary border rounded-lg px-2 py-1.5 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${
                    !c.popularNicheId && c.derivedNicheId
                      ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                      : "border-themed"
                  }`}
                >
                  {/* Empty value = "use the campaign-derived default". Its label
                      reflects that derived niche when one exists, so the admin
                      sees where the creator will land without any manual pick.
                      Selecting a specific niche overrides (manual wins). */}
                  <option value="">
                    {!c.popularNicheId && c.derivedNicheId
                      ? `Auto: ${
                          niches.find((n) => n.id === c.derivedNicheId)?.name ??
                          "UGC deal niche"
                        }`
                      : "No niche"}
                  </option>
                  {niches.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => rescrape(c)}
                  disabled={rescrapingId === c.id}
                  className="text-themed/40 hover:text-[var(--color-primary)] disabled:opacity-40"
                  title="Scrape now (enqueues a background job)"
                >
                  {rescrapingId === c.id ? (
                    <RippleLoader variant="inline" hideLabel color="current" label="Scraping" size={16} />
                  ) : (
                    <RefreshCw className="w-4 h-4" />
                  )}
                </button>
                {/* ── The curation controls ──────────────────────────────
                    Exactly one of these two groups shows per row, and the
                    two removal-ish ones are deliberately built to look
                    different at a glance: Demote is an outlined, neutral
                    button with a down-arrow; Remove is a filled red button
                    with a ban icon. They used to be one button that always
                    did the strong thing.

                    Grouped in their own non-wrapping flex box on purpose: the
                    row is one `flex-wrap` container, so as direct siblings
                    Demote and Remove wrapped INDEPENDENTLY — Remove dropped to
                    its own line under the handle, reading as though it
                    belonged to the creator's name rather than to the action
                    cluster. The two buttons the owner has to tell apart must
                    stay adjacent, so they wrap together or not at all. */}
                <div className="flex items-center gap-2 shrink-0">
                {!c.isPopular && (
                  <button
                    onClick={() => setOverride(c, "PROMOTE")}
                    disabled={busyId === c.id}
                    className="flex items-center gap-1 rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-2.5 py-1 text-xs font-semibold text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] disabled:opacity-40"
                    title={
                      c.excludedByAdmin
                        ? "Put this creator back on the Inspiration page. This also clears the earlier removal."
                        : "Show this creator on the Inspiration page."
                    }
                  >
                    <Star className="w-3.5 h-3.5" />
                    Promote
                  </button>
                )}
                {c.isPopular && (
                  <>
                    <button
                      onClick={() => setOverride(c, "DEMOTE")}
                      disabled={busyId === c.id}
                      className="flex items-center gap-1 rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted hover:border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] hover:text-[var(--color-warning)] disabled:opacity-40"
                      title="Take them off the Inspiration page but keep them in the library. You can promote them again any time."
                    >
                      <ArrowDownCircle className="w-3.5 h-3.5" />
                      Demote
                    </button>
                    <button
                      onClick={() => removeFromInspiration(c)}
                      disabled={removingId === c.id}
                      className="flex items-center gap-1 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-1 text-xs font-semibold text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] disabled:opacity-40"
                      title="Take them off the page AND stop suggesting them for review. Permanent until you promote them by hand."
                    >
                      {removingId === c.id ? (
                        <RippleLoader variant="inline" hideLabel color="current" label="Removing" size={14} />
                      ) : (
                        <Ban className="w-3.5 h-3.5" />
                      )}
                      Remove
                    </button>
                  </>
                )}
                </div>
                {busyId === c.id && (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} className="text-themed/40" />
                )}
              </div>
              {c.scrapeError && (
                <p
                  className="flex items-start gap-1.5 text-[11px] text-[var(--color-danger)] pl-7"
                  title={c.scrapeError}
                >
                  <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
                  <span className="truncate">{c.scrapeError}</span>
                </p>
              )}
            </div>
          ))}
        </div>
          );
        })()}
    </div>
  );
}

// ─── Popular-creator review queue ───────────────────────────────────────────

/** One row of the queue, mirroring PopularReviewCandidate on the server. */
interface ReviewCandidate {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  maxVideoViews: number;
  videoCount: number;
  lastScrapedAt: string | null;
  profileUrl: string | null;
  placeholderHandle: boolean;
  source: "ADMIN" | "PLATFORM";
}

/**
 * The approve/reject queue (owner ruling 2026-07-26: "notify me in admin page
 * and I manually get to reject or approve them to be a popular creator").
 *
 * Rows have to be identifiable BY SIGHT — the owner decides by recognising the
 * account ("that's Sky News", "that's F1, reject") — so every row carries an
 * avatar, the handle, the display name, the platform, the follower count, the
 * view count that triggered the suggestion, and a working profile link. A
 * `ref:`-placeholder handle gets NO link (it 404s) and says so instead.
 */
function PopularReviewQueueView({
  onCountChange,
}: {
  onCountChange: (count: number) => void;
}) {
  const toast = useToast();
  const [candidates, setCandidates] = useState<ReviewCandidate[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/admin/inspiration/popular-review");
      const data = await readAdminApiResponse<{
        count?: number;
        truncated?: boolean;
        candidates?: ReviewCandidate[];
      }>(res);
      setCandidates(data?.candidates ?? []);
      setTruncated(Boolean(data?.truncated));
      onCountChange(data?.count ?? 0);
    } catch (err) {
      setLoadError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Approve = PROMOTE, Reject = EXCLUDE. Both reuse the existing override
   * endpoint rather than inventing a second write path, so a decision made
   * here is byte-identical to the same decision made on the Popular Creators
   * tab, and both survive the reconcile for the same reason.
   */
  const decide = async (c: ReviewCandidate, approve: boolean) => {
    setBusyId(c.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId: c.id,
          override: approve ? "PROMOTE" : "EXCLUDE",
        }),
      });
      await readAdminApiResponse(res);
      // Either decision removes the row from the queue's predicate, so drop it
      // locally instead of refetching the whole list mid-triage.
      setCandidates((prev) => {
        const next = prev.filter((x) => x.id !== c.id);
        onCountChange(next.length);
        return next;
      });
      toast.success(
        approve
          ? `${formatHandle(c.username)} is now a Popular Creator.`
          : `${formatHandle(c.username)} rejected. They won't be suggested again.`,
      );
    } catch (err) {
      toast.error(
        `Couldn't ${approve ? "approve" : "reject"} ${formatHandle(c.username)}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="surface-card rounded-xl p-4 space-y-1">
        <div className="flex items-center gap-2">
          <UserCheck className="w-4 h-4 text-[var(--color-warning)]" />
          <p className="text-xs uppercase tracking-wider text-themed/40">
            Creators to review
          </p>
        </div>
        <p className="text-[11px] leading-relaxed text-themed-muted">
          When a creator in your library gets a video past{" "}
          {POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()} views, they show up
          here for you to approve or reject. Nothing is added to the Inspiration
          page automatically any more.{" "}
          <span className="text-themed">Approve</span> puts them on the page;{" "}
          <span className="text-themed">Reject</span> means you never get asked
          about them again.
        </p>
      </div>

      {loadError && (
        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load the review queue: {loadError}
          </span>
          <button
            onClick={load}
            className="text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] underline"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="relative flex h-32 items-center justify-center overflow-hidden">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      ) : candidates.length === 0 ? (
        // Deliberate empty state, not a broken one. The queue was genuinely
        // empty the day this shipped (everything already over the bar had been
        // grandfathered in), so it has to read as "all caught up" rather than
        // "something failed to load".
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-themed surface-secondary px-6 py-10 text-center">
          <Check className="h-6 w-6 text-[var(--color-success)]" />
          <p className="text-sm font-medium text-themed">Nothing to review</p>
          <p className="max-w-md text-xs leading-relaxed text-themed-muted">
            Every creator over{" "}
            {POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()} views has already
            been approved or rejected. New ones appear here on their own as they
            cross the line. There is nothing to do until then.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {truncated && (
            <p className="text-xs text-themed/40">
              Showing the first {candidates.length}. Decide on these and reload
              for the rest.
            </p>
          )}
          {candidates.map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 surface-card rounded-lg px-3 py-2.5"
            >
              {/* Avatar — the fastest recognition signal there is. UserAvatar,
                  not next/image: these are third-party CDN URLs that expire (so
                  the fallback is load-bearing, not decorative) and next/image
                  would need every social CDN allow-listed. */}
              <UserAvatar
                image={c.profilePicUrl}
                fallback={c.username.slice(0, 2)}
                className="h-10 w-10 shrink-0 rounded-full"
                fallbackClassName="text-[10px] font-semibold uppercase text-themed/40"
              />

              <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {c.profileUrl ? (
                    <a
                      href={c.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))] hover:underline"
                    >
                      {formatHandle(c.username)}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-sm font-medium text-themed">
                      {formatHandle(c.username)}
                    </span>
                  )}
                  {c.displayName && (
                    <span className="truncate text-xs text-themed-muted">
                      {c.displayName}
                    </span>
                  )}
                  <span className="rounded border border-themed px-1.5 py-0.5 text-[10px] font-bold uppercase text-themed/50">
                    {c.platform}
                  </span>
                  {c.source === "PLATFORM" && (
                    <span
                      className="rounded-full border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-primary)]"
                      title="Auto-joined from a creator's own connected social account."
                    >
                      Connected
                    </span>
                  )}
                  {c.placeholderHandle && (
                    <span
                      className="rounded-full border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-warning)]"
                      title="This creator's real handle hasn't been resolved yet, so there's no profile to open. Safe to leave for now — it'll come back with a proper handle once it's fixed."
                    >
                      Handle unresolved
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-themed/40">
                  <span className="tabular-nums">
                    {c.maxVideoViews.toLocaleString()}
                  </span>{" "}
                  top views · {c.videoCount} videos
                  {c.followerCount !== null && (
                    <>
                      {" "}
                      ·{" "}
                      <span className="tabular-nums">
                        {c.followerCount.toLocaleString()}
                      </span>{" "}
                      followers
                    </>
                  )}
                </p>
              </div>

              <button
                onClick={() => decide(c, true)}
                disabled={busyId === c.id}
                className="flex items-center gap-1 rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] disabled:opacity-40"
                title="Add this creator to the Inspiration page."
              >
                {busyId === c.id ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Adding" size={14} />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                Approve
              </button>
              <button
                onClick={() => decide(c, false)}
                disabled={busyId === c.id}
                className="flex items-center gap-1 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] disabled:opacity-40"
                title="Never suggest this creator again."
              >
                <Ban className="h-3.5 w-3.5" />
                Reject
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Trending formats view ──────────────────────────────────────────────────

interface FormatDraft {
  name: string;
  description: string;
  isPublished: boolean;
  currentNicheIds: string[];
  experimentalNicheIds: string[];
  exampleVideoUrls: string;
}

const emptyDraft: FormatDraft = {
  name: "",
  description: "",
  isPublished: false,
  currentNicheIds: [],
  experimentalNicheIds: [],
  exampleVideoUrls: "",
};

function TrendingFormatsView({ niches }: { niches: Niche[] }) {
  // Live snapshot of formats + their example videos. The hook auto-polls
  // every 4s while at least one video is still PENDING, pauses when the tab
  // is hidden, and stops once all videos reach a terminal state.
  //
  // `error` is surfaced (codex audit P1): without it, a failed initial GET
  // would silently leave `formats` empty and the UI would render the
  // "No trending formats yet — create one above." empty state, which is
  // indistinguishable from an actual empty list.
  const { formats, loading, isPolling, error, refetch, applyLocal } =
    useExampleVideoPolling();

  const toast = useToast();
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<FormatDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [busyVideoId, setBusyVideoId] = useState<string | null>(null);

  // ── Toast on PENDING → OK / FAILED transitions ─────────────────────────
  //
  // Compare each new snapshot against the previous one (held in a ref so it
  // doesn't retrigger the effect itself). `seenTerminalIds` de-dupes so a
  // re-render or a re-poll that returns the same terminal row never fires a
  // second toast. The set entry is forgotten when a row's `updatedAt`
  // advances back to PENDING — i.e. the worker is re-fetching it.
  //
  // First snapshot is a special case: seed `seenTerminalIds` with every
  // already-terminal row so opening the admin page doesn't blast a toast
  // for every historic OK/FAILED video.
  const previousSnapshotRef = useRef<readonly ExampleVideoStatusSnapshot[]>([]);
  const seenTerminalIdsRef = useRef<Set<string>>(new Set());
  const hasSeenFirstSnapshotRef = useRef(false);

  useEffect(() => {
    // Skip until the first server response has arrived. While `loading` is
    // true the formats array is still its initial empty value.
    if (loading) return;

    const next: ExampleVideoStatusSnapshot[] = formats.flatMap((f) =>
      f.exampleVideos.map((v) => ({
        id: v.id,
        postUrl: v.postUrl,
        fetchStatus: v.fetchStatus,
        fetchError: v.fetchError,
        updatedAt: v.updatedAt,
      })),
    );

    // On the very first snapshot post-load, mark every already-terminal row
    // as "seen" so we don't toast for historic OK/FAILED videos that have
    // been on the page for hours/days. Subsequent transitions fire normally
    // because they'll have a prior PENDING state to transition FROM.
    if (!hasSeenFirstSnapshotRef.current) {
      for (const v of next) {
        if (v.fetchStatus === "OK" || v.fetchStatus === "FAILED") {
          seenTerminalIdsRef.current.add(v.id);
        }
      }
      hasSeenFirstSnapshotRef.current = true;
      previousSnapshotRef.current = next;
      return;
    }

    // If a row has been re-fetched (status flipped back to PENDING with a
    // newer updatedAt), forget the prior "seen" terminal entry so the new
    // resolution can fire its own toast.
    const previous = previousSnapshotRef.current;
    const previousById = new Map(previous.map((v) => [v.id, v]));
    for (const v of next) {
      if (v.fetchStatus !== "PENDING") continue;
      const before = previousById.get(v.id);
      if (!before) continue;
      if (before.updatedAt !== v.updatedAt) {
        seenTerminalIdsRef.current.delete(v.id);
      }
    }

    const { successes, failures } = detectTransitions(
      previous,
      next,
      seenTerminalIdsRef.current,
    );

    for (const t of successes) {
      toast.success(`Scraped: ${t.label}`);
      seenTerminalIdsRef.current.add(t.id);
    }
    for (const t of failures) {
      toast.error(
        `Failed to scrape ${t.label}: ${shortError(t.fetchError)}`,
      );
      seenTerminalIdsRef.current.add(t.id);
    }

    previousSnapshotRef.current = next;

    // Drop ids for rows that no longer exist (deleted formats) to bound the
    // set size.
    const liveIds = new Set(next.map((v) => v.id));
    for (const id of seenTerminalIdsRef.current) {
      if (!liveIds.has(id)) seenTerminalIdsRef.current.delete(id);
    }
  }, [formats, loading, toast]);

  const startNew = () => {
    setDraft(emptyDraft);
    setEditingId("new");
  };

  const startEdit = (f: TrendingFormat) => {
    setDraft({
      name: f.name,
      description: f.description,
      isPublished: f.isPublished,
      currentNicheIds: f.currentNicheIds,
      experimentalNicheIds: f.experimentalNicheIds,
      exampleVideoUrls: f.exampleVideos.map((v) => v.postUrl).join("\n"),
    });
    setEditingId(f.id);
  };

  const save = async () => {
    if (!draft.name.trim() || !draft.description.trim()) {
      alert("Name and description are required.");
      return;
    }
    setSaving(true);
    try {
      const urls = draft.exampleVideoUrls
        .split(/[\n,]/)
        .map((u) => u.trim())
        .filter(Boolean)
        .map((postUrl) => ({ postUrl }));
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim(),
        isPublished: draft.isPublished,
        currentNicheIds: draft.currentNicheIds,
        experimentalNicheIds: draft.experimentalNicheIds,
        exampleVideoUrls: urls,
      };
      const isNew = editingId === "new";
      const res = await fetch("/api/admin/trending-formats", {
        method: isNew ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isNew ? payload : { id: editingId, ...payload }),
      });
      if (res.ok) {
        setEditingId(null);
        await refetch();
      } else {
        const data = await res.json();
        alert(
          typeof data.error === "string"
            ? data.error
            : "Failed to save format",
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this trending format?")) return;
    const res = await fetch("/api/admin/trending-formats", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res.ok) await refetch();
  };

  // Refetch a single example video. Optimistically flips its status to
  // PENDING locally (so the user sees immediate feedback AND the polling
  // hook resumes if it had stopped), fires a "Refetching ..." toast, then
  // POSTs the refetch endpoint. The eventual OK/FAILED toast is fired by
  // the polling transition detector when the worker finishes.
  //
  // Tricky bit: if the POST fails we need to roll back the optimistic
  // PENDING. Because the rollback brings the original terminal row back,
  // and the transition detector treats PENDING -> OK as a fresh transition,
  // we MUST pre-seed `seenTerminalIdsRef` with the rolled-back id so the
  // next snapshot doesn't fire a phantom "Scraped" toast.
  const refetchVideo = async (formatId: string, videoId: string) => {
    setBusyVideoId(videoId);
    // Capture the URL + original status BEFORE we mutate state.
    const targetFormat = formats.find((f) => f.id === formatId);
    const targetVideo = targetFormat?.exampleVideos.find(
      (v) => v.id === videoId,
    );
    const label = targetVideo ? videoLabel(targetVideo.postUrl) : "video";
    const wasTerminal =
      targetVideo?.fetchStatus === "OK" ||
      targetVideo?.fetchStatus === "FAILED";

    // Optimistic local update — bump updatedAt so detectTransitions can
    // recognise the next OK/FAILED as a fresh transition.
    const optimisticUpdatedAt = new Date().toISOString();
    applyLocal((current) =>
      current.map((f) =>
        f.id !== formatId
          ? f
          : {
              ...f,
              exampleVideos: f.exampleVideos.map((v) =>
                v.id !== videoId
                  ? v
                  : {
                      ...v,
                      fetchStatus: "PENDING",
                      fetchError: null,
                      updatedAt: optimisticUpdatedAt,
                    },
              ),
            },
      ),
    );

    toast.info(`Refetching ${label}…`);

    try {
      const res = await fetch(
        `/api/admin/trending-formats/${formatId}/videos/${videoId}/refetch`,
        { method: "POST" },
      );
      if (!res.ok) {
        // Roll back: re-seed the seen set BEFORE the refetch lands so the
        // returning terminal row doesn't trigger a phantom success toast.
        if (wasTerminal) seenTerminalIdsRef.current.add(videoId);
        await refetch();
        const data = await res.json().catch(() => ({}));
        toast.error(
          typeof data?.error === "string"
            ? `Refetch failed: ${data.error}`
            : "Refetch failed",
        );
      }
    } catch (err) {
      if (wasTerminal) seenTerminalIdsRef.current.add(videoId);
      await refetch();
      toast.error(
        `Refetch failed: ${err instanceof Error ? err.message : "Network error"}`,
      );
    } finally {
      setBusyVideoId(null);
    }
  };

  const toggleNiche = (
    field: "currentNicheIds" | "experimentalNicheIds",
    id: string,
  ) => {
    setDraft((d) => ({
      ...d,
      [field]: d[field].includes(id)
        ? d[field].filter((x) => x !== id)
        : [...d[field], id],
    }));
  };

  if (loading) {
    return (
      <div className="relative flex h-32 items-center justify-center overflow-hidden">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Error banner — surfaces network/load failures so a failed initial
          GET doesn't masquerade as an empty list (codex audit P1). */}
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load trending formats: {error}
          </span>
          <button
            onClick={() => {
              void refetch();
            }}
            className="text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] underline"
          >
            Retry
          </button>
        </div>
      )}

      {editingId === null && (
        <div className="flex items-center gap-3">
          <button
            onClick={startNew}
            className="flex items-center gap-1 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
          >
            <Plus className="w-4 h-4" />
            New Format
          </button>
          {/* Live-poll indicator — visible only while at least one example
              video is still PENDING (polling active). Reassures the admin
              that the page is auto-updating. */}
          {isPolling && (
            <span
              className="flex items-center gap-1.5 text-xs text-[var(--color-success)]"
              title="Auto-refreshing while example videos are scraping"
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--color-success)] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--color-success)]" />
              </span>
              Live
            </span>
          )}
        </div>
      )}

      {/* Editor */}
      {editingId !== null && (
        <div className="surface-card rounded-xl p-4 space-y-3">
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="Format name"
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
          <textarea
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
            placeholder="Description: what the format is and how to use it"
            rows={3}
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />

          {/* Current niches */}
          <div>
            <p className="text-xs uppercase tracking-wider text-themed/40 mb-1.5">
              Working now (current niches)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {niches.map((n) => (
                <button
                  key={n.id}
                  onClick={() => toggleNiche("currentNicheIds", n.id)}
                  className={`rounded-full border px-2.5 py-1 text-xs ${
                    draft.currentNicheIds.includes(n.id)
                      ? "bg-[var(--success-fill)] border-[var(--success-fill)] text-[var(--success-fill-label)]"
                      : "surface-secondary border-themed text-themed-muted"
                  }`}
                >
                  {n.name}
                </button>
              ))}
            </div>
          </div>

          {/* Experimental niches */}
          <div>
            <p className="text-xs uppercase tracking-wider text-themed/40 mb-1.5">
              Experimental niches
            </p>
            <div className="flex flex-wrap gap-1.5">
              {niches.map((n) => (
                <button
                  key={n.id}
                  onClick={() => toggleNiche("experimentalNicheIds", n.id)}
                  className={`rounded-full border px-2.5 py-1 text-xs ${
                    draft.experimentalNicheIds.includes(n.id)
                      ? "bg-[var(--warning-fill)] border-[var(--warning-fill)] text-[var(--warning-fill-label)]"
                      : "surface-secondary border-themed text-themed-muted"
                  }`}
                >
                  {n.name}
                </button>
              ))}
            </div>
          </div>

          <textarea
            value={draft.exampleVideoUrls}
            onChange={(e) =>
              setDraft({ ...draft, exampleVideoUrls: e.target.value })
            }
            placeholder="Example video URLs, one TikTok/Instagram link per line"
            rows={3}
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />

          <label className="flex items-center gap-2 text-sm text-themed">
            <input
              type="checkbox"
              checked={draft.isPublished}
              onChange={(e) =>
                setDraft({ ...draft, isPublished: e.target.checked })
              }
              className="w-4 h-4 accent-[var(--color-primary)]"
            />
            Published (visible on the Inspiration page)
          </label>

          <div className="flex items-center gap-2">
            <button
              onClick={save}
              disabled={saving}
              className="flex items-center gap-1 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
            >
              {saving ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Saving" size={16} />
              ) : (
                <Save className="w-4 h-4" />
              )}
              Save
            </button>
            <button
              onClick={() => setEditingId(null)}
              className="text-themed/50 hover:text-themed px-3 py-2 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* List */}
      {formats.length === 0 && editingId === null && !error ? (
        <p className="text-sm text-themed/40 py-6 text-center">
          No trending formats yet. Create one above.
        </p>
      ) : (
        <div className="space-y-2">
          {formats.map((f) => (
            <div key={f.id} className="surface-card rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <span className="text-sm font-medium text-themed">
                    {f.name}
                  </span>
                  {f.autoGenerated && (
                    <span
                      className="ml-2 inline-flex items-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                      title="Auto-published by the format-discovery worker. Review before keeping."
                    >
                      Auto
                    </span>
                  )}
                  <span
                    className={`ml-2 text-xs ${
                      f.isPublished ? "text-[var(--color-success)]" : "text-themed/40"
                    }`}
                  >
                    {f.isPublished ? "Published" : "Draft"}
                  </span>
                </div>
                <button
                  onClick={() => startEdit(f)}
                  className="text-themed/40 hover:text-[var(--color-primary)]"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => remove(f.id)}
                  className="text-themed/40 hover:text-[var(--color-danger)]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              {f.exampleVideos.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {f.exampleVideos.map((v) => (
                    <span
                      key={v.id}
                      className="flex items-center gap-1.5 text-[11px] surface-secondary rounded-full px-2 py-1"
                    >
                      <span
                        className={
                          v.fetchStatus === "OK"
                            ? "text-[var(--color-success)]"
                            : v.fetchStatus === "FAILED"
                              ? "text-[var(--color-danger)]"
                              : "text-[var(--color-warning)]"
                        }
                      >
                        {v.fetchStatus}
                      </span>
                      <span
                        className="text-themed/50 max-w-[160px] truncate"
                        title={v.fetchError ?? v.postUrl}
                      >
                        {v.postUrl}
                      </span>
                      <button
                        onClick={() => refetchVideo(f.id, v.id)}
                        disabled={busyVideoId === v.id}
                        className="text-themed/40 hover:text-[var(--color-primary)]"
                        title="Refetch metadata"
                      >
                        {busyVideoId === v.id ? (
                          <RippleLoader variant="inline" hideLabel color="current" label="Refreshing" size={12} />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
// ─── Corpus tools panel ─────────────────────────────────────────────────────
/**
 * Manual levers over the Inspiration corpus.
 *
 * ─── What was here before, and why most of it went ─────────────────────────
 *
 * Owner, 2026-07-26: "I dont even understand all these actions in the admin
 * dashboard ... or what this means, make this whole system simpler." There
 * were FOUR buttons under a caption that began "Both tools are rate-limited"
 * — the caption had not been updated in two features and was describing a
 * panel that no longer existed.
 *
 * Each button was checked against `origin/main` for whether an automatic
 * process already covers its work. Only one was genuinely covered:
 *
 *   REMOVED — "Bulk enrich popular-creator videos" (+ its "All niches"
 *     select). worker/popular-creator-enrich.ts is a REPEATABLE job that polls
 *     every 15 minutes for un-enriched PublicCreatorVideo rows belonging to
 *     popular creators and runs the transcribe → hook → classify → embed
 *     pipeline over them. The button enqueued one extra tick of exactly that
 *     poll. Nothing is lost by deleting it: the backlog drains on its own, and
 *     a click could only ever save fifteen minutes. (The ROUTE is untouched —
 *     see below.)
 *
 *   KEPT — "Sync popular creators now", relabelled "Fetch new videos now".
 *     worker/popular-creator-daily-sync.ts ticks every 24 HOURS, which is a
 *     long time to wait after curating a batch of creators, and this is the
 *     only whole-corpus lever there is (the per-row refresh button does one
 *     creator). Automatic, but not immediate — so it stays.
 *
 *   KEPT — "Backfill missing mediaUrls" and "Seed Trend index from popular
 *     creators", moved behind an "Advanced" disclosure. NEITHER is covered by
 *     any automatic process on main today: there is no cron that re-scrapes
 *     mediaUrl=null rows, and trend seeding from popular creators is manual
 *     and niche-scoped by design. They are genuine one-off repair/ops tools,
 *     so they are kept — just not in the owner's face, and relabelled in
 *     plain language.
 *
 * NOTE ON COORDINATION: two concurrent branches were in flight — one making
 * enrichment automatic on every scrape, one restricting Trending Now to
 * popular creators. Nothing here was deleted on the strength of either: the
 * enrichment removal above rests only on the 15-minute repeatable poll
 * (worker/popular-creator-enrich.ts, ENRICH_INTERVAL_MS) that was already on
 * main independently.
 *
 * The enrichment branch has since MERGED (#1103, "automatic two-phase
 * enrichment on scrape, from any source"), which only strengthens that
 * removal — enrichment now happens on every scrape from any source, so the
 * button's backlog is drained from both ends.
 *
 * The Trending-Now branch has NOT merged, which is exactly why "Seed Trend
 * index from popular creators" is still here. When it lands, that button
 * becomes redundant (its ingest reads popular creators' own videos hourly at
 * zero provider cost) and should be deleted then — not before.
 *
 * Every removed BUTTON leaves its API route in place
 * (/api/admin/inspiration/bulk-enrich-creators, .../sync-group-inspiration).
 * They are admin-gated, rate-limited, and reachable by curl if ever needed;
 * deleting them would break their existing route tests for no gain.
 */
function CorpusToolsPanel({ niches }: { niches: Niche[] }) {
  const toast = useToast();
  const [seedNicheId, setSeedNicheId] = useState<string>("");
  const [seeding, setSeeding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [lastSeed, setLastSeed] = useState<{ seeded: number; skipped: number } | null>(
    null,
  );
  const [lastBackfill, setLastBackfill] = useState<
    { candidatePool: number; queuedAt: string } | null
  >(null);

  const runSyncPopular = async () => {
    setSyncing(true);
    try {
      const res = await fetch(
        "/api/admin/inspiration/sync-popular-creators",
        { method: "POST" },
      );
      const data = (await res.json()) as {
        queued?: boolean;
        scope?: string;
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || `Failed (HTTP ${res.status})`);
        return;
      }
      setLastSync(new Date().toLocaleTimeString());
      toast.success(
        "Started. New videos will appear over the next couple of minutes.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setSyncing(false);
    }
  };

  const runBackfillMediaUrls = async () => {
    setBackfilling(true);
    try {
      const res = await fetch(
        "/api/admin/inspiration/backfill-mediaurls",
        { method: "POST" },
      );
      const data = (await res.json()) as {
        queued?: boolean;
        candidatePool?: number;
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || `Failed (HTTP ${res.status})`);
        return;
      }
      setLastBackfill({
        candidatePool: data.candidatePool ?? 0,
        queuedAt: new Date().toLocaleTimeString(),
      });
      const pool = data.candidatePool ?? 0;
      if (pool === 0) {
        toast.info("Nothing to repair: every video already has a playable file.");
      } else {
        toast.success(
          `Repairing up to 50 of ${pool} videos (takes about two minutes).`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setBackfilling(false);
    }
  };

  const runSeed = async () => {
    if (!seedNicheId) {
      toast.error("Pick a niche first.");
      return;
    }
    setSeeding(true);
    try {
      const res = await fetch(
        `/api/admin/inspiration/seed-trend-from-creators?nicheId=${encodeURIComponent(seedNicheId)}`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        seeded?: number;
        skipped?: number;
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || `Failed (HTTP ${res.status})`);
        return;
      }
      const seeded = data.seeded ?? 0;
      const skipped = data.skipped ?? 0;
      setLastSeed({ seeded, skipped });
      toast.success(
        `Added ${seeded} videos to search${skipped ? ` (${skipped} already there)` : ""}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="surface-card rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
        <p className="text-xs uppercase tracking-wider text-themed/40">
          Manual tools
        </p>
      </div>

      {/* The one button worth having in front of you. */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={runSyncPopular}
          disabled={syncing}
          className="flex items-center gap-1.5 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium"
          title="Check every popular creator for videos they've posted since the last check."
        >
          {syncing ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Syncing" size={16} />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
          Fetch new videos now
        </button>
        {lastSync && !syncing && (
          <span className="text-xs text-themed/60">Started at {lastSync}.</span>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-themed/40">
        This happens by itself once a day. The button just makes it happen now,
        which is worth it right after you add or approve creators. You can only
        press it once a minute. Everything else (transcribing new videos,
        keeping view counts fresh) is fully automatic and has no button.
      </p>

      {/* Rarely-needed repair tools, out of the way but not hidden. */}
      <button
        type="button"
        onClick={() => setShowAdvanced((v) => !v)}
        className="flex items-center gap-1 text-[11px] font-medium text-themed/40 hover:text-themed-muted"
        aria-expanded={showAdvanced}
      >
        {showAdvanced ? (
          <ChevronDown className="h-3 w-3" />
        ) : (
          <ChevronRight className="h-3 w-3" />
        )}
        Advanced repair tools
      </button>

      {showAdvanced && (
        <div className="space-y-3 rounded-lg border border-themed surface-secondary p-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={runBackfillMediaUrls}
                disabled={backfilling}
                className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:text-[var(--color-primary)] disabled:opacity-50"
              >
                {backfilling ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Backfilling" size={16} />
                ) : (
                  <Wand2 className="w-4 h-4" />
                )}
                Repair videos that won&apos;t play
              </button>
              {lastBackfill && !backfilling && (
                <span className="text-xs text-themed/60">
                  Started {lastBackfill.queuedAt} · {lastBackfill.candidatePool}{" "}
                  needed repair.
                </span>
              )}
            </div>
            <p className="text-[11px] text-themed/40">
              Some scraped videos lose their playable file link. This re-fetches
              them; the ones whose posts were deleted get marked so we stop
              retrying. Nothing else runs this automatically.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={seedNicheId}
                onChange={(e) => setSeedNicheId(e.target.value)}
                disabled={seeding}
                className="surface-card border border-themed rounded-lg px-2 py-2 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
              >
                <option value="">Pick a niche</option>
                {niches.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
              <button
                onClick={runSeed}
                disabled={seeding || !seedNicheId}
                className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed hover:border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] hover:text-[var(--color-success)] disabled:opacity-50"
              >
                {seeding ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Seeding" size={16} />
                ) : (
                  <Database className="w-4 h-4" />
                )}
                Add these creators&apos; videos to search
              </button>
              {lastSeed && !seeding && (
                <span className="text-xs text-themed/60">
                  Added {lastSeed.seeded}
                  {lastSeed.skipped ? ` · ${lastSeed.skipped} already there` : ""}.
                </span>
              )}
            </div>
            <p className="text-[11px] text-themed/40">
              Copies a niche&apos;s popular-creator videos into the searchable
              trends index, so the AI assistant can quote them. Safe to run
              again: duplicates are skipped.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
