"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import {
  Tags,
  Star,
  TrendingUp,
  Plus,
  Trash2,
  Loader2,
  RefreshCw,
  Save,
  Pencil,
  X,
  Check,
} from "lucide-react";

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
  popularRank: number;
  videoCount: number;
}

interface ExampleVideo {
  id: string;
  platform: string;
  postUrl: string;
  thumbnailUrl: string | null;
  fetchStatus: string;
  fetchError: string | null;
}

interface TrendingFormat {
  id: string;
  name: string;
  description: string;
  isPublished: boolean;
  sortOrder: number;
  currentNicheIds: string[];
  experimentalNicheIds: string[];
  exampleVideos: ExampleVideo[];
}

type SubView = "niches" | "popular" | "formats";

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
          No niches yet — add one above.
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
  const [creators, setCreators] = useState<AdminCreator[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const qs = q ? `?search=${encodeURIComponent(q)}` : "";
      const res = await fetch(`/api/admin/inspiration/popular${qs}`);
      if (res.ok) {
        const data = await res.json();
        setCreators(data.creators ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load("");
  }, [load]);

  const update = async (
    creator: AdminCreator,
    patch: { isPopular?: boolean; popularNicheId?: string | null },
  ) => {
    const isPopular = patch.isPopular ?? creator.isPopular;
    const popularNicheId =
      patch.popularNicheId !== undefined
        ? patch.popularNicheId
        : creator.popularNicheId;
    if (isPopular && !popularNicheId) {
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
          popularNicheId: isPopular ? popularNicheId : null,
        }),
      });
      if (res.ok) {
        setCreators((prev) =>
          prev.map((c) =>
            c.id === creator.id
              ? { ...c, isPopular, popularNicheId: isPopular ? popularNicheId : null }
              : c,
          ),
        );
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && load(search.trim())}
          placeholder="Search creators by username…"
          className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
        />
        <button
          onClick={() => load(search.trim())}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-medium"
        >
          Search
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
        </div>
      ) : creators.length === 0 ? (
        <p className="text-sm text-themed/40 py-6 text-center">
          No creators found. Add public creators from the Stats tab first.
        </p>
      ) : (
        <div className="space-y-2">
          {creators.map((c) => (
            <div
              key={c.id}
              className="flex items-center gap-3 surface-card rounded-lg px-3 py-2.5"
            >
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
                <span className="ml-2 text-xs text-themed/40">
                  {c.platform} · {c.videoCount} videos
                </span>
              </div>
              <select
                value={c.popularNicheId ?? ""}
                onChange={(e) =>
                  update(c, { popularNicheId: e.target.value || null })
                }
                disabled={!c.isPopular || busyId === c.id}
                className="surface-secondary border border-themed rounded-lg px-2 py-1.5 text-xs text-themed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
              >
                <option value="">— niche —</option>
                {niches.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
              {busyId === c.id && (
                <Loader2 className="w-4 h-4 animate-spin text-themed/40" />
              )}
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
  const [formats, setFormats] = useState<TrendingFormat[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<FormatDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [busyVideoId, setBusyVideoId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/trending-formats");
      if (res.ok) {
        const data = await res.json();
        setFormats(data.formats ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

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
        load();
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
    if (res.ok) load();
  };

  const refetchVideo = async (formatId: string, videoId: string) => {
    setBusyVideoId(videoId);
    try {
      const res = await fetch(
        `/api/admin/trending-formats/${formatId}/videos/${videoId}/refetch`,
        { method: "POST" },
      );
      if (res.ok) load();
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
      {editingId === null && (
        <button
          onClick={startNew}
          className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-medium"
        >
          <Plus className="w-4 h-4" />
          New Format
        </button>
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
            placeholder="Description — what the format is and how to use it"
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
            placeholder="Example video URLs — one TikTok/Instagram link per line"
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
      {formats.length === 0 && editingId === null ? (
        <p className="text-sm text-themed/40 py-6 text-center">
          No trending formats yet — create one above.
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
