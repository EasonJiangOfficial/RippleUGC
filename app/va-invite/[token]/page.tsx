"use client";

/**
 * /va-invite/[token] — VA invite landing/accept page.
 *
 * Relocated from /va/invites/[token] (Inc 9): everything under /va/* is the
 * confined VA workspace — the middleware bounced the invited person (not yet
 * a VA) to /dashboard before they could ever accept. This top-level path
 * mirrors the /team-invite/[token] accept-page pattern and talks to the
 * unblanketed /api/ultra/va-invites/* routes.
 *
 * It no longer reimplements the invite card: `InviteLandingCard` is the one
 * accept surface (map §3A #10). `registerHref` is omitted because a VA is
 * invited by e-mail address — there is no self-signup path here, only log in.
 */
import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";
import { AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { InviteLandingCard } from "@/components/invites/InviteLandingCard";
import { InviteShell, InviteLoading } from "@/components/invites/InviteShell";

interface VaInviteDetails {
  id: string;
  vaEmail: string;
  expiresAt: string;
  acceptedAt: string | null;
  expired: boolean;
  accepted: boolean;
  creatorStillEntitled: boolean;
  creator: { name: string | null };
}

export default function VaInviteLandingPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const router = useRouter();
  const { data: session, status: authStatus, update } = useSession();
  const toast = useToast();

  const [invite, setInvite] = useState<VaInviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/ultra/va-invites/${token}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) setLoadError(data.error ?? "Invite not found");
        else setInvite(data.invite);
      } catch {
        if (!cancelled) setLoadError("Could not load invite");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const sessionUser = session?.user as
    | { role?: string; email?: string }
    | undefined;
  const isBrand = sessionUser?.role === "BRAND";

  const handleAccept = async () => {
    setAccepting(true);
    try {
      const res = await fetch(`/api/ultra/va-invites/${token}/accept`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not accept invite");
        return;
      }
      toast.success(`You're now ${invite?.creator.name ?? "the creator"}'s VA`);
      // Refresh the JWT (loadTeamMembershipClaims re-reads the DB via the
      // "update" trigger) BEFORE navigating: the new VA membership must be on
      // the cookie so the middleware VA gate lets /va render instead of
      // bouncing the still-stale session to /dashboard.
      await update();
      router.push(data.redirectTo ?? "/va");
    } catch {
      toast.error("Could not accept invite");
    } finally {
      setAccepting(false);
    }
  };

  if (loading || authStatus === "loading") {
    return <InviteLoading />;
  }

  if (loadError || !invite) {
    return (
      <InviteShell>
        <EmptyState
          icon={AlertCircle}
          title="Invite not found"
          description={loadError ?? "This invite link is invalid."}
          action={{ label: "Go to RippleUGC", href: "/" }}
        />
      </InviteShell>
    );
  }

  if (invite.expired || !invite.creatorStillEntitled) {
    return (
      <InviteShell>
        <EmptyState
          icon={Clock}
          title="Invite expired"
          description="Ask the creator to send a new invite."
          action={{ label: "Go to RippleUGC", href: "/" }}
        />
      </InviteShell>
    );
  }

  if (invite.accepted) {
    return (
      <InviteShell>
        <EmptyState
          icon={CheckCircle2}
          title="Already accepted"
          description="This invite has already been used."
          action={{ label: "Go to VA workspace", href: "/va" }}
        />
      </InviteShell>
    );
  }

  const creatorLabel = invite.creator.name?.trim() || "a Ripple Ultra creator";
  const loginHref = `/login?callbackUrl=${encodeURIComponent(`/va-invite/${token}`)}`;

  return (
    <InviteShell>
      <InviteLandingCard
        // No org branding on a VA invite — the monogram plate falls back to
        // Klein, and the headline reads "Join {creator}".
        brand={{
          brandName: creatorLabel,
          brandLogo: null,
          brandColors: null,
        }}
        campaign={{ paymentPerVideo: null }}
        eyebrow="VA invite"
        description={`${creatorLabel} invited you to manage their posting and warmup schedule on Ripple Ultra.`}
        authStatus={authStatus}
        isBrand={isBrand}
        primaryLabel="Accept invite"
        primaryLoading={accepting}
        onPrimaryAction={() => void handleAccept()}
        loginHref={loginHref}
        footer={
          <>
            {authStatus === "unauthenticated" && (
              <p className="pt-3 text-body-sm text-themed-dim">
                Invited as{" "}
                <span className="font-mono text-themed-muted">
                  {invite.vaEmail}
                </span>
              </p>
            )}
            <p className="mt-6 font-mono text-micro uppercase text-themed-dim">
              Expires{" "}
              {new Date(invite.expiresAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </p>
          </>
        }
      />
    </InviteShell>
  );
}
