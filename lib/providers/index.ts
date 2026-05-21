/**
 * Provider abstraction entry point.
 *
 * Import callers should go through these helpers — they accept a
 * ConnectedAccount and pick the right provider implementation based on
 * `account.provider`. No call site should hard-code a provider name.
 */
import type { ConnectedAccount } from "@prisma/client";
import { getProvider } from "./registry";
import type {
  PostingProvider,
  ProviderName,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

export type { PostingProvider, ProviderName, PublishOptions, PublishResult, SyncOptions, SyncResult };
export { getProvider, resolveProviderForNewConnection } from "./registry";

function castProviderName(account: ConnectedAccount): ProviderName {
  const p = account.provider as ProviderName;
  if (
    p === "META_DIRECT" ||
    p === "TIKTOK_DIRECT" ||
    p === "YOUTUBE_DIRECT" ||
    p === "POST_FOR_ME"
  ) {
    return p;
  }
  // Unknown provider value in DB — default to direct so admin tooling
  // never bricks. The publish layer will surface platform mismatch errors
  // if anyone tries to actually use a misconfigured row.
  console.warn(
    `[providers] account ${account.id} has unknown provider "${account.provider}"; defaulting to META_DIRECT`,
  );
  return "META_DIRECT";
}

export async function getProviderForAccount(
  account: ConnectedAccount,
): Promise<PostingProvider> {
  return getProvider(castProviderName(account));
}

export async function publishForAccount(
  account: ConnectedAccount,
  options: PublishOptions,
): Promise<PublishResult> {
  const provider = await getProviderForAccount(account);
  return provider.publish(account, options);
}

export async function syncPostsForAccount(
  account: ConnectedAccount,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const provider = await getProviderForAccount(account);
  return provider.syncPosts(account, options);
}
