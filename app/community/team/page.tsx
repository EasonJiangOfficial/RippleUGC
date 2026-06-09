"use client";

/**
 * Community team page — TWO surfaces:
 *
 *  1. LEADERSHIP team (CommunityLeadersCard): the staff who run the community
 *     (BrandTeamMember rows on the community org). Inviting an email with no
 *     account auto-provisions a COACHING account with emailed credentials —
 *     mirrors the brand staff flow (`/api/brand/team`).
 *
 *  2. CREATOR invites: magic-link invites that add creators as community
 *     MEMBERS (a BrandMembership with brandId = communityId). Mirrors the
 *     brand→creator invite flow (`/api/brand/invites`), NOT the staff flow.
 *     Metrics-only: no role controls, no payouts.
 *
 * See docs/plans/community-routing.md (LANE team).
 */
import { useState, useEffect, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";
import { Users, UserPlus, Mail, Clock, CheckCircle2, XCircle } from "lucide-react";

interface CommunityInvite {
  id: string;
  email: string;
  status: string;
  acceptedBy: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  expired: boolean;
}

interface StatusBadge {
  label: string;
  className: string;
  icon: typeof Clock;
}

function statusBadge(invite: CommunityInvite): StatusBadge {
  if (invite.status === "ACCEPTED") {
    return {
      label: "Accepted",
      className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
      icon: CheckCircle2,
    };
  }
  if (invite.expired || invite.status === "EXPIRED") {
    return {
      label: "Expired",
      className: "bg-zinc-500/10 text-zinc-500 dark:text-zinc-400",
      icon: XCircle,
    };
  }
  return {
    label: "Pending",
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
    icon: Clock,
  };
}

export default function CommunityTeamPage() {
  const [invites, setInvites] = useState<CommunityInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");

  const loadInvites = useCallback(async () => {
    try {
      const res = await fetch("/api/community/invites");
      if (res.ok) {
        const data: { invites: CommunityInvite[] } = await res.json();
        setInvites(data.invites);
      }
    } catch {
      // ignore — empty list renders the zero-state
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;

    setInviting(true);
    setInviteError("");
    setInviteSuccess("");

    try {
      const res = await fetch("/api/community/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      const data = await res.json();
      if (!res.ok) {
        setInviteError(data.error ?? "Failed to send invite");
        return;
      }

      setInviteSuccess(`Invite sent to ${data.invite?.email ?? email}`);
      setInviteEmail("");
      loadInvites();
      setTimeout(() => setInviteSuccess(""), 4000);
    } catch {
      setInviteError("Network error");
    } finally {
      setInviting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Community{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            team
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage your leadership team and invite creators to join your
          community.
        </p>
      </div>

      <CommunityLeadersCard />

      <GlassCard>
        <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
          <UserPlus className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          <h2 className="text-base font-semibold text-themed">Invite a creator</h2>
        </div>
        <form onSubmit={handleInvite} className="flex gap-3">
          <input
            type="email"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="creator@example.com"
            className="glass-input h-10 flex-1 px-3 text-sm"
            required
          />
          <Button
            type="submit"
            size="sm"
            disabled={inviting || !inviteEmail.trim()}
            isLoading={inviting}
          >
            Send invite
          </Button>
        </form>
        {inviteError && (
          <p className="mt-2 text-sm text-red-500 dark:text-red-400">{inviteError}</p>
        )}
        {inviteSuccess && (
          <p className="mt-2 text-sm text-emerald-600 dark:text-emerald-400">
            {inviteSuccess}
          </p>
        )}
      </GlassCard>

      <GlassCard>
        <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
          <Users className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          <h2 className="text-base font-semibold text-themed">Invites</h2>
        </div>

        {loading ? (
          <div className="flex justify-center py-10">
            <Spinner size="lg" />
          </div>
        ) : invites.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Mail className="mb-3 h-10 w-10 text-themed-dim" />
            <p className="text-sm text-themed-muted">No invites yet</p>
            <p className="mt-1 max-w-md text-xs text-themed-dim">
              Invite a creator by email to bring them into your community.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {invites.map((invite) => {
              const badge = statusBadge(invite);
              const BadgeIcon = badge.icon;
              return (
                <div
                  key={invite.id}
                  className="flex items-center gap-4 rounded-lg surface-secondary p-3"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-themed bg-gradient-to-br from-blue-600/30 to-cyan-500/30 text-sm font-medium text-themed">
                    {invite.email[0]?.toUpperCase()}
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-themed">
                      {invite.email}
                    </p>
                    <p className="text-xs text-themed-muted">
                      Invited{" "}
                      {new Date(invite.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </p>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${badge.className}`}
                  >
                    <BadgeIcon className="h-3.5 w-3.5" />
                    {badge.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
