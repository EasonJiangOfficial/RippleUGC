"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Users, UserPlus, Trash2, ChevronDown, Eye } from "lucide-react";
import { ShareableInviteLink } from "@/components/team/ShareableInviteLink";
import { EditorManager } from "@/components/editor/EditorManager";
import { VaManager } from "@/components/va/VaManager";

interface TeamMember {
  id: string;
  userId?: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  isOwner: boolean;
  emailOnCreatorAlerts: boolean;
}

export default function BrandTeamPage() {
  const { data: session } = useSession();
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MANAGER");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");
  // Partial-success state: the member was added but their (credentials /
  // notification) email could not be delivered — the API surfaces this as
  // `warning` and the inviter needs to see it (amber, not red: nothing failed
  // destructively, but action may be needed).
  const [inviteWarning, setInviteWarning] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [changingRoleId, setChangingRoleId] = useState<string | null>(null);
  const [togglingAlertsId, setTogglingAlertsId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  // SERVER-resolved viewer role from GET /api/brand/team — the owner-only
  // controls gate on THIS, not on `session.role === "BRAND"` (Bugbot: a
  // delegated OWNER team member has a CREATOR session role, and the mutation
  // routes' requireBrandOwner legitimately allow them — the UI must match the
  // API's authority, like CommunityLeadersCard's viewerRole pattern).
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [viewerMembershipRole, setViewerMembershipRole] = useState<string | null>(null);

  const currentUserRole = session?.user
    ? (session.user as { role?: string }).role
    : null;
  const currentUserId = session?.user
    ? ((session.user as { id?: string }).id ?? null)
    : null;
  const isBrandOwner = currentUserRole === "BRAND" || viewerRole === "OWNER";
  // Owners AND managers may invite staff (the API enforces the same widening);
  // the role a manager can grant is capped to MANAGER/EDITOR/VA server-side.
  const canInvite = isBrandOwner || viewerRole === "MANAGER";

  // Org account / OWNER / MANAGER may flip any member row; other staff only
  // their own row. Uses the raw membership role from the team API.
  const canManageAlertPrefs =
    isBrandOwner ||
    viewerMembershipRole === "OWNER" ||
    viewerMembershipRole === "MANAGER";
  const canToggleAlerts = (member: TeamMember) =>
    !member.isOwner &&
    (canManageAlertPrefs || member.userId === currentUserId);

  const loadTeam = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/team");
      if (res.ok) {
        const data = await res.json();
        setTeam(data.team);
        setViewerRole(data.viewerRole ?? null);
        setViewerMembershipRole(data.viewerMembershipRole ?? null);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;

    setInviting(true);
    setInviteError("");
    setInviteSuccess("");
    setInviteWarning("");

    try {
      const res = await fetch("/api/brand/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });

      const data = await res.json();
      if (!res.ok) {
        setInviteError(data.error ?? "Failed to invite");
        return;
      }

      // One uniform message for new AND existing accounts — the API
      // deliberately doesn't say which (Codex: that would let an inviter
      // probe whether arbitrary emails are registered). Only the DELIVERY
      // claim varies: when the API reports the email could not be sent
      // (`warning`), don't say "we've emailed them" — the amber warning
      // below explains what happened (Bugbot).
      setInviteSuccess(
        data.warning
          ? `Added ${data.email ?? inviteEmail} to the team.`
          : `Added ${data.email ?? inviteEmail} to the team. We've emailed them.`,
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
      const res = await fetch(`/api/brand/team/${memberId}`, {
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
  const handleViewAsRole = async (member: TeamMember) => {
    if (!member.userId) return;
    setPreviewingId(member.id);
    try {
      const res = await fetch("/api/org/preview-role?orgKind=brand", {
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
      const res = await fetch(`/api/brand/team/${memberId}`, {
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
      const res = await fetch(`/api/brand/team/${memberId}`, {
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
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your <span className="font-display italic text-[var(--link)]">team</span>
        </h1>
        <p className="text-sm text-themed-muted mt-1">
          Manage who has access to your brand account.
        </p>
      </div>

      {canInvite && (
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <UserPlus className="h-5 w-5 text-[var(--link)]" />
            <h2 className="text-base font-semibold text-themed">Invite Team Member</h2>
          </div>
          <form onSubmit={handleInvite} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="team@example.com"
              className="glass-input flex-1 h-10 px-3 text-sm"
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
              Invite
            </Button>
          </form>
          {inviteError && (
            <p className="text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)] mt-2">{inviteError}</p>
          )}
          {inviteSuccess && (
            <p className="text-sm text-[var(--color-success)] mt-2">{inviteSuccess}</p>
          )}
          {inviteWarning && (
            <p className="text-sm text-[var(--color-warning)] mt-2">{inviteWarning}</p>
          )}
        </GlassCard>
      )}

      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Users className="h-5 w-5 text-[var(--link)]" />
          <h2 className="text-base font-semibold text-themed">Team Members</h2>
        </div>

        {loading ? (
          <p className="text-sm text-themed-muted py-8 text-center">
            Loading team...
          </p>
        ) : team.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Users className="h-10 w-10 text-themed-dim mb-3" />
            <p className="text-sm text-themed-muted">No team members yet</p>
          </div>
        ) : (
          <div className="space-y-2">
            {team.map((member) => (
              <div
                key={member.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 rounded-lg surface-secondary"
              >
                {member.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={member.image}
                    alt=""
                    className="w-10 h-10 rounded-full object-cover"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-[var(--accent-fill)]/15 border border-themed flex items-center justify-center text-sm font-medium text-themed">
                    {(member.name ?? member.email)[0]?.toUpperCase()}
                  </div>
                )}

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-themed truncate">
                    {member.name ?? "Unnamed"}
                  </p>
                  <p className="text-xs text-themed-muted truncate">
                    {member.email}
                  </p>
                </div>

                {/* Per-member digest opt-out. Owner row excluded: the org
                    account's toggle lives in Settings (profile API). */}
                {!member.isOwner && (
                  <label
                    className="flex items-center gap-1.5 text-xs text-themed-muted"
                    title="Creator alert emails"
                  >
                    <input
                      type="checkbox"
                      checked={member.emailOnCreatorAlerts}
                      disabled={
                        !canToggleAlerts(member) ||
                        togglingAlertsId === member.id
                      }
                      onChange={(e) =>
                        handleToggleAlerts(member.id, e.target.checked)
                      }
                      aria-label={`Creator alert emails for ${member.email}`}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent-fill)] disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <span className="hidden sm:inline">
                      Creator alert emails
                    </span>
                  </label>
                )}

                <span
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                    member.role === "OWNER"
                      ? "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]"
                      : "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]"
                  }`}
                >
                  {member.role}
                </span>

                {isBrandOwner && !member.isOwner && (
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Select value={member.role || "__empty__"} onValueChange={(v) =>
                          handleChangeRole(member.id, v)} disabled={changingRoleId === member.id}>
                        <SelectTrigger className="appearance-none glass-input text-xs px-3 py-1.5 pr-7 rounded-lg cursor-pointer disabled:opacity-50" id={True}>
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
                      <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-themed-muted pointer-events-none" />
                    </div>

                    {member.userId && (
                      <button
                        onClick={() => handleViewAsRole(member)}
                        disabled={previewingId === member.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50"
                        title="Preview what this seat can see (read-only)"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {previewingId === member.id ? "Starting…" : "View as this role"}
                      </button>
                    )}

                    <button
                      onClick={() => handleRemove(member.id)}
                      disabled={removingId === member.id}
                      className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)] dark:text-[var(--color-danger)] transition-colors disabled:opacity-50"
                      title="Remove member"
                      aria-label="Remove member"
                    >
                      <Trash2 className="w-4 h-4" />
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
      {canInvite && <ShareableInviteLink apiBase="/api/brand/team" />}

      {/* Editor↔student and VA↔creator ASSIGNMENT management, folded in from
          the former /brand/team/editors and /brand/team/va pages (now
          redirects). The assignment APIs are org-scoped server-side. */}
      <div className="border-t border-themed pt-6">
        <EditorManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
      <div className="border-t border-themed pt-6">
        <VaManager inviteEndpoint="/api/brand/team" hideInvite />
      </div>
    </div>
  );
}
