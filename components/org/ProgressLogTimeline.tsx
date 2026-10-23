"use client";

/**
 * ProgressLogTimeline — the daily progress-log JOURNAL rendered on BOTH
 * creator profile pages (brand + community), parameterized exactly like
 * CreatorTracker/MemberStatusPicker (`orgKind`, `creatorId`, `readOnly` for
 * View-as).
 *
 * - A compact "Add a note…" composer at the top — the LEADER's write path
 *   (POST /api/org/members/[id]/progress-log). Hidden under `readOnly`
 *   (View-as), same rule as MemberStatusPicker/CreatorTracker.
 * - Below: the timeline, newest first, with a "Load more" cursor. Each row:
 *   relative date, an authorRole badge ("You" for the viewing leader's own
 *   notes, "Leader note" for another manager's, plain name for the member's
 *   own), a "Private" badge on staff-only entries, body text, and — for a
 *   leader viewer — a delete affordance (moderation, every row, per the DELETE
 *   route's semantics).
 *
 * VISIBILITY. This is a LEADER surface, so it shows EVERY entry. Owner,
 * 2026-08-10: "notes on brand or community side should not be visible to the
 * creator" — so EVERY leader-authored note is staff-only now, whether it came
 * from this composer or from Discord's `/note`. The composer below writes
 * PRIVATE, and the creator's own progress view excludes leader entries outright
 * (lib/org/progress-log.ts's CREATOR_VISIBLE_ENTRY_SCOPE now scopes on
 * authorRole as well as visibility, which also retires the leader notes already
 * stored as SHARED). Private rows stay badged rather than hidden here: this is
 * the surface where a manager reads their own notes back. The "Private" badge
 * itself is keyed on `authorRole === "LEADER"`, NOT `visibility === "PRIVATE"`
 * — the read scope's authorRole clause is what is actually retroactive, so a
 * pre-2026-08-10 LEADER row still holding the old `visibility: SHARED` default
 * must still read as private here, or the badge lies about which rows the
 * creator can see.
 * - Empty state: "No updates yet — nothing posted, and no notes added."
 *
 * There is deliberately NO leader-facing edit: a leader edits their own note
 * by deleting and reposting (mirrors the API's own PATCH-free surface).
 */
import { useCallback, useEffect, useState } from "react";
import { Lock, Trash2 } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import type { ProgressLogEntryPayload } from "@/lib/org/progress-log";

type ProgressLogOrgKind = "brand" | "community";

interface Props {
  orgKind: ProgressLogOrgKind;
  creatorId: string;
  /** Static, control-free rendering for read-only "View as". */
  readOnly?: boolean;
}

const PAGE_SIZE = 50;
const BODY_MAX = 2000;

function fmtRelativeDate(iso: string): string {
  // UTC: date-only values are stored at UTC midnight; format in UTC so the
  // day shown matches what was entered (mirrors MyTodosCard's own fmtDate).
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The author badge text for one row, from the viewer's perspective. */
function authorLabel(entry: ProgressLogEntryPayload): string {
  if (entry.authorRole === "LEADER") {
    return entry.editable ? "You" : "Leader note";
  }
  return entry.authorName ?? "Member";
}

export function ProgressLogTimeline({ orgKind, creatorId, readOnly = false }: Props) {
  const toast = useToast();
  const [entries, setEntries] = useState<ProgressLogEntryPayload[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState("");
  const [posting, setPosting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/org/members/${creatorId}/progress-log?orgKind=${orgKind}&limit=${PAGE_SIZE}`,
      );
      if (!res.ok) throw new Error("load-failed");
      const data: { entries: ProgressLogEntryPayload[] } = await res.json();
      setEntries(data.entries);
      setHasMore(data.entries.length === PAGE_SIZE);
    } catch {
      setEntries([]);
      toast.error("Could not load the progress log");
    }
  }, [creatorId, orgKind, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    if (!entries || entries.length === 0 || loadingMore) return;
    setLoadingMore(true);
    try {
      const before = entries[entries.length - 1].id;
      const res = await fetch(
        `/api/org/members/${creatorId}/progress-log?orgKind=${orgKind}&limit=${PAGE_SIZE}&before=${before}`,
      );
      if (!res.ok) throw new Error("load-more-failed");
      const data: { entries: ProgressLogEntryPayload[] } = await res.json();
      setEntries((cur) => [...(cur ?? []), ...data.entries]);
      setHasMore(data.entries.length === PAGE_SIZE);
    } catch {
      toast.error("Could not load more entries");
    } finally {
      setLoadingMore(false);
    }
  }, [entries, loadingMore, creatorId, orgKind, toast]);

  const post = useCallback(async () => {
    const body = note.trim();
    if (!body || posting) return;
    setPosting(true);
    try {
      const res = await fetch(
        `/api/org/members/${creatorId}/progress-log?orgKind=${orgKind}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Could not post" }));
        throw new Error(err.error ?? "Could not post");
      }
      const data: { entry: ProgressLogEntryPayload } = await res.json();
      setEntries((cur) => [data.entry, ...(cur ?? [])]);
      setNote("");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not post");
    } finally {
      setPosting(false);
    }
  }, [note, posting, creatorId, orgKind, toast]);

  const remove = useCallback(
    async (entryId: string) => {
      if (deletingId) return;
      setDeletingId(entryId);
      const prev = entries;
      setEntries((cur) => (cur ?? []).filter((e) => e.id !== entryId));
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/progress-log/${entryId}?orgKind=${orgKind}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 404) {
          throw new Error("Could not delete entry");
        }
      } catch (err: unknown) {
        setEntries(prev);
        toast.error(err instanceof Error ? err.message : "Could not delete entry");
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId, entries, creatorId, orgKind, toast],
  );

  return (
    <div className="surface-card p-6">
      <h2 className="mb-1 text-body-sm text-themed">Progress log</h2>
      <p className="mb-4 text-sm text-themed-muted">
        A dated journal: the creator&apos;s own daily check-ins, plus any
        notes you add.
      </p>

      {!readOnly && (
        <div className="mb-5 space-y-2 rounded-xl surface-secondary p-3">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={BODY_MAX}
            rows={2}
            placeholder="Add a note…"
            className="w-full resize-y rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
          />
          <div className="flex items-center justify-between">
            <span className="text-xs text-themed-dim tabular-nums">
              {note.length}/{BODY_MAX}
            </span>
            {/* Say which way this composer writes. Notes posted HERE are
                PRIVATE — org staff only, exactly like Discord's `/note`. The
                line stays even though every leader note is private now: a
                manager typing about a student should be able to see, without
                testing it, that the student can't read it back. */}
            <span className="text-xs text-themed-dim">
              Notes posted here are private to your team
            </span>
            <button
              type="button"
              onClick={() => void post()}
              disabled={!note.trim() || posting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
            >
              Post
            </button>
          </div>
        </div>
      )}

      {entries === null ? (
        <p className="text-sm text-themed-muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-themed-muted">
          No updates yet: nothing posted, and no notes added.
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-start justify-between gap-3 rounded-lg surface-secondary px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-themed-dim">
                    <span className="font-medium text-themed">
                      {authorLabel(entry)}
                    </span>
                    <span aria-hidden>·</span>
                    <span>{fmtRelativeDate(entry.entryDate)}</span>
                    {/* Badge every LEADER entry, not just entry.visibility ===
                        "PRIVATE". CREATOR_VISIBLE_ENTRY_SCOPE excludes the
                        creator's read on authorRole alone (owner, 2026-08-10)
                        — that half is deliberately RETROACTIVE, with no data
                        backfill, so a LEADER row written before that fix can
                        still be sitting in the DB with the old `visibility:
                        SHARED` default even though it is already unreadable
                        by the creator. Keying the badge off `visibility` alone
                        left those legacy rows displayed unbadged next to
                        identical post-fix rows that ARE badged — the "one
                        note says Private, the other doesn't" report. authorRole
                        is what the read scope actually enforces, so it is what
                        the badge must key off too. Badged here so a manager
                        can tell at a glance which rows the creator has read,
                        and so nobody replies to a private note as though it
                        were shared. */}
                    {entry.authorRole === "LEADER" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 font-medium text-[var(--color-warning)]">
                        <Lock className="h-3 w-3" aria-hidden />
                        Private
                      </span>
                    )}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-themed">
                    {entry.body}
                  </p>
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => void remove(entry.id)}
                    disabled={deletingId === entry.id}
                    className="shrink-0 rounded-md p-1.5 text-themed-dim transition hover:text-[var(--color-danger)] disabled:opacity-40"
                    aria-label="Delete entry"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {hasMore && (
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="mt-3 text-sm font-medium text-[var(--color-primary)] transition hover:underline disabled:opacity-40"
            >
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
