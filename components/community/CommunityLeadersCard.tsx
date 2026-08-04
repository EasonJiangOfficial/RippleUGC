"use client";

/**
 * The staff / leadership team card — ONE implementation, both org kinds.
 *
 * Consolidation (redesign plan unit 4.3): `app/brand/team/page.tsx` carried a
 * 396-line inline reimplementation of this card — same state machine, same
 * five endpoints, same markup, different copy. That copy is gone; the brand
 * page now renders this with `org="brand"` and the community page keeps the
 * default. Everything that varies lives in ORG_COPY plus the two derived
 * endpoints (`/api/{org}/team`, `?orgKind={org}`).
 *
 * The one genuine behavioural difference between the two is preserved and
 * brand-only: the brand ORG ACCOUNT carries session role `BRAND` and is the
 * owner even when the team API resolves no membership row for it. A delegated
 * OWNER team member has a CREATOR session role instead, which is why the
 * owner-only controls otherwise gate on the SERVER-resolved `viewerRole` from
 * GET (never a client-side guess) — that matches the mutation routes'
 * `requireBrandOwner`.
 *
 * Inviting an email with no RippleUGC account auto-provisions an account and
 * emails them their credentials; an existing account is simply added alongside
 * whatever it already is. Email-delivery failures surface as a warning (the
 * API's `warning` field) — the member is still added either way.
 *
 * CREATOR invites are a different surface (community: the Creators tab /
 * CommunityInviteCard); this card is staff only.
 */
import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { UserCog, Users, UserPlus, Trash2, ChevronDown, Eye } from "lucide-react";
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

export type TeamOrgKind = "brand" | "community";

/** Everything that differs between the two surfaces. */
const ORG_COPY = {
  brand: {
    icon: Users,
    title: "Team members",
    description:
      "People with access to your brand account. New emails get an account with login credentials sent to them.",
    placeholder: "team@example.com",
    submit: "Invite",
    emptyTitle: "No team members yet",
    emptyBody:
      "Invite a manager, editor or VA and they show up here with their role.",
  },
  community: {
    icon: UserCog,
    title: "Leadership team",
    description:
      "People who help run this community. New emails get an account with login credentials sent to them.",
    placeholder: "teammate@example.com",
    submit: "Add to team",
    emptyTitle: "No leadership team yet",
    emptyBody:
      "Add a manager, editor or VA and they show up here with their role.",
  },
} as const;

/**
 * Role as a TAG, not a pill: 1px current-colour border, 2px radius (the
 * sub-24px exception), mono micro-caps. Colour is inline rather than a
 * templated class so Tailwind can never purge it.
 */
function RoleTag({ role }: { role: string }) {
  const color = role === "OWNER" ? "var(--color-warning)" : "var(--color-primary)";
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase"
      style={{ color }}
    >
      {role}
    </span>
  );
}

export function CommunityLeadersCard({
  org = "community",
}: {
  org?: TeamOrgKind;
}) {
  const copy = ORG_COPY[org];
  const HeaderIcon = copy.icon;
  const apiBase = `/api/${org}/team`;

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

  const sessionRole = session?.user
    ? (session.user as { role?: string }).role
    : null;
  // Brand-only escape hatch — see the file header.
  const isOwner =
    viewerRole === "OWNER" || (org === "brand" && sessionRole === "BRAND");
  // Owners AND managers may invite staff (the API enforces the same widening);
  // the role a manager can grant is capped to MANAGER/EDITOR/VA server-side.
  const canInvite = isOwner || viewerRole === "MANAGER";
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
      const res = await fetch(apiBase);
      if (res.ok) {
        const data = await safeJson<{
          team: LeaderEntry[];
          viewerRole: string;
          viewerMembershipRole?: string;
        }>(res);
        if (data === null) return;
        setTeam(data.team);
        setViewerRole(data.viewerRole ?? null);
        setViewerMembershipRole(data.viewerMembershipRole ?? null);
      }
    } catch {
      // ignore — the zero-state renders
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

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
      const res = await fetch(apiBase, {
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
      // (`warning`), don't say "we've emailed them" — the warning below
      // explains what happened (Bugbot).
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
      const res = await fetch(`${apiBase}/${memberId}`, { method: "DELETE" });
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
      const res = await fetch(`/api/org/preview-role?orgKind=${org}`, {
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
      const res = await fetch(`${apiBase}/${memberId}`, {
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
      const res = await fetch(`${apiBase}/${memberId}`, {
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
        <div className="mb-6 flex items-start gap-3 border-b border-[var(--hairline)] pb-4">
          <HeaderIcon
            className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="text-heading-3 text-themed">{copy.title}</h2>
            <p className="mt-1 text-body-sm text-themed-muted">
              {copy.description}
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
              placeholder={copy.placeholder}
              className="glass-input h-9 flex-1 px-3 text-body"
              required
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
              className="glass-input h-9 cursor-pointer px-3 text-body sm:w-40"
              aria-label="Invite role"
            >
              <option value="MANAGER">Manager</option>
              <option value="EDITOR">Editor</option>
              <option value="HEAD_EDITOR">Head editor</option>
              <option value="VA">VA</option>
            </select>
            <Button
              type="submit"
              size="sm"
              disabled={inviting || !inviteEmail.trim()}
              isLoading={inviting}
            >
              <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {copy.submit}
            </Button>
          </form>
        )}
        {inviteError && (
          <p className="mb-3 text-body-sm text-[var(--color-danger)]">
            {inviteError}
          </p>
        )}
        {inviteSuccess && (
          <p className="mb-3 text-body-sm text-[var(--color-success)]">
            {inviteSuccess}
          </p>
        )}
        {inviteWarning && (
          <p className="mb-3 text-body-sm text-[var(--color-warning)]">
            {inviteWarning}
          </p>
        )}

        {loading ? (
          <div className="flex justify-center py-8">
            <Spinner size="lg" />
          </div>
        ) : team.length === 0 ? (
          <EmptyState
            icon={HeaderIcon}
            title={copy.emptyTitle}
            description={copy.emptyBody}
          />
        ) : (
          <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {team.map((member) => (
              <div
                key={member.id}
                data-testid="team-member-row"
                className="flex flex-wrap items-center gap-x-4 gap-y-2 px-2 py-3 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                <Avatar
                  name={member.name}
                  fallback={member.email}
                  src={member.image}
                />

                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-themed">
                    {member.name ?? "Unnamed"}
                  </p>
                  <p className="truncate font-mono text-mono-data text-themed-muted">
                    {member.email}
                  </p>
                </div>

                {/* Per-member digest opt-out. Owner row excluded: the org
                    account's toggle lives in settings (profile API). */}
                {!member.isOwner && (
                  <label
                    className="flex items-center gap-1.5 text-body-sm text-themed-muted"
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
                      className="h-4 w-4 shrink-0 cursor-pointer rounded-sm accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <span className="hidden sm:inline">Creator alert emails</span>
                  </label>
                )}

                <RoleTag role={member.role} />

                {isOwner && !member.isOwner && (
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <select
                        value={member.role}
                        onChange={(e) =>
                          handleChangeRole(member.id, e.target.value)
                        }
                        disabled={changingRoleId === member.id}
                        className="glass-input h-9 cursor-pointer appearance-none px-3 pr-7 text-body-sm disabled:opacity-50"
                        aria-label={`Role for ${member.email}`}
                      >
                        <option value="OWNER">Owner</option>
                        <option value="MANAGER">Manager</option>
                        <option value="EDITOR">Editor</option>
                        <option value="HEAD_EDITOR">Head editor</option>
                        <option value="VA">VA</option>
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-themed-muted" />
                    </div>

                    {member.userId && (
                      <button
                        onClick={() => handleViewAsRole(member)}
                        disabled={previewingId === member.id}
                        className="inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3 text-body-sm font-medium text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-50"
                        title="Preview what this seat can see (read-only)"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        {previewingId === member.id
                          ? "Starting…"
                          : "View as this role"}
                      </button>
                    )}

                    <button
                      onClick={() => handleRemove(member.id)}
                      disabled={removingId === member.id}
                      className="p-1.5 text-[var(--color-danger)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-50"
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
      {canInvite && <ShareableInviteLink apiBase={apiBase} />}
    </div>
  );
}
