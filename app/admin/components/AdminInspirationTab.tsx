"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import {
  Tags,
  Star,
  TrendingUp,
  Users,
  Plus,
  Trash2,
  Loader2,
  RefreshCw,
  Save,
  Pencil,
  X,
  Check,
  AlertCircle,
  Sparkles,
  Database,
  Wand2,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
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
  popularRank: number;
  videoCount: number;
  lastScrapedAt: string | null;
  scrapeError: string | null;
  // Provenance — "PLATFORM" rows were auto-created by the connected-account
  // reconciler (lib/inspiration/connected-account-popular-sync.ts) from a
  // creator's own connected social account, not hand-curated by an admin.
  source: "ADMIN" | "PLATFORM";
  // True once an admin has explicitly un-popularized this row — the
  // reconciler, the sync-time derivation and the daily popularity reconcile
  // all permanently respect it, so the creator never resurfaces on its own.
  // Source-agnostic as of 2026-07-26 (it used to be stamped for PLATFORM rows
  // only).
  excludedByAdmin: boolean;
  // The positive twin: true once an admin manually promoted this row, which
  // OVERRIDES the >=10k view threshold. Mutually exclusive with
  // excludedByAdmin — see prisma/schema.prisma.
  promotedByAdmin: boolean;
  // Denormalized MAX(video viewCount) — the number the threshold is judged
  // against. Rendered so the admin can see WHY a row is (or isn't)
  // auto-qualified before overriding it.
  maxVideoViews: number;
}

/**
 * The >=10k popular-creators bar, mirrored from
 * lib/inspiration/popular-view-threshold.ts. Display only — every actual
 * decision is made server-side by deriveAutoIsPopular; this drives the
 * "Auto-qualified" vs "Below bar" chip copy so the admin can see which rows
 * genuinely need a manual override.
 */
const POPULAR_VIEW_THRESHOLD_DISPLAY = 10_000;

type PopularOverride = "PROMOTE" | "EXCLUDE" | "AUTO";

/**
 * The four visibly-distinct states a row can be in. Auto-qualified, manually
 * promoted and admin-excluded are three genuinely different things and the
 * old UI collapsed all of them into one checkbox — an admin could not tell
 * whether a popular creator was popular because it cleared the bar or because
 * someone had promoted it, nor whether a non-popular one was merely below the
 * bar or deliberately excluded.
 */
function popularState(c: AdminCreator): {
  label: string;
  title: string;
  className: string;
} {
  if (c.promotedByAdmin) {
    return {
      label: "Manual",
      title: `Manually promoted by an admin — overrides the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view requirement. Survives every sync; use "Auto" to hand it back to the threshold.`,
      className:
        "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  if (c.excludedByAdmin) {
    return {
      label: "Excluded",
      title:
        "Removed from Popular by an admin. Permanent — never re-promotes on view count alone.",
      className: "bg-red-500/15 text-red-400 border-red-500/30",
    };
  }
  if (c.isPopular) {
    return {
      label: "Auto-qualified",
      title: `Best video has ${c.maxVideoViews.toLocaleString()} views — at or over the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view bar, so it promoted automatically.`,
      className: "bg-green-500/15 text-green-400 border-green-500/30",
    };
  }
  return {
    label: "Below bar",
    title: `Best video has ${c.maxVideoViews.toLocaleString()} views — under the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view bar. Use Promote to override.`,
    className: "surface-secondary text-themed/50 border-themed",
  };
}

// The admin Trending Formats view uses the server's TrendingFormatView shape
// directly (re-exported from the trending-formats service). The local alias
// preserves the original prop spelling used elsewhere in this file.
type TrendingFormat = TrendingFormatView;

type SubView = "niches" | "popular" | "formats" | "all-creators";

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminInspirationTab() {
  const [subView, setSubView] = useState<SubView>("niches");
  const [niches, setNiches] = useState<Niche[]>([]);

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

  useEffect(() => {
    loadNiches();
  }, [loadNiches]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      {/* Sub-view switcher */}
      <div className="flex gap-1 surface-secondary rounded-xl p-1 w-fit">
        {(
          [
            { id: "niches", label: "Niches", icon: Tags },
            { id: "popular", label: "Popular Creators", icon: Star },
            { id: "formats", label: "Trending Formats", icon: TrendingUp },
            { id: "all-creators", label: "All Creators", icon: Users },
          ] as const
        ).map((v) => (
          <button
            key={v.id}
            onClick={() => setSubView(v.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              subView === v.id
                ? "bg-blue-600/20 text-blue-400"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <v.icon className="w-4 h-4 inline mr-1.5" />
            {v.label}
          </button>
        ))}
      </div>

      {subView === "niches" && (
        <NichesView niches={niches} onChanged={loadNiches} />
      )}
      {subView === "popular" && <PopularCreatorsView niches={niches} />}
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
          className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
        />
        <button
          onClick={addNiche}
          disabled={adding || !newName.trim()}
          className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
        >
          {adding ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Plus className="w-4 h-4" />
          )}
          Add
        </button>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}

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
                    className="flex-1 surface-secondary border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
                    autoFocus
                  />
                  <button
                    onClick={() => renameNiche(n.id)}
                    disabled={busyId === n.id}
                    className="text-emerald-400 hover:text-emerald-300"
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
                    className="text-themed/40 hover:text-blue-400"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => deleteNiche(n.id)}
                    disabled={busyId === n.id}
                    className="text-themed/40 hover:text-red-400"
                  >
                    {busyId === n.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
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
  const [syncingGroups, setSyncingGroups] = useState(false);
  const [showPopularOnly, setShowPopularOnly] = useState(true);

  // Add-creator form state.
  const [addInput, setAddInput] = useState("");
  const [addPlatform, setAddPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE"
  >("INSTAGRAM");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Open campaigns (masters with a niche) for the "assign to campaign"
  // shortcut. Loaded once; an empty list simply hides the dropdown.
  const [campaigns, setCampaigns] = useState<
    { id: string; name: string; nicheName: string | null }[]
  >([]);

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

  // Load open campaigns once for the assign-to-campaign shortcut. Only OPEN
  // masters that HAVE a niche qualify — the shortcut derives the niche from the
  // campaign, so a niche-less one can't be used.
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
            .filter((m) => m.isJoinable && m.niche)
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

  // ── Update popular flag / niche / rank for an existing creator ──
  const update = async (
    creator: AdminCreator,
    patch: { isPopular?: boolean; popularNicheId?: string | null },
  ) => {
    const isPopular = patch.isPopular ?? creator.isPopular;
    // The niche the admin has explicitly set/picked (manual override).
    const manualNiche =
      patch.popularNicheId !== undefined
        ? patch.popularNicheId
        : creator.popularNicheId;
    // Fall back to the campaign-derived niche when none is set manually — the
    // dropdown defaults to it, so marking a tracked creator popular "just
    // works" without the admin re-picking a niche the campaign already implies.
    const effectiveNiche = manualNiche ?? creator.derivedNicheId ?? null;

    // Niche-only updates (toggling the dropdown without flipping isPopular)
    // are stored locally — no API call needed since the row isn't surfaced
    // to users yet. This lets the admin pick a niche FIRST, then check the
    // box. Without this, the dropdown is gated behind isPopular and the
    // checkbox is gated behind the niche being set → deadlock.
    if (patch.isPopular === undefined && patch.popularNicheId !== undefined) {
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id
            ? {
                ...c,
                popularNicheId: manualNiche,
                // A hand-picked niche has no campaign backing it — clear the
                // stale campaign assignment so the "Assign to campaign…"
                // dropdown doesn't keep showing a campaign that no longer
                // matches. Matches the server: any future save through this
                // niche never re-sends campaignId, so it always persists null.
                popularCampaignId: null,
              }
            : c,
        ),
      );
      return;
    }

    // Unchecking removes from the popular list (durable DELETE — same as trash).
    if (patch.isPopular === false && creator.isPopular) {
      const removed = await removeFromInspiration(creator, { skipConfirm: true });
      if (!removed) {
        // Revert checkbox — removal failed.
        setCreators((prev) =>
          prev.map((c) =>
            c.id === creator.id ? { ...c, isPopular: true } : c,
          ),
        );
      }
      return;
    }

    // Checking the box requires a niche — manual OR campaign-derived. Guidance,
    // not a hard block.
    if (isPopular && !effectiveNiche) {
      alert("Pick a niche before marking a creator as popular.");
      return;
    }
    setBusyId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId: creator.id,
          isPopular,
          // Persist the effective niche (manual override, else the
          // campaign-derived default) so re-checking never forces a re-pick.
          popularNicheId: effectiveNiche,
        }),
      });
      if (res.ok) {
        setCreators((prev) =>
          prev.map((c) =>
            c.id === creator.id
              ? {
                  ...c,
                  isPopular,
                  popularNicheId: isPopular ? effectiveNiche : null,
                  // This save never sends campaignId, so the server always
                  // persists popularCampaignId: null here — mirror it locally
                  // so a stale campaign assignment doesn't linger in state.
                  popularCampaignId: null,
                  popularRank: isPopular ? c.popularRank : 0,
                  // setCreatorPopular now stamps the durable override flags
                  // too (checking the box IS a manual promotion, and it has
                  // to be recorded as one or the next reconcile would demote
                  // a below-the-bar creator). Mirror them so the state chip
                  // is correct without a refetch.
                  promotedByAdmin: isPopular,
                  excludedByAdmin: !isPopular,
                }
              : c,
          ),
        );
      }
    } finally {
      setBusyId(null);
    }
  };

  // ── Manual popular override: promote / exclude / hand back to auto ──
  //
  // The owner's explicit ask (2026-07-26): "Also allow me to just promote
  // someone to popular creator. I just add a button there that overrides the
  // 10k requirement."
  //
  // Routes to POST (not PATCH) because this is the pure popularity override:
  // no niche required, and the >=10k view bar does not apply. The server
  // writes the durable `promotedByAdmin` / `excludedByAdmin` columns that the
  // popularity derivation reads, so the change survives the next sync and the
  // daily reconcile pass rather than being silently rewritten by them.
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
      // Mirror the SERVER's resolved state, never an optimistic guess — the
      // AUTO branch in particular decides isPopular from the view threshold,
      // so the client cannot know the outcome ahead of the response.
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id && data?.creator
            ? {
                ...c,
                isPopular: data.creator.isPopular,
                promotedByAdmin: data.creator.promotedByAdmin,
                excludedByAdmin: data.creator.excludedByAdmin,
                // EXCLUDE clears niche/campaign/rank server-side (same
                // invariant as removeCreatorFromInspiration) — mirror it so a
                // stale assignment doesn't linger in the dropdowns.
                ...(override === "EXCLUDE"
                  ? {
                      popularNicheId: null,
                      popularCampaignId: null,
                      popularRank: 0,
                    }
                  : {}),
              }
            : c,
        ),
      );
      toast.success(
        override === "PROMOTE"
          ? `@${creator.username} promoted to Popular (view requirement overridden).`
          : override === "EXCLUDE"
            ? `@${creator.username} removed from Popular. It won't re-promote on views alone.`
            : `@${creator.username} handed back to the automatic ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view rule — now ${
                data?.creator?.isPopular ? "popular" : "not popular"
              }.`,
      );
    } catch (err) {
      toast.error(
        `Couldn't update @${creator.username}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── Assign a creator to an OPEN campaign (derives + sets the niche) ──
  //
  // A shortcut for the niche dropdown: pick the campaign and the server sets
  // popularNicheId from it. The campaign's members inherit that niche when they
  // connect, so they surface this creator automatically. The campaign itself
  // is persisted too (popularCampaignId, provenance only) so the dropdown
  // reflects the assignment on the next render instead of resetting to the
  // placeholder right after the success toast.
  const assignToCampaign = async (creator: AdminCreator, campaignId: string) => {
    if (!campaignId) return;
    setBusyId(creator.id);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId: creator.id,
          isPopular: true,
          campaignId,
        }),
      });
      const data = await readAdminApiResponse<{
        creator?: {
          popularNicheId: string | null;
          popularCampaignId?: string | null;
        };
      }>(res);
      const popularNicheId =
        data?.creator?.popularNicheId ?? creator.popularNicheId;
      // Persist the assignment locally from the server's response (falling
      // back to the campaignId we just sent, in case an older server build
      // doesn't echo it back) — this is the actual fix for the reported bug:
      // previously nothing updated popularCampaignId, so the <select> reset
      // to the placeholder right after the success toast.
      const popularCampaignId =
        data?.creator?.popularCampaignId ?? campaignId;
      setCreators((prev) =>
        prev.map((c) =>
          c.id === creator.id
            ? { ...c, isPopular: true, popularNicheId, popularCampaignId }
            : c,
        ),
      );
      const camp = campaigns.find((x) => x.id === campaignId);
      toast.success(
        `@${creator.username} now inspires ${camp?.name ?? "the campaign"}${
          camp?.nicheName ? ` (niche: ${camp.nicheName})` : ""
        }. Its members will see them automatically.`,
      );
    } catch (err) {
      toast.error(
        `Couldn't assign @${creator.username}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  // ── Remove a creator from the inspiration list ──
  //
  // Clears isPopular (durable — the daily sync only scrapes isPopular
  // creators, so it won't re-add them). The PublicCreator row + videos are
  // kept, so re-adding later is one checkbox click. We update local state
  // immutably to reflect the removal without a full refetch.
  const removeFromInspiration = async (
    creator: AdminCreator,
    opts?: { skipConfirm?: boolean },
  ) => {
    if (
      !opts?.skipConfirm &&
      !confirm(
        `Remove @${creator.username} from the popular creators list? They'll no longer show on the Inspiration page. (Their scraped videos are kept, so you can re-add them anytime.)`,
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
      if (!opts?.skipConfirm) {
        toast.success(`Removed @${creator.username} from the inspiration list.`);
      }
      return true;
    } catch (err) {
      toast.error(
        `Couldn't remove @${creator.username}: ${describeAdminApiError(err)}`,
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
        `Sync queued for @${creator.username}. Refresh the list in a couple of minutes to see the result.`,
      );
    } catch (err) {
      toast.error(
        `Sync failed for @${creator.username}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setRescrapingId(null);
    }
  };


  const syncGroupInspiration = async () => {
    setSyncingGroups(true);
    try {
      const res = await fetch(
        "/api/admin/inspiration/sync-group-inspiration",
        { method: "POST" },
      );
      const data = await readAdminApiResponse<{
        groupsScanned?: number;
        syncsRun?: number;
      }>(res);
      toast.success(
        `Synced ${data?.groupsScanned ?? 0} campaign group(s) (${data?.syncsRun ?? 0} member syncs). Refreshing list…`,
      );
      await load(search.trim());
    } catch (err) {
      toast.error(
        `Group inspiration sync failed: ${describeAdminApiError(err)}`,
      );
    } finally {
      setSyncingGroups(false);
    }
  };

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
      {/* Corpus tools — bulk enrich + seed TrendVideo from popular creators */}
      <CorpusToolsPanel niches={niches} />

      {/* Add creator form — paste any IG/TikTok/YouTube URL or @handle */}
      <div className="surface-card rounded-xl p-4 space-y-2">
        <p className="text-xs uppercase tracking-wider text-themed/40">
          Add a public creator
        </p>
        <div className="flex items-center gap-2">
          <input
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !adding && addCreator()}
            placeholder="Paste a profile URL or type @handle (e.g. https://instagram.com/babblershii or @khaby.lame)"
            className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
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
            className="surface-secondary border border-themed rounded-lg px-2 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
            title="Used when only a bare @handle is entered. URLs override this."
          >
            <option value="INSTAGRAM">Instagram</option>
            <option value="TIKTOK">TikTok</option>
            <option value="YOUTUBE">YouTube</option>
          </select>
          <button
            onClick={addCreator}
            disabled={adding || !addInput.trim()}
            className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
          >
            {adding ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            Add &amp; scrape
          </button>
        </div>
        {addError && (
          <p className="flex items-start gap-1.5 text-xs text-red-400">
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
          className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
        />
        <button
          onClick={() => load(search.trim())}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-medium"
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
        <button
          onClick={syncGroupInspiration}
          disabled={syncingGroups}
          className="flex items-center gap-1.5 surface-secondary border border-themed text-themed-muted hover:text-blue-400 px-3 py-2 rounded-lg text-sm disabled:opacity-50"
          title="Backfill inspiration links for creators in the same master campaign group"
        >
          {syncingGroups ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Database className="w-4 h-4" />
          )}
          Sync groups
        </button>
        <label className="flex items-center gap-2 ml-auto text-xs text-themed-muted cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showPopularOnly}
            onChange={(e) => setShowPopularOnly(e.target.checked)}
            className="w-3.5 h-3.5 accent-blue-600"
          />
          Popular only
        </label>
      </div>

      {loadError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load creators: {loadError}
          </span>
          <button
            onClick={() => load(search.trim())}
            className="text-red-300 hover:text-red-200 underline"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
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
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={c.isPopular}
                  onChange={(e) =>
                    update(c, { isPopular: e.target.checked })
                  }
                  disabled={busyId === c.id}
                  className="w-4 h-4 accent-blue-600"
                />
                <div className="flex-1 min-w-0">
                  <span className="text-sm font-medium text-themed">
                    @{c.username}
                  </span>
                  {c.source === "PLATFORM" && (
                    <span
                      className="ml-2 inline-flex items-center rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-400 border border-blue-500/30"
                      title="Auto-joined from a creator's own connected social account. (Externally-curated rows have no chip.)"
                    >
                      Connected
                    </span>
                  )}
                  {/* Popularity state — auto-qualified vs manually promoted vs
                      admin-excluded vs below-the-bar are four different
                      things, and the checkbox alone showed none of them.
                      NOTE the provenance chip above says "Connected", not
                      "Auto": rendered side by side, an "Auto" provenance chip
                      next to an "Auto-qualified" state chip next to a "Clear
                      override" button read as three unrelated meanings of the
                      same word. Provenance and popularity are orthogonal —
                      a connected-account row can be in any of the four
                      popularity states. */}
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
                      title="Best single video's view count — what the 10,000-view auto-promotion bar is measured against."
                    >
                      {c.maxVideoViews.toLocaleString()} top views
                    </span>{" "}
                    · {formatLastScraped(c.lastScrapedAt)}
                    {c.derivedCampaignName ? (
                      <>
                        {" "}
                        ·{" "}
                        <span
                          className="text-blue-400/80"
                          title="Auto-assigned from master campaign group inspiration sync"
                        >
                          {c.derivedCampaignName}
                        </span>
                      </>
                    ) : null}
                  </span>
                </div>
                {campaigns.length > 0 && (
                  <select
                    // Bound to the persisted assignment — coerced to "" (the
                    // placeholder) when the stored campaign isn't one of the
                    // currently-loaded joinable master campaigns (e.g. it was
                    // since closed/archived), so the select never shows an
                    // option that isn't actually rendered.
                    value={
                      c.popularCampaignId &&
                      campaigns.some((cp) => cp.id === c.popularCampaignId)
                        ? c.popularCampaignId
                        : ""
                    }
                    onChange={(e) => assignToCampaign(c, e.target.value)}
                    disabled={busyId === c.id}
                    title="Assign to an open campaign — sets the niche from that campaign so its members surface this creator automatically"
                    className="surface-secondary border border-themed rounded-lg px-2 py-1.5 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
                  >
                    <option value="">Assign to campaign…</option>
                    {campaigns.map((cp) => (
                      <option key={cp.id} value={cp.id}>
                        {cp.name}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  value={c.popularNicheId ?? ""}
                  onChange={(e) =>
                    update(c, { popularNicheId: e.target.value || null })
                  }
                  disabled={busyId === c.id}
                  title={
                    !c.popularNicheId && c.derivedNicheId
                      ? "Niche auto-derived from the campaign this creator inspires. Pick a niche to override."
                      : undefined
                  }
                  className={`surface-secondary border rounded-lg px-2 py-1.5 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-blue-600/50 ${
                    !c.popularNicheId && c.derivedNicheId
                      ? "border-blue-500/40"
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
                          "campaign niche"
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
                  className="text-themed/40 hover:text-blue-400 disabled:opacity-40"
                  title="Scrape now (enqueues a background job)"
                >
                  {rescrapingId === c.id ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4" />
                  )}
                </button>
                {/* Manual promote — the owner's threshold override. Offered
                    whenever the row is not already popular, INCLUDING rows an
                    admin previously excluded (promoting clears the exclusion
                    server-side). Needs no niche, exactly like automatic
                    promotion. */}
                {!c.isPopular && (
                  <button
                    onClick={() => setOverride(c, "PROMOTE")}
                    disabled={busyId === c.id}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-amber-400/90 hover:text-amber-300 hover:bg-amber-500/10 disabled:opacity-40"
                    title={`Promote to Popular now — overrides the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view requirement. Durable: the next sync won't undo it.`}
                  >
                    <Star className="w-3.5 h-3.5" />
                    Promote
                  </button>
                )}
                {/* Hand back to the automatic rule. Only meaningful while an
                    override is actually in force — otherwise the row is
                    already on the threshold and the button would be a no-op. */}
                {(c.promotedByAdmin || c.excludedByAdmin) && (
                  <button
                    onClick={() => setOverride(c, "AUTO")}
                    disabled={busyId === c.id}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-themed/50 hover:text-blue-400 hover:bg-blue-500/10 disabled:opacity-40"
                    title={`Clear the manual override and let the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view rule decide again.`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Clear override
                  </button>
                )}
                {c.isPopular && (
                  <button
                    onClick={() => removeFromInspiration(c)}
                    disabled={removingId === c.id}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-red-400/80 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                    title="Remove from the popular creators list on the Inspiration page. Durable — it won't re-promote on views alone."
                  >
                    {removingId === c.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                    Remove
                  </button>
                )}
                {busyId === c.id && (
                  <Loader2 className="w-4 h-4 animate-spin text-themed/40" />
                )}
              </div>
              {c.scrapeError && (
                <p
                  className="flex items-start gap-1.5 text-[11px] text-red-400 pl-7"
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
      <div className="flex justify-center py-8">
        <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Error banner — surfaces network/load failures so a failed initial
          GET doesn't masquerade as an empty list (codex audit P1). */}
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load trending formats: {error}
          </span>
          <button
            onClick={() => {
              void refetch();
            }}
            className="text-red-300 hover:text-red-200 underline"
          >
            Retry
          </button>
        </div>
      )}

      {editingId === null && (
        <div className="flex items-center gap-3">
          <button
            onClick={startNew}
            className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-medium"
          >
            <Plus className="w-4 h-4" />
            New Format
          </button>
          {/* Live-poll indicator — visible only while at least one example
              video is still PENDING (polling active). Reassures the admin
              that the page is auto-updating. */}
          {isPolling && (
            <span
              className="flex items-center gap-1.5 text-xs text-emerald-400"
              title="Auto-refreshing while example videos are scraping"
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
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
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
          />
          <textarea
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
            placeholder="Description: what the format is and how to use it"
            rows={3}
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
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
                      ? "bg-emerald-600 border-emerald-600 text-white"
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
                      ? "bg-amber-600 border-amber-600 text-white"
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
            className="w-full surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
          />

          <label className="flex items-center gap-2 text-sm text-themed">
            <input
              type="checkbox"
              checked={draft.isPublished}
              onChange={(e) =>
                setDraft({ ...draft, isPublished: e.target.checked })
              }
              className="w-4 h-4 accent-blue-600"
            />
            Published (visible on the Inspiration page)
          </label>

          <div className="flex items-center gap-2">
            <button
              onClick={save}
              disabled={saving}
              className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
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
                      className="ml-2 inline-flex items-center rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-400 border border-blue-500/30"
                      title="Auto-published by the format-discovery worker. Review before keeping."
                    >
                      Auto
                    </span>
                  )}
                  <span
                    className={`ml-2 text-xs ${
                      f.isPublished ? "text-emerald-400" : "text-themed/40"
                    }`}
                  >
                    {f.isPublished ? "Published" : "Draft"}
                  </span>
                </div>
                <button
                  onClick={() => startEdit(f)}
                  className="text-themed/40 hover:text-blue-400"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => remove(f.id)}
                  className="text-themed/40 hover:text-red-400"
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
                            ? "text-emerald-400"
                            : v.fetchStatus === "FAILED"
                              ? "text-red-400"
                              : "text-amber-400"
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
                        className="text-themed/40 hover:text-blue-400"
                        title="Refetch metadata"
                      >
                        {busyVideoId === v.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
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
 * Three admin buttons that grow the Inspiration corpus:
 *   1. Sync popular creators now — triggers a one-shot daily-sync run
 *      across every popular creator (the worker normally ticks once every
 *      24 hours). Newly-inserted videos auto-enqueue for enrichment.
 *   2. Bulk-enrich popular-creator videos — nudges the worker to transcribe /
 *      embed every un-enriched PublicCreatorVideo from popular creators.
 *      Optional niche scope.
 *   3. Seed Trend index from popular creators — upserts each popular-creator
 *      video for a chosen niche into TrendVideo so it lands in the
 *      vector-indexed primary retrieval path. Niche pick required.
 */
function CorpusToolsPanel({ niches }: { niches: Niche[] }) {
  const toast = useToast();
  const [enrichNicheId, setEnrichNicheId] = useState<string>("");
  const [seedNicheId, setSeedNicheId] = useState<string>("");
  const [enriching, setEnriching] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [lastEnrichCount, setLastEnrichCount] = useState<number | null>(null);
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
        "Popular-creator sync queued. New videos will appear over the next couple minutes.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setSyncing(false);
    }
  };

  const runEnrich = async () => {
    setEnriching(true);
    try {
      const qs = enrichNicheId
        ? `?nicheId=${encodeURIComponent(enrichNicheId)}`
        : "";
      const res = await fetch(
        `/api/admin/inspiration/bulk-enrich-creators${qs}`,
        { method: "POST" },
      );
      const data = (await res.json()) as { queued?: number; error?: string };
      if (!res.ok) {
        toast.error(data.error || `Failed (HTTP ${res.status})`);
        return;
      }
      setLastEnrichCount(data.queued ?? 0);
      if ((data.queued ?? 0) === 0) {
        toast.info("Nothing to enrich: all popular-creator videos are done.");
      } else {
        toast.success(`Queued ${data.queued} videos for enrichment.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setEnriching(false);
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
        toast.info(
          "No rows need backfilling: every PublicCreatorVideo already has a mediaUrl or is marked unEnrichable.",
        );
      } else {
        toast.success(
          `Backfill queued: up to 50 of ${pool} pending rows will be re-scraped (~100 s).`,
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
        `Seeded ${seeded} videos into the Trend index${skipped ? ` (${skipped} skipped)` : ""}.`,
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
        <Sparkles className="w-4 h-4 text-blue-400" />
        <p className="text-xs uppercase tracking-wider text-themed/40">
          Corpus tools
        </p>
      </div>

      {/* Sync popular creators now — triggers an immediate daily-sync run */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={runSyncPopular}
          disabled={syncing}
          className="flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
          title="Run an incremental scrape across every popular creator. New videos auto-enqueue for enrichment."
        >
          {syncing ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
          Sync popular creators now
        </button>
        {lastSync && !syncing && (
          <span className="text-xs text-themed/60">
            Last queued at {lastSync}.
          </span>
        )}
      </div>

      {/* Bulk enrich */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={enrichNicheId}
          onChange={(e) => setEnrichNicheId(e.target.value)}
          disabled={enriching}
          className="surface-secondary border border-themed rounded-lg px-2 py-2 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
          title="Optional. Leave blank to enrich every niche."
        >
          <option value="">All niches</option>
          {niches.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
        <button
          onClick={runEnrich}
          disabled={enriching}
          className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
        >
          {enriching ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
          Bulk enrich popular-creator videos
        </button>
        {lastEnrichCount !== null && !enriching && (
          <span className="text-xs text-themed/60">
            Last run queued {lastEnrichCount} videos.
          </span>
        )}
      </div>

      {/* Backfill missing mediaUrls (post-mortem #2) */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={runBackfillMediaUrls}
          disabled={backfilling}
          className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
          title={
            "Re-scrape PublicCreatorVideo rows with mediaUrl=null. " +
            "Found rows get their mediaUrl restored; deleted/private posts get " +
            "marked unEnrichable so the enrich worker stops re-scanning them."
          }
        >
          {backfilling ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Wand2 className="w-4 h-4" />
          )}
          Backfill missing mediaUrls
        </button>
        {lastBackfill && !backfilling && (
          <span className="text-xs text-themed/60">
            Queued at {lastBackfill.queuedAt} ·{" "}
            {lastBackfill.candidatePool} pending.
          </span>
        )}
      </div>

      {/* Seed trend index */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={seedNicheId}
          onChange={(e) => setSeedNicheId(e.target.value)}
          disabled={seeding}
          className="surface-secondary border border-themed rounded-lg px-2 py-2 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
          title="Niche scope is required for seeding."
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
          className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm font-medium"
        >
          {seeding ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Database className="w-4 h-4" />
          )}
          Seed Trend index from popular creators
        </button>
        {lastSeed && !seeding && (
          <span className="text-xs text-themed/60">
            Last run seeded {lastSeed.seeded}
            {lastSeed.skipped ? ` · ${lastSeed.skipped} skipped` : ""}.
          </span>
        )}
      </div>

      <p className="text-[11px] text-themed/40">
        Both tools are rate-limited to one call per minute. Enrichment is
        best-effort and runs in the background; seeding upserts by
        platform+videoId so re-running is safe.
      </p>
    </div>
  );
}
