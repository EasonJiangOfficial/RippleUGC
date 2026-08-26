"use client";

/**
 * Leader-facing editor management: invite video-editor staff and assign org
 * students to them. Mirrors components/va/VaManager.tsx.
 *
 * Rendered on the Editors tab of the unified Team page for both org kinds
 * (/brand/team and /community/team) — only the invite endpoint differs
 * (editor invites route through the org's own team-invite API, which
 * auto-provisions the coaching account). The editor↔student assignment API
 * (/api/brand/team/editor-assignments) is org-scoped server-side via
 * requireBrandOwner and serves BOTH org kinds.
 *
 * Unlike VAs (one creator → one VA, capped at 3), the editor↔student
 * relationship is MANY↔MANY: a student may have several editors and an editor
 * several students. There is no cap.
 *
 * MONEY-FREE: shows only names/emails — never pay/payout.
 *
 * ═══ V2.1 (Signal · Grid · Klein) ══════════════════════════════════════════
 * ⚠️ THIS BLOCK IS A SECTION, NOT A PAGE. All three hosts — /editor/assignments,
 * /brand/team and /community/team — render their own `PageHeader` above it, so
 * the heading here is an <h2>. It used to be an <h1>, which shipped two
 * competing page titles on every one of those routes.
 *
 * Cards are flat `surface-card` plates (radius 0, one hairline, no entry
 * animation); the assigned-student chips are tags — 1px current-colour border,
 * 2px radius, transparent fill — with Klein spent only on the PREFERRED chip,
 * so a roster of twenty students does not read as twenty primary actions.
 */
import { useCallback, useEffect, useState } from "react";
import { Plus, Star, X, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface Person {
  userId: string;
  name: string | null;
  email: string;
}

interface Student extends Person {
  preferredEditorUserId: string | null;
}

interface Assignment {
  editorUserId: string;
  creatorUserId: string;
}

interface EditorData {
  editors: Person[];
  students: Student[];
  assignments: Assignment[];
}

export function EditorManager({
  inviteEndpoint,
  assignEndpoint = "/api/brand/team/editor-assignments",
  // When true (e.g. folded onto the unified team page, which already renders
  // its own invite card), hide ONLY this component's internal invite form —
  // the editor roster + student assignment UI stays intact. Defaults to false
  // so standalone callers are unchanged.
  hideInvite = false,
  // True on the unified Team page's Editors tab, whose tab label and the
  // overview above it already name the subject — this component's own <h1>
  // would be the second one on the page. Drops the heading + blurb only; the
  // roster and assignment UI are untouched. Defaults false for standalone use.
  hideHeader = false,
  hidePreferences = false,
}: {
  inviteEndpoint?: string;
  assignEndpoint?: string;
  hideInvite?: boolean;
  hideHeader?: boolean;
  hidePreferences?: boolean;
}) {
  const [data, setData] = useState<EditorData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(assignEndpoint);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [assignEndpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const inviteEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !inviteEndpoint) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(inviteEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          name: inviteName.trim() || undefined,
          role: "EDITOR",
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? "Could not invite editor");
      setInviteEmail("");
      setInviteName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not invite editor");
    } finally {
      setBusy(false);
    }
  };

  const assign = async (editorUserId: string, creatorUserId: string) => {
    if (!creatorUserId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(assignEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editorUserId, creatorUserId }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? "Could not assign");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not assign");
    } finally {
      setBusy(false);
    }
  };

  const unassign = async (editorUserId: string, creatorUserId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(assignEndpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editorUserId, creatorUserId }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.error ?? "Could not unassign");
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unassign");
    } finally {
      setBusy(false);
    }
  };

  if (data === null && !error) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel label="Loading editors" size={28} />
      </div>
    );
  }

  const studentById = new Map((data?.students ?? []).map((c) => [c.userId, c]));
  const editorById = new Map((data?.editors ?? []).map((e) => [e.userId, e]));
  const studentsWithPreference = (data?.students ?? []).filter(
    (s) => s.preferredEditorUserId,
  );

  return (
    <div className="space-y-6">
      {!hideHeader && (
        <div>
          <h1 className="text-heading-3 text-themed">Video editors</h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Invite an editor and assign the students whose editing videos they
            work on. An editor only ever sees their assigned students&apos;
            videos in the editing phase, never money.
          </p>
        </div>
      )}
      {hideHeader && (
        <h2 className="text-caption text-themed">
          Student assignments
        </h2>
      )}

      {error && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-4 py-2 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {/* Invite — hidden when folded onto the unified team page. */}
      {!hideInvite && (
        <GlassCard className="space-y-3">
          <h2 className="flex items-center gap-1.5 text-caption text-themed">
            <UserPlus className="h-4 w-4" /> Invite an editor
          </h2>
          <form onSubmit={inviteEditor} className="flex flex-col gap-2 sm:flex-row">
            {/* `glass-input` is the canonical flat input: raised fill, the
                load-bearing 1px `--input-border` (3.47:1), radius 0, and a
                Klein border + 1px ring on focus. It replaces three hand-rolled
                copies of roughly the same declaration. */}
            <input
              type="email"
              required
              placeholder="editor@email.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              className="flex-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)]"
            />
            <input
              type="text"
              placeholder="Name (optional)"
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              className="rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)] sm:w-48"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
            >
              Invite
            </Button>
          </form>
        </div>
      )}

      {!hidePreferences && studentsWithPreference.length > 0 ? (
        <GlassCard className="space-y-3">
          <h2 className="text-caption text-themed">
            Student editor preferences
          </h3>
          <p className="text-body-sm text-themed-muted">
            Legacy saved preferences (if any). Editors are assigned by leaders, not chosen by creators.
          </p>
          <ul className="space-y-1.5">
            {studentsWithPreference.map((student) => {
              const pref = student.preferredEditorUserId
                ? editorById.get(student.preferredEditorUserId)
                : null;
              return (
                <li
                  key={student.userId}
                  className="surface-secondary flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body-sm"
                >
                  <span className="font-medium text-themed">
                    {student.name ?? student.email}
                  </span>
                  <span className="inline-flex items-center gap-1 text-themed-muted">
                    <Star className="h-3 w-3 text-themed-muted" />
                    {pref?.name ?? pref?.email ?? "Unknown editor"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {/* Editor roster + assignments. The empty state is the one display
          surface this block is allowed, and its copy follows `hideInvite`:
          "invite one above" is a lie on /editor/assignments, where the invite
          form is hidden and editors are invited from the team page. */}
      {(data?.editors ?? []).length === 0 ? (
        <GlassCard className="py-8 text-center">
          <p className="text-sm text-[var(--glass-text-muted)]">
            {hideInvite
              ? "No editors yet. Invite one on the Roster tab to get started."
              : "No editors yet. Invite one above to get started."}
          </p>
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {data!.editors.map((editor) => {
            const myStudentIds = data!.assignments
              .filter((a) => a.editorUserId === editor.userId)
              .map((a) => a.creatorUserId);
            const assignedSet = new Set(myStudentIds);
            // Many↔many: a student is available for THIS editor if not already
            // assigned to this editor (they may be assigned to others too).
            const availableStudents = (data?.students ?? []).filter(
              (c) => !assignedSet.has(c.userId),
            );
            return (
              <div key={editor.userId} className="surface-card space-y-3 p-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-body-sm font-medium text-themed">
                      {editor.name ?? editor.email}
                    </p>
                    <p className="truncate font-mono text-micro text-themed-muted">
                      {editor.email}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-micro uppercase tabular-nums text-themed-dim">
                    {myStudentIds.length} student
                    {myStudentIds.length === 1 ? "" : "s"}
                  </span>
                </div>

                {/* Assigned students — tag variant (1px current-colour border,
                    2px radius, transparent fill). Klein marks the PREFERRED
                    editor only; the rest carry the decorative hairline, so the
                    accent still means something in a long roster. */}
                <div className="flex flex-wrap gap-2">
                  {myStudentIds.length === 0 ? (
                    <span className="text-body-sm text-themed-muted">
                      No students assigned.
                    </span>
                  ) : (
                    myStudentIds.map((sid) => {
                      const s = studentById.get(sid);
                      const preferred = s?.preferredEditorUserId === editor.userId;
                      return (
                        <span
                          key={sid}
                          className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-themed ${
                            s?.preferredEditorUserId === editor.userId
                              ? "bg-[var(--surface-secondary)] ring-1 ring-[var(--border-strong)]"
                              : "bg-[var(--surface-secondary)]"
                          }`}
                        >
                          {s?.preferredEditorUserId === editor.userId ? (
                            <Star className="h-3 w-3 fill-current text-themed" aria-hidden />
                          ) : null}
                          {s?.name ?? s?.email ?? sid}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => unassign(editor.userId, sid)}
                            className="text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] disabled:opacity-50"
                            aria-label="Unassign student"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })
                  )}
                </div>

                {/* Add a student */}
                {availableStudents.length > 0 && (
                  <div className="flex items-center gap-2">
                    <Plus className="h-3.5 w-3.5 shrink-0 text-themed-muted" aria-hidden="true" />
                    <select
                      disabled={busy}
                      defaultValue=""
                      onChange={(e) => {
                        const v = e.target.value;
                        e.target.value = "";
                        if (v) void assign(editor.userId, v);
                      }}
                      className="glass-input h-9 px-2 text-body-sm outline-none"
                    >
                      <option value="" disabled>
                        Assign a student…
                      </option>
                      {availableStudents.map((c) => (
                        <option key={c.userId} value={c.userId}>
                          {c.name ?? c.email}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
