"use client";

/**
 * AdminCampaignsTab — admin-side campaign management (campaign overhaul
 * Phase 1; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * Three sections:
 *   1. Create — new MASTER campaign under a brand org (brand select + name).
 *   2. Masters — every brand master campaign; expanding a row opens the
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { Megaphone, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { clusterBySimilarName } from "@/lib/campaign/name-match";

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

/** Editable field state for one master's editor. */
interface EditorState {
  name: string;
  description: string;
  color: string;
  nicheId: string; // "" = none
  isJoinable: boolean;
  paymentPerVideo: string; // string inputs; parsed on save
  basePayMinViews: string;
  viewBonuses: ViewBonusRow[];
  cpmRate: string;
  cpmViewUnit: string;
  cpmCapViews: string;
  dailyVideos: string;
  defaultHashtags: string;
}

function inputCls(extra = ""): string {
  return `w-full rounded-lg border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-600/40 ${extra}`;
}

const labelCls = "block text-[10px] font-medium uppercase tracking-wider text-themed-dim mb-1";

export default function AdminCampaignsTab() {
  const [masters, setMasters] = useState<MasterRow[]>([]);
  const [ungrouped, setUngrouped] = useState<UngroupedRow[]>([]);
  const [brands, setBrands] = useState<{ id: string; label: string }[]>([]);
  const [niches, setNiches] = useState<NicheRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create form
  const [newBrandId, setNewBrandId] = useState("");
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Group flow (fuzzy-merge): target brand for "Group into master".
  const [groupBrandId, setGroupBrandId] = useState("");
  const [groupingKey, setGroupingKey] = useState<string | null>(null);
  const [groupMsg, setGroupMsg] = useState<string | null>(null);

  // Editor
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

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
    setExpandedId(m.id);
    setSaveMsg(null);
    // Pay fields load lazily from defaults — the list endpoint keeps its
    // payload light; the editor PATCHes only what the admin touches here.
    setEditor({
      name: m.name,
      description: m.description ?? "",
      color: m.color,
      nicheId: m.niche?.id ?? "",
      isJoinable: m.isJoinable,
      paymentPerVideo: "",
      basePayMinViews: "",
      viewBonuses: [],
      cpmRate: "",
      cpmViewUnit: "",
      cpmCapViews: "",
      dailyVideos: "",
      defaultHashtags: "",
    });
  }, []);

  const handleCreate = useCallback(async () => {
    if (!newBrandId || !newName.trim() || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: newBrandId, name: newName.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(
          typeof body?.error === "string" ? body.error : "Create failed",
        );
      }
      setNewName("");
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreating(false);
    }
  }, [newBrandId, newName, creating, load]);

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
      const maybe = {
        paymentPerVideo: num(editor.paymentPerVideo),
        basePayMinViews: num(editor.basePayMinViews),
        cpmRate: num(editor.cpmRate),
        cpmViewUnit: num(editor.cpmViewUnit),
        cpmCapViews: num(editor.cpmCapViews),
        dailyVideos: num(editor.dailyVideos),
      } as const;
      for (const [k, v] of Object.entries(maybe)) {
        if (v !== undefined && !Number.isNaN(v)) payload[k] = v;
      }
      // Only send bonuses when at least one VALID row exists — a leftover
      // blank row must not serialize to [] and silently wipe the campaign's
      // existing bonus structure (clearing bonuses is not supported from this
      // editor yet; use the brand-side pay editor).
      const validBonuses = editor.viewBonuses.filter(
        (b) => b.views > 0 && b.bonus >= 0,
      );
      if (validBonuses.length > 0) {
        payload.viewBonuses = validBonuses;
      }
      if (editor.defaultHashtags.trim() !== "") {
        payload.defaultHashtags = editor.defaultHashtags.trim();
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
    [editor, saving, load],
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

  const handleGroup = useCallback(
    async (rows: UngroupedRow[]) => {
      if (!groupBrandId || groupingKey) return;
      const key = rows[0].id;
      setGroupingKey(key);
      setGroupMsg(null);
      try {
        const res = await fetch("/api/admin/campaigns/group", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            campaignIds: rows.map((r) => r.id),
            brandId: groupBrandId,
            masterName: rows[0].name,
          }),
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
        await load();
      } catch (err) {
        setGroupMsg(err instanceof Error ? err.message : "Grouping failed");
      } finally {
        setGroupingKey(null);
      }
    },
    [groupBrandId, groupingKey, load],
  );

  // Cluster the ungrouped manual campaigns by NAME SIMILARITY (shared
  // token-overlap scorer — catches spacing/punctuation/small-word variants,
  // exactly the owner's "same campaign, slightly different spelling" case).
  const clusters = useMemo(
    () => clusterBySimilarName(ungrouped).sort((a, b) => b.length - a.length),
    [ungrouped],
  );

  if (loading) {
    return (
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 text-sm text-themed-dim">
        Loading campaigns…
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-6 text-sm text-red-500">
        {loadError}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* ── Create ─────────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <Plus className="w-5 h-5 text-themed-dim" />
          New master campaign
        </h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <label className={labelCls}>Brand</label>
            <select
              value={newBrandId}
              onChange={(e) => setNewBrandId(e.target.value)}
              className={inputCls()}
            >
              <option value="">Select a brand…</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1 min-w-[200px]">
            <label className={labelCls}>Campaign name</label>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Summer UGC push"
              className={inputCls()}
            />
          </div>
          <button
            onClick={() => void handleCreate()}
            disabled={!newBrandId || !newName.trim() || creating}
            className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-medium disabled:opacity-40 hover:bg-blue-500 transition-colors"
          >
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
        {createError && (
          <p className="mt-2 text-xs text-red-500">{createError}</p>
        )}
      </div>

      {/* ── Masters ────────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <Megaphone className="w-5 h-5 text-themed-dim" />
          Brand campaigns ({masters.length})
          <button
            onClick={() => void load()}
            className="ml-auto text-themed-dim hover:text-themed transition-colors"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </h2>
        {masters.length === 0 && (
          <p className="text-sm text-themed-dim">
            No brand master campaigns yet — create one above.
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
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                    {m.niche.name}
                  </span>
                )}
                {m.isJoinable && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-blue-500/15 text-blue-600 dark:text-blue-300">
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
                      <select
                        value={editor.nicheId}
                        onChange={(e) => setEditor({ ...editor, nicheId: e.target.value })}
                        className={inputCls()}
                      >
                        <option value="">No niche</option>
                        {niches.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name}
                          </option>
                        ))}
                      </select>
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
                    <p className="text-[10px] font-medium uppercase tracking-wider text-themed-dim mb-2">
                      Pay structure (blank = unchanged; view bonuses and CPM are mutually exclusive)
                    </p>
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
                            className="text-themed-dim hover:text-red-500 transition-colors"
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
                        className="text-xs text-blue-500 hover:text-blue-400 transition-colors"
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
                          className={`text-xs ${saveMsg === "Saved." ? "text-emerald-500" : "text-red-500"}`}
                        >
                          {saveMsg}
                        </span>
                      )}
                      <button
                        onClick={() => void handleArchive(m.id, m.name)}
                        className="px-3 py-1.5 rounded-lg text-xs text-red-500 hover:bg-red-500/10 transition-colors"
                      >
                        Archive
                      </button>
                      <button
                        onClick={() => void handleSave(m.id)}
                        disabled={saving || !editor.name.trim()}
                        className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-medium disabled:opacity-40 hover:bg-blue-500 transition-colors"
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
      </div>

      {/* ── Ungrouped manual campaigns (grouping preview) ─────────────── */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h2 className="text-lg font-semibold text-themed mb-1">
          Ungrouped creator campaigns ({ungrouped.length})
        </h2>
        <p className="text-xs text-themed-dim mb-4">
          Manual campaigns creators made themselves. Clusters sharing a name are
          shown first — the upcoming &ldquo;Group campaigns&rdquo; flow will merge a
          cluster into one master while keeping every creator&rsquo;s metrics.
        </p>
        {clusters.length > 0 && (
          <div className="mb-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-medium uppercase tracking-wider text-themed-dim">
                Group under brand
              </span>
              <select
                value={groupBrandId}
                onChange={(e) => setGroupBrandId(e.target.value)}
                className="rounded-lg border border-themed bg-transparent px-2 py-1 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/40"
              >
                <option value="">Select a brand…</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
              {groupMsg && (
                <span
                  className={`text-xs ${groupMsg.startsWith("Grouped") ? "text-emerald-500" : "text-red-500"}`}
                >
                  {groupMsg}
                </span>
              )}
            </div>
            {clusters.map((rows) => (
              <div
                key={rows[0].id}
                className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <p className="text-xs font-medium text-themed">
                    &ldquo;{rows[0].name}&rdquo; × {rows.length} creators
                  </p>
                  <button
                    onClick={() => void handleGroup(rows)}
                    disabled={!groupBrandId || groupingKey !== null}
                    title={
                      groupBrandId
                        ? `Re-point these ${rows.length} campaigns under one master (keeps every creator's metrics)`
                        : "Pick a brand above first"
                    }
                    className="ml-auto px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-medium disabled:opacity-40 hover:bg-blue-500 transition-colors"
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
      </div>
    </div>
  );
}
