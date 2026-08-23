"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Card } from "@/components/shadcn/card";
import { Badge } from "@/components/ui/Badge";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { motion } from "framer-motion";
import { Plus, CalendarDays, Folders, Info, ClipboardList, CalendarCheck, FileEdit, Trash2, Layers, ChevronDown } from "lucide-react";
import { addDays, format, isSameDay, parseISO } from "date-fns";

// ─── Types ──────────────────────────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  dailyVideos: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  brandId?: string | null;
  brand?: { id: string; brandName: string | null; name?: string | null } | null;
}

interface Post {
  id: string;
  status: string;
  description: string | null;
  scheduledAt: string;
  createdAt: string;
  campaignId: string | null;
  /** Planner-only content-creation stage. null falls back to status mapping. */
  creativePhase: "NOT_STARTED" | "FILMING" | "EDITING" | "FEEDBACK" | "ERROR" | "POSTED" | null;
}

type ViewMode = "day" | "week";
type PlannerMode = "planning" | "schedule" | "stages";

type PipelineStage =
  | "NOT_STARTED"
  | "FILMING"
  | "EDITING"
  | "POSTED";

/** Stage tag styling — used by both server posts and localStorage drafts. */
const STAGE_TAG: Record<
  PipelineStage,
  { label: string; className: string }
> = {
  NOT_STARTED: {
    label: "Not started",
    className:
      "bg-[var(--surface-secondary)] text-themed-muted dark:text-themed-muted",
  },
  FILMING: {
    label: "Filming",
    className: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)]",
  },
  EDITING: {
    label: "Editing",
    className: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)]",
  },
  POSTED: {
    label: "Posted",
    className: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]",
  },
};

/**
 * Stages-mode column → which pipeline stages fall into it.
 * Column membership is derived from `creativePhase` first; if that's
 * null we fall back to mapping from PostStatus (see `derivedStage`).
 */
const STAGE_COLUMNS: ReadonlyArray<{
  id: string;
  label: string;
  description: string;
  stages: readonly PipelineStage[];
}> = [
  {
    id: "filming-editing",
    label: "Filming + Editing",
    description: "Drafts you're still working on",
    stages: ["FILMING", "EDITING"],
  },
  {
    id: "posted",
    label: "Posted",
    description: "Already live",
    stages: ["POSTED"],
  },
];

/**
 * Derive the effective stage for a post when creativePhase is null.
 * Maps status to a sensible default.
 *
 * FEEDBACK is a legacy creativePhase value (brand approval was removed) —
 * a stored "FEEDBACK" is coerced to EDITING so legacy rows still render in
 * a valid column. ERROR (partial publish) also maps to EDITING so failed
 * publishes stay out of the Posted column in Stages view.
 */
function derivedStage(post: Post): PipelineStage | null {
  if (post.creativePhase) {
    if (post.creativePhase === "FEEDBACK" || post.creativePhase === "ERROR") {
      return "EDITING";
    }
    return post.creativePhase;
  }
  if (post.status === "SCHEDULED" || post.status === "FAILED") return "FILMING";
  if (post.status === "PUBLISHED" || post.status === "PUBLISHING") return "POSTED";
  return null; // CANCELLED / REJECTED stay out of the Stages view
}

/**
 * Individual stage options shown in the dropdown.
 *
 * "Editing" is DELIBERATELY absent. That value is the editor hold
 * (lib/posts/editor-hold.ts): setting it by hand listed the post on `/editing`
 * as sent to an editor, put it in that editor's queue and held it from
 * publishing forever, with nothing sent to anyone. The server now refuses the
 * move, so offering it here would be the enabled-then-error shape this repo has
 * already shipped three times. Rows that are REALLY at an editor still store
 * EDITING and still render, in the "Filming + Editing" column (`derivedStage`).
 */
const STAGE_OPTIONS: ReadonlyArray<{ value: PipelineStage; label: string }> = [
  { value: "NOT_STARTED", label: "Not started" },
  { value: "FILMING", label: "Filming" },
  { value: "POSTED", label: "Posted" },
];

/** localStorage keys for draft-card stage overrides. */
function draftStageKey(draftKey: string): string {
  return `planner-draft-stage:${draftKey.slice("planner-draft:".length)}`;
}
function readDraftStage(draftKey: string): PipelineStage {
  if (typeof window === "undefined") return "NOT_STARTED";
  try {
    const v = localStorage.getItem(draftStageKey(draftKey));
    if (
      v === "NOT_STARTED" ||
      v === "FILMING" ||
      v === "EDITING" ||
      v === "POSTED"
    ) {
      return v;
    }
  } catch {
    /* localStorage unavailable */
  }
  return "NOT_STARTED";
}
function writeDraftStage(draftKey: string, stage: PipelineStage): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(draftStageKey(draftKey), stage);
  } catch {
    /* quota exceeded — drop silently */
  }
}

/** Inline clickable stage tag — same shape on server posts and drafts. */
function StageTag({
  stage,
  onChange,
}: {
  stage: PipelineStage;
  onChange: (next: PipelineStage) => void;
}) {
  const cfg = STAGE_TAG[stage];
  return (
    <div
      className="relative ml-auto"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <select
        aria-label="Stage"
        value={stage}
        onChange={(e) => onChange(e.target.value as PipelineStage)}
        className={`appearance-none rounded-full px-2 py-0.5 text-[10px] font-medium cursor-pointer pr-5 focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] ${cfg.className}`}
      >
        {STAGE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value} className="text-themed">
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="w-3 h-3 absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
    </div>
  );
}

interface PostPlannerProps {
  /** campaignId is optional — empty string means user picks campaign in slideout */
  onBlockClick: (campaignId: string, date: string, postId?: string, slotIndex?: number) => void;
  /** Increment to trigger a data refresh */
  refreshKey?: number;
  /** Increment to trigger a draft re-scan (e.g. after slideout closes) */
  draftScanKey?: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function dayLabel(dateStr: string): string {
  // dateStr is a local "yyyy-MM-dd" — parseISO keeps it at local midnight
  // (new Date("yyyy-MM-dd") would parse as UTC and shift the day).
  const d = parseISO(dateStr);
  const today = format(new Date(), "yyyy-MM-dd");
  const tomorrow = format(addDays(new Date(), 1), "yyyy-MM-dd");
  const key = format(d, "yyyy-MM-dd");
  if (key === today) return `Today, ${format(d, "MMMM d")}`;
  if (key === tomorrow) return `Tomorrow, ${format(d, "MMMM d")}`;
  return `${format(d, "EEEE")}, ${format(d, "MMMM d")}`;
}

const STATUS_BADGE_VARIANT: Record<string, "default" | "success" | "warning" | "error" | "glass"> = {
  SCHEDULED: "default",
  PUBLISHED: "success",
  FAILED: "error",
  REJECTED: "error",
  POSTING: "glass",
};

// ─── Slot type ──────────────────────────────────────────────────────────────

interface Slot {
  post: Post | null;
  campaignId: string;
  campaignName: string;
  campaignColor: string;
  prefilled: boolean; // true = part of dailyVideos target
  label?: string; // e.g. "Video 1"
}

// ─── Draft type (from localStorage) ─────────────────────────────────────────

interface DraftCard {
  draftKey: string;
  initialCampaignId: string; // the campaignId in the key (may be "")
  selectedCampaignId: string; // the campaign the user actually picked
  date: string;
  slotIndex: number;
  description: string;
}

/**
 * Parse a single localStorage key into a draft card if it matches one of
 * the supported shapes.
 *
 *   Legacy v0 (pre `usePlannerDraft`):
 *     planner-draft:{campaignId}:{YYYY-MM-DD}:{slotIndex}
 *     value = { description, selectedCampaignId, ... }
 *
 *   v1 (current — emitted by `lib/hooks/usePlannerDraft`):
 *     ripple:planner-draft:v1:{userId}:new:{campaignId}:{YYYY-MM-DD}:{slotIndex}
 *     value = { caption, campaignId, ... }   // see PlannerDraft type
 *
 * We accept both so a user mid-migration doesn't lose their draft cards.
 */
function parseDraftKey(
  key: string,
  raw: string,
): { date: string; draft: DraftCard } | null {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }

  // v1 — `ripple:planner-draft:v1:<userId>:new:<campaignId>:<date>:<slotIndex>`
  const V1_PREFIX = "ripple:planner-draft:v1:";
  if (key.startsWith(V1_PREFIX)) {
    const rest = key.slice(V1_PREFIX.length);
    // userId is opaque up to the next ":new:" or ":edit:". Editing drafts
    // are not surfaced on the planner — they target a known post id.
    const newMarker = rest.indexOf(":new:");
    if (newMarker < 0) return null;
    const after = rest.slice(newMarker + ":new:".length);
    const lastColon = after.lastIndexOf(":");
    if (lastColon < 0) return null;
    const slotIndex = parseInt(after.slice(lastColon + 1), 10);
    if (Number.isNaN(slotIndex)) return null;
    const middle = after.slice(0, lastColon);
    const dateColon = middle.lastIndexOf(":");
    if (dateColon < 0) return null;
    const date = middle.slice(dateColon + 1);
    const initialCampaignId = middle.slice(0, dateColon);
    const draft: DraftCard = {
      draftKey: key,
      initialCampaignId,
      selectedCampaignId:
        typeof data.campaignId === "string" ? data.campaignId : initialCampaignId,
      date,
      slotIndex,
      description: typeof data.caption === "string" ? data.caption : "",
    };
    return { date, draft };
  }

  // Legacy v0
  if (key.startsWith("planner-draft:")) {
    const withoutPrefix = key.slice("planner-draft:".length);
    const lastColon = withoutPrefix.lastIndexOf(":");
    const slotIndex = parseInt(withoutPrefix.slice(lastColon + 1), 10);
    if (Number.isNaN(slotIndex)) return null;
    const rest = withoutPrefix.slice(0, lastColon);
    const dateColon = rest.lastIndexOf(":");
    if (dateColon < 0) return null;
    const date = rest.slice(dateColon + 1);
    const initialCampaignId = rest.slice(0, dateColon);

    const draft: DraftCard = {
      draftKey: key,
      initialCampaignId,
      selectedCampaignId:
        typeof data.selectedCampaignId === "string"
          ? data.selectedCampaignId
          : initialCampaignId,
      date,
      slotIndex,
      description: typeof data.description === "string" ? data.description : "",
    };
    return { date, draft };
  }

  return null;
}

function scanDraftsForDays(daysList: string[], _campaignMap: Map<string, Campaign>): Map<string, DraftCard[]> {
  const result = new Map<string, DraftCard[]>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      // Cheap prefix filter before the more expensive parse.
      if (
        !key.startsWith("planner-draft:") &&
        !key.startsWith("ripple:planner-draft:v1:")
      ) {
        continue;
      }
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = parseDraftKey(key, raw);
      if (!parsed) continue;
      if (!daysList.includes(parsed.date)) continue;

      const arr = result.get(parsed.date) ?? [];
      result.set(parsed.date, [...arr, parsed.draft]);
    }
  } catch {
    // localStorage access can fail in some environments
  }
  return result;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function PostPlanner({ onBlockClick, refreshKey, draftScanKey }: PostPlannerProps) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("day");
  const [plannerMode, setPlannerMode] = useState<PlannerMode>("planning");
  const [showPlannerInfo, setShowPlannerInfo] = useState(false);
  const prevRefreshKey = useRef(refreshKey);

  // Fetch campaigns and posts
  const fetchData = useCallback(async () => {
    try {
      const [campaignsRes, postsRes] = await Promise.all([
        fetch("/api/campaigns"),
        fetch("/api/posts"),
      ]);

      if (!campaignsRes.ok || !postsRes.ok) return;

      const campaignsData: Campaign[] = await campaignsRes.json();
      const postsData: Post[] = await postsRes.json();

      setCampaigns(campaignsData);
      setPosts(postsData);
    } catch (err) {
      console.error("Failed to load planner data:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Initial fetch
  useEffect(() => { fetchData(); }, [fetchData]);

  const deleteRejectedPost = useCallback(
    async (postId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      // Optimistic removal — the server DELETE is idempotent for rejected posts.
      setPosts((prev) => prev.filter((p) => p.id !== postId));
      try {
        const res = await fetch(`/api/posts/${postId}`, { method: "DELETE" });
        if (!res.ok) {
          await fetchData();
        }
      } catch {
        await fetchData();
      }
    },
    [fetchData],
  );

  /**
   * Manual pipeline-stage change from the Stages planner view. Updates
   * the planner-only `creativePhase` field — does NOT touch the
   * publish-status. Optimistic: local state updates immediately; on
   * server failure, refetch to resync.
   */
  const updatePipelineStage = useCallback(
    async (postId: string, nextStage: PipelineStage) => {
      setPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, creativePhase: nextStage } : p)),
      );
      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creativePhase: nextStage }),
        });
        if (!res.ok) {
          console.warn(`[planner] creativePhase PATCH failed: ${res.status}`);
          await fetchData();
        }
      } catch (err) {
        console.warn("[planner] creativePhase PATCH threw:", err);
        await fetchData();
      }
    },
    [fetchData],
  );

  // Re-fetch when refreshKey changes (but not on initial mount)
  useEffect(() => {
    if (prevRefreshKey.current !== refreshKey) {
      prevRefreshKey.current = refreshKey;
      fetchData();
    }
  }, [refreshKey, fetchData]);

  // Poll for status changes every 15s (catches Slack/Discord approvals when slideout is closed)
  useEffect(() => {
    const interval = setInterval(() => {
      fetchData();
    }, 15_000);
    return () => clearInterval(interval);
  }, [fetchData]);

  // ─── Draft cards from localStorage ──────────────────────────────────────────

  const [draftsByDay, setDraftsByDay] = useState<Map<string, DraftCard[]>>(new Map());

  // Scan localStorage for drafts whenever data refreshes or view changes
  const scanDrafts = useCallback((daysList: string[], cMap: Map<string, Campaign>) => {
    setDraftsByDay(scanDraftsForDays(daysList, cMap));
  }, []);

  // Generate days based on view mode
  const days = useMemo(() => {
    const count = viewMode === "day" ? 1 : 7;
    const result: string[] = [];
    for (let i = 0; i < count; i++) {
      result.push(format(addDays(new Date(), i), "yyyy-MM-dd"));
    }
    return result;
  }, [viewMode]);

  // Filter campaigns with dailyVideos > 0
  const activeCampaigns = useMemo(
    () => campaigns.filter((c) => c.dailyVideos > 0),
    [campaigns]
  );

  // Campaign lookup map
  const campaignMap = useMemo(() => {
    const map = new Map<string, Campaign>();
    for (const c of campaigns) map.set(c.id, c);
    return map;
  }, [campaigns]);

  // Scan drafts when days, data, or draftScanKey change
  useEffect(() => {
    scanDrafts(days, campaignMap);
  }, [days, campaignMap, scanDrafts, refreshKey, draftScanKey, posts]);

  // Build flat slots per day across all campaigns
  const getSlotsForDay = useCallback(
    (date: string): Slot[] => {
      // `date` is a local "yyyy-MM-dd"; parseISO keeps it at local midnight.
      const dayDate = parseISO(date);
      const isToday = isSameDay(dayDate, new Date());

      // Planning view: for today, show all unposted posts (your to-do list)
      //                for future days, show posts scheduled for that day
      // Schedule view: show posts by their scheduled date
      const dayPosts = posts.filter((p) => {
        const scheduled = new Date(p.scheduledAt);
        const created = new Date(p.createdAt);
        const inDay = (d: Date) => isSameDay(d, dayDate);

        if (plannerMode === "planning" && isToday) {
          // Today in planning mode: show posts created today (including published
          // and rejected). Only hide cancelled. Rejected posts stay visible so
          // creators can dismiss them explicitly via the hover trash icon.
          const hidden = p.status === "CANCELLED";
          return !hidden && (inDay(created) || inDay(scheduled));
        }
        // Schedule view OR planning future days: filter by scheduledAt
        return inDay(scheduled);
      });

      // Group posts by campaignId
      const postsByCampaign = new Map<string, Post[]>();
      for (const post of dayPosts) {
        const cid = post.campaignId ?? "";
        const arr = postsByCampaign.get(cid) ?? [];
        postsByCampaign.set(cid, [...arr, post]);
      }

      const slots: Slot[] = [];

      // For each active campaign, create prefilled slots based on dailyVideos
      for (const campaign of activeCampaigns) {
        const campaignPosts = postsByCampaign.get(campaign.id) ?? [];
        const target = campaign.dailyVideos;

        if (plannerMode === "schedule") {
          // Schedule view: only show actual posts, no empty template slots
          for (const post of campaignPosts) {
            slots.push({
              post,
              campaignId: campaign.id,
              campaignName: campaign.name,
              campaignColor: campaign.color ?? "var(--color-primary)",
              prefilled: false,
            });
          }
        } else {
          // Planning view: show template slots based on dailyVideos target
          for (let i = 0; i < Math.max(target, campaignPosts.length); i++) {
            const post = i < campaignPosts.length ? campaignPosts[i] : null;
            slots.push({
              post,
              campaignId: campaign.id,
              campaignName: campaign.name,
              campaignColor: campaign.color ?? "var(--color-primary)",
              prefilled: i < target,
              label: post ? undefined : `Video ${i + 1}`,
            });
          }
        }

        // Remove from map so we don't double-count
        postsByCampaign.delete(campaign.id);
      }

      // Any remaining posts from campaigns without dailyVideos targets
      for (const [cid, cPosts] of postsByCampaign) {
        const campaign = campaignMap.get(cid);
        for (const post of cPosts) {
          slots.push({
            post,
            campaignId: cid,
            campaignName: campaign?.name ?? "Uncategorized",
            campaignColor: campaign?.color ?? "var(--text-muted)",
            prefilled: false,
          });
        }
      }

      return slots;
    },
    [posts, activeCampaigns, campaignMap, plannerMode]
  );

  // ─── Draft helpers ──────────────────────────────────────────────────────────

  /** Get a unique slot index for a new "Add post" draft on a given date */
  const getNextDraftSlotIndex = useCallback(
    (date: string): number => {
      const existing = draftsByDay.get(date) ?? [];
      const usedIndices = new Set(existing.map((d) => d.slotIndex));
      let idx = 1000; // start at 1000 to avoid clashing with template slots
      while (usedIndices.has(idx)) idx++;
      return idx;
    },
    [draftsByDay]
  );

  /** Dismiss a template slot (hides it for the day) */
  const [dismissedSlots, setDismissedSlots] = useState<Set<string>>(new Set());

  // Load dismissed slots from localStorage on mount, prune old dates
  useEffect(() => {
    try {
      const raw = localStorage.getItem("planner-dismissed-slots");
      if (raw) {
        const all: string[] = JSON.parse(raw);
        // Keep only entries whose date part is today or in the future
        const today = format(new Date(), "yyyy-MM-dd");
        const valid = all.filter((key) => {
          const parts = key.split(":");
          const date = parts[parts.length - 2]; // format: campaignId:date:slotIdx
          return date >= today;
        });
        setDismissedSlots(new Set(valid));
        if (valid.length !== all.length) {
          localStorage.setItem("planner-dismissed-slots", JSON.stringify(valid));
        }
      }
    } catch { /* ignore */ }
  }, []);

  const dismissTemplateSlot = useCallback(
    (campaignId: string, date: string, slotIdx: number, e: React.MouseEvent) => {
      e.stopPropagation();
      const key = `${campaignId}:${date}:${slotIdx}`;
      // Also remove any draft (legacy v0 OR v1) tied to this template slot.
      // The legacy key is reconstructible; v1 keys we look up via the
      // already-scanned drafts map so we don't need the userId here.
      try {
        localStorage.removeItem(`planner-draft:${campaignId}:${date}:${slotIdx}`);
      } catch {
        /* ignore */
      }
      const v1Matches = Array.from(draftsByDay.values())
        .flat()
        .filter(
          (d) =>
            d.initialCampaignId === campaignId &&
            d.date === date &&
            d.slotIndex === slotIdx,
        );
      for (const m of v1Matches) {
        try {
          localStorage.removeItem(m.draftKey);
        } catch {
          /* ignore */
        }
      }
      setDismissedSlots((prev) => {
        const next = new Set(prev);
        next.add(key);
        localStorage.setItem("planner-dismissed-slots", JSON.stringify([...next]));
        return next;
      });
      scanDrafts(days, campaignMap);
    },
    [days, campaignMap, scanDrafts, draftsByDay],
  );

  const isSlotDismissed = useCallback(
    (campaignId: string, date: string, slotIdx: number): boolean => {
      return dismissedSlots.has(`${campaignId}:${date}:${slotIdx}`);
    },
    [dismissedSlots]
  );

  /**
   * Remove a draft from localStorage and dismiss its template slot if
   * applicable. The draftKey is whatever was scanned out of storage — it
   * can be either the legacy `planner-draft:*` shape or the v1
   * `ripple:planner-draft:v1:*` shape, so we use the already-scanned
   * DraftCard metadata (date / initialCampaignId / slotIndex) instead of
   * re-parsing.
   */
  const deleteDraft = useCallback(
    (draftKey: string, e: React.MouseEvent) => {
      e.stopPropagation();
      localStorage.removeItem(draftKey);

      const draftMeta = Array.from(draftsByDay.values())
        .flat()
        .find((d) => d.draftKey === draftKey);
      if (draftMeta && draftMeta.slotIndex < 1000) {
        const dismissKey = `${draftMeta.initialCampaignId}:${draftMeta.date}:${draftMeta.slotIndex}`;
        setDismissedSlots((prev) => {
          const next = new Set(prev);
          next.add(dismissKey);
          localStorage.setItem(
            "planner-dismissed-slots",
            JSON.stringify([...next]),
          );
          return next;
        });
      }

      scanDrafts(days, campaignMap);
    },
    [days, campaignMap, scanDrafts, draftsByDay],
  );

  /** Get standalone draft cards (add-post drafts only, not template-slot drafts) */
  const getDraftCardsForDay = useCallback(
    (date: string): DraftCard[] => {
      const dayDrafts = draftsByDay.get(date) ?? [];
      // Only show add-post drafts (slotIndex >= 1000) as standalone cards.
      // Template-slot drafts (slotIndex < 1000) are rendered inline in the template grid.
      return dayDrafts.filter((d) => d.slotIndex >= 1000);
    },
    [draftsByDay]
  );

  /** Check if a template slot has a draft saved in localStorage */
  const getTemplateDraft = useCallback(
    (campaignId: string, date: string, slotIdx: number): DraftCard | null => {
      const dayDrafts = draftsByDay.get(date) ?? [];
      return dayDrafts.find(
        (d) => d.initialCampaignId === campaignId && d.slotIndex === slotIdx
      ) ?? null;
    },
    [draftsByDay]
  );

  // ─── Loading state ──────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="relative flex h-[40vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  // ─── Empty state ────────────────────────────────────────────────────────────

  if (activeCampaigns.length === 0) {
    return (
      <Card className="p-12 text-center">
        <Folders className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
        <p className="text-lg text-themed-muted">
          No campaigns with daily video targets.
        </p>
        <p className="text-sm text-themed-dim mt-2">
          Set <span className="font-medium text-themed">dailyVideos</span> on a
          campaign to see planner blocks here.
        </p>
      </Card>
    );
  }

  // ─── Main render ────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header: legend + view toggle */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2 text-xs text-themed-dim">
            <CalendarDays className="w-4 h-4" />
            <span>
              {plannerMode === "planning"
                ? "Planning"
                : plannerMode === "schedule"
                  ? "Schedule"
                  : "Stages"}
              {plannerMode !== "stages" && (
                <>: {viewMode === "day" ? "Today" : "7 days"}</>
              )}
            </span>
          </div>
          {activeCampaigns.map((campaign) => (
            <div key={campaign.id} className="flex items-center gap-1.5 text-xs text-themed-muted">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: campaign.color ?? "var(--color-primary)" }}
              />
              <span>{campaign.name}</span>
              <span className="text-themed-dim">({campaign.dailyVideos}/day)</span>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {/* Planner mode toggle */}
          <div className="relative flex items-center gap-1.5">
            <div className="flex rounded-lg border border-themed overflow-hidden text-xs font-medium" data-tutorial="planner-mode">
              <button
                type="button"
                onClick={() => setPlannerMode("planning")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-all ${
                  plannerMode === "planning"
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                    : "surface-secondary text-themed-muted hover:bg-[var(--surface-hover)]"
                }`}
              >
                <ClipboardList className="w-3 h-3" />
                Planning
              </button>
              <button
                type="button"
                onClick={() => setPlannerMode("schedule")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-all ${
                  plannerMode === "schedule"
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                    : "surface-secondary text-themed-muted hover:bg-[var(--surface-hover)]"
                }`}
              >
                <CalendarCheck className="w-3 h-3" />
                Schedule
              </button>
              <button
                type="button"
                onClick={() => setPlannerMode("stages")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-all ${
                  plannerMode === "stages"
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                    : "surface-secondary text-themed-muted hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Layers className="w-3 h-3" />
                Stages
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowPlannerInfo(!showPlannerInfo)}
              className="text-themed-dim hover:text-themed-muted transition-colors"
            >
              <Info className="w-4 h-4" />
            </button>
            {showPlannerInfo && (
              <div className="absolute top-full right-0 mt-2 w-72 p-3 rounded-xl bg-[var(--glass-bg)] border border-themed overlay-shadow z-20 text-xs space-y-2">
                <div>
                  <span className="font-semibold text-themed flex items-center gap-1"><ClipboardList className="w-3 h-3" /> Planning View</span>
                  <p className="text-themed-muted mt-0.5">Shows your daily video targets as template blocks. Videos appear here when created, so you can track what you need to make today.</p>
                </div>
                <div>
                  <span className="font-semibold text-themed flex items-center gap-1"><CalendarCheck className="w-3 h-3" /> Schedule View</span>
                  <p className="text-themed-muted mt-0.5">Shows posts on the dates they&apos;re scheduled to go live. Use this to see exactly when each video will be published.</p>
                </div>
                <button onClick={() => setShowPlannerInfo(false)} className="text-[var(--link)] hover:underline transition-colors text-[10px]">Got it</button>
              </div>
            )}
          </div>

          {/* Day/Week view mode selector */}
          <div className="flex rounded-lg border border-themed overflow-hidden text-xs font-medium">
            <button
              type="button"
              onClick={() => setViewMode("day")}
              className={`px-4 py-1.5 transition-all ${
                viewMode === "day"
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "bg-[var(--surface-secondary)] text-themed-muted hover:bg-[var(--surface-hover)]"
              }`}
            >
              Day
            </button>
            <button
              type="button"
              onClick={() => setViewMode("week")}
              className={`px-4 py-1.5 transition-all ${
                viewMode === "week"
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "bg-[var(--surface-secondary)] text-themed-muted hover:bg-[var(--surface-hover)]"
              }`}
            >
              Week
            </button>
          </div>
        </div>
      </div>

      {/* Stages view — two columns by section, sub-grouped by brand. */}
      {plannerMode === "stages" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {STAGE_COLUMNS.map((column) => {
            // Column membership = derived stage (from creativePhase if set,
            // else from publish-status). CANCELLED / REJECTED are excluded
            // (derivedStage returns null).
            const columnPosts = posts.filter((p) => {
              const stage = derivedStage(p);
              return stage !== null && column.stages.includes(stage);
            });
            // Group by brand. Brand identity = campaign.brandId (else
            // campaign.id as a stand-in for personal/no-brand campaigns)
            // so each campaign without a brand becomes its own group.
            const byBrand = new Map<
              string,
              { label: string; color: string; campaignId: string; posts: Post[] }
            >();
            for (const post of columnPosts) {
              const campaign = post.campaignId ? campaignMap.get(post.campaignId) : null;
              const brandLabel =
                campaign?.brand?.brandName ??
                campaign?.brand?.name ??
                campaign?.name ??
                "Uncategorized";
              const groupKey = campaign?.brandId ?? campaign?.id ?? "uncategorized";
              const existing = byBrand.get(groupKey);
              if (existing) {
                existing.posts.push(post);
              } else {
                byBrand.set(groupKey, {
                  label: brandLabel,
                  color: campaign?.color ?? "var(--text-muted)",
                  campaignId: campaign?.id ?? "",
                  posts: [post],
                });
              }
            }
            const brandGroups = [...byBrand.values()].sort((a, b) =>
              a.label.localeCompare(b.label),
            );

            return (
              <Card key={column.id} className="p-4">
                <div className="mb-3">
                  <h3 className="text-sm font-semibold text-themed">{column.label}</h3>
                  <p className="text-[11px] text-themed-dim mt-0.5">
                    {column.description} · {columnPosts.length} {columnPosts.length === 1 ? "post" : "posts"}
                  </p>
                </div>

                {brandGroups.length === 0 && (
                  <div className="text-xs text-themed-dim italic py-6 text-center">
                    No posts in this stage
                  </div>
                )}

                <div className="space-y-4">
                  {brandGroups.map((group) => (
                    <div key={group.label}>
                      <div className="flex items-center gap-1.5 mb-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: group.color }}
                        />
                        <span className="text-[11px] font-medium text-themed-muted">
                          {group.label}
                        </span>
                        <span className="text-[10px] text-themed-dim">
                          ({group.posts.length})
                        </span>
                      </div>
                      <div className="space-y-2">
                        {group.posts
                          .slice()
                          .sort((a, b) => new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime())
                          .map((post) => (
                            <div
                              key={post.id}
                              className="relative w-full p-2.5 rounded-md border bg-[var(--surface-secondary)] text-left cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                              style={{ borderColor: group.color }}
                              onClick={() => onBlockClick(post.campaignId ?? "", format(new Date(post.scheduledAt), "yyyy-MM-dd"), post.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onBlockClick(
                                    post.campaignId ?? "",
                                    format(new Date(post.scheduledAt), "yyyy-MM-dd"),
                                    post.id,
                                  );
                                }
                              }}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs text-themed line-clamp-2">
                                    {post.description ?? "(no caption)"}
                                  </p>
                                  <p className="text-[10px] text-themed-dim mt-1">
                                    {format(new Date(post.scheduledAt), "MMM d, h:mm aaa")}
                                  </p>
                                </div>
                                <Badge
                                  variant={STATUS_BADGE_VARIANT[post.status] ?? "default"}
                                  className="text-[9px] shrink-0"
                                >
                                  {post.status.replace("_", " ")}
                                </Badge>
                              </div>

                              {/* Pipeline-stage dropdown — 4 individual options
                                  (Filming / Editing / Feedback / Posted).
                                  Column membership above is derived from the
                                  selected stage so a Filming → Feedback choice
                                  moves the card to the right-hand column. */}
                              <div
                                className="mt-2 flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="text-[10px] text-themed-dim">Stage:</span>
                                <select
                                  className="text-[10px] surface-secondary border border-themed rounded px-1.5 py-0.5 text-themed focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                                  value={derivedStage(post) ?? ""}
                                  onChange={(e) => {
                                    const next = e.target.value as PipelineStage | "";
                                    if (!next) return;
                                    updatePipelineStage(post.id, next);
                                  }}
                                >
                                  {STAGE_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                                <ChevronDown className="w-3 h-3 text-themed-dim" />
                              </div>
                            </div>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Day rows */}
      {plannerMode !== "stages" && days.map((date, dayIdx) => {
        const slots = getSlotsForDay(date);

        return (
          <motion.div
            key={date}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: dayIdx * 0.04 }}
          >
            {/* Day header */}
            <div className="flex items-center gap-3 mb-3">
              <h3 className="text-sm font-semibold text-themed-muted whitespace-nowrap">
                <span className="text-themed">
                  {dayLabel(date).split(",")[0]},
                </span>
                <span className="text-[var(--link)] ml-1">
                  {dayLabel(date).split(",").slice(1).join(",").trim()}
                </span>
              </h3>
              <div className="flex-1 h-px bg-[var(--surface-secondary)]" />
            </div>

            {/* Flat block grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
              {slots.map((slot, slotIdx) =>
                slot.post ? (
                  /* Existing post block */
                  (() => {
                    const isRejected = slot.post.status === "REJECTED";
                    const post = slot.post;
                    return (
                      <div
                        key={post.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onBlockClick(slot.campaignId, date, post.id, slotIdx)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onBlockClick(slot.campaignId, date, post.id, slotIdx); } }}
                        className={`relative w-full p-3 rounded-xl border-2 transition-all text-left group cursor-pointer shadow-sm ${
                          isRejected
                            ? "bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] opacity-80"
                            : "bg-[var(--surface-secondary)]"
                        }`}
                        style={{
                          borderColor: isRejected ? `${slot.campaignColor}50` : slot.campaignColor,
                        }}
                      >
                        {isRejected && (
                          <button
                            type="button"
                            onClick={(e) => deleteRejectedPost(post.id, e)}
                            className="absolute top-1.5 right-1.5 p-0.5 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] transition-all z-10"
                            aria-label="Delete rejected post"
                          >
                            <Trash2 className="w-3 h-3 text-[var(--color-danger)]" />
                          </button>
                        )}
                        {/* Campaign name + status */}
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: slot.campaignColor }} />
                          <span className="text-[10px] truncate max-w-[60px] font-medium" style={{ color: slot.campaignColor }}>
                            {slot.campaignName}
                          </span>
                          <Badge
                            variant={
                              STATUS_BADGE_VARIANT[post.status] ?? "default"
                            }
                            className={`text-[10px] px-1.5 py-0 ml-auto ${isRejected ? "group-hover:opacity-0 transition-opacity" : ""}`}
                          >
                            {post.status.replace("_", " ")}
                          </Badge>
                        </div>
                        <p className={`text-xs font-medium line-clamp-2 leading-relaxed ${isRejected ? "text-themed-muted line-through" : "text-themed"}`}>
                          {post.description
                            ? post.description.slice(0, 60) +
                              (post.description.length > 60 ? "..." : "")
                            : "No description"}
                        </p>
                        <p className="text-[10px] text-themed-muted mt-1">
                          {format(new Date(post.scheduledAt), "h:mm a")}
                        </p>
                      </div>
                    );
                  })()
                ) : slot.prefilled ? (() => {
                  const templateDraft = getTemplateDraft(slot.campaignId, date, slotIdx);
                  if (templateDraft) {
                    // Template slot with a draft → render as draft card
                    const color = slot.campaignColor;
                    return (
                      <div
                        key={`prefilled-draft-${slot.campaignId}-${slotIdx}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => onBlockClick(slot.campaignId, date, undefined, slotIdx)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onBlockClick(slot.campaignId, date, undefined, slotIdx); } }}
                        className="w-full p-3 rounded-xl border-2 border-dashed transition-all text-left group cursor-pointer bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] relative"
                        style={{ borderColor: `${color}60` }}
                      >
                        <button
                          type="button"
                          onClick={(e) => deleteDraft(templateDraft.draftKey, e)}
                          className="absolute top-1.5 right-1.5 p-0.5 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] transition-all"
                        >
                          <Trash2 className="w-3 h-3 text-[var(--color-danger)]" />
                        </button>
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <FileEdit className="w-3 h-3 text-[var(--color-warning)]" />
                          <span className="text-[10px] truncate max-w-[60px] font-medium" style={{ color }}>
                            {slot.campaignName}
                          </span>
                          <StageTag
                            stage={readDraftStage(templateDraft.draftKey)}
                            onChange={(next) => {
                              writeDraftStage(templateDraft.draftKey, next);
                              scanDrafts(days, campaignMap);
                            }}
                          />
                        </div>
                        <p className="text-xs text-themed-muted line-clamp-2 leading-relaxed">
                          {templateDraft.description
                            ? templateDraft.description.slice(0, 60) +
                              (templateDraft.description.length > 60 ? "..." : "")
                            : slot.label ?? "Untitled draft"}
                        </p>
                        <p className="text-[10px] text-themed-dim mt-1 opacity-60">
                          Tap to continue editing
                        </p>
                      </div>
                    );
                  }
                  // Template slot without draft → regular template card (with dismiss button)
                  if (isSlotDismissed(slot.campaignId, date, slotIdx)) return null;
                  return (
                    <div
                      key={`prefilled-${slot.campaignId}-${slotIdx}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => onBlockClick(slot.campaignId, date, undefined, slotIdx)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onBlockClick(slot.campaignId, date, undefined, slotIdx); } }}
                      className="w-full p-3 rounded-xl border transition-all text-left group cursor-pointer relative"
                      style={{
                        backgroundColor: `${slot.campaignColor}10`,
                        borderColor: `${slot.campaignColor}25`,
                      }}
                    >
                      <button
                        type="button"
                        onClick={(e) => dismissTemplateSlot(slot.campaignId, date, slotIdx, e)}
                        className="absolute top-1.5 right-1.5 p-0.5 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] transition-all"
                      >
                        <Trash2 className="w-3 h-3 text-[var(--color-danger)]" />
                      </button>
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: slot.campaignColor, opacity: 0.6 }}
                        />
                        <span
                          className="text-[10px] truncate"
                          style={{ color: slot.campaignColor, opacity: 0.7 }}
                        >
                          {slot.campaignName}
                        </span>
                        {/* Stage tag on empty prefilled slots — clicking
                            anything other than NOT_STARTED stamps a draft
                            so the stage sticks on refresh. */}
                        {(() => {
                          const dk = `planner-draft:${slot.campaignId}:${date}:${slotIdx}`;
                          return (
                            <StageTag
                              stage={readDraftStage(dk)}
                              onChange={(next) => {
                                writeDraftStage(dk, next);
                                if (next !== "NOT_STARTED") {
                                  try {
                                    if (!localStorage.getItem(dk)) {
                                      localStorage.setItem(
                                        dk,
                                        JSON.stringify({
                                          description: "",
                                          script: "",
                                          hashtags: "",
                                          scheduledAt: "",
                                          selectedAccounts: [],
                                          recordWarmup: false,
                                          selectedCampaignId: slot.campaignId,
                                        }),
                                      );
                                    }
                                  } catch {
                                    /* localStorage unavailable */
                                  }
                                }
                                scanDrafts(days, campaignMap);
                              }}
                            />
                          );
                        })()}
                      </div>
                      <p className="text-xs text-themed-muted group-hover:text-[var(--link)] transition-colors">
                        {slot.label ?? "Tap to schedule"}
                      </p>
                      <p className="text-[10px] text-themed-dim mt-1 opacity-50">
                        Not scheduled
                      </p>
                    </div>
                  );
                })() : null
              )}

              {/* Draft cards from localStorage */}
              {getDraftCardsForDay(date).map((draft) => {
                const draftCampaign = draft.selectedCampaignId
                  ? campaignMap.get(draft.selectedCampaignId)
                  : null;
                const color = draftCampaign?.color ?? "var(--color-warning)";
                const name = draftCampaign?.name ?? "No campaign";

                return (
                  <div
                    key={draft.draftKey}
                    role="button"
                    tabIndex={0}
                    onClick={() => onBlockClick(draft.initialCampaignId, date, undefined, draft.slotIndex)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onBlockClick(draft.initialCampaignId, date, undefined, draft.slotIndex); } }}
                    className="w-full p-3 rounded-xl border-2 border-dashed transition-all text-left group cursor-pointer bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] relative"
                    style={{ borderColor: `${color}60` }}
                  >
                    {/* Delete draft button */}
                    <button
                      type="button"
                      onClick={(e) => deleteDraft(draft.draftKey, e)}
                      className="absolute top-1.5 right-1.5 p-0.5 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] transition-all"
                    >
                      <Trash2 className="w-3 h-3 text-[var(--color-danger)]" />
                    </button>
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <FileEdit className="w-3 h-3 text-[var(--color-warning)]" />
                      <span
                        className="text-[10px] truncate max-w-[60px] font-medium"
                        style={{ color }}
                      >
                        {name}
                      </span>
                      <StageTag
                        stage={readDraftStage(draft.draftKey)}
                        onChange={(next) => {
                          writeDraftStage(draft.draftKey, next);
                          scanDrafts(days, campaignMap);
                        }}
                      />
                    </div>
                    <p className="text-xs text-themed-muted line-clamp-2 leading-relaxed">
                      {draft.description
                        ? draft.description.slice(0, 60) +
                          (draft.description.length > 60 ? "..." : "")
                        : "Untitled draft"}
                    </p>
                    <p className="text-[10px] text-themed-dim mt-1 opacity-60">
                      Tap to continue editing
                    </p>
                  </div>
                );
              })}

              {/* Always show one "Add post" button — no campaign pre-assigned */}
              <button
                type="button"
                onClick={() => onBlockClick("", date, undefined, getNextDraftSlotIndex(date))}
                className="w-full h-[82px] rounded-xl border-2 border-dashed border-[var(--border-strong)] hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] transition-all flex flex-col items-center justify-center gap-1 group cursor-pointer"
              >
                <Plus className="w-5 h-5 text-themed-dim group-hover:text-[var(--link)] transition-colors" />
                <span className="text-[10px] text-themed-dim group-hover:text-[var(--link)] transition-colors">
                  Add post
                </span>
              </button>
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
