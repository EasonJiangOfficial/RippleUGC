/**
 * Provider routing — decides which provider a user should use for a given
 * platform based on their role.
 *
 *   - Admins + reviewers → direct provider (META_DIRECT / TIKTOK_DIRECT)
 *   - Everyone else → the active third-party provider (default POST_FOR_ME)
 *
 * The choice is made once at OAuth-start time and persisted on the
 * ConnectedAccount row, so subsequent publish/sync calls just look up
 * `account.provider` and don't re-evaluate the role.
 *
 * Override the active third-party provider with the env var
 * `NON_ADMIN_PROVIDER` — useful if Post for Me ever goes down and we need
 * to fall back to Post Bridge or another provider without code changes.
 */
import type { Platform } from "@prisma/client";
import { canPostForUser } from "@/lib/feature-flags";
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
  throw new Error(`No direct provider for platform ${platform}`);
}

/**
 * Which provider a NEW connection should use for this user + platform.
 * Called from the OAuth-start route (GET /api/oauth/start/...).
 */
export function resolveProviderForNewConnection(args: {
  adminRole: string | null | undefined;
  email: string | null | undefined;
  platform: Platform;
}): ProviderName {
  if (canPostForUser(args.adminRole, args.email)) {
    return resolveDirectProviderFor(args.platform);
  }
  return resolveNonAdminProvider();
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
    case "POST_FOR_ME": {
      const m = await import("./post-for-me");
      return m.postForMeProvider;
    }
    default: {
      const exhaustive: never = name;
      throw new Error(`Unknown provider: ${exhaustive}`);
    }
  }
}
