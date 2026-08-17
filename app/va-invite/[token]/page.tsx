"use client";

/**
 * /va-invite/[token] — VA invite landing/accept page.
 *
 * Relocated from /va/invites/[token] (Inc 9): everything under /va/* is the
 * confined VA workspace — the middleware bounced the invited person (not yet
 * a VA) to /dashboard before they could ever accept. This top-level path
 * mirrors the /team-invite/[token] accept-page pattern and talks to the
 * unblanketed /api/ultra/va-invites/* routes.
 */
import { useEffect, useState, use } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { AlertCircle, CheckCircle2, Clock } from "lucide-react";

interface VaInviteDetails {
  id: string;
  vaEmail: string;
  expiresAt: string;
  acceptedAt: string | null;
  expired: boolean;
  accepted: boolean;
  creatorStillUltra: boolean;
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
    return () => { cancelled = true; };
  }, [token]);

  const sessionUser = session?.user as { role?: string; email?: string } | undefined;
  const isBrand = sessionUser?.role === "BRAND";

  const handleAccept = async () => {
    setAccepting(true);
    try {
      const res = await fetch(`/api/ultra/va-invites/${token}/accept`, { method: "POST" });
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
          <p className="text-themed-muted mb-6">{loadError ?? "This invite link is invalid."}</p>
          <Button onClick={() => router.push("/")} variant="secondary">Go to RippleUGC</Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.expired || !invite.creatorStillUltra) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <Clock className="w-12 h-12 text-[var(--color-warning)] mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Invite expired</h1>
          <p className="text-themed-muted mb-6">Ask the creator to send a new invite.</p>
          <Button onClick={() => router.push("/")} variant="secondary">Go to RippleUGC</Button>
        </GlassCard>
      </div>
    );
  }

  if (invite.accepted) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <CheckCircle2 className="w-12 h-12 text-[var(--color-success)] mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">Already accepted</h1>
          <p className="text-themed-muted mb-6">This invite has already been used.</p>
          <Button onClick={() => router.push("/va")}>Go to VA workspace</Button>
        </GlassCard>
      </div>
    );
  }

  const creatorLabel = invite.creator.name?.trim() || "a Ripple Ultra creator";
  const loginHref = `/login?callbackUrl=${encodeURIComponent(`/va-invite/${token}`)}`;

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md">
        <GlassCard variant="glass" className="text-center">
          <h1 className="text-2xl font-bold text-themed mb-2">VA invite</h1>
          <p className="text-themed-muted mb-6">
            {creatorLabel} invited you to manage their posting and warmup schedule on Ripple Ultra.
          </p>
          {authStatus === "unauthenticated" ? (
            <>
              <Button onClick={() => router.push(loginHref)} className="w-full mb-3">Sign in to accept</Button>
              <p className="text-xs text-themed-dim">Invited as {invite.vaEmail}</p>
            </>
          ) : isBrand ? (
            <p className="text-sm text-[var(--color-danger)]">Brand accounts cannot accept VA invites.</p>
          ) : (
            <Button onClick={() => void handleAccept()} isLoading={accepting} className="w-full bg-[var(--accent-fill)]">
              Accept invite
            </Button>
          )}
          <p className="text-xs text-themed-dim mt-6">
            Expires {new Date(invite.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
          </p>
        </GlassCard>
      </motion.div>
    </div>
  );
}
