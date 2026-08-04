"use client";

import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";
import { AlertCircle } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { InviteLandingCard } from "@/components/invites/InviteLandingCard";
import { InviteShell, InviteLoading } from "@/components/invites/InviteShell";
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
      toast.success(
        data.message ?? `Joined ${invite?.brand.brandName ?? "the brand"}!`,
      );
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

  return (
    <InviteShell>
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
    </InviteShell>
  );
}
