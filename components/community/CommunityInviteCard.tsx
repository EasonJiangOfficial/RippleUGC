"use client";

/**
 * Community "Invite creators" surface — the full invite UI for a community
 * leader:
 *   - the shareable invite CODE + LINK (shared `InviteCodeBlock`, the half
 *     this file used to duplicate from the brand card — map §3A #6)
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
import { UserPlus, Mail, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { InviteCodeBlock } from "@/components/org/InviteCodeBlock";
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

/**
 * V2.1 status is TYPOGRAPHIC — a 7px square dot plus a micro mono caps label
 * in the status colour. Never a filled pill.
 */
function statusOf(invite: CommunityInvite): { label: string; color: string } {
  if (invite.status === "ACCEPTED") {
    return { label: "Accepted", color: "var(--color-success)" };
  }
  if (invite.expired || invite.status === "EXPIRED") {
    return { label: "Expired", color: "var(--glass-text-dim)" };
  }
  return { label: "Pending", color: "var(--color-warning)" };
}

interface CommunityInviteCardProps {
  /** Bumped by the parent (e.g. after a roster change) to refetch invites. */
  refreshKey?: number;
  /** Notify the parent when a new creator invite is sent. */
  onInvited?: () => void;
  /** Hide write controls while a leader is "viewing as" a member. */
  readOnly?: boolean;
}

/** Card section header — icon + title over a hairline rule. */
function CardHeading({
  icon: Icon,
  title,
}: {
  icon: typeof Users;
  title: string;
}) {
  return (
    <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
      <Icon aria-hidden className="h-4 w-4 shrink-0 text-themed-muted" />
      <h2 className="text-heading-3 text-themed">{title}</h2>
    </div>
  );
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

  return (
    <div className="space-y-6">
      {/* Invite creators — code + link + email */}
      <GlassCard>
        <CardHeading icon={UserPlus} title="Invite creators" />

        <div className="space-y-4">
          <InviteCodeBlock
            code={inviteCode}
            regenerateEndpoint="/api/community/invites/regenerate-code"
            onRegenerated={setInviteCode}
            hint="Share this code or the link below. Creators who join with it land in this community's roster."
            canRegenerate={!readOnly}
          />
        </div>

        {/* Email invite */}
        {!readOnly && (
          <div className="mt-5 border-t border-themed pt-5">
            <label
              htmlFor="community-invite-email"
              className="mb-1.5 block font-mono text-micro uppercase text-themed-muted"
            >
              Or invite by email
            </label>
            <form onSubmit={handleInvite} className="flex flex-wrap gap-3">
              <input
                id="community-invite-email"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="creator@example.com"
                className="glass-input h-9 min-w-0 flex-1 px-3 text-body-sm"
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
              <p className="mt-2 text-body-sm text-[var(--color-danger)]">
                {inviteError}
              </p>
            )}
            {inviteSuccess && (
              <p className="mt-2 text-body-sm text-[var(--color-success)]">
                {inviteSuccess}
              </p>
            )}
          </div>
        )}
      </GlassCard>

      {/* Sent invites */}
      <GlassCard>
        <CardHeading icon={Users} title="Invites" />

        {loading ? (
          <div className="flex justify-center py-10">
            <Spinner size="lg" />
          </div>
        ) : invites.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Mail aria-hidden className="mb-3 h-6 w-6 text-themed-dim" />
            <p className="text-body text-themed-muted">No invites yet</p>
            <p className="mt-1 max-w-md text-body-sm text-themed-dim">
              Share your code or link, or invite a creator by email to bring
              them into your community.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--hairline)] border border-themed">
            {invites.map((invite) => {
              const status = statusOf(invite);
              return (
                <li
                  key={invite.id}
                  className="flex items-center gap-4 px-4 py-3"
                >
                  <Avatar fallback={invite.email} size={36} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body-sm font-medium text-themed">
                      {invite.email}
                    </p>
                    <p className="font-mono text-micro uppercase text-themed-dim">
                      Invited{" "}
                      {new Date(invite.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </p>
                  </div>
                  {/* Typographic status: 7px square dot + micro mono label. */}
                  <span
                    className="inline-flex shrink-0 items-center gap-1.5 font-mono text-micro uppercase"
                    style={{ color: status.color }}
                  >
                    <span
                      aria-hidden
                      className="h-[7px] w-[7px] shrink-0"
                      style={{ background: status.color }}
                    />
                    {status.label}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </GlassCard>
    </div>
  );
}
