"use client";

/**
 * Visual-verification harness for the "Ripple V2 is now live" announcement.
 *
 * The row reads exactly ONE endpoint (GET /api/user/profile) for both of the
 * things that change what it says: whether it was already dismissed, and
 * whether this creator has a provisioned private Discord channel. So the
 * harness stubs that one endpoint and renders the REAL component. Nothing else
 * is faked: the row primitive, the copy, the tone and the links are production.
 *
 * Dev-only, like every sibling harness page.
 */

import { useEffect, useState } from "react";
import { V2LaunchBanner } from "@/components/V2LaunchBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { PlatformDegradedBanner } from "@/components/PlatformDegradedBanner";

/**
 * Stub /api/user/profile and clear the localStorage echo, so every state below
 * starts from "not dismissed on this device" no matter what the previous state
 * on the page wrote.
 */
function useProfileStub(payload: Record<string, unknown>, storageKeys: string[]) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    for (const key of storageKeys) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        /* private mode: the stub below still answers */
      }
    }
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/user/profile")) {
        return new Response(JSON.stringify(payload), {
          headers: { "content-type": "application/json" },
        });
      }
      return real(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ready;
}

const V2_KEY = "ripple:bannerDismissed:v2Launch";
const PAUSED_KEY = "ripple:bannerDismissed:postingPaused";
const DEGRADED_KEY = "ripple:bannerDismissed:platformDegraded";

const CHANNEL_URL =
  "https://discord.com/channels/1521288715736055808/1538082222425251910";

/** The common case: no provisioned room, so the copy routes to /support. */
export function V2LaunchNoChannel() {
  const ready = useProfileStub({ discordSupportChannelUrl: null }, [V2_KEY]);
  return ready ? <V2LaunchBanner /> : null;
}

/** Linked, in the guild, swept: a deep link straight into their own room. */
export function V2LaunchWithChannel() {
  const ready = useProfileStub(
    { discordSupportChannelUrl: CHANNEL_URL },
    [V2_KEY],
  );
  return ready ? <V2LaunchBanner /> : null;
}

/**
 * THE WALL TEST. Three live rows at once: posting paused, platforms degraded,
 * and the launch announcement last. This is the tallest combination a creator
 * can actually reach without an identity row (the launch row is suppressed
 * under act-as), and it is what the 390px capture has to survive.
 */
export function V2LaunchStacked() {
  const ready = useProfileStub(
    { discordSupportChannelUrl: CHANNEL_URL },
    [V2_KEY, PAUSED_KEY, DEGRADED_KEY],
  );
  if (!ready) return null;
  return (
    <>
      <PostingPausedBanner paused />
      <PlatformDegradedBanner degraded />
      <V2LaunchBanner />
    </>
  );
}
