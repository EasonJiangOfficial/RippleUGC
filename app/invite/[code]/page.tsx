"use client";

import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { AlertCircle } from "lucide-react";
import { InviteLandingCard } from "@/components/invites/InviteLandingCard";
import { stashPendingInviteCode } from "@/lib/invites/pending-invite-storage";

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

  // Stash the code for post-signup auto-join (PendingInviteResolver reads it
  // back once authenticated). Only while logged out — a logged-in visitor joins
  // via the button below.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (authStatus !== "unauthenticated") return;
    stashPendingInviteCode(code);
  }, [authStatus, code]);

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
      // A COMMUNITY-org invite reports redirectTo=/community-view/{id} — the
      // surface the invite link actually pointed the creator at — so honor it
      // before falling back to the generic campaign detail.
      router.push(
        data.redirectTo ??
          (data.campaign?.id ? `/campaigns/${data.campaign.id}` : "/campaigns"),
      );
    } catch {
      toast.error("Could not join campaign");
    } finally {
      setJoining(false);
    }
  };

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
          <AlertCircle className="w-12 h-12 text-[var(--color-danger)] mx-auto mb-4" />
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
        <InviteLandingCard
          brand={invite.brand}
          campaign={invite.campaign}
          authStatus={authStatus}
          isBrand={isBrand}
          primaryLabel={`Join ${invite.brand.brandName}`}
          primaryLoading={joining}
          onPrimaryAction={handleJoin}
          loginHref={`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`}
          registerHref={`/register?callbackUrl=${encodeURIComponent(callbackUrl)}`}
          registerLabel="Create a creator account"
        />
      </motion.div>
    </div>
  );
}
