"use client";

/**
 * Visual-verification harness for the Discord link-deadline announcement.
 *
 * Stubs the ONE endpoint the row reads (GET /api/user/profile) and renders the
 * REAL component. Dev-only, like every sibling harness page.
 */

import { useEffect, useState } from "react";
import { DiscordLinkDeadlineBanner } from "@/components/DiscordLinkDeadlineBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { V2LaunchBanner } from "@/components/V2LaunchBanner";

const KEY = "ripple:bannerDismissed:discordLinkDeadline";
const PAUSED_KEY = "ripple:bannerDismissed:postingPaused";
const V2_KEY = "ripple:bannerDismissed:v2Launch";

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

const UNLINKED = { discordLinked: false, adminRole: "USER", role: "CREATOR" };

/** The state every unlinked creator sees. */
export function DiscordDeadlineUnlinked() {
  const ready = useProfileStub(UNLINKED, [KEY]);
  return ready ? <DiscordLinkDeadlineBanner /> : null;
}

/** A linked creator: the row must draw nothing at all. */
export function DiscordDeadlineLinked() {
  const ready = useProfileStub({ ...UNLINKED, discordLinked: true }, [KEY]);
  return ready ? <DiscordLinkDeadlineBanner /> : null;
}

/** Tallest realistic stack: paused, V2 launch, then this row last. */
export function DiscordDeadlineStacked() {
  const ready = useProfileStub(
    { ...UNLINKED, discordSupportChannelUrl: null },
    [KEY, PAUSED_KEY, V2_KEY],
  );
  if (!ready) return null;
  return (
    <>
      <PostingPausedBanner paused />
      <V2LaunchBanner />
      <DiscordLinkDeadlineBanner />
    </>
  );
}
