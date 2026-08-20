/**
 * Provider abstraction entry point.
 *
 * Import callers should go through these helpers — they accept a
 * ConnectedAccount and pick the right provider implementation based on
 * `account.provider`. No call site should hard-code a provider name.
 */
import type { ConnectedAccount } from "@prisma/client";
import { getProvider } from "./registry";
import {
  isProviderName,
  type PostingProvider,
  type ProviderName,
  type PublishOptions,
  type PublishResult,
  type SyncOptions,
  type SyncResult,
} from "./types";

export type { PostingProvider, ProviderName, PublishOptions, PublishResult, SyncOptions, SyncResult };
export { getProvider, resolveProviderForNewConnection } from "./registry";

function castProviderName(account: ConnectedAccount): ProviderName {
  // isProviderName lives in ./types next to the ProviderName union so a new
  // provider can never be accepted by the registry but rejected here.
  if (isProviderName(account.provider)) return account.provider;
  // Fail CLOSED (architecture/cross-feature P1-1). An unknown/corrupt
  // provider value used to default to META_DIRECT — but this drives real
  // posting: for a non-reviewer that means publishing through an unapproved
  // direct Meta app, and for a TikTok/YouTube account it posts to the wrong
  // platform's API entirely. Never guess a provider for a row that posts —
  // throw so the publish layer surfaces "reconnect this account".
  throw new Error(
    `Account ${account.id} has an unrecognized provider "${account.provider}". Please disconnect and reconnect this account.`,
  );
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
