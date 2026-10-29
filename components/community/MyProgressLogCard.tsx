"use client";

/**
 * MyProgressLogCard — the member SELF-REPORT composer for the daily progress
 * logger, mounted in CreatorWorkspaceHub (the generic /dashboard) alongside
 * MyTodosCard. Community-first (see the spec's §4 justification: every
 * self-service surface in this codebase is community-scoped; there is no
 * brand-side precedent for a creator opting to self-report into a brand's
 * roster).
 *
 * - A single "Today's update…" textarea + char counter + Post button.
 * - If the member already posted today, the composer shows THAT entry
 *   inline in an editable state instead of a blank box (same-day edit
 *   window) — never lets them accidentally post a second, separate entry.
 * - A multi-community org picker appears only when the member belongs to
 *   >1 community (their FULL community list, not just ones they've already
 *   posted in — see lib/community/member-progress-log.ts's
 *   getMemberCommunityOrgs).
 * - A collapsed "Recent updates" list below (their own log, across every
 *   community, each annotated with which community when >1).
 */
import { useCallback, useEffect, useState } from "react";
import { NotebookPen } from "lucide-react";
import { SelectField } from "@/components/ui/SelectField";

interface MemberCommunityOrg {
  orgId: string;
  orgName: string;
}

interface MemberProgressLogEntry {
  id: string;
  orgId: string;
  orgName: string;
  authorRole: "MEMBER" | "LEADER";
  authorName: string | null;
  entryDate: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  editable: boolean;
}

const BODY_MAX = 2000;

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function MyProgressLogCard() {
  const [entries, setEntries] = useState<MemberProgressLogEntry[] | null>(null);
  const [communities, setCommunities] = useState<MemberCommunityOrg[]>([]);
  const [draft, setDraft] = useState("");
  const [orgId, setOrgId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/community/member/progress-log");
      if (!res.ok) throw new Error("load-failed");
      const data: {
        entries?: MemberProgressLogEntry[];
        communities?: MemberCommunityOrg[];
      } = await res.json();
      setEntries(data.entries ?? []);
      setCommunities(data.communities ?? []);
    } catch {
      setEntries([]);
      setCommunities([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Today's own entry (MEMBER-authored, still inside the same-day edit
  // window) — computeEditable already encodes "authored by me AND today".
  const todayEntry =
    entries?.find((e) => e.authorRole === "MEMBER" && e.editable) ?? null;

  useEffect(() => {
    if (todayEntry) setDraft(todayEntry.body);
  }, [todayEntry?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The picked community while it is still listed, else the first one.
  const pickedOrgId = communities.some((c) => c.orgId === orgId)
    ? orgId
    : (communities[0]?.orgId ?? "");

  const post = useCallback(async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch("/api/community/member/progress-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The picker shows the first community until one is picked (or when
        // the pick left the list), so post to that one too: an untouched
        // picker used to send orgId "" and the server refused it.
        body: JSON.stringify(
          communities.length > 1 ? { body, orgId: pickedOrgId } : { body },
        ),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "" }));
        setErr(data.error || "Couldn't post your update");
        return;
      }
      await load();
    } catch {
      setErr("Couldn't post your update");
    } finally {
      setSaving(false);
    }
  }, [draft, saving, communities, pickedOrgId, load]);

  const update = useCallback(async () => {
    if (!todayEntry || saving) return;
    const body = draft.trim();
    if (!body) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`/api/community/member/progress-log/${todayEntry.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "" }));
        setErr(data.error || "Couldn't update your entry");
        return;
      }
      await load();
    } catch {
      setErr("Couldn't update your entry");
    } finally {
      setSaving(false);
    }
  }, [todayEntry, draft, saving, load]);

  if (entries === null) return null; // loading — no flash of an empty card

  const recent = entries.filter((e) => e.id !== todayEntry?.id);

  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-3 flex items-center gap-2">
        <NotebookPen className="h-4 w-4 text-[var(--color-primary)]" />
        <h3 className="text-sm font-semibold text-themed">Progress log</h3>
      </div>

      <div className="space-y-2">
        {communities.length > 1 && (
          <div>
            <label htmlFor="progress-log-community" className="text-xs text-themed-dim">
              Community
            </label>
            <SelectField
              id="progress-log-community"
              aria-label="Community"
              value={pickedOrgId}
              onValueChange={setOrgId}
              options={communities.map((c) => ({ value: c.orgId, label: c.orgName }))}
              className="mt-1"
            />
          </div>
        )}

        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={BODY_MAX}
          rows={2}
          placeholder={todayEntry ? undefined : "Today's update…"}
          className="w-full resize-y rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
        />
        <div className="flex items-center justify-between">
          <span className="text-xs text-themed-dim tabular-nums">
            {draft.length}/{BODY_MAX}
          </span>
          <button
            type="button"
            onClick={() => void (todayEntry ? update() : post())}
            disabled={!draft.trim() || saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40"
          >
            {todayEntry ? "Update" : "Post"}
          </button>
        </div>
        {err && <p className="text-xs text-[var(--color-danger)]">{err}</p>}
      </div>

      {recent.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs font-medium text-themed-dim hover:text-themed">
            Recent updates
          </summary>
          <ul className="mt-2 space-y-1.5">
            {recent.map((e) => (
              <li key={e.id} className="text-xs text-themed-muted">
                <span className="font-medium text-themed">{fmtDate(e.entryDate)}</span>
                {communities.length > 1 && (
                  <span className="text-themed-dim"> · {e.orgName}</span>
                )}
                {/* No "leader note" branch here: the API
                    (CREATOR_VISIBLE_ENTRY_SCOPE) never returns a LEADER-
                    authored entry to the creator's own read, so every row
                    this card can ever render is the creator's own MEMBER
                    check-in. A dead authorRole==="LEADER" branch would imply
                    otherwise. */}
                <p className="mt-0.5 whitespace-pre-wrap text-themed">{e.body}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
