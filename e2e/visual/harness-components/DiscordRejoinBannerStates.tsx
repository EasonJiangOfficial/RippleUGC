"use client";

/**
 * Visual-verification harness for the Discord rejoin announcement (variants
 * A to D). Stubs the two endpoints the row reads (GET /api/user/profile and
 * GET /api/discord/link) and renders the REAL component. The clock is the
 * real one, so the unlinked variants (B, D) need a date past the Oct 15th
 * deadline: the stub pins `Date` for them. Dev-only, like every sibling.
 */

import { useEffect, useState } from "react";
import { DiscordRejoinBanner } from "@/components/DiscordRejoinBanner";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { V2LaunchBanner } from "@/components/V2LaunchBanner";

const KEYS = [
  "ripple:bannerDismissed:discordRejoin",
  "ripple:bannerDismissed:postingPaused",
  "ripple:bannerDismissed:v2Launch",
];
const AFTER_DEADLINE = "2026-10-16T12:00:00Z";

const CREATOR = { adminRole: "USER", role: "CREATOR" };
const OUT = { configured: true, linked: true, membershipReason: "not_in_guild", entitled: true };
const NO_LINK = { configured: true, linked: false, membershipReason: "not_linked", entitled: true };

function useStubs(profile: Record<string, unknown>, status: Record<string, unknown>, pinAfterDeadline: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    for (const key of KEYS) {
      try {
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem("ripple:discordRejoin:none");
      } catch {
        /* private mode: the stub below still answers */
      }
    }
    const RealDate = Date;
    if (pinAfterDeadline) {
      const pinned = new RealDate(AFTER_DEADLINE).getTime();
      // Only the zero-argument constructor and now() are pinned.
      class PinnedDate extends RealDate {
        constructor(...args: unknown[]) {
          super(...((args.length ? args : [pinned]) as [number]));
        }
        static now() {
          return pinned;
        }
      }
      window.Date = PinnedDate as unknown as DateConstructor;
    }
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = url.includes("/api/discord/link")
        ? status
        : url.includes("/api/user/profile")
          ? profile
          : null;
      if (body) {
        return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      }
      return real(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
      window.Date = RealDate;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ready;
}

/** A: linked, on a paid plan, but not in the server. */
export function DiscordRejoinA() {
  const ready = useStubs({ ...CREATOR, discordLinked: true }, OUT, false);
  return ready ? <DiscordRejoinBanner /> : null;
}

/** B: never connected, deadline passed, paid plan. */
export function DiscordRejoinB() {
  const ready = useStubs({ ...CREATOR, discordLinked: false }, NO_LINK, true);
  return ready ? <DiscordRejoinBanner /> : null;
}

/** C: linked, free tier. */
export function DiscordRejoinC() {
  const ready = useStubs({ ...CREATOR, discordLinked: true }, { ...OUT, entitled: false }, false);
  return ready ? <DiscordRejoinBanner /> : null;
}

/** D: never connected, deadline passed, free tier. */
export function DiscordRejoinD() {
  const ready = useStubs({ ...CREATOR, discordLinked: false }, { ...NO_LINK, entitled: false }, true);
  return ready ? <DiscordRejoinBanner /> : null;
}

/** A linked creator who is in the server: the row must draw nothing at all. */
export function DiscordRejoinMember() {
  const ready = useStubs({ ...CREATOR, discordLinked: true }, { ...OUT, membershipReason: "member" }, false);
  return ready ? <DiscordRejoinBanner /> : null;
}

/** Tallest realistic stack: paused, V2 launch, then this row last. */
export function DiscordRejoinStacked() {
  const ready = useStubs({ ...CREATOR, discordLinked: true, discordSupportChannelUrl: null }, OUT, false);
  if (!ready) return null;
  return (
    <>
      <PostingPausedBanner paused />
      <V2LaunchBanner />
      <DiscordRejoinBanner />
    </>
  );
}
