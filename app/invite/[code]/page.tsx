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
  Sparkles,
  DollarSign,
  LogIn,
  UserPlus,
} from "lucide-react";

interface InviteDetails {
  code: string;
  brand: {
    id: string;
    brandName: string;
    brandLogo: string | null;
    brandColors: { primary?: string; secondary?: string } | null;
  };
  campaign: {
    paymentPerVideo: number | null;
  };
}

export default function InviteCodeLandingPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = use(params);
  const router = useRouter();
  const { data: session, status: authStatus } = useSession();
  const toast = useToast();

  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/invite/${encodeURIComponent(code)}`);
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
  }, [code]);

  const sessionUser = session?.user as
    | { role?: string; email?: string }
    | undefined;
  const isBrand = sessionUser?.role === "BRAND";

  const handleJoin = async () => {
    setJoining(true);
    try {
      const res = await fetch("/api/campaigns/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: code.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not join campaign");
        return;
      }
      toast.success(data.message ?? `Joined ${invite?.brand.brandName ?? "the brand"}!`);
      router.push(
        data.campaign?.id ? `/campaigns/${data.campaign.id}` : "/campaigns",
      );
    } catch {
      toast.error("Could not join campaign");
    } finally {
      setJoining(false);
    }
  };

  const primaryColor = invite?.brand.brandColors?.primary ?? "#7c3aed";
  const callbackUrl = `/invite/${encodeURIComponent(code)}`;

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
            <span className="font-display italic" style={{ color: primaryColor }}>
              {invite.brand.brandName}
            </span>
          </h1>
          <p className="text-themed-muted mb-6">
            {invite.brand.brandName} invited you to create UGC for their brand on
            RippleUGC.
          </p>

          {invite.campaign.paymentPerVideo &&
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
              onClick={handleJoin}
              isLoading={joining}
              className="w-full"
              style={{ background: primaryColor }}
            >
              Join {invite.brand.brandName}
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
                    You can&apos;t join a program from a brand account. Log out and
                    sign in with a creator account.
                  </p>
                </div>
              </div>
            </div>
          )}

          {authStatus === "unauthenticated" && (
            <div className="space-y-3">
              <Button
                onClick={() =>
                  router.push(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
                }
                variant="secondary"
                className="w-full"
              >
                <LogIn className="w-4 h-4 mr-2" />
                Log in to join
              </Button>
              <Button
                onClick={() =>
                  router.push(`/register?callbackUrl=${encodeURIComponent(callbackUrl)}`)
                }
                className="w-full"
                style={{ background: primaryColor }}
              >
                <UserPlus className="w-4 h-4 mr-2" />
                Create a creator account
              </Button>
            </div>
          )}
        </GlassCard>
      </motion.div>
    </div>
  );
}
