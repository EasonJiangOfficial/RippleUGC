/**
 * Provider vs platform capability.
 *
 * ConnectedAccount.provider defaults to META_DIRECT in the schema. A create
 * that omits `provider` therefore stamps FACEBOOK or TIKTOK as META_DIRECT,
 * and the mismatch is only discovered later when syncPosts throws
 * "META_DIRECT can only sync INSTAGRAM". Refuse the pair at write time
 * (and at getProviderForAccount) instead.
 */
import type { Platform } from "@prisma/client";
import { isProviderName, type ProviderName } from "./types";

const PROVIDER_PLATFORMS: Record<ProviderName, readonly Platform[]> = {
  META_DIRECT: ["INSTAGRAM"],
  TIKTOK_DIRECT: ["TIKTOK"],
  YOUTUBE_DIRECT: ["YOUTUBE"],
  POST_FOR_ME: ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"],
  // Retired 2026-08-24 — stored rows still carry the name, but nothing
  // can publish or sync through it.
  OUTSTAND: [],
};

export function providerSupportsPlatform(
  provider: string,
  platform: Platform,
): boolean {
  if (!isProviderName(provider)) return false;
  return (PROVIDER_PLATFORMS[provider] as readonly string[]).includes(platform);
}

export function providerPlatformMismatchMessage(
  provider: string,
  platform: Platform,
  accountId?: string,
): string {
  const where = accountId ? `Account ${accountId}: ` : "";
  return (
    `${where}PROVIDER_PLATFORM_MISMATCH: provider ${provider} cannot serve ` +
    `platform ${platform}. Reconnect this account to a provider that supports ${platform}.`
  );
}

/** Throws a greppable PROVIDER_PLATFORM_MISMATCH error when the pair is illegal. */
export function assertProviderSupportsPlatform(
  provider: string,
  platform: Platform,
  opts?: { accountId?: string },
): void {
  if (providerSupportsPlatform(provider, platform)) return;
  throw new Error(
    providerPlatformMismatchMessage(provider, platform, opts?.accountId),
  );
}

/**
 * Write-time gate for ConnectedAccount.provider. Call before create/upsert so
 * a FACEBOOK or TIKTOK row cannot land on META_DIRECT.
 */
export function assignedProvider(
  provider: string,
  platform: Platform,
): ProviderName {
  if (!isProviderName(provider)) {
    throw new Error(
      `PROVIDER_PLATFORM_MISMATCH: unrecognized provider "${provider}" cannot be assigned to ${platform}.`,
    );
  }
  assertProviderSupportsPlatform(provider, platform);
  return provider;
}
