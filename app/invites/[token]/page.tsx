"use client";

import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";
import { AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { InviteLandingCard } from "@/components/invites/InviteLandingCard";
import { InviteShell, InviteLoading } from "@/components/invites/InviteShell";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import {
  stashPendingInviteToken,
  clearPendingInvite,
} from "@/lib/invites/pending-invite-storage";

interface InviteDetails {
  id: string;
  email: string;
  status: string;
  expiresAt: string;
  expired: boolean;
  brand: {
    id: string;
    brandName: string;
    brandLogo: string | null;
    brandColors: { primary?: string; secondary?: string } | null;
  };
  campaign: {
    id: string;
    name: string;
    description: string | null;
    paymentPerVideo: number | null;
    viewBonuses: unknown;
    inviteCode: string | null;
  } | null;
}

export default function InviteLandingPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const router = useRouter();
  const { data: session, status: authStatus } = useSession();
  const toast = useToast();

  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/invites/${token}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(data.error ?? "Invite not found");
        } else {
          setInvite(data.invite);
        }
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

  // Persist token for post-signup auto-accept (PendingInviteResolver consumes it
  // once authenticated). Only while logged out — a logged-in visitor accepts
  // via the button below.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (authStatus !== "unauthenticated") return;
    stashPendingInviteToken(token);
  }, [authStatus, token]);

  const sessionUser = session?.user as
    | { role?: string; email?: string }
    | undefined;
  const isBrand = sessionUser?.role === "BRAND";

  const handleAccept = async () => {
    setAccepting(true);
    try {
      const res = await fetch(`/api/invites/${token}/accept`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not accept invite");
        return;
      }
      clearPendingInvite();
      toast.success(`Joined ${invite?.brand.brandName ?? "the brand"}!`);
      router.push(data.redirectTo ?? "/campaigns");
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
          description={
            loadError ?? "This invite link is invalid or has been cancelled."
          }
          action={{ label: "Go to RippleUGC", href: "/" }}
        />
      </InviteShell>
    );
  }

  if (invite.expired || invite.status === "EXPIRED") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <Clock className="w-12 h-12 text-[var(--color-warning)] mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Invite expired</h1>
          <p className="text-themed-muted mb-6">
            This invite has expired. Ask {invite.brand.brandName} to send a new
            one, or paste their invite code on the UGC Deals page.
          </p>
          <Button onClick={() => router.push("/campaigns")} variant="secondary">
            Go to UGC Deals
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.status === "ACCEPTED") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <CheckCircle2 className="w-12 h-12 text-[var(--color-success)] mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">
            Already accepted
          </h1>
          <p className="text-themed-muted mb-6">
            This invite has already been used.
          </p>
          <Button onClick={() => router.push("/campaigns")}>
            Go to UGC Deals
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.status === "CANCELLED") {
    return (
      <InviteShell>
        <EmptyState
          icon={AlertCircle}
          title="Invite cancelled"
          description={`${invite.brand.brandName} cancelled this invite.`}
          action={{ label: "Go to RippleUGC", href: "/" }}
        />
      </InviteShell>
    );
  }

  return (
    <InviteShell>
      <InviteLandingCard
        brand={invite.brand}
        campaign={{
          paymentPerVideo: invite.campaign?.paymentPerVideo ?? null,
        }}
        authStatus={authStatus}
        isBrand={isBrand}
        primaryLabel="Accept invite"
        primaryLoading={accepting}
        onPrimaryAction={handleAccept}
        loginHref={`/login?callbackUrl=${encodeURIComponent(`/invites/${token}`)}`}
        registerHref={`/register?inviteToken=${encodeURIComponent(token)}`}
        registerLabel="Create a creator account"
        footer={
          <>
            {authStatus === "unauthenticated" && (
              <p className="pt-3 text-body-sm text-themed-dim">
                Invited as{" "}
                <span className="text-themed-muted">
                  {invite.email}
                </span>
              </p>
            )}
            <p className="mt-6 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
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
