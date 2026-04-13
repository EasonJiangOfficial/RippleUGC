"use client";

import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import {
  AlertCircle,
  CheckCircle2,
  Sparkles,
  DollarSign,
  Clock,
  LogIn,
  UserPlus,
} from "lucide-react";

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

  // Persist token for post-signup auto-accept
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (authStatus !== "unauthenticated") return;
    try {
      window.localStorage.setItem("pendingBrandInviteToken", token);
    } catch {
      // noop
    }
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
      try {
        window.localStorage.removeItem("pendingBrandInviteToken");
      } catch {
        // noop
      }
      toast.success(`Joined ${invite?.brand.brandName ?? "the brand"}!`);
      router.push(data.redirectTo ?? "/campaigns");
    } catch {
      toast.error("Could not accept invite");
    } finally {
      setAccepting(false);
    }
  };

  const primaryColor = invite?.brand.brandColors?.primary ?? "#7c3aed";

  if (loading || authStatus === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <div className="animate-pulse text-themed-muted">Loading invite…</div>
        </GlassCard>
      </div>
    );
  }

  if (loadError || !invite) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Invite not found</h1>
          <p className="text-themed-muted mb-6">
            {loadError ?? "This invite link is invalid or has been cancelled."}
          </p>
          <Button onClick={() => router.push("/")} variant="secondary">
            Go to RippleUGC
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.expired || invite.status === "EXPIRED") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <Clock className="w-12 h-12 text-yellow-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Invite expired</h1>
          <p className="text-themed-muted mb-6">
            This invite has expired. Ask {invite.brand.brandName} to send a new
            one, or paste their invite code on the Campaigns page.
          </p>
          <Button onClick={() => router.push("/campaigns")} variant="secondary">
            Go to Campaigns
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.status === "ACCEPTED") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <CheckCircle2 className="w-12 h-12 text-green-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">
            Already accepted
          </h1>
          <p className="text-themed-muted mb-6">
            This invite has already been used.
          </p>
          <Button onClick={() => router.push("/campaigns")}>
            Go to Campaigns
          </Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.status === "CANCELLED") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Invite cancelled</h1>
          <p className="text-themed-muted mb-6">
            {invite.brand.brandName} cancelled this invite.
          </p>
          <Button onClick={() => router.push("/")} variant="secondary">
            Go to RippleUGC
          </Button>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 200, damping: 22 }}
        className="w-full max-w-md"
      >
        <GlassCard variant="glass" className="text-center">
          {invite.brand.brandLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={invite.brand.brandLogo}
              alt={invite.brand.brandName}
              className="max-h-24 max-w-[240px] w-auto h-auto object-contain mx-auto mb-4"
            />
          ) : (
            <div
              className="w-20 h-20 rounded-2xl mx-auto mb-4 flex items-center justify-center text-3xl font-bold text-white"
              style={{ background: primaryColor }}
            >
              {invite.brand.brandName.charAt(0).toUpperCase()}
            </div>
          )}

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-themed-hover text-themed-muted text-xs font-medium mb-3">
            <Sparkles className="w-3.5 h-3.5" />
            UGC Program Invite
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-themed mb-2">
            Join{" "}
            <span
              className="font-display italic"
              style={{ color: primaryColor }}
            >
              {invite.brand.brandName}
            </span>
          </h1>
          <p className="text-themed-muted mb-6">
            {invite.brand.brandName} invited you to create UGC for their brand
            on RippleUGC.
          </p>

          {invite.campaign?.paymentPerVideo &&
            invite.campaign.paymentPerVideo > 0 && (
              <div className="surface-card p-4 mb-6 text-left rounded-xl">
                <div className="flex items-center gap-2 text-themed">
                  <DollarSign className="w-5 h-5" style={{ color: primaryColor }} />
                  <span className="font-semibold">
                    ${invite.campaign.paymentPerVideo.toFixed(2)} per approved video
                  </span>
                </div>
                <p className="text-xs text-themed-dim mt-1">
                  Plus view-based bonuses if applicable.
                </p>
              </div>
            )}

          {authStatus === "authenticated" && !isBrand && (
            <Button
              onClick={handleAccept}
              isLoading={accepting}
              className="w-full"
              style={{ background: primaryColor }}
            >
              Accept invite
            </Button>
          )}

          {authStatus === "authenticated" && isBrand && (
            <div className="surface-card p-4 rounded-xl text-left">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-5 h-5 text-yellow-500 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-themed font-medium text-sm">
                    Brand account detected
                  </p>
                  <p className="text-themed-muted text-xs mt-1">
                    You can&apos;t accept creator invites from a brand account.
                    Log out and sign in with a creator account.
                  </p>
                </div>
              </div>
            </div>
          )}

          {authStatus === "unauthenticated" && (
            <div className="space-y-3">
              <Button
                onClick={() =>
                  router.push(
                    `/login?callbackUrl=${encodeURIComponent(`/invites/${token}`)}`,
                  )
                }
                variant="secondary"
                className="w-full"
              >
                <LogIn className="w-4 h-4 mr-2" />
                Log in to accept
              </Button>
              <Button
                onClick={() =>
                  router.push(`/register?inviteToken=${encodeURIComponent(token)}`)
                }
                className="w-full"
                style={{ background: primaryColor }}
              >
                <UserPlus className="w-4 h-4 mr-2" />
                Create a creator account
              </Button>
              <p className="text-xs text-themed-dim pt-2">
                Invited as <span className="text-themed-muted">{invite.email}</span>
              </p>
            </div>
          )}

          <p className="text-xs text-themed-dim mt-6">
            Expires{" "}
            {new Date(invite.expiresAt).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </GlassCard>
      </motion.div>
    </div>
  );
}
