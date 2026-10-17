/**
 * Provider routing — decides which provider a user should use for a given
 * platform based on their role.
 *
 *   - Reviewers (adminRole === "REVIEWER") → direct provider (META_DIRECT /
 *     TIKTOK_DIRECT). Used during Meta + TikTok App Review screencasts.
 *   - Everyone else (USER and ADMIN) → POST_FOR_ME.
 *
 * Override the active third-party provider with the env var
 * `NON_ADMIN_PROVIDER`. Existing accounts keep the provider stored on their
 * row, so this is a forward-looking switch, not a migration of live
 * connections.
 *
 * OUTSTAND was accepted here until 2026-08-24, when the owner cancelled the
 * subscription. It is deliberately NOT in the list any more: the env var is
 * the one switch that could still point every new connection at a provider
 * that answers HTTP 402 on every route, and an unknown value falls back to
 * POST_FOR_ME rather than failing. Retired providers are listed in
 * lib/providers/types.ts.
 */
import type { Platform } from "@prisma/client";
import { isReviewer } from "@/lib/feature-flags";
import { assertProviderSupportsPlatform } from "./platform-support";
import { youtubeConnectGoesDirect } from "./youtube-rollout";
import type { PostingProvider, ProviderName } from "./types";

const VALID_NON_ADMIN_PROVIDERS: ProviderName[] = ["POST_FOR_ME"];

export function resolveNonAdminProvider(): ProviderName {
  const env = process.env.NON_ADMIN_PROVIDER as ProviderName | undefined;
  if (env && VALID_NON_ADMIN_PROVIDERS.includes(env)) return env;
  return "POST_FOR_ME";
}

export function resolveDirectProviderFor(platform: Platform): ProviderName {
  if (platform === "INSTAGRAM") return "META_DIRECT";
  if (platform === "TIKTOK") return "TIKTOK_DIRECT";
  if (platform === "YOUTUBE") return "YOUTUBE_DIRECT";
  throw new Error(`No direct provider for platform ${platform}`);
}

/**
 * Which provider a NEW connection should use for this user + platform.
 * Called from the OAuth-start route (GET /api/oauth/start/...).
 *
 * YouTube also goes direct for everyone while `YOUTUBE_DIRECT_ROLLOUT` is on
 * (lib/providers/youtube-rollout.ts). Off, this is exactly the reviewer rule.
 */
export function resolveProviderForNewConnection(args: {
  adminRole: string | null | undefined;
  email: string | null | undefined;
  platform: Platform;
}): ProviderName {
  const direct =
    isReviewer(args.adminRole) ||
    (args.platform === "YOUTUBE" && youtubeConnectGoesDirect(args.adminRole));
  const name = direct
    ? resolveDirectProviderFor(args.platform)
    : resolveNonAdminProvider();
  assertProviderSupportsPlatform(name, args.platform);
  return name;
}

/**
 * Lazy provider lookup. Importing the concrete modules at module top
 * pulls in axios, Prisma, etc. into every consumer — keep this dynamic
 * so route bundles stay small.
 */
export async function getProvider(name: ProviderName): Promise<PostingProvider> {
  switch (name) {
    case "META_DIRECT": {
      const m = await import("./meta-direct");
      return m.metaDirectProvider;
    }
    case "TIKTOK_DIRECT": {
      const m = await import("./tiktok-direct");
      return m.tiktokDirectProvider;
    }
    case "YOUTUBE_DIRECT": {
      const m = await import("./youtube-direct");
      return m.youtubeDirectProvider;
    }
    case "POST_FOR_ME": {
      const m = await import("./post-for-me");
      return m.postForMeProvider;
    }
    case "OUTSTAND": {
      // RETIRED 2026-08-24 — the implementation is deleted. The name survives
      // in ProviderName because stored rows still carry it, but nothing can
      // publish or sync through it, and the throw is deliberate: silently
      // falling back to another provider would post a creator's video from
      // the wrong account.
      throw new Error(
        "Provider OUTSTAND is retired — its subscription was cancelled on " +
          "2026-08-24 and the API answers HTTP 402 on every route. The " +
          "affected accounts must be reconnected through Post for Me.",
      );
    }
    default: {
      const exhaustive: never = name;
      throw new Error(`Unknown provider: ${exhaustive}`);
    }
  }
}
