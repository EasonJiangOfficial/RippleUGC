"use client";

/**
 * OrgInviteCreatorsCard — the ONE "Invite creators" surface rendered by BOTH
 * /brand/creators and /community/creators:
 *   - the shareable invite CODE (copy + regenerate)
 *   - the invite LINK (/invite/{code})
 *   - an email invite form
 *   - the list of SENT invites with status (Accepted / Expired / Pending)
 *
 * This replaces a fork — components/brand/InviteCreatorsCard (collapsed by
 * default, email invite behind a modal, and NO sent-invites list at all, so a
 * brand owner could not see a pending invite) and
 * components/community/CommunityInviteCard. Both endpoint families already
 * existed and are shaped identically (/api/brand/invites and
 * /api/brand/invites/[id] mirror /api/community/invites), so, following the
 * components/org/CreatorTracker.tsx precedent, `orgKind` branches on NOTHING
 * but the API path and the org noun.
 *
 * Joining via the code (POST /api/campaigns/connect) adds the SAME
 * BrandMembership the email accept creates, so the code/link and the email
 * invite land a creator in exactly the same place: this org's roster.
 *
 * AUTHORITY. Every control here gates on the SERVER-resolved `viewerRole` that
 * GET /api/{kind}/invites echoes back — never on `session.user.role`, and never
 * on "a code loaded". The retired brand fork enabled Regenerate for ANY brand
 * session, which is a lie about the caller's authority whatever the route
 * guard happens to be. Same rule as components/org/OrgTeamCard.tsx.
 *
 * RESOLVED (2026-08, product owner): "only the team can generate an invite
 * link, not the student… community and brand should match". The two servers
 * used to disagree — brand POST /api/brand/campaign/regenerate-code was
 * `requireBrandOwner` (OWNER only) while community POST
 * /api/community/invites/regenerate-code was `requireCommunityLeader` (OWNER
 * *or* MANAGER) — and this card mirrored each side rather than picking one,
 * because it was a product decision, not a component's to make. The decision
 * came back as "team level, both sides", the BRAND server was widened to
 * `requireBrandManager`, and the per-lens branch here collapsed into ONE rule.
 * See {@link canRegenerateInviteCode}; both route guards are re-derived from
 * their SOURCE in components/org/__tests__/OrgInviteCreatorsCard.test.tsx.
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
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { cn } from "@/lib/utils";

/**
 * The code/link field voice, inherited from the RETIRED
 * `components/org/InviteCodeBlock`.
 *
 * That component existed because TWO cards — the brand accordion and the
 * community always-open card — shared this exact block; both were replaced by
 * THIS one card, which left it with zero importers and a docblock naming two
 * files that no longer exist. A one-consumer "shared" extraction is an
 * invitation to build a third invite surface on it, so it was deleted here and
 * its treatment absorbed: micro-caps mono label, a hairline field plate at
 * radius 0, the identifier set in the mono data voice, and deliberately NO
 * accent — Klein is action, selection, focus and links, and a code you copy is
 * none of those (V2.1 § Color tokens).
 */
const LABEL_CLASS = "mb-1.5 block font-mono text-micro uppercase text-themed-muted";
const FIELD_CLASS =
  "min-w-0 flex-1 truncate border border-themed bg-[var(--surface-secondary)] px-4 py-2.5 font-mono text-body-sm";

/** Which org's invite API this card talks to. */
export type OrgInviteKind = "brand" | "community";

export interface OrgInvite {
  id: string;
  email: string;
  status: string;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  expired: boolean;
}

interface OrgInviteEndpoints {
  /** GET (list + POST send). */
  invites: string;
  /** POST — rotates the shareable code, returns `{ inviteCode }`. */
  regenerate: string;
  /**
   * Where the shareable code comes from when the invites GET does NOT carry
   * it. The community invites route returns `inviteCode` inline; the brand's
   * code lives on its campaign row, so that side takes a second parallel GET.
   * The ONLY structural difference between the two org kinds here.
   */
  code: string | null;
}

const ENDPOINTS: Record<OrgInviteKind, OrgInviteEndpoints> = {
  brand: {
    invites: "/api/brand/invites",
    regenerate: "/api/brand/campaign/regenerate-code",
    code: "/api/brand/campaign",
  },
  community: {
    invites: "/api/community/invites",
    regenerate: "/api/community/invites/regenerate-code",
    code: null,
  },
};

/**
 * The seats that may rotate the shareable invite code: the TEAM, i.e. the org
 * OWNER or a MANAGER — never a creator/student, never a staff-only
 * EDITOR/HEAD_EDITOR/VA seat.
 *
 * ONE rule for both lenses, because the two servers now agree:
 *   - brand     POST /api/brand/campaign/regenerate-code   → requireBrandManager
 *   - community POST /api/community/invites/regenerate-code → requireCommunityLeader
 * Both admit OWNER *or* MANAGER. This used to be a per-lens branch, because
 * the brand route was OWNER-only while the community route was not; the
 * product owner resolved that split in 2026-08 ("only the team can generate an
 * invite link, not the student… community and brand should match") and the
 * brand server was widened to match, so the branch is gone rather than
 * papered over. Both route guards are re-derived FROM THEIR SOURCE in
 * components/org/__tests__/OrgInviteCreatorsCard.test.tsx, which fails if
 * either one drifts away from this rule again.
 */
const REGENERATE_SEATS = ["OWNER", "MANAGER"] as const;

/**
 * Does `viewerRole` — the seat the SERVER resolved for this caller, echoed by
 * GET /api/{kind}/invites — satisfy the rotate guard?
 *
 * FAIL CLOSED: an unknown/absent role hides the control. A hidden control that
 * should have shown is a nuisance; a shown control that necessarily 403s is a
 * lie about the user's authority, which is what this replaced.
 *
 * `viewerRole` is already the CAPPED effective role — `requireOrgSession`
 * lowers an org account's OWNER to MANAGER while a "Preview as a role" cookie
 * is live (lib/org/preview-role.ts). Both servers admit a MANAGER now, so a
 * previewing owner keeps the control exactly as the route would let them
 * through.
 *
 * `orgKind` is kept in the signature deliberately: the two lenses agree TODAY,
 * and every caller/test still names which side it is asking about, so a future
 * divergence has an obvious place to land instead of being wedged in silently.
 */
export function canRegenerateInviteCode(
  _orgKind: OrgInviteKind,
  viewerRole: string | null | undefined,
): boolean {
  return (REGENERATE_SEATS as readonly string[]).includes(viewerRole ?? "");
}

/** The org noun used in the card's explanatory copy. */
const ORG_NOUN: Record<OrgInviteKind, string> = {
  brand: "program",
  community: "community",
};

interface StatusBadge {
  label: string;
  className: string;
  icon: typeof Clock;
}

/**
 * V2.1 § Status: status is TYPOGRAPHIC — the tag variant (1px current-colour
 * border, 2px radius, transparent fill), never a filled pill, and the hue is a
 * semantic token so it flips with the theme (and survives the warm-palette
 * pass) instead of a frozen Tailwind shade.
 *
 * The brand onboarding tour renders a STATIC mirror of this list and its guard
 * (app/onboarding/brand/__tests__/invite-tour-card.test.tsx) compares the tour
 * against these exact `className`s — so changing one here forces the demo to
 * be brought along rather than drifting.
 */
export function inviteStatusBadge(invite: OrgInvite): StatusBadge {
  if (invite.status === "ACCEPTED") {
    return {
      label: "Accepted",
      className: "border-current text-[var(--color-success)]",
      icon: CheckCircle2,
    };
  }
  if (invite.expired || invite.status === "EXPIRED") {
    return {
      label: "Expired",
      className: "border-current text-themed-dim",
      icon: XCircle,
    };
  }
  return {
    label: "Pending",
    className: "border-current text-[var(--color-warning)]",
    icon: Clock,
  };
}

/** Shared shell for the two typographic status tags above. */
export const INVITE_STATUS_TAG_CLASS =
  "inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-micro uppercase";

interface OrgInviteCreatorsCardProps {
  orgKind: OrgInviteKind;
  /** Notify the parent when a new creator invite is sent (roster refetch). */
  onInvited?: () => void;
  /**
   * Report the resolved / regenerated shareable code up to the page, which
   * uses it for the empty-roster "Copy invite code" CTA. Must be a stable
   * callback (a `useState` setter is).
   */
  onCodeChange?: (code: string | null) => void;
}

export function OrgInviteCreatorsCard({
  orgKind,
  onInvited,
  onCodeChange,
}: OrgInviteCreatorsCardProps) {
  const endpoints = ENDPOINTS[orgKind];
  const toast = useToast();
  const [invites, setInvites] = useState<OrgInvite[]>([]);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  // The caller's own SERVER-resolved seat (from the invites GET). Starts null
  // so the owner-only controls are hidden until the server says otherwise.
  const [viewerRole, setViewerRole] = useState<string | null>(null);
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

  const applyCode = useCallback(
    (code: string | null) => {
      setInviteCode(code);
      onCodeChange?.(code);
    },
    [onCodeChange],
  );

  const load = useCallback(async () => {
    try {
      const [listRes, codeRes] = await Promise.all([
        fetch(endpoints.invites),
        endpoints.code ? fetch(endpoints.code) : Promise.resolve(null),
      ]);
      if (listRes.ok) {
        const data = await safeJson<{
          invites?: OrgInvite[];
          inviteCode?: string | null;
          viewerRole?: string | null;
        }>(listRes);
        setInvites(data?.invites ?? []);
        setViewerRole(data?.viewerRole ?? null);
        if (data?.inviteCode !== undefined) applyCode(data.inviteCode ?? null);
      }
      if (codeRes?.ok) {
        const data = await safeJson<{ inviteCode?: string | null }>(codeRes);
        applyCode(data?.inviteCode ?? null);
      }
    } catch {
      // ignore — the zero-state renders
    } finally {
      setLoading(false);
    }
  }, [endpoints.invites, endpoints.code, applyCode]);

  useEffect(() => {
    load();
  }, [load]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;

    setInviting(true);
    setInviteError("");
    setInviteSuccess("");
    try {
      const res = await fetch(endpoints.invites, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await safeJson<{
        invite?: { email?: string };
        error?: string;
      }>(res);
      if (!res.ok) {
        setInviteError(data?.error ?? "Failed to send invite");
        return;
      }
      setInviteSuccess(`Invite sent to ${data?.invite?.email ?? email}`);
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

  /** Server-mirroring gate for the rotate control (see the file header). */
  const canRegenerate = canRegenerateInviteCode(orgKind, viewerRole);

  const regenerateCode = async () => {
    if (
      !confirm(
        "Regenerate the invite code? Anyone with the old code or link won't be able to join.",
      )
    )
      return;
    setRegenerating(true);
    try {
      const res = await fetch(endpoints.regenerate, { method: "POST" });
      if (!res.ok) throw new Error("Failed");
      const data = await safeJson<{ inviteCode?: string | null }>(res);
      applyCode(data?.inviteCode ?? null);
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
          <UserPlus className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-heading-3 text-themed">Invite creators</h2>
        </div>

        {/* Invite code */}
        <div>
          <label className={LABEL_CLASS}>Invite Code</label>
          <div className="flex flex-wrap items-center gap-2">
            <code className={cn(FIELD_CLASS, "text-themed")}>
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
            {/* Rotate is gated on the SAME authority the route enforces, so
                the control is never shown to a seat whose POST would 403. */}
            {canRegenerate && (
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
          <p className="mt-1.5 text-body-sm text-themed-dim">
            Share this code or the link below. Creators who join with it land in
            this {ORG_NOUN[orgKind]}&apos;s roster.
            {canRegenerate
              ? " Regenerating invalidates the current code — creators with the old code won't be able to join."
              : ""}
          </p>
        </div>

        {/* Invite link */}
        {inviteLink && (
          <div className="mt-4">
            <label className={LABEL_CLASS}>Invite Link</label>
            <div className="flex flex-wrap items-center gap-2">
              <div className={cn(FIELD_CLASS, "text-themed-muted")}>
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
        <div className="mt-5 border-t border-themed pt-5">
          <label className={LABEL_CLASS}>Or invite by email</label>
          <form onSubmit={handleInvite} className="flex flex-wrap gap-3">
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="creator@example.com"
              className="glass-input h-10 min-w-0 flex-1 px-3 text-body-sm"
              required
            />
            <Button
              type="submit"
              size="sm"
              disabled={inviting || !inviteEmail.trim()}
              isLoading={inviting}
            >
              <Mail size={14} className="mr-1.5" />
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
          {/* Carried over from the retired InviteCreatorModal, which was the
              only place either side explained the expiry + signup fallback.
              Both invite routes use the same 7-day INVITE_EXPIRY_MS. */}
          <p className="mt-2 text-body-sm text-themed-dim">
            Invites expire in 7 days. If the creator doesn&apos;t have an
            account yet, they&apos;ll be prompted to sign up.
          </p>
        </div>
      </GlassCard>

      {/* Sent invites — the brand side had NO way to see a pending invite. */}
      <GlassCard>
        <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
          <Users className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-heading-3 text-themed">Invites</h2>
        </div>

        {loading ? (
          <div className="flex justify-center py-10">
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading invites"
              size={48}
            />
          </div>
        ) : invites.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Mail className="mb-3 h-10 w-10 text-themed-dim" />
            <p className="text-body-sm text-themed-muted">No invites yet</p>
            <p className="mt-1 max-w-md text-body-sm text-themed-dim">
              Share your code or link, or invite a creator by email to bring
              them into your {ORG_NOUN[orgKind]}.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {invites.map((invite) => {
              const badge = inviteStatusBadge(invite);
              const BadgeIcon = badge.icon;
              return (
                <div
                  key={invite.id}
                  className="flex flex-wrap items-center gap-4 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] font-mono text-body-sm font-medium text-[var(--accent-fill-label)]">
                    {invite.email[0]?.toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body-sm font-medium text-themed">
                      {invite.email}
                    </p>
                    <p className="font-mono text-mono-data tabular-nums text-themed-muted">
                      Invited{" "}
                      {new Date(invite.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </p>
                  </div>
                  <span className={cn(INVITE_STATUS_TAG_CLASS, badge.className)}>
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
