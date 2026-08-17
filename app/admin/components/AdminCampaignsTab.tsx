"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * AdminCampaignsTab — admin-side campaign management (campaign overhaul
 * Phase 1; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * Four sections:
 *   1. Create open campaign — publish a joinable master without grouping
 *      existing creator campaigns (isJoinable=true by default).
 *   2. Masters — every master campaign; expanding a row opens the
 *      editor: branding (name/description/color/logo), niche, open-join
 *      toggle, and the core pay lane (base pay, view bonuses XOR CPM).
 *      Saves PATCH /api/admin/campaigns/[id]; brand-controlled fields
 *      propagate to creator replicas server-side.
 *   3. Ungrouped — creator-made manual campaigns clustered by normalized
 *      name: a read-only preview of what the Phase-1b "Group campaigns"
 *      flow will merge.
 *
 * Style: admin editorial — flat bordered cards, mono numerals, status-only
 * color (see the admin design notes).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Megaphone, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { clusterBySimilarName } from "@/lib/campaign/name-match";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

interface MasterRow {
  id: string;
  brandId: string | null;
  brandLabel: string;
  orgType: string;
  name: string;
  description: string | null;
  color: string;
  logo: string | null;
  isJoinable: boolean;
  niche: { id: string; name: string } | null;
  creatorCount: number;
  createdAt: string;
}

interface UngroupedRow {
  id: string;
  name: string;
  color: string;
  owner: { id: string; label: string };
  posts: number;
  accounts: number;
  createdAt: string;
}

interface NicheRow {
  id: string;
  name: string;
}

interface ViewBonusRow {
  views: number;
  bonus: number;
}

/** Pay lane returned by GET /api/admin/campaigns/[id] (plain numbers). */
interface PayShape {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonusMode: "REPLACE" | "ADD";
  viewBonuses: ViewBonusRow[] | null;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
}

interface MasterDetail {
  master: PayShape & {
    dailyVideos: number | null;
    defaultHashtags: string | null;
    postIntervalMin: number | null;
    brandContactNote: string | null;
    isBrandSponsored: boolean;
  };
  groupPay: { total: number; matching: number; uniform: boolean; pay: PayShape } | null;
  /** Most-common non-empty hashtags among the group's creators (seed default). */
  groupHashtags: string | null;
}

/** String-form snapshot of what the editor was pre-filled with — pay fields
 *  are PATCHed only when they differ, so opening + saving never rewrites
 *  (and, for brand-linked masters, never propagates) untouched pay. */
interface LoadedPay {
  paymentPerVideo: string;
  basePayMinViews: string;
  cpmRate: string;
  cpmViewUnit: string;
  cpmCapViews: string;
  dailyVideos: string;
  viewBonuses: string; // JSON of the valid rows
  viewBonusMode: "REPLACE" | "ADD";
  defaultHashtags: string;
  postIntervalMin: string;
  brandContactNote: string;
}

/** Editable field state for one master's editor. */
interface EditorState {
  name: string;
  description: string;
  color: string;
  nicheId: string; // "" = none
  isJoinable: boolean;
  paymentPerVideo: string; // string inputs; parsed on save
  basePayMinViews: string;
  viewBonusMode: "REPLACE" | "ADD";
  viewBonuses: ViewBonusRow[];
  cpmRate: string;
  cpmViewUnit: string;
  cpmCapViews: string;
  dailyVideos: string;
  defaultHashtags: string;
  postIntervalMin: string;
  brandContactNote: string;
}

function inputCls(extra = ""): string {
  return `w-full rounded-lg border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40 ${extra}`;
}

const labelCls = "block text-[10px] font-medium uppercase tracking-wider text-themed-dim mb-1";

export default function AdminCampaignsTab() {
  const [masters, setMasters] = useState<MasterRow[]>([]);
  const [ungrouped, setUngrouped] = useState<UngroupedRow[]>([]);
  const [brands, setBrands] = useState<{ id: string; label: string }[]>([]);
  const [niches, setNiches] = useState<NicheRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create form — "open" publishes to the creator Join tab; "private" stays invite-code only.
  type CreateMode = "open" | "private";
  const [createMode, setCreateMode] = useState<CreateMode>("open");
  const [newBrandId, setNewBrandId] = useState("");
  const [newName, setNewName] = useState("");
  const [newNicheId, setNewNicheId] = useState("");
  const [newColor, setNewColor] = useState("#6366f1");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Group flow (fuzzy-merge): target brand for "Group into master".
  const [groupBrandId, setGroupBrandId] = useState("");
  const [groupColor, setGroupColor] = useState("#6366f1");
  const [groupingKey, setGroupingKey] = useState<string | null>(null);
  const [groupMsg, setGroupMsg] = useState<string | null>(null);
  // Fuzzy-cluster preview's grouping anchor: an EXISTING master campaign
  // (brand-linked or standalone), not a brand org. Owner: "the brand is like
  // a subset of all the master campaigns" — grouping anchors to MASTER;
  // brand is an attribute a master may or may not carry, not the axis you
  // group under. Blank = create a new STANDALONE master using the cluster's
  // own name + groupColor (the pre-existing default-path behavior).
  const [groupTargetMasterId, setGroupTargetMasterId] = useState("");

  // Arbitrary multi-select (owner 2026-07-10: "combine whatever campaigns I
  // want... even if they don't have the same name"). Independent of the
  // fuzzy-cluster preview above — any row, any name, can be checked here.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectMasterName, setSelectMasterName] = useState("");
  // Default CHECKED — the owner explicitly wants replace-with-master-name.
  const [selectRename, setSelectRename] = useState(true);
  const [selectGrouping, setSelectGrouping] = useState(false);
  // Target mode for the selection toolbar (owner 2026-07-10: "also allow
  // ungrouped campaigns to be absorbed into grouped master campaigns"):
  // "new" (default, pre-existing behavior — a fresh or same-name master) or
  // "existing" (POST targetMasterId — add straight into a chosen master, no
  // masterName/brand/color/nicheId/copyPay, since the target already defines
  // all of those).
  type SelectTargetMode = "new" | "existing";
  const [selectMode, setSelectMode] = useState<SelectTargetMode>("new");
  const [selectTargetMasterId, setSelectTargetMasterId] = useState("");
  // Separate from groupMsg (the fuzzy-cluster flow's message): that message
  // lives INSIDE the "clusters.length > 0" block, so it disappears once the
  // grouped rows leave the ungrouped list. This flow clears selectedIds on
  // success, which would hide a message nested in the same toolbar — keep
  // this one in its own always-rendered slot instead.
  const [selectGroupMsg, setSelectGroupMsg] = useState<string | null>(null);
  const prevSelectedSize = useRef(0);

  // Editor
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  // Absorb flow — fold a STANDALONE master into a brand-linked master. The
  // summary lives in its OWN always-rendered slot (below the Masters header):
  // a successful absorb archives the source, so the expanded editor unmounts on
  // reload and a message nested inside it would vanish with it.
  const [absorbTargetId, setAbsorbTargetId] = useState("");
  const [absorbing, setAbsorbing] = useState(false);
  const [absorbMsg, setAbsorbMsg] = useState<string | null>(null);
  // Group-pay context for the expanded master (loaded by openEditor).
  const [payNote, setPayNote] = useState<string | null>(null);
  const [loadedPay, setLoadedPay] = useState<LoadedPay | null>(null);
  const openSeq = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [cRes, nRes] = await Promise.all([
        fetch("/api/admin/campaigns"),
        fetch("/api/admin/niches"),
      ]);
      if (!cRes.ok) throw new Error("Failed to load campaigns");
      const cData = (await cRes.json()) as {
        masters: MasterRow[];
        ungrouped: UngroupedRow[];
        brands: { id: string; label: string }[];
      };
      setMasters(cData.masters);
      setUngrouped(cData.ungrouped);
      setBrands(cData.brands);
      if (nRes.ok) {
        const nData = (await nRes.json()) as { niches: NicheRow[] };
        setNiches(nData.niches ?? []);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = useCallback((m: MasterRow) => {
    const seq = ++openSeq.current;
    setExpandedId(m.id);
    setSaveMsg(null);
    setPayNote(null);
    setLoadedPay(null);
    setAbsorbTargetId("");
    setAbsorbMsg(null);
    setEditor({
      name: m.name,
      description: m.description ?? "",
      color: m.color,
      nicheId: m.niche?.id ?? "",
      isJoinable: m.isJoinable,
      paymentPerVideo: "",
      basePayMinViews: "",
      viewBonusMode: "REPLACE",
      viewBonuses: [],
      cpmRate: "",
      cpmViewUnit: "",
      cpmCapViews: "",
      dailyVideos: "",
      defaultHashtags: "",
      postIntervalMin: "",
      brandContactNote: "",
    });
    // Load the group's pay so the admin SEES it: uniform → the shared
    // structure; mixed → the most common one (creators keep their own rates
    // either way — this is display + the default for new joiners).
    void (async () => {
      try {
        const res = await fetch(`/api/admin/campaigns/${m.id}`);
        if (!res.ok) throw new Error();
        const d = (await res.json()) as MasterDetail;
        if (openSeq.current !== seq) return; // switched cards mid-flight
        // Prefer the MASTER's own saved pay so edits persist on reopen (owner
        // bug 2026-07-02: it was showing the creators' consensus and hiding a
        // just-saved value). Fall back to the group consensus ONLY when the
        // master is still blank — that's the "most popular pay as the default
        // on first create" behavior the owner wants.
        const masterHasPay =
          d.master.paymentPerVideo != null ||
          d.master.cpmRate != null ||
          (d.master.viewBonuses != null && d.master.viewBonuses.length > 0);
        const src = masterHasPay ? d.master : (d.groupPay?.pay ?? d.master);
        const str = (v: number | null) => (v == null ? "" : String(v));
        const bonuses = src.viewBonuses ?? [];
        const bonusMode: "REPLACE" | "ADD" =
          src.viewBonusMode === "ADD" ? "ADD" : "REPLACE";
        const filled = {
          paymentPerVideo: str(src.paymentPerVideo),
          basePayMinViews: src.basePayMinViews > 0 ? String(src.basePayMinViews) : "",
          cpmRate: str(src.cpmRate),
          cpmViewUnit:
            src.cpmRate != null && src.cpmViewUnit ? String(src.cpmViewUnit) : "",
          cpmCapViews: str(src.cpmCapViews),
          dailyVideos: d.master.dailyVideos ? String(d.master.dailyVideos) : "",
          // Master's own tags win; blank master seeds the group's most-common
          // hashtags (owner 2026-07-02).
          defaultHashtags:
            d.master.defaultHashtags && d.master.defaultHashtags.trim()
              ? d.master.defaultHashtags
              : (d.groupHashtags ?? ""),
          postIntervalMin: d.master.postIntervalMin
            ? String(d.master.postIntervalMin)
            : "",
          brandContactNote: d.master.brandContactNote ?? "",
          viewBonusMode: bonusMode,
        };
        setEditor((prev) =>
          prev ? { ...prev, ...filled, viewBonuses: bonuses } : prev,
        );
        setLoadedPay({
          ...filled,
          viewBonuses: JSON.stringify(bonuses.filter((b) => b.views > 0 && b.bonus >= 0)),
          viewBonusMode: bonusMode,
        });
        const g = d.groupPay;
        setPayNote(
          !g
            ? "No creators in this group yet — master defaults shown (new joiners copy these)."
            : g.uniform
              ? `All ${g.total} creator${g.total === 1 ? "" : "s"} in this group use this pay structure.`
              : `Most common pay shown (${g.matching} of ${g.total} creators) — the others set their own rates.`,
        );
      } catch {
        if (openSeq.current === seq)
          setPayNote("Couldn't load the group's current pay — blank fields stay unchanged on save.");
      }
    })();
  }, []);

  const handleCreate = useCallback(async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    setCreateError(null);
    const isJoinable = createMode === "open";
    try {
      const res = await fetch("/api/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandId: newBrandId || null,
          name: newName.trim(),
          isJoinable,
          nicheId: newNicheId || null,
          color: newColor,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(
          typeof body?.error === "string" ? body.error : "Create failed",
        );
      }
      setNewName("");
      setNewNicheId("");
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreating(false);
    }
  }, [createMode, newBrandId, newName, newNicheId, newColor, creating, load]);

  const handleSave = useCallback(
    async (id: string) => {
      if (!editor || saving) return;
      setSaving(true);
      setSaveMsg(null);
      // Only send fields the admin actually filled — empty string means
      // "leave unchanged" for the numeric pay lane.
      const payload: Record<string, unknown> = {
        name: editor.name.trim(),
        description: editor.description.trim() === "" ? null : editor.description,
        color: editor.color,
        nicheId: editor.nicheId === "" ? null : editor.nicheId,
        isJoinable: editor.isJoinable,
      };
      const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
      // Pre-filled fields (group consensus) are skipped unless the admin
      // actually edited them — saving a name tweak must never rewrite (or,
      // for brand-linked masters, propagate) the pay lane.
      const NUM_KEYS = [
        "paymentPerVideo",
        "basePayMinViews",
        "cpmRate",
        "cpmViewUnit",
        "cpmCapViews",
        "dailyVideos",
        "postIntervalMin",
      ] as const;
      for (const k of NUM_KEYS) {
        const v = num(editor[k]);
        if (v === undefined || Number.isNaN(v)) continue;
        if (loadedPay && editor[k] === loadedPay[k]) continue; // untouched pre-fill
        payload[k] = v;
      }
      // Only send bonuses when at least one VALID row exists — a leftover
      // blank row must not serialize to [] and silently wipe the campaign's
      // existing bonus structure (clearing bonuses is not supported from this
      // editor yet; use the brand-side pay editor).
      const validBonuses = editor.viewBonuses.filter(
        (b) => b.views > 0 && b.bonus >= 0,
      );
      if (
        validBonuses.length > 0 &&
        (!loadedPay || JSON.stringify(validBonuses) !== loadedPay.viewBonuses)
      ) {
        payload.viewBonuses = validBonuses;
      }
      if (!loadedPay || editor.viewBonusMode !== loadedPay.viewBonusMode) {
        payload.viewBonusMode = editor.viewBonusMode;
      }
      if (
        editor.defaultHashtags.trim() !== "" &&
        (!loadedPay || editor.defaultHashtags !== loadedPay.defaultHashtags)
      ) {
        payload.defaultHashtags = editor.defaultHashtags.trim();
      }
      // brandContactNote: send when changed (empty → null clears it). Brand-only
      // field; the input is hidden for non-brand masters so it stays untouched.
      if (
        loadedPay
          ? editor.brandContactNote !== loadedPay.brandContactNote
          : editor.brandContactNote.trim() !== ""
      ) {
        const note = editor.brandContactNote.trim();
        payload.brandContactNote = note === "" ? null : note;
      }
      try {
        const res = await fetch(`/api/admin/campaigns/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
          throw new Error(
            typeof body?.error === "string"
              ? body.error
              : "Save failed — check the field values.",
          );
        }
        setSaveMsg("Saved.");
        await load();
      } catch (err) {
        setSaveMsg(err instanceof Error ? err.message : "Save failed");
      } finally {
        setSaving(false);
      }
    },
    [editor, saving, load, loadedPay],
  );

  const handleArchive = useCallback(
    async (id: string, name: string) => {
      if (!confirm(`Archive campaign "${name}"? This is reversible — posts and data are kept.`)) return;
      const res = await fetch(`/api/admin/campaigns/${id}`, { method: "DELETE" });
      if (res.ok) {
        setExpandedId(null);
        await load();
      }
    },
    [load],
  );

  const handleLogoUpload = useCallback(
    async (id: string, file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/admin/campaigns/${id}/logo`, {
        method: "POST",
        body: fd,
      });
      if (res.ok) await load();
    },
    [load],
  );

  const handleAbsorb = useCallback(
    async (sourceId: string, targetId: string, targetLabel: string, sourceIsBrandLinked: boolean) => {
      if (!targetId || absorbing) return;
      const confirmCopy = sourceIsBrandLinked
        ? `Merge this brand master into "${targetLabel}" (same brand)? Its creator campaigns join that master directly — no join request — each renamed and re-branded to it. Empty duplicates are archived; this master is archived. Reversible per-row.`
        : `Absorb this standalone master into "${targetLabel}"? Its creator campaigns join that master directly — no join request — each renamed and re-branded to it. Empty duplicates are archived; this standalone master is archived. Reversible per-row.`;
      if (!confirm(confirmCopy)) return;
      setAbsorbing(true);
      setAbsorbMsg(null);
      try {
        const res = await fetch(`/api/admin/campaigns/${sourceId}/absorb`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetMasterId: targetId }),
        });
        const body = (await res.json().catch(() => null)) as
          | {
              error?: unknown;
              absorbed?: number;
              archivedEmpty?: number;
              skipped?: { campaignId: string; ownerName: string; reason: string }[];
              keptName?: { campaignId: string; ownerName: string }[];
            }
          | null;
        if (!res.ok) {
          throw new Error(
            typeof body?.error === "string" ? body.error : "Absorb failed",
          );
        }
        const absorbed = body?.absorbed ?? 0;
        const kept = body?.keptName?.length ?? 0;
        const archived = body?.archivedEmpty ?? 0;
        const skipped = body?.skipped ?? [];
        const parts = [
          `${absorbed} campaign${absorbed === 1 ? "" : "s"} re-pointed and renamed`,
        ];
        if (kept > 0) parts.push(`${kept} kept its name (name already taken)`);
        if (archived > 0)
          parts.push(
            `${archived} empty duplicate${archived === 1 ? "" : "s"} archived`,
          );
        if (skipped.length > 0)
          parts.push(
            `${skipped.length} skipped — ${skipped
              .map((s) => `${s.ownerName}: ${s.reason}`)
              .join(" | ")}`,
          );
        parts.push("source archived");
        setAbsorbMsg(`Absorbed: ${parts.join("; ")}.`);
        setExpandedId(null);
        setAbsorbTargetId("");
        await load();
      } catch (err) {
        setAbsorbMsg(err instanceof Error ? err.message : "Absorb failed");
      } finally {
        setAbsorbing(false);
      }
    },
    [absorbing, load],
  );

  const handleGroup = useCallback(
    async (rows: UngroupedRow[]) => {
      if (groupingKey) return;
      const key = rows[0].id;
      setGroupingKey(key);
      setGroupMsg(null);
      try {
        const res = await fetch("/api/admin/campaigns/group", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            groupTargetMasterId
              ? // Fold directly into the chosen master — mutually exclusive
                // with masterName/color/brandId at the route (the target
                // already defines those).
                { campaignIds: rows.map((r) => r.id), targetMasterId: groupTargetMasterId }
              : {
                  campaignIds: rows.map((r) => r.id),
                  masterName: rows[0].name,
                  color: groupColor,
                },
          ),
        });
        const body = (await res.json().catch(() => null)) as
          | { error?: unknown; grouped?: number }
          | null;
        if (!res.ok) {
          throw new Error(
            typeof body?.error === "string" ? body.error : "Grouping failed",
          );
        }
        setGroupMsg(`Grouped ${body?.grouped ?? rows.length} campaigns into one master.`);
        // Reset the target picker — it is shared by EVERY cluster row, so a
        // sticky value silently folds the next, unrelated cluster into the
        // master you picked for this one. Matches handleGroupSelected, which
        // clears setSelectTargetMasterId on success.
        setGroupTargetMasterId("");
        await load();
      } catch (err) {
        setGroupMsg(err instanceof Error ? err.message : "Grouping failed");
      } finally {
        setGroupingKey(null);
      }
    },
    [groupTargetMasterId, groupColor, groupingKey, load],
  );

  // Default the master-name input to the FIRST row selected (chronologically
  // — not re-derived on every later selection, so typing a custom name and
  // then adding a second row doesn't clobber it).
  useEffect(() => {
    if (prevSelectedSize.current === 0 && selectedIds.size > 0) {
      const first = ungrouped.find((r) => selectedIds.has(r.id));
      setSelectMasterName(first?.name ?? "");
    }
    if (selectedIds.size === 0) {
      setSelectMasterName("");
      setSelectTargetMasterId("");
    }
    prevSelectedSize.current = selectedIds.size;
  }, [selectedIds, ungrouped]);

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleGroupSelected = useCallback(async () => {
    const ids = Array.from(selectedIds);
    const name = selectMasterName.trim();
    if (ids.length === 0 || selectGrouping) return;
    if (selectMode === "existing" ? !selectTargetMasterId : !name) return;
    setSelectGrouping(true);
    setSelectGroupMsg(null);
    try {
      const res = await fetch("/api/admin/campaigns/group", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          selectMode === "existing"
            ? {
                campaignIds: ids,
                targetMasterId: selectTargetMasterId,
                renameReplicas: selectRename,
              }
            : {
                campaignIds: ids,
                brandId: groupBrandId || null,
                masterName: name,
                color: groupColor,
                renameReplicas: selectRename,
              },
        ),
      });
      const body = (await res.json().catch(() => null)) as
        | {
            error?: unknown;
            grouped?: number;
            renamed?: number;
            archivedEmpty?: number;
            skipped?: { campaignId: string; ownerName: string; reason: string }[];
            keptName?: { campaignId: string; ownerName: string }[];
          }
        | null;
      if (!res.ok) {
        throw new Error(
          typeof body?.error === "string" ? body.error : "Grouping failed",
        );
      }
      const renamedNote = selectRename && body?.renamed ? ` (${body.renamed} renamed)` : "";
      // Additive summary — only ever non-empty on the add-to-existing-master
      // path (the new-master path's response never sets these fields), so
      // the pre-existing "Grouped N campaigns into one master.(renamed)"
      // message is untouched for that flow.
      const extraParts: string[] = [];
      const keptCount = body?.keptName?.length ?? 0;
      if (keptCount > 0) {
        extraParts.push(`${keptCount} kept its own name (name already taken)`);
      }
      const archivedCount = body?.archivedEmpty ?? 0;
      if (archivedCount > 0) {
        extraParts.push(
          `${archivedCount} empty duplicate${archivedCount === 1 ? "" : "s"} archived`,
        );
      }
      const skippedRows = body?.skipped ?? [];
      if (skippedRows.length > 0) {
        extraParts.push(
          `${skippedRows.length} skipped — ${skippedRows
            .map((s) => `${s.ownerName}: ${s.reason}`)
            .join(" | ")}`,
        );
      }
      const extraNote = extraParts.length > 0 ? ` ${extraParts.join("; ")}.` : "";
      setSelectGroupMsg(
        `Grouped ${body?.grouped ?? ids.length} campaigns into one master.${renamedNote}${extraNote}`,
      );
      setSelectedIds(new Set());
      setSelectTargetMasterId("");
      await load();
    } catch (err) {
      setSelectGroupMsg(err instanceof Error ? err.message : "Grouping failed");
    } finally {
      setSelectGrouping(false);
    }
  }, [
    selectedIds,
    selectMode,
    selectTargetMasterId,
    selectMasterName,
    selectRename,
    groupBrandId,
    groupColor,
    selectGrouping,
    load,
  ]);

  // Cluster the ungrouped manual campaigns by NAME SIMILARITY (shared
  // token-overlap scorer — catches spacing/punctuation/small-word variants,
  // exactly the owner's "same campaign, slightly different spelling" case).
  const openMasters = useMemo(
    () => masters.filter((m) => m.isJoinable),
    [masters],
  );

  const clusters = useMemo(
    () => clusterBySimilarName(ungrouped).sort((a, b) => b.length - a.length),
    [ungrouped],
  );

  if (loading) {
    return (
      <Card className="p-5 text-sm text-themed-dim">
        Loading campaigns…
      </Card>
    );
  }
  if (loadError) {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[var(--danger-fill)]/5 p-6 text-sm text-[var(--color-danger)]">
        {loadError}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* ── Create ─────────────────────────────────────────────────────── */}
      <Card className="p-5">
        <h2 className="text-lg font-semibold text-themed mb-1 flex items-center gap-2">
          <Plus className="w-5 h-5 text-themed-dim" />
          Create campaign
        </h2>
        <p className="text-xs text-themed-dim mb-4">
          Publish an open campaign creators can browse and join — no need to group
          existing creator campaigns first. Use private master for invite-code-only
          campaigns.
        </p>
        <div className="inline-flex rounded-lg border border-themed p-0.5 mb-4">
          <button
            type="button"
            onClick={() => setCreateMode("open")}
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
              createMode === "open"
                ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            Open campaign
          </button>
          <button
            type="button"
            onClick={() => setCreateMode("private")}
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
              createMode === "private"
                ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            Private master
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className={labelCls}>Campaign name</label>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Summer UGC push"
              className={inputCls()}
            />
          </div>
          <div className="w-56">
            <label className={labelCls}>Brand (optional)</label>
            <Select value={newBrandId || "__empty__"} onValueChange={(v) => setNewBrandId(v)}>
              <SelectTrigger className={inputCls()}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value="__empty__">Standalone (no brand)</SelectItem>
              {brands.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.label}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </div>
          <div className="w-44">
            <label className={labelCls}>Niche (optional)</label>
            <Select value={newNicheId || "__empty__"} onValueChange={(v) => setNewNicheId(v)}>
              <SelectTrigger className={inputCls()}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value="__empty__">None</SelectItem>
              {niches.map((n) => (
                <SelectItem key={n.id} value={n.id}>
                  {n.name}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </div>
          <div>
            <label className={labelCls}>Color</label>
            <input
              type="color"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value)}
              aria-label="Campaign color"
              className="h-[34px] w-10 cursor-pointer rounded-lg border border-themed bg-transparent p-0.5"
            />
          </div>
          <button
            onClick={() => void handleCreate()}
            disabled={!newName.trim() || creating}
            className="px-4 py-1.5 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-sm font-medium disabled:opacity-40 hover:bg-[var(--color-primary-hover)] transition-colors"
          >
            {creating
              ? "Creating…"
              : createMode === "open"
                ? "Create open campaign"
                : "Create private master"}
          </button>
        </div>
        {createMode === "open" ? (
          <p className="mt-3 text-xs text-themed-dim">
            Shows up in the creator &ldquo;Join a campaign&rdquo; tab immediately — creators
            can join without an invite code.
          </p>
        ) : (
          <p className="mt-3 text-xs text-themed-dim">
            Hidden from browse-to-join — creators need an invite code to connect.
          </p>
        )}
        {createError && (
          <p className="mt-2 text-xs text-[var(--color-danger)]">{createError}</p>
        )}
      </Card>

      {/* ── Open campaigns (quick list) ─────────────────────────────────── */}
      {openMasters.length > 0 && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--link)_30%,transparent)] bg-[color-mix(in_srgb,var(--link)_5%,transparent)] p-6">
          <h2 className="text-lg font-semibold text-themed mb-1">
            Open campaigns ({openMasters.length})
          </h2>
          <p className="text-xs text-themed-dim mb-4">
            Live on the creator join tab. Expand a row below to edit pay, niche, or branding.
          </p>
          <div className="flex flex-wrap gap-2">
            {openMasters.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => openEditor(m)}
                className="inline-flex items-center gap-2 rounded-lg border border-themed bg-[var(--surface)] px-3 py-1.5 text-sm text-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: m.color }}
                />
                <span className="truncate max-w-[180px]">{m.name}</span>
                <span className="text-[10px] uppercase tracking-wide text-themed-dim">
                  {m.creatorCount} joined
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Masters ────────────────────────────────────────────────────── */}
      <Card className="p-5">
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <Megaphone className="w-5 h-5 text-themed-dim" />
          Master campaigns ({masters.length})
          <button
            onClick={() => void load()}
            className="ml-auto text-themed-dim hover:text-themed transition-colors"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </h2>
        {absorbMsg && (
          <p
            className={`mb-3 text-xs ${absorbMsg.startsWith("Absorbed:") ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
            role="status"
          >
            {absorbMsg}
          </p>
        )}
        {masters.length === 0 && (
          <p className="text-sm text-themed-dim">
            No master campaigns yet — create an open campaign above.
          </p>
        )}
        <div className="space-y-2">
          {masters.map((m) => (
            <div key={m.id} className="rounded-lg border border-themed">
              <button
                onClick={() => (expandedId === m.id ? setExpandedId(null) : openEditor(m))}
                className="w-full flex items-center gap-3 p-3 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
              >
                <span
                  className="w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: m.color }}
                />
                <span className="text-sm font-medium text-themed truncate">{m.name}</span>
                <span className="text-xs text-themed-dim truncate">{m.brandLabel}</span>
                {m.niche && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]">
                    {m.niche.name}
                  </span>
                )}
                {m.isJoinable && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-[color-mix(in_srgb,var(--link)_15%,transparent)] text-[var(--link)] dark:text-[var(--loud-link)]">
                    Open join
                  </span>
                )}
                <span className="ml-auto text-xs tabular-nums text-themed-dim shrink-0">
                  {m.creatorCount} creator{m.creatorCount === 1 ? "" : "s"}
                </span>
              </button>

              {expandedId === m.id && editor && (
                <div className="border-t border-themed p-4 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="lg:col-span-2">
                      <label className={labelCls}>Name</label>
                      <input
                        value={editor.name}
                        onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                        className={inputCls()}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Color (hex)</label>
                      <input
                        value={editor.color}
                        onChange={(e) => setEditor({ ...editor, color: e.target.value })}
                        placeholder="#6366f1"
                        className={inputCls("font-mono")}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Niche</label>
                      <Select value={editor.nicheId || "__empty__"} onValueChange={(v) => setEditor({ ...editor, nicheId: v })}>
                        <SelectTrigger className={inputCls()}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>

                        <SelectItem value="__empty__">No niche</SelectItem>
                        {niches.map((n) => (
                          <SelectItem key={n.id} value={n.id}>
                            {n.name}
                          </SelectItem>
                        ))}
                                              </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Description</label>
                    <textarea
                      value={editor.description}
                      onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                      rows={2}
                      className={inputCls("resize-none")}
                    />
                  </div>

                  <label className="inline-flex items-center gap-2 text-sm text-themed cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editor.isJoinable}
                      onChange={(e) => setEditor({ ...editor, isJoinable: e.target.checked })}
                      className="rounded border-themed"
                    />
                    Open join — creators can browse and join this campaign without an invite code
                  </label>

                  {/* Pay lane — leave a field blank to keep the current value. */}
                  <div>
                    <p className="text-[10px] font-medium uppercase tracking-wider text-themed-dim mb-1">
                      Pay structure (blank = unchanged; view bonuses and CPM can be combined)
                    </p>
                    {payNote && (
                      <p className="text-[11px] text-themed-muted mb-2">{payNote}</p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                      <div>
                        <label className={labelCls}>Base $/video</label>
                        <input
                          value={editor.paymentPerVideo}
                          onChange={(e) => setEditor({ ...editor, paymentPerVideo: e.target.value })}
                          placeholder="—"
                          inputMode="decimal"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Min views</label>
                        <input
                          value={editor.basePayMinViews}
                          onChange={(e) => setEditor({ ...editor, basePayMinViews: e.target.value })}
                          placeholder="—"
                          inputMode="numeric"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>CPM rate $</label>
                        <input
                          value={editor.cpmRate}
                          onChange={(e) => setEditor({ ...editor, cpmRate: e.target.value })}
                          placeholder="—"
                          inputMode="decimal"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Per views</label>
                        <input
                          value={editor.cpmViewUnit}
                          onChange={(e) => setEditor({ ...editor, cpmViewUnit: e.target.value })}
                          placeholder="1000"
                          inputMode="numeric"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>CPM cap views</label>
                        <input
                          value={editor.cpmCapViews}
                          onChange={(e) => setEditor({ ...editor, cpmCapViews: e.target.value })}
                          placeholder="—"
                          inputMode="numeric"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Videos/day</label>
                        <input
                          value={editor.dailyVideos}
                          onChange={(e) => setEditor({ ...editor, dailyVideos: e.target.value })}
                          placeholder="—"
                          inputMode="numeric"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Post interval (min)</label>
                        <input
                          value={editor.postIntervalMin}
                          onChange={(e) =>
                            setEditor({ ...editor, postIntervalMin: e.target.value })
                          }
                          placeholder="120"
                          inputMode="numeric"
                          className={inputCls("tabular-nums")}
                        />
                      </div>
                    </div>

                    {m.brandId && m.orgType !== COMMUNITY_ORG_TYPE && (
                      <div>
                        <label className={labelCls}>
                          Brand contact note (VA pastes into the brand&apos;s Discord/Slack)
                        </label>
                        <textarea
                          value={editor.brandContactNote}
                          onChange={(e) =>
                            setEditor({ ...editor, brandContactNote: e.target.value })
                          }
                          rows={2}
                          maxLength={2000}
                          placeholder="e.g. Send daily cuts to #nutrico-review, ping @jordan"
                          className={inputCls("resize-none")}
                        />
                      </div>
                    )}

                    {/* View bonus mode — default REPLACE per schema */}
                    <div className="mt-3">
                      <label className={labelCls}>View bonus mode</label>
                      <div className="flex gap-1 p-0.5 rounded-lg bg-black/5 dark:bg-black/5 dark:bg-white/5 w-fit mt-1">
                        {(
                          [
                            ["REPLACE", "Replace base pay"],
                            ["ADD", "Add to base pay"],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() =>
                              setEditor({ ...editor, viewBonusMode: mode })
                            }
                            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                              editor.viewBonusMode === mode
                                ? "bg-[var(--surface)] text-themed shadow-sm"
                                : "text-themed-dim hover:text-themed"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* View bonuses */}
                    <div className="mt-3 space-y-2">
                      {editor.viewBonuses.map((b, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <input
                            value={b.views || ""}
                            onChange={(e) => {
                              const next = [...editor.viewBonuses];
                              next[i] = { ...next[i], views: Number(e.target.value) || 0 };
                              setEditor({ ...editor, viewBonuses: next });
                            }}
                            placeholder="Views threshold"
                            inputMode="numeric"
                            className={inputCls("w-40 tabular-nums")}
                          />
                          <span className="text-xs text-themed-dim">views →</span>
                          <input
                            value={b.bonus || ""}
                            onChange={(e) => {
                              const next = [...editor.viewBonuses];
                              next[i] = { ...next[i], bonus: Number(e.target.value) || 0 };
                              setEditor({ ...editor, viewBonuses: next });
                            }}
                            placeholder="Bonus $"
                            inputMode="decimal"
                            className={inputCls("w-28 tabular-nums")}
                          />
                          <button
                            onClick={() =>
                              setEditor({
                                ...editor,
                                viewBonuses: editor.viewBonuses.filter((_, j) => j !== i),
                              })
                            }
                            className="text-themed-dim hover:text-[var(--color-danger)] transition-colors"
                            aria-label="Remove bonus row"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        onClick={() =>
                          setEditor({
                            ...editor,
                            viewBonuses: [...editor.viewBonuses, { views: 0, bonus: 0 }],
                          })
                        }
                        className="text-xs text-[var(--link)] hover:text-[var(--link)] transition-colors"
                      >
                        + Add view bonus
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Default hashtags (max 5)</label>
                    <input
                      value={editor.defaultHashtags}
                      onChange={(e) => setEditor({ ...editor, defaultHashtags: e.target.value })}
                      placeholder="#brand #ugc"
                      className={inputCls()}
                    />
                  </div>

                  {/* Absorb into another master — ANY active master, source OR
                      target: standalone OR brand-linked. Folds this master's
                      creator campaigns into the target master (direct
                      membership when the target is brand-linked, rename +
                      rebrand, empty dupes + source archived). A brand-linked
                      source may ONLY target a master under its OWN brand
                      (never a different brand's, never a standalone one) —
                      the route 400s cross-brand merges, so the picker
                      pre-filters to the same restriction. A standalone source
                      may target ANY other active master, brand-linked or
                      standalone. Summary renders in the banner above. */}
                  {(() => {
                    const absorbTargets = masters.filter(
                      (t) => t.id !== m.id && (m.brandId === null || m.brandId === t.brandId),
                    );
                    return (
                      <div className="pt-3 border-t border-themed space-y-2">
                        <label className={labelCls}>Absorb into another master</label>
                        {absorbTargets.length === 0 ? (
                          // Dead end: the filter left nothing selectable. Say so
                          // instead of rendering an enabled-looking picker with
                          // only the placeholder option next to a permanently
                          // disabled button, under copy promising a merge.
                          <p className="text-[11px] text-themed-dim">
                            {m.brandId
                              ? `No eligible target — “${m.brandLabel}” has no other active master to merge this one into. A brand master can only absorb into another master under the same brand, so create or activate one first.`
                              : "No eligible target — there is no other active master campaign to fold this one into. Create another master first."}
                          </p>
                        ) : (
                          <>
                            <p className="text-[11px] text-themed-muted">
                              {m.brandId
                                ? `Merge this brand master into another active master under the same brand ("${m.brandLabel}"): its `
                                : "Fold this standalone master into another active master (brand-linked or standalone): its "}
                              {m.creatorCount} creator{m.creatorCount === 1 ? "" : "s"} join
                              the target directly (no join request), each re-pointed and
                              renamed to the target campaign; empty duplicates and this
                              master are archived.
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Select value={absorbTargetId || "__empty__"} onValueChange={(v) => setAbsorbTargetId(v)}>
                                <SelectTrigger className={inputCls("sm:w-72")} aria-label="Absorb into master">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>

                                <SelectItem value="__empty__">Select a master…</SelectItem>
                                {absorbTargets.map((t) => (
                                  <SelectItem key={t.id} value={t.id}>
                                    {t.name} · {t.brandLabel}
                                  </SelectItem>
                                ))}
                                                              </SelectContent>
                              </Select>
                              <button
                                type="button"
                                onClick={() => {
                                  const t = absorbTargets.find(
                                    (x) => x.id === absorbTargetId,
                                  );
                                  if (t)
                                    void handleAbsorb(
                                      m.id,
                                      t.id,
                                      `${t.name} · ${t.brandLabel}`,
                                      m.brandId !== null,
                                    );
                                }}
                                disabled={!absorbTargetId || absorbing}
                                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-600 text-[var(--accent-fill-label)] disabled:opacity-40 hover:bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)]0 transition-colors"
                              >
                                {absorbing ? "Absorbing…" : "Absorb"}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })()}

                  {/* Logo + actions */}
                  <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-themed">
                    <label className="inline-flex items-center gap-1.5 text-xs text-themed-muted cursor-pointer hover:text-themed transition-colors">
                      <Upload className="w-3.5 h-3.5" />
                      {m.logo ? "Replace logo" : "Upload logo"}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleLogoUpload(m.id, f);
                        }}
                      />
                    </label>
                    {m.logo && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={`/api/admin/campaigns/${m.id}/logo`}
                        alt="Campaign logo"
                        className="h-8 w-8 rounded object-cover border border-themed"
                      />
                    )}
                    <div className="ml-auto flex items-center gap-2">
                      {saveMsg && (
                        <span
                          className={`text-xs ${saveMsg === "Saved." ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
                        >
                          {saveMsg}
                        </span>
                      )}
                      <button
                        onClick={() => void handleArchive(m.id, m.name)}
                        className="px-3 py-1.5 rounded-lg text-xs text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] transition-colors"
                      >
                        Archive
                      </button>
                      <button
                        onClick={() => void handleSave(m.id)}
                        disabled={saving || !editor.name.trim()}
                        className="px-4 py-1.5 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-sm font-medium disabled:opacity-40 hover:bg-[var(--color-primary-hover)] transition-colors"
                      >
                        {saving ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      {/* ── Ungrouped manual campaigns (grouping preview) ─────────────── */}
      <Card className="p-5">
        <h2 className="text-lg font-semibold text-themed mb-1">
          Ungrouped creator campaigns ({ungrouped.length})
        </h2>
        <p className="text-xs text-themed-dim mb-4">
          Optional: merge creator-made campaigns that share a name into one master, or
          check any rows below — same name or not — and group them yourself. To launch
          a new joinable campaign from scratch, use &ldquo;Create open campaign&rdquo;
          above — grouping is not required.
        </p>
        {selectedIds.size > 0 && (
          <div className="mb-4 space-y-2 rounded-lg border border-[color-mix(in_srgb,var(--link)_40%,transparent)] bg-[color-mix(in_srgb,var(--link)_5%,transparent)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-themed">
                {selectedIds.size} selected
              </span>
              <Select value={selectMode || "__empty__"} onValueChange={(v) => setSelectMode(v as "new" | "existing")}>
                <SelectTrigger className="rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40" aria-label="Group target mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="new">New master</SelectItem>
                <SelectItem value="existing">Add to existing master</SelectItem>
                              </SelectContent>
              </Select>
            </div>
            {selectMode === "new" ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={selectMasterName}
                  onChange={(e) => setSelectMasterName(e.target.value)}
                  placeholder="Master name"
                  aria-label="Master name"
                  className="min-w-[160px] flex-1 rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40"
                />
                <Select value={groupBrandId || "__empty__"} onValueChange={(v) => setGroupBrandId(v)}>
                  <SelectTrigger className="rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40" aria-label="Group under brand">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>

                  <SelectItem value="__empty__">Standalone (no brand)</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.label}
                    </SelectItem>
                  ))}
                                  </SelectContent>
                </Select>
                <input
                  type="color"
                  value={groupColor}
                  onChange={(e) => setGroupColor(e.target.value)}
                  aria-label="Master campaign color"
                  className="h-6 w-8 cursor-pointer rounded border border-themed bg-transparent p-0.5"
                />
                <button
                  onClick={() => void handleGroupSelected()}
                  disabled={selectGrouping || !selectMasterName.trim()}
                  className="ml-auto px-2.5 py-1 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-[11px] font-medium disabled:opacity-40 hover:bg-[var(--color-primary-hover)] transition-colors"
                >
                  {selectGrouping ? "Grouping…" : `Group ${selectedIds.size} selected`}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] text-themed-dim hover:text-themed transition-colors"
                >
                  Clear
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Select value={selectTargetMasterId || "__empty__"} onValueChange={(v) => setSelectTargetMasterId(v)}>
                  <SelectTrigger className="min-w-[200px] flex-1 rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40" aria-label="Add to existing master">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>

                  <SelectItem value="__empty__">Select a master…</SelectItem>
                  {masters.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name} · {m.brandId ? m.brandLabel : "Standalone"}
                    </SelectItem>
                  ))}
                                  </SelectContent>
                </Select>
                <button
                  onClick={() => void handleGroupSelected()}
                  disabled={selectGrouping || !selectTargetMasterId}
                  className="ml-auto px-2.5 py-1 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-[11px] font-medium disabled:opacity-40 hover:bg-[var(--color-primary-hover)] transition-colors"
                >
                  {selectGrouping ? "Grouping…" : `Group ${selectedIds.size} selected`}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] text-themed-dim hover:text-themed transition-colors"
                >
                  Clear
                </button>
              </div>
            )}
            <label className="inline-flex items-center gap-2 text-xs text-themed cursor-pointer">
              <input
                type="checkbox"
                checked={selectRename}
                onChange={(e) => setSelectRename(e.target.checked)}
                className="rounded border-themed"
              />
              Rename creators&apos; campaigns to the master name
            </label>
          </div>
        )}
        {/* Rendered OUTSIDE the selectedIds>0 block: handleGroupSelected
            clears the selection on success, which would otherwise hide this
            message the instant it appears. */}
        {selectGroupMsg && (
          <p
            className={`mb-4 text-xs ${selectGroupMsg.startsWith("Grouped") ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
          >
            {selectGroupMsg}
          </p>
        )}
        {clusters.length > 0 && (
          <div className="mb-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-medium uppercase tracking-wider text-themed-dim">
                Group under master
              </span>
              {/* Options are `${name} · ${brandLabel|Standalone}` and can run
                  ~100 chars, which an unconstrained auto-width select expands
                  to — pushing the row past the container and wrapping the
                  color swatch away from its own label. max-w + truncate pins
                  the width at every viewport; min-w-0 lets it actually shrink
                  inside the flex row. */}
              <Select value={groupTargetMasterId || "__empty__"} onValueChange={(v) => setGroupTargetMasterId(v)}>
                <SelectTrigger className="min-w-0 max-w-[14rem] truncate rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/40 sm:max-w-xs" aria-label="Group under master">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="__empty__">New standalone master</SelectItem>
                {masters.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name} · {m.brandId ? m.brandLabel : "Standalone"}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
              {!groupTargetMasterId && (
                // Label + swatch travel together — wrapping them apart reads
                // as an orphaned control.
                <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-themed-dim">
                    Default color
                  </span>
                  <input
                    type="color"
                    value={groupColor}
                    onChange={(e) => setGroupColor(e.target.value)}
                    aria-label="Default master campaign color"
                    title="Default color for the new master campaign"
                    className="h-6 w-8 cursor-pointer rounded border border-themed bg-transparent p-0.5"
                  />
                </span>
              )}
              {groupMsg && (
                <span
                  className={`text-xs ${groupMsg.startsWith("Grouped") ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
                >
                  {groupMsg}
                </span>
              )}
            </div>
            {clusters.map((rows) => (
              <div
                key={rows[0].id}
                className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)]0/5 p-3"
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <p className="text-xs font-medium text-themed">
                    &ldquo;{rows[0].name}&rdquo; × {rows.length} creators
                  </p>
                  <button
                    onClick={() => void handleGroup(rows)}
                    disabled={groupingKey !== null}
                    title={`Group these ${rows.length} campaigns under one master (keeps every creator's metrics)${groupTargetMasterId ? "" : " — new standalone master"}`}
                    className="ml-auto px-2.5 py-1 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-[11px] font-medium disabled:opacity-40 hover:bg-[var(--color-primary-hover)] transition-colors"
                  >
                    {groupingKey === rows[0].id ? "Grouping…" : "Group into master"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {rows.map((r) => (
                    <span key={r.id} className="text-xs text-themed-muted">
                      {r.owner.label}
                      <span className="text-themed-dim tabular-nums"> · {r.posts} posts</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="max-h-64 overflow-y-auto space-y-1">
          {ungrouped.map((c) => (
            <div key={c.id} className="flex items-center gap-3 px-2 py-1.5 rounded-lg text-sm">
              <input
                type="checkbox"
                checked={selectedIds.has(c.id)}
                onChange={() => toggleSelected(c.id)}
                aria-label={`Select ${c.name}`}
                className="rounded border-themed"
              />
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
              <span className="text-themed truncate">{c.name}</span>
              <span className="text-xs text-themed-dim truncate">{c.owner.label}</span>
              <span className="ml-auto text-xs tabular-nums text-themed-dim shrink-0">
                {c.posts} posts · {c.accounts} accts
              </span>
            </div>
          ))}
          {ungrouped.length === 0 && (
            <p className="text-sm text-themed-dim">None — every campaign is brand-linked.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
