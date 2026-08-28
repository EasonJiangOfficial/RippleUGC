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
 */
import { useCallback, useEffect, useState } from "react";
import { Plus, Star, X, UserPlus } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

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
  // ⚠️ ALSO RENDERED ON THE ORG LEADER'S TEAM PAGE, which is OUTSIDE
  // EditorLocaleProvider — `useEditorT` resolves to English there, so that
  // surface keeps exactly the strings it had. See lib/i18n/en/earnings.ts.
  const t = useEditorT("earnings");
  const [data, setData] = useState<EditorData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(assignEndpoint);
      if (!res.ok)
        throw new Error(t("staff.error.loadFailed", { status: res.status }));
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("staff.error.generic"));
    }
  }, [assignEndpoint, t]);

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
      if (!res.ok)
        throw new Error(payload.error ?? t("staff.error.inviteFailed"));
      setInviteEmail("");
      setInviteName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("staff.error.inviteFailed"));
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
      if (!res.ok) throw new Error(payload.error ?? t("staff.error.assignFailed"));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("staff.error.assignFailed"));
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
        throw new Error(payload.error ?? t("staff.error.unassignFailed"));
      }
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t("staff.error.unassignFailed"),
      );
    } finally {
      setBusy(false);
    }
  };

  if (data === null && !error) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Spinner />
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
          <h1 className="text-heading-3 text-themed">{t("staff.title")}</h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            {t("staff.blurb")}
          </p>
        </div>
      )}
      {hideHeader && (
        <h2 className="text-caption text-themed">
          {t("staff.assignments.title")}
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
            <UserPlus className="h-4 w-4" /> {t("staff.invite.title")}
          </h2>
          <form onSubmit={inviteEditor} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              // An email address is LTR in every language — see the note on
              // the portfolio URL field in EditorApplicationForm.tsx.
              dir="ltr"
              required
              // See the same placeholder in EditorPayoutDestinationCard.tsx.
              // i18n-exempt: a sample ADDRESS, not copy.
              placeholder="editor@email.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              className="flex-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)]"
            />
            <input
              type="text"
              placeholder={t("staff.invite.namePlaceholder")}
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              className="rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)] sm:w-48"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
            >
              {t("staff.invite.cta")}
            </button>
          </form>
        </GlassCard>
      )}

      {!hidePreferences && studentsWithPreference.length > 0 ? (
        <GlassCard className="space-y-3">
          <h2 className="text-caption text-themed">
            {t("staff.preferences.title")}
          </h2>
          <p className="text-xs text-[var(--glass-text-muted)]">
            {t("staff.preferences.blurb")}
          </p>
          <ul className="space-y-1.5">
            {studentsWithPreference.map((student) => {
              const pref = student.preferredEditorUserId
                ? editorById.get(student.preferredEditorUserId)
                : null;
              return (
                <li
                  key={student.userId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg surface-secondary px-3 py-2 text-xs"
                >
                  <span className="font-medium text-themed">
                    {student.name ?? student.email}
                  </span>
                  <span className="inline-flex items-center gap-1 text-themed-muted">
                    <Star className="h-3 w-3 text-themed-muted" />
                    {pref?.name ?? pref?.email ?? t("staff.preferences.unknownEditor")}
                  </span>
                </li>
              );
            })}
          </ul>
        </GlassCard>
      ) : null}

      {/* Editor roster + assignments */}
      {(data?.editors ?? []).length === 0 ? (
        <GlassCard className="py-8 text-center">
          <p className="text-sm text-[var(--glass-text-muted)]">
            {hideInvite
              ? t("staff.empty.rosterTab")
              : t("staff.empty.above")}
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
              <GlassCard key={editor.userId} className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-themed">
                      {editor.name ?? editor.email}
                    </p>
                    <p className="truncate text-xs text-[var(--glass-text-muted)]">
                      {editor.email}
                    </p>
                  </div>
                  <span className="text-xs text-[var(--glass-text-dim)]">
                    {/* TWO KEYS, ONE TERNARY — the split lib/i18n/catalogue.ts
                        prescribes instead of a plural engine. */}
                    {myStudentIds.length === 1
                      ? t("staff.editor.studentCount.one", {
                          count: myStudentIds.length,
                        })
                      : t("staff.editor.studentCount.many", {
                          count: myStudentIds.length,
                        })}
                  </span>
                </div>

                {/* Assigned students */}
                <div className="flex flex-wrap gap-2">
                  {myStudentIds.length === 0 ? (
                    <span className="text-xs text-[var(--glass-text-muted)]">
                      {t("staff.editor.noStudents")}
                    </span>
                  ) : (
                    myStudentIds.map((sid) => {
                      const s = studentById.get(sid);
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
                            className="text-[var(--glass-text-dim)] hover:text-[var(--color-danger)] disabled:opacity-50"
                            aria-label={t("staff.editor.unassign")}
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
                    <Plus className="h-3.5 w-3.5 text-[var(--glass-text-muted)]" />
                    <select
                      disabled={busy}
                      defaultValue=""
                      onChange={(e) => {
                        const v = e.target.value;
                        e.target.value = "";
                        if (v) void assign(editor.userId, v);
                      }}
                      className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed outline-none"
                    >
                      <option value="" disabled>
                        {t("staff.editor.assignPlaceholder")}
                      </option>
                      {availableStudents.map((c) => (
                        <option key={c.userId} value={c.userId}>
                          {c.name ?? c.email}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </GlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
