"use client";

/**
 * OrgTeamCard — the ONE leadership-team (staff) surface rendered by BOTH
 * /brand/team and /community/team.
 *
 * This replaces a near-verbatim fork (the old inline body of
 * app/brand/team/page.tsx and components/community/CommunityLeadersCard.tsx),
 * which had drifted on: card structure, the submit-button label/icon, the
 * loading state, a MISSING empty state on the community side, and — worst —
 * two different client-side owner gates for the same server authority.
 *
 * Follows the components/org/CreatorTracker.tsx precedent: `orgKind` branches
 * on NOTHING but the API path and the org noun. Everything else is identical
 * by construction, so the two sides cannot drift again.
 *
 * AUTHORITY. Owner-only controls (role change / remove / "View as this role")
 * gate on the SERVER-resolved `viewerRole` from GET /api/{kind}/team — never on
 * `session.user.role === "BRAND"`. That client-side shortcut was the brand
 * fork's rule and it was WRONG in one real case: `requireOrgSession` caps an
 * org account's effective `teamRole` from OWNER down to MANAGER while a
 * "Preview as a role" cookie is live (lib/org/preview-role.ts), and the
 * mutation routes gate on that capped `teamRole` (requireBrandOwner /
 * requireCommunityOwner). So a previewing brand owner saw owner-only controls
 * that the API would 403. The stricter, server-mirroring rule wins.
 *
 * Inviting an email with no RippleUGC account auto-provisions an account and
 * emails the credentials; an existing account is simply added alongside
 * whatever it already is. Email-delivery failures surface as an amber warning
 * (the API's `warning` field) — the member is still added either way.
 */
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  AlertTriangle,
  ChevronDown,
  Eye,
  Trash2,
  UserCog,
  UserPlus,
  Users,
} from "lucide-react";
import { ShareableInviteLink } from "@/components/team/ShareableInviteLink";
import { Toggle } from "@/components/ui/Toggle";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

/** Which org's team API this card talks to. */
export type OrgTeamKind = "brand" | "community";

export interface OrgTeamMember {
  id: string;
  userId?: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  isOwner: boolean;
  emailOnCreatorAlerts: boolean;
}

interface TeamResponse {
  team: OrgTeamMember[];
  viewerRole?: string | null;
  viewerMembershipRole?: string | null;
}

/**
 * The ONLY per-org difference: the noun in the subtitle. Every control,
 * option set, gate and state below is shared.
 */
const ORG_NOUN: Record<OrgTeamKind, string> = {
  brand: "brand account",
  community: "community",
};

/**
 * The staff roles an org may grant. ONE list, used by both the invite selector
 * (minus OWNER — ownership transfer is a role CHANGE, never an invite) and the
 * per-row role selector, so the two sides can never offer different options.
 */
const STAFF_ROLE_OPTIONS = [
  { value: "MANAGER", label: "Manager" },
  { value: "EDITOR", label: "Editor" },
  { value: "HEAD_EDITOR", label: "Head editor" },
  { value: "VA", label: "VA" },
] as const;

/**
 * Role as a TAG, not a pill (V2.1 § Status): 1px current-colour border, 2px
 * radius — the sub-24px exception — mono micro-caps, transparent fill.
 *
 * The colour is an inline `style` rather than a templated class ON PURPOSE:
 * Tailwind's v3 `content` globs would still see this file, but a class built by
 * interpolation is not statically extractable, and the OWNER hue must survive.
 * OWNER takes the warning token (a seat that can do everything is the loud
 * one); every other seat takes the one pigment.
 */
function RoleTag({ role }: { role: string }) {
  const color =
    role === "OWNER" ? "var(--color-warning)" : "var(--color-primary)";
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase"
      style={{ color }}
    >
      {role}
    </span>
  );
}

/** Confirm dialog for removing a staff seat (replaces a native `confirm()`). */
function RemoveTeamMemberDialog({
  member,
  isRemoving,
  onConfirm,
  onClose,
}: {
  member: OrgTeamMember | null;
  isRemoving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      isOpen={member !== null}
      onClose={isRemoving ? () => {} : onClose}
      title="Remove team member?"
    >
      <div className="space-y-5">
        <div className="flex gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <p className="text-body-sm leading-relaxed text-themed-muted">
            Remove{" "}
            <span className="font-semibold text-themed">
              {member?.name ?? member?.email ?? "this team member"}
            </span>{" "}
            from the team? They lose access to this workspace immediately. Their
            own account is kept, and you can invite them back at any time.
          </p>
        </div>

        <div className="flex justify-end gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={isRemoving}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={onConfirm}
            isLoading={isRemoving}
          >
            Remove
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function OrgTeamCard({ orgKind }: { orgKind: OrgTeamKind }) {
  const apiBase = `/api/${orgKind}/team`;
  const toast = useToast();
  const { data: session } = useSession();
  const [team, setTeam] = useState<OrgTeamMember[]>([]);
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [viewerMembershipRole, setViewerMembershipRole] = useState<
    string | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MANAGER");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");
  const armTimeout = useUnmountSafeTimeout();
  // Partial success: the member was added but their (credentials /
  // notification) email could not be delivered — amber, not red.
  const [inviteWarning, setInviteWarning] = useState("");
  const [pendingRemove, setPendingRemove] = useState<OrgTeamMember | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [changingRoleId, setChangingRoleId] = useState<string | null>(null);
  const [togglingAlertsId, setTogglingAlertsId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [editorsMayWorkOutside, setEditorsMayWorkOutside] = useState(true);
  const [togglingOutside, setTogglingOutside] = useState(false);

  // SERVER-resolved authority only — see the module doc comment.
  const isOwner = viewerRole === "OWNER";
  // Owners AND managers may invite staff (the API enforces the same widening);
  // the role a manager can grant is capped to MANAGER/EDITOR/VA server-side.
  const canInvite = isOwner || viewerRole === "MANAGER";
  const currentUserId = session?.user
    ? ((session.user as { id?: string }).id ?? null)
    : null;

  // Org account / OWNER / MANAGER may flip any member row; other staff only
  // their own row. Uses the raw membership role from the team API.
  const canManageAlertPrefs =
    isOwner ||
    viewerMembershipRole === "OWNER" ||
    viewerMembershipRole === "MANAGER";
  const canToggleAlerts = (member: OrgTeamMember) =>
    !member.isOwner && (canManageAlertPrefs || member.userId === currentUserId);

  const settingsApi = `/api/${orgKind}/settings`;

  const loadTeam = useCallback(async () => {
    try {
      const [teamRes, settingsRes] = await Promise.all([
        fetch(apiBase),
        fetch(settingsApi),
      ]);
      if (teamRes.ok) {
        const data = await safeJson<TeamResponse>(teamRes);
        if (data !== null) {
          setTeam(data.team ?? []);
          setViewerRole(data.viewerRole ?? null);
          setViewerMembershipRole(data.viewerMembershipRole ?? null);
        }
      }
      if (settingsRes.ok) {
        const settings = await safeJson<{ editorsMayWorkOutside?: boolean }>(
          settingsRes,
        );
        if (typeof settings?.editorsMayWorkOutside === "boolean") {
          setEditorsMayWorkOutside(settings.editorsMayWorkOutside);
        }
      }
    } catch {
      // ignore — the zero-state renders
    } finally {
      setLoading(false);
    }
  }, [apiBase, settingsApi]);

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

      const data = (await safeJson<{
        email?: string;
        error?: string;
        warning?: string;
      }>(res)) ?? {};
      if (!res.ok) {
        setInviteError(data.error ?? "Failed to invite");
        return;
      }

      // Uniform for new AND existing accounts — the API deliberately doesn't
      // reveal which (registered-email enumeration, Codex). Only the DELIVERY
      // claim varies: when the API reports the email could not be sent
      // (`warning`), don't say "we've emailed them" — the amber warning below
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
      armTimeout(() => setInviteSuccess(""), 6000);
    } catch {
      setInviteError("Network error");
    } finally {
      setInviting(false);
    }
  };

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    const memberId = pendingRemove.id;
    setRemovingId(memberId);
    try {
      const res = await fetch(`${apiBase}/${memberId}`, { method: "DELETE" });
      if (res.ok) {
        setPendingRemove(null);
        loadTeam();
      } else {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Failed to remove");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setRemovingId(null);
    }
  };

  // Owner-only: start a read-only "Preview as a team-member role" session for
  // this seat, then navigate so the middleware re-reads the cookie and the
  // preview banner appears (the server caps the owner's effective teamRole).
  const handleViewAsRole = async (member: OrgTeamMember) => {
    if (!member.userId) return;
    setPreviewingId(member.id);
    try {
      const res = await fetch(`/api/org/preview-role?orgKind=${orgKind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: member.userId }),
      });
      const data = await safeJson<{ redirect?: string; error?: string }>(res);
      if (res.ok && data?.redirect) {
        window.location.assign(data.redirect);
        return;
      }
      toast.error(data?.error ?? "Could not start preview");
    } catch {
      toast.error("Network error");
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
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Failed to change role");
      }
    } catch {
      toast.error("Network error");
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
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Failed to update email preference");
        setTeam(prevTeam);
      }
    } catch {
      toast.error("Network error");
      setTeam(prevTeam);
    } finally {
      setTogglingAlertsId(null);
    }
  };

  const handleToggleOutsideWork = async (next: boolean) => {
    const prev = editorsMayWorkOutside;
    setEditorsMayWorkOutside(next);
    setTogglingOutside(true);
    try {
      const res = await fetch(settingsApi, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editorsMayWorkOutside: next }),
      });
      if (!res.ok) {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Failed to update editor outside-work setting");
        setEditorsMayWorkOutside(prev);
      }
    } catch {
      toast.error("Network error");
      setEditorsMayWorkOutside(prev);
    } finally {
      setTogglingOutside(false);
    }
  };

  return (
    <div className="space-y-6">
      <GlassCard>
        <div className="mb-6 flex items-start gap-2.5 border-b border-themed pb-4">
          <UserCog className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim" />
          <div>
            <h2 className="text-body-sm text-themed">
              Leadership team
            </h2>
            <p className="text-caption text-themed-muted">
              People who help run this {ORG_NOUN[orgKind]}. New emails get an
              account with login credentials sent to them.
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
              className="glass-input h-9 flex-1 px-3 text-body"
              required
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
              className="glass-input h-9 cursor-pointer px-3 text-body sm:w-40"
              aria-label="Invite role"
            >
              {STAFF_ROLE_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <Button
              type="submit"
              size="sm"
              disabled={inviting || !inviteEmail.trim()}
              isLoading={inviting}
            >
              <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Add to team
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
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading team"
              size={48}
            />
          </div>
        ) : team.length === 0 ? (
          /* Zero state. The community fork had NONE — an org whose team API
             returned [] rendered a blank card with no explanation. */
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Users className="mb-3 h-10 w-10 text-themed-dim" aria-hidden="true" />
            <p className="text-body-sm text-themed-muted">No team members yet</p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {team.map((member) => (
              <div
                key={member.id}
                data-testid="team-member-row"
                className="flex flex-wrap items-center gap-x-4 gap-y-2 px-2 py-3 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                <UserAvatar
                  image={member.image}
                  name={member.name ?? member.email}
                  className="h-10 w-10 shrink-0 rounded-full"
                  fallbackClassName="border border-themed bg-[var(--surface-hover)] text-caption"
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
                    account's toggle lives in Settings (profile API). */}
                {!member.isOwner && (
                  <label
                    className="flex items-center gap-1.5 text-body-sm text-themed-muted"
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
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <span className="hidden sm:inline">
                      Creator alert emails
                    </span>
                  </label>
                )}

                {/* A ROLE is not a status. OWNER used to read as a warning
                    and every other seat as the action colour; both are the
                    neutral badge now, with OWNER carrying full-strength ink
                    because it is the one seat that differs (§6). */}
                <span
                  className={`text-micro rounded-sm bg-[var(--surface-hover)] px-1.5 py-0.5 uppercase ${
                    member.role === "OWNER" ? "text-themed" : "text-themed-muted"
                  }`}
                >
                  {member.role}
                </span>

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
                        {/* OWNER is a CHANGE-only option (ownership transfer),
                            never an invite option — hence the extra entry
                            rather than a second shared list. */}
                        <option value="OWNER">Owner</option>
                        {STAFF_ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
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
                      onClick={() => setPendingRemove(member)}
                      disabled={removingId === member.id}
                      className="rounded-lg p-1.5 text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] disabled:opacity-50"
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
      {isOwner && (
        <GlassCard>
          <Toggle
            checked={editorsMayWorkOutside}
            onChange={(next) => void handleToggleOutsideWork(next)}
            disabled={togglingOutside}
            tone="blue"
            size="sm"
            testId="editors-may-work-outside-toggle"
            label="Let our editors take outside work"
            description="When this is off, seated editors cannot claim new marketplace jobs outside this org. Jobs they already claimed still finish."
          />
        </GlassCard>
      )}

      {canInvite && <ShareableInviteLink apiBase={apiBase} />}

      <RemoveTeamMemberDialog
        member={pendingRemove}
        isRemoving={removingId !== null}
        onConfirm={confirmRemove}
        onClose={() => setPendingRemove(null)}
      />
    </div>
  );
}
