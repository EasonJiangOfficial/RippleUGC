"use client";

/**
 * Community "Invite creators" surface — the full invite UI for a community
 * leader, mirroring the brand InviteCreatorsCard:
 *   - the shareable invite CODE (copy + regenerate)
 *   - the invite LINK (/invite/{code})
 *   - an email invite form
 *   - the list of sent invites with status
 *
 * Backed by the community-native endpoints: GET /api/community/invites returns
 * `{ invites, inviteCode }`; POST sends an email invite; POST
 * /api/community/invites/regenerate-code rotates the code. Joining via the code
 * (POST /api/campaigns/connect) adds a BrandMembership with brandId=communityId
 * — the SAME membership the email accept creates — so the code/link and email
 * invites land a creator in exactly the same place: this community's roster.
 */
import { useCallback, useEffect, useState } from "react";
import {
  UserPlus,
  Mail,
  Users,
  Copy,
  Check,
  RefreshCw,
  Clock,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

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
      className: "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]",
      icon: CheckCircle2,
    };
  }
  if (invite.expired || invite.status === "EXPIRED") {
    return {
      label: "Expired",
      className: "bg-[color-mix(in_srgb,var(--elevated)_10%,transparent)] text-themed-muted",
      icon: XCircle,
    };
  }
  return {
    label: "Pending",
    className: "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]",
    icon: Clock,
  };
}

interface CommunityInviteCardProps {
  /** Bumped by the parent (e.g. after a roster change) to refetch invites. */
  refreshKey?: number;
  /** Notify the parent when a new creator invite is sent. */
  onInvited?: () => void;
  /** Hide write controls while a leader is "viewing as" a member. */
  readOnly?: boolean;
}

export function CommunityInviteCard({
  refreshKey = 0,
  onInvited,
  readOnly = false,
}: CommunityInviteCardProps) {
  const toast = useToast();
  const [invites, setInvites] = useState<CommunityInvite[]>([]);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const inviteLink =
    typeof window !== "undefined" && inviteCode
      ? `${window.location.origin}/invite/${inviteCode}`
      : "";

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/community/invites");
      if (res.ok) {
        const data: { invites: CommunityInvite[]; inviteCode?: string | null } =
          await res.json();
        setInvites(data.invites);
        setInviteCode(data.inviteCode ?? null);
      }
    } catch {
      // ignore — empty list renders the zero-state
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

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
      load();
      onInvited?.();
      setTimeout(() => setInviteSuccess(""), 4000);
    } catch {
      setInviteError("Network error");
    } finally {
      setInviting(false);
    }
  };

  const copyCode = async () => {
    if (!inviteCode) return;
    await navigator.clipboard.writeText(inviteCode);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 1500);
  };

  const regenerateCode = async () => {
    if (
      !confirm(
        "Regenerate the invite code? Anyone with the old code or link won't be able to join.",
      )
    )
      return;
    setRegenerating(true);
    try {
      const res = await fetch("/api/community/invites/regenerate-code", {
        method: "POST",
      });
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      setInviteCode(data.inviteCode);
      toast.success("Invite code regenerated");
    } catch {
      toast.error("Failed to regenerate code");
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Invite creators — code + link + email */}
      <GlassCard>
        <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
          <UserPlus className="h-5 w-5 text-[var(--link)]" />
          <h2 className="text-base font-semibold text-themed">Invite creators</h2>
        </div>

        {/* Invite code */}
        <div>
          <label className="mb-1.5 block text-sm font-medium text-themed-muted">
            Invite Code
          </label>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded-lg border border-themed bg-black/5 px-4 py-2.5 font-mono text-sm text-[var(--link)] dark:bg-black/5 dark:bg-white/5 dark:text-cyan-300">
              {inviteCode ?? "—"}
            </code>
            <Button
              size="sm"
              variant="secondary"
              onClick={copyCode}
              disabled={!inviteCode}
            >
              {codeCopied ? <Check size={14} /> : <Copy size={14} />}
              <span className="ml-1.5">{codeCopied ? "Copied" : "Copy"}</span>
            </Button>
            {!readOnly && (
              <Button
                size="sm"
                variant="ghost"
                onClick={regenerateCode}
                isLoading={regenerating}
                disabled={!inviteCode}
              >
                <RefreshCw size={14} className="mr-1.5" />
                Regenerate
              </Button>
            )}
          </div>
          <p className="mt-1.5 text-xs text-themed-dim">
            Share this code or the link below. Creators who join with it land in
            this community&apos;s roster.
          </p>
        </div>

        {/* Invite link */}
        {inviteLink && (
          <div className="mt-4">
            <label className="mb-1.5 block text-sm font-medium text-themed-muted">
              Invite Link
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 truncate rounded-lg border border-themed bg-black/5 px-4 py-2.5 font-mono text-sm text-themed-muted dark:bg-black/5 dark:bg-white/5">
                {inviteLink}
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await navigator.clipboard.writeText(inviteLink);
                  toast.success("Link copied");
                }}
              >
                <Copy size={14} />
              </Button>
            </div>
          </div>
        )}

        {/* Email invite */}
        {!readOnly && (
          <div className="mt-5 border-t border-themed pt-5">
            <label className="mb-1.5 block text-sm font-medium text-themed-muted">
              Or invite by email
            </label>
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
              <p className="mt-2 text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)]">
                {inviteError}
              </p>
            )}
            {inviteSuccess && (
              <p className="mt-2 text-sm text-[var(--color-success)]">
                {inviteSuccess}
              </p>
            )}
          </div>
        )}
      </GlassCard>

      {/* Sent invites */}
      <GlassCard>
        <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
          <Users className="h-5 w-5 text-[var(--link)]" />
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
              Share your code or link, or invite a creator by email to bring
              them into your community.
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
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-themed bg-[var(--accent-fill)]/15 text-sm font-medium text-themed">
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
