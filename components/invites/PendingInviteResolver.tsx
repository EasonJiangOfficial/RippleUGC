"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";
import {
  readPendingInvite,
  clearPendingInvite,
  setResolvingPendingInvite,
} from "@/lib/invites/pending-invite-storage";
import { safeInternalPath } from "@/lib/safe-redirect";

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

    // Mark "resolving" SYNCHRONOUSLY so AppLayout's onboarding redirect (parent
    // effect, runs after this child effect) suppresses itself until the join
    // settles — otherwise its stale profile read can bounce the creator to
    // /onboarding → /posts/create instead of the dashboard (Codex HIGH).
    setResolvingPendingInvite(true);

    // Clear SYNCHRONOUSLY, before any await — so if AppLayout swaps between its
    // shell-less and shell-full branches (remounting this component with a fresh
    // `handled` ref) the remounted instance reads nothing and can't re-fire.
    // (Both accept endpoints are idempotent too, so a double-fire is harmless.)
    clearPendingInvite();

    // Brand accounts can't accept creator invites — the value is already dropped.
    const role = (session?.user as { role?: string } | undefined)?.role;
    if (role === "BRAND") {
      setResolvingPendingInvite(false);
      return;
    }

    void (async () => {
      let joined = false;
      // Both accept/connect now report a `redirectTo` — /community-view/{id}
      // for a COMMUNITY-org invite (the actual surface the link pointed the
      // creator at), or /campaigns/{id} for a regular UGC-program brand.
      // Falls back to null when the response omits it (older shape / error).
      let joinRedirect: string | null = null;
      try {
      if (token) {
        try {
          const res = await fetch(
            `/api/invites/${encodeURIComponent(token)}/accept`,
            { method: "POST" },
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            joined = true;
            if (typeof data?.redirectTo === "string") {
              joinRedirect = data.redirectTo;
            }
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
            if (typeof data?.redirectTo === "string") {
              joinRedirect = data.redirectTo;
            }
            toast.success(data?.message ?? "Joined!");
          }
          // errors → silent (best-effort auto-join)
        } catch {
          /* best-effort */
        }
      }

      } finally {
        // Land the creator where the invite actually pointed: a COMMUNITY join
        // goes straight to its member view (/community-view/{id}) — the whole
        // point of the invite link — while every other join keeps the existing
        // /dashboard landing, where the Ripple "Getting started" roadmap and
        // the brand's own roadmap co-render. The join just completed the
        // creator's onboarding server-side (accept/connect routes); navigate
        // BEFORE releasing the resolving flag so AppLayout's next effect (now
        // on the new path) reads the fresh, completed profile instead of
        // racing. safeInternalPath is reused as belt-and-suspenders even
        // though redirectTo is server-constructed, never client input.
        if (joined) {
          const isCommunityRedirect =
            typeof joinRedirect === "string" &&
            joinRedirect.startsWith("/community-view/");
          const dest = isCommunityRedirect
            ? safeInternalPath(joinRedirect, "/dashboard")
            : "/dashboard";
          router.replace(dest);
          router.refresh();
        }
        // Always release the suppression flag — even on a failed/no-op join, so
        // a genuine non-member creator is redirected to onboarding on next nav.
        setResolvingPendingInvite(false);
      }
    })();
  }, [status, session, router, toast]);

  return null;
}
