"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Community LEADERSHIP team card — manage the community's staff (the people
 * who run the community), as opposed to the creator roster invites that live
 * alongside it on /community/team.
 *
 * Mirrors the brand staff page (app/brand/team/page.tsx) against the
 * community-flavored API (`/api/community/team*`). Inviting an email with no
 * RippleUGC account auto-provisions a COACHING account and emails them their
 * credentials; an existing account is simply added alongside whatever it
 * already is. Email-delivery failures surface as an amber warning (the API's
 * `warning` field) — the member is still added either way.
 *
 * Management controls (invite / role change / remove) render only for the
 * OWNER seat, using the server-resolved `viewerRole` from GET (never a
 * client-side guess).
 */
import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { UserCog, UserPlus, Trash2, ChevronDown, Eye } from "lucide-react";
import { ShareableInviteLink } from "@/components/team/ShareableInviteLink";
import { safeJson } from "@/lib/safe-json";

interface LeaderEntry {
  id: string;
  userId?: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  isOwner: boolean;
  emailOnCreatorAlerts: boolean;
}

export function CommunityLeadersCard() {
  const { data: session } = useSession();
  const [team, setTeam] = useState<LeaderEntry[]>([]);
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [viewerMembershipRole, setViewerMembershipRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MANAGER");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");
  // Partial success: member added but their email could not be delivered.
  const [inviteWarning, setInviteWarning] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [changingRoleId, setChangingRoleId] = useState<string | null>(null);
  const [togglingAlertsId, setTogglingAlertsId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  const isOwner = viewerRole === "OWNER";
  // Owners AND managers may invite staff (the API enforces the same widening);
  // the role a manager can grant is capped to MANAGER/EDITOR/VA server-side.
  const canInvite = viewerRole === "OWNER" || viewerRole === "MANAGER";
  const currentUserId = session?.user
    ? ((session.user as { id?: string }).id ?? null)
    : null;

  const canManageAlertPrefs =
    isOwner ||
    viewerMembershipRole === "OWNER" ||
    viewerMembershipRole === "MANAGER";
  const canToggleAlerts = (member: LeaderEntry) =>
    !member.isOwner &&
    (canManageAlertPrefs || member.userId === currentUserId);

  const loadTeam = useCallback(async () => {
    try {
      const res = await fetch("/api/community/team");
      if (res.ok) {
        const data = await safeJson<{
          team: LeaderEntry[];
          viewerRole: string;
          viewerMembershipRole?: string;
        }>(res);
        if (data === null) return;
        setTeam(data.team);
        setViewerRole(data.viewerRole);
        setViewerMembershipRole(data.viewerMembershipRole ?? null);
      }
    } catch {
      // ignore — the zero-state renders
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;

    setInviting(true);
    setInviteError("");
    setInviteSuccess("");
    setInviteWarning("");

    try {
      const res = await fetch("/api/community/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role: inviteRole }),
      });

      const data = await res.json();
      if (!res.ok) {
        setInviteError(data.error ?? "Failed to invite");
        return;
      }

      // Uniform for new AND existing accounts — the API deliberately doesn't
      // reveal which (registered-email enumeration, Codex). Only the DELIVERY
      // claim varies: when the API reports the email could not be sent
      // (`warning`), don't say "we've emailed them" — the amber warning
      // below explains what happened (Bugbot).
      setInviteSuccess(
        data.warning
          ? `Added ${data.email ?? email} to the team.`
          : `Added ${data.email ?? email} to the team. We've emailed them.`,
      );
      if (data.warning) {
        setInviteWarning(data.warning);
      }
      setInviteEmail("");
      loadTeam();
      setTimeout(() => setInviteSuccess(""), 6000);
    } catch {
      setInviteError("Network error");
    } finally {
      setInviting(false);
    }
  };

  const handleRemove = async (memberId: string) => {
    if (!confirm("Remove this team member?")) return;

    setRemovingId(memberId);
    try {
      const res = await fetch(`/api/community/team/${memberId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        loadTeam();
      } else {
        const data = await res.json();
        alert(data.error ?? "Failed to remove");
      }
    } catch {
      alert("Network error");
    } finally {
      setRemovingId(null);
    }
  };

  // Owner-only: start a read-only "Preview as a team-member role" session for
  // this seat, then navigate so the middleware re-reads the cookie and the
  // preview banner appears (the server caps the owner's effective teamRole).
  const handleViewAsRole = async (member: LeaderEntry) => {
    if (!member.userId) return;
    setPreviewingId(member.id);
    try {
      const res = await fetch("/api/org/preview-role?orgKind=community", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: member.userId }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.redirect) {
        window.location.assign(data.redirect);
        return;
      }
      alert(data?.error ?? "Could not start preview");
    } catch {
      alert("Network error");
    } finally {
      setPreviewingId(null);
    }
  };

  const handleChangeRole = async (memberId: string, newRole: string) => {
    setChangingRoleId(memberId);
    try {
      const res = await fetch(`/api/community/team/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: newRole }),
      });
      if (res.ok) {
        loadTeam();
      } else {
        const data = await res.json();
        alert(data.error ?? "Failed to change role");
      }
    } catch {
      alert("Network error");
    } finally {
      setChangingRoleId(null);
    }
  };

  // Optimistic flip with rollback — the digest pref is low-stakes, so the
  // toggle responds immediately and reverts (with the API's error) on failure.
  const handleToggleAlerts = async (memberId: string, next: boolean) => {
    const prevTeam = team;
    setTogglingAlertsId(memberId);
    setTeam((t) =>
      t.map((m) =>
        m.id === memberId ? { ...m, emailOnCreatorAlerts: next } : m,
      ),
    );
    try {
      const res = await fetch(`/api/community/team/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailOnCreatorAlerts: next }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update email preference");
        setTeam(prevTeam);
      }
    } catch {
      alert("Network error");
      setTeam(prevTeam);
    } finally {
      setTogglingAlertsId(null);
    }
  };

  return (
    <div className="space-y-6">
    <GlassCard>
      <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
        <UserCog className="h-5 w-5 text-[var(--link)]" />
        <div>
          <h2 className="text-base font-semibold text-themed">
            Leadership team
          </h2>
          <p className="text-xs text-themed-muted">
            People who help run this community. New emails get an account with
            login credentials sent to them.
          </p>
        </div>
      </div>

      {canInvite && (
        <form
          onSubmit={handleInvite}
          className="mb-4 flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="email"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="teammate@example.com"
            className="glass-input h-10 flex-1 px-3 text-sm"
            required
          />
          <Select value={inviteRole || "__empty__"} onValueChange={(v) => setInviteRole(v)}>
            <SelectTrigger className="glass-input h-10 cursor-pointer px-3 text-sm sm:w-40" aria-label="Invite role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>

            <SelectItem value="MANAGER">Manager</SelectItem>
            <SelectItem value="EDITOR">Editor</SelectItem>
              <SelectItem value="HEAD_EDITOR">Head editor</SelectItem>
            <SelectItem value="VA">VA</SelectItem>
                      </SelectContent>
          </Select>
          <Button
            type="submit"
            size="sm"
            disabled={inviting || !inviteEmail.trim()}
            isLoading={inviting}
          >
            <UserPlus className="mr-1.5 h-4 w-4" />
            Add to team
          </Button>
        </form>
      )}
      {inviteError && (
        <p className="mb-3 text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)]">
          {inviteError}
        </p>
      )}
      {inviteSuccess && (
        <p className="mb-3 text-sm text-[var(--color-success)]">
          {inviteSuccess}
        </p>
      )}
      {inviteWarning && (
        <p className="mb-3 text-sm text-[var(--color-warning)]">
          {inviteWarning}
        </p>
      )}

      {loading ? (
        <div className="flex justify-center py-8">
          <Spinner size="lg" />
        </div>
      ) : (
        <div className="space-y-2">
          {team.map((member) => (
            <div
              key={member.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg surface-secondary p-3"
            >
              {member.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={member.image}
                  alt=""
                  className="h-10 w-10 rounded-full object-cover"
                />
              ) : (
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-themed bg-[var(--accent-fill)]/15 text-sm font-medium text-themed">
                  {(member.name ?? member.email)[0]?.toUpperCase()}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-themed">
                  {member.name ?? "Unnamed"}
                </p>
                <p className="truncate text-xs text-themed-muted">
                  {member.email}
                </p>
              </div>

              {/* Per-member digest opt-out. Owner row excluded: the org
                  account's toggle lives in community settings (profile API). */}
              {!member.isOwner && (
                <label
                  className="flex items-center gap-1.5 text-xs text-themed-muted"
                  title="Creator alert emails"
                >
                  <input
                    type="checkbox"
                    checked={member.emailOnCreatorAlerts}
                    disabled={
                      !canToggleAlerts(member) || togglingAlertsId === member.id
                    }
                    onChange={(e) =>
                      handleToggleAlerts(member.id, e.target.checked)
                    }
                    aria-label={`Creator alert emails for ${member.email}`}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent-fill)] disabled:cursor-not-allowed disabled:opacity-50"
                  />
                  <span className="hidden sm:inline">Creator alert emails</span>
                </label>
              )}

              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  member.role === "OWNER"
                    ? "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]"
                    : "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]"
                }`}
              >
                {member.role}
              </span>

              {isOwner && !member.isOwner && (
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Select value={member.role || "__empty__"} onValueChange={(v) =>
                        handleChangeRole(member.id, v)} disabled={changingRoleId === member.id}>
                      <SelectTrigger className="glass-input cursor-pointer appearance-none rounded-lg px-3 py-1.5 pr-7 text-xs disabled:opacity-50" id={True}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>

                      <SelectItem value="OWNER">Owner</SelectItem>
                      <SelectItem value="MANAGER">Manager</SelectItem>
                      <SelectItem value="EDITOR">Editor</SelectItem>
              <SelectItem value="HEAD_EDITOR">Head editor</SelectItem>
                      <SelectItem value="VA">VA</SelectItem>
                                          </SelectContent>
                    </Select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-themed-muted" />
                  </div>

                  {member.userId && (
                    <button
                      onClick={() => handleViewAsRole(member)}
                      disabled={previewingId === member.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50"
                      title="Preview what this seat can see (read-only)"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {previewingId === member.id ? "Starting…" : "View as this role"}
                    </button>
                  )}

                  <button
                    onClick={() => handleRemove(member.id)}
                    disabled={removingId === member.id}
                    className="rounded-lg p-1.5 text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] disabled:opacity-50 dark:text-[var(--color-danger)]"
                    title="Remove member"
                    aria-label="Remove member"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </GlassCard>

      {/* Owners AND managers may manage shareable links (the API widens link
          management to managers too) — gate on canInvite, not owner-only. */}
      {canInvite && <ShareableInviteLink apiBase="/api/community/team" />}
    </div>
  );
}
