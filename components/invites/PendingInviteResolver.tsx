"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";
import {
  readPendingInvite,
  clearPendingInvite,
} from "@/lib/invites/pending-invite-storage";

/**
 * Consumes a pending brand/community invite the moment the user authenticates.
 *
 * When a logged-OUT visitor opens an invite link, the invite pages stash the
 * invite in localStorage — a magic-link TOKEN (`/invites/[token]`) or a
 * shareable CODE (`/invite/[code]`). Before this component that stashed value
 * was NEVER read back, so signing up left the creator un-joined: they finished
 * onboarding, landed on /dashboard, and the invite sat unread forever.
 *
 * This resolver reads it back as soon as the session is authenticated and calls
 * the matching accept endpoint, so completing signup actually joins the org —
 * for BOTH email and Google signup (the value lives in localStorage regardless
 * of how they authenticate, so the register redirect never has to carry it, and
 * the old callbackUrl drops no longer matter).
 *
 * Renders nothing. Fires at most once per stored invite: the key is cleared
 * before the request, so a re-mount / second tab can't double-submit (and both
 * endpoints are idempotent anyway). Best-effort — a failed accept never throws.
 */
export function PendingInviteResolver() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const toast = useToast();
  const handled = useRef(false);

  useEffect(() => {
    if (status !== "authenticated" || handled.current) return;

    // Reads through the TTL guard: an expired invite comes back as absent (and
    // is cleared), so a stale value on a shared machine never auto-joins.
    const { token, code } = readPendingInvite();
    if (!token && !code) return;
    handled.current = true;

    // Clear SYNCHRONOUSLY, before any await — so if AppLayout swaps between its
    // shell-less and shell-full branches (remounting this component with a fresh
    // `handled` ref) the remounted instance reads nothing and can't re-fire.
    // (Both accept endpoints are idempotent too, so a double-fire is harmless.)
    clearPendingInvite();

    // Brand accounts can't accept creator invites — the value is already dropped.
    const role = (session?.user as { role?: string } | undefined)?.role;
    if (role === "BRAND") return;

    void (async () => {
      let joined = false;

      if (token) {
        try {
          const res = await fetch(
            `/api/invites/${encodeURIComponent(token)}/accept`,
            { method: "POST" },
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            joined = true;
            toast.success(
              data?.campaign?.name
                ? `Joined ${data.campaign.name}!`
                : "Invite accepted!",
            );
          } else if (
            res.status === 403 &&
            typeof data?.error === "string" &&
            data.error.includes("different email")
          ) {
            // The one actionable failure worth surfacing: they signed up with a
            // different email than the invite was sent to.
            toast.error(data.error);
          }
          // expired / cancelled / already-accepted / plan-cap → silent (the
          // token is already cleared; don't nag a user mid-signup).
        } catch {
          /* best-effort */
        }
      }

      if (code) {
        try {
          const res = await fetch("/api/campaigns/connect", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inviteCode: code.trim() }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            joined = true;
            toast.success(data?.message ?? "Joined!");
          }
          // errors → silent (best-effort auto-join)
        } catch {
          /* best-effort */
        }
      }

      // Land the creator on the dashboard, where the Ripple "Getting started"
      // roadmap and the org's own roadmap co-render. The join just completed the
      // creator's onboarding server-side (accept/connect routes), but AppLayout
      // may already have bounced a fresh creator toward the /onboarding wizard
      // off a stale onboardingCompleted=false read — navigating here wins that
      // race and ejects them from the now-unnecessary wizard. replace() keeps
      // the wizard/invite page out of history.
      if (joined) {
        router.replace("/dashboard");
        router.refresh();
      }
    })();
  }, [status, session, router, toast]);

  return null;
}
