"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, RefreshCw, Tag, Trash2 } from "lucide-react";

export interface RefreshTag {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
}

function tagStyle(color: string | null): React.CSSProperties | undefined {
  if (!color) return undefined;
  return {
    backgroundColor: `${color}22`,
    borderColor: `${color}66`,
    color,
  };
}

/**
 * Tri-state edit permission for the tag controls (codex F5 — the flag must FAIL
 * CLOSED). "unknown" is the initial + error/pending state; the mutation controls
 * render ONLY once we have an explicit "editable" confirmation:
 *  - "unknown"  → no /api/refresh/tags response yet, or the request failed /
 *                 returned non-OK. Controls stay HIDDEN (fail closed).
 *  - "readonly" → a "View as" session: GET /api/refresh/tags returned
 *                 { readOnly: true }; every mutation 403s at the middleware.
 *  - "editable" → a normal session: a 200 tags response NOT flagged read-only.
 * The previous boolean started `false`, so during load or on a throttled/failed
 * tags request the create control rendered clickable — a dead-end live-looking UI
 * (the mutation still 403s, so it was a UI-hardening gap, not a bypass).
 */
type TagEditState = "unknown" | "readonly" | "editable";

export function useRefreshTags(campaignId: string) {
  const [tags, setTags] = useState<RefreshTag[]>([]);
  const [assignments, setAssignments] = useState<Record<string, RefreshTag[]>>({});
  const [loading, setLoading] = useState(true);
  const [editState, setEditState] = useState<TagEditState>("unknown");
  // Monotonic request token: every refresh claims the next id, and ONLY the
  // latest in-flight request may commit state. Guards against an out-of-order /
  // stale response resurrecting an editable UI after a newer refresh has already
  // moved the permission back to "unknown"/"readonly" (codex F4).
  const requestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!campaignId) {
      // Bump the request token FIRST so any in-flight fetch from a PREVIOUS
      // (non-empty) campaignId is superseded — its late { readOnly: false }
      // response is dropped by the token check and can no longer resurrect an
      // editable UI after the id went empty (codex F4-r4). Fail closed to
      // "unknown" so the mutation controls stay hidden on an empty campaignId.
      ++requestIdRef.current;
      setEditState("unknown");
      setLoading(false);
      return;
    }
    const requestId = ++requestIdRef.current;
    // Fail closed for the DURATION of every refresh: reset to "unknown" up front
    // so a pending / rejected / non-OK / read-only re-fetch hides the mutation
    // controls immediately — they only reappear on a fresh explicit "editable"
    // confirmation. Without this, an earlier "editable" resolution stayed sticky
    // across a later refresh that never re-confirmed it (codex F4).
    setEditState("unknown");
    setLoading(true);
    try {
      const [tagsRes, assignRes] = await Promise.all([
        fetch("/api/refresh/tags"),
        fetch(`/api/refresh/tags/assignments?campaignId=${encodeURIComponent(campaignId)}`),
      ]);
      // A newer refresh superseded this one → drop its result entirely.
      if (requestId !== requestIdRef.current) return;
      if (tagsRes.ok) {
        const data = await tagsRes.json();
        if (requestId !== requestIdRef.current) return;
        setTags(data.tags ?? []);
        // Only an explicit OK response resolves the edit permission; a read-only
        // "View as" session sends { readOnly: true }, anything else that is a
        // genuine 200 is editable. A non-OK / thrown request never reaches here,
        // so the state stays "unknown" (reset above) → controls hidden.
        setEditState(data.readOnly === true ? "readonly" : "editable");
      }
      if (assignRes.ok) {
        const data = await assignRes.json();
        if (requestId !== requestIdRef.current) return;
        setAssignments(data.assignments ?? {});
      }
    } catch {
      // Gracefully skip when refresh tags are unavailable — editState stays
      // "unknown" (reset above / fail closed), so the mutation controls remain
      // hidden.
    } finally {
      // Only the latest request owns the loading flag — a superseded one must not
      // clear a spinner the newer request is still showing.
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // `readOnly` is TRUE for BOTH "unknown" (pending/error) and "readonly" — the
  // mutation controls render only when the permission is explicitly "editable".
  const readOnly = editState !== "editable";

  return {
    tags,
    setTags,
    assignments,
    setAssignments,
    loading,
    readOnly,
    editState,
    refresh,
  };
}

export function InspirationTagManager({
  tags,
  onTagsChange,
  onAssignmentsPrune,
  readOnly = false,
}: {
  tags: RefreshTag[];
  onTagsChange: (next: RefreshTag[]) => void;
  onAssignmentsPrune?: (tagId: string) => void;
  /**
   * Read-only "View as" session — hide every tag mutation control (create form,
   * per-tag refresh + delete). All of them 403 at the middleware, so showing them
   * to an impersonating leader is a dead-end live-looking UI (P1-GATE2 F7).
   */
  readOnly?: boolean;
}) {
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshingTagId, setRefreshingTagId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/refresh/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Failed to create tag");
        return;
      }
      onTagsChange([...tags, data.tag]);
      setNewName("");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (tag: RefreshTag) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await fetch(`/api/refresh/tags/${tag.id}`, { method: "DELETE" });
      if (!res.ok) {
        setError("Failed to delete tag");
        return;
      }
      onTagsChange(tags.filter((t) => t.id !== tag.id));
      onAssignmentsPrune?.(tag.id);
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshTagged = async (tag: RefreshTag) => {
    if (busy || refreshingTagId) return;
    setRefreshingTagId(tag.id);
    setError(null);
    setStatus(null);
    try {
      const res = await fetch(`/api/refresh/tags/${tag.id}/refresh`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Failed to refresh tagged creators");
        return;
      }
      setStatus(typeof data.message === "string" ? data.message : `Queued ${data.queued ?? 0} creator(s)`);
    } finally {
      setRefreshingTagId(null);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-themed/50 font-medium uppercase tracking-wider">
        Inspiration Tags
      </p>
      {!readOnly && (
        <form onSubmit={handleCreate} className="flex items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New tag name"
            maxLength={50}
            className="flex-1 surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-xs text-themed placeholder:text-themed/40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
          />
          <button
            type="submit"
            disabled={busy || !newName.trim()}
            className="flex items-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
          >
            {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
            Add
          </button>
        </form>
      )}
      {error && <p className="text-[10px] text-red-400">{error}</p>}
      {status && <p className="text-[10px] text-emerald-400">{status}</p>}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {tags.map((tag) => (
            <span
              key={tag.id}
              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full border border-themed/30 text-themed/70"
              style={tagStyle(tag.color)}
            >
              {tag.name}
              {!readOnly && (
                <>
                  <button
                    type="button"
                    disabled={busy || refreshingTagId !== null}
                    onClick={() => void handleRefreshTagged(tag)}
                    className="text-themed/40 hover:text-blue-400 disabled:cursor-not-allowed transition-colors"
                    title={`Refresh tagged — ${tag.name}`}
                  >
                    {refreshingTagId === tag.id ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-2.5 h-2.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busy || refreshingTagId !== null}
                    onClick={() => void handleDelete(tag)}
                    className="text-themed/40 hover:text-red-400 disabled:cursor-not-allowed transition-colors"
                    title={`Delete ${tag.name}`}
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                  </button>
                </>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function InspirationSourceTagBadges({ tags }: { tags: RefreshTag[] }) {
  if (tags.length === 0) return null;
  return (
    <>
      {tags.map((tag) => (
        <span
          key={tag.id}
          className="text-[10px] px-1.5 py-0.5 rounded-full border border-themed/30 text-themed/70"
          style={tagStyle(tag.color)}
          title={tag.name}
        >
          {tag.name}
        </span>
      ))}
    </>
  );
}

export function InspirationSourceTagPicker({
  publicCreatorId,
  tags,
  assigned,
  onAssignmentChange,
}: {
  publicCreatorId: string;
  tags: RefreshTag[];
  assigned: RefreshTag[];
  onAssignmentChange: (publicCreatorId: string, next: RefreshTag[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const assignedIds = new Set(assigned.map((t) => t.id));

  const toggleTag = async (tag: RefreshTag) => {
    if (!publicCreatorId || busy) return;
    setBusy(true);
    const isAssigned = assignedIds.has(tag.id);
    try {
      const res = await fetch(`/api/refresh/tags/${tag.id}/targets`, {
        method: isAssigned ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicCreatorId }),
      });
      if (res.ok) {
        onAssignmentChange(
          publicCreatorId,
          isAssigned
            ? assigned.filter((t) => t.id !== tag.id)
            : [...assigned, tag],
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="relative">
      <summary
        className="list-none cursor-pointer text-themed/40 hover:text-themed/70 transition-colors"
        title="Manage tags"
        onClick={(e) => e.stopPropagation()}
      >
        {busy ? (
          <Loader2 className="w-3 h-3 animate-spin" />
        ) : (
          <Tag className="w-3 h-3" />
        )}
      </summary>
      <div
        className="absolute z-20 mt-1 min-w-[10rem] surface-secondary border border-themed rounded-lg p-2 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {tags.length === 0 ? (
          <p className="text-[10px] text-themed/50 px-1 py-0.5">No tags yet</p>
        ) : (
          <ul className="space-y-1">
            {tags.map((tag) => {
              const checked = assignedIds.has(tag.id);
              return (
                <li key={tag.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleTag(tag)}
                    className={`w-full text-left text-xs px-2 py-1 rounded-md transition-colors ${
                      checked
                        ? "bg-blue-600/20 text-blue-300"
                        : "text-themed/70 hover:bg-black/5 dark:hover:bg-white/5"
                    }`}
                  >
                    {tag.name}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
