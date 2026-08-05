/**
 * Provider abstraction entry point.
 *
 * Import callers should go through these helpers — they accept a
 * ConnectedAccount and pick the right provider implementation based on
 * `account.provider`. No call site should hard-code a provider name.
 */
import type { ConnectedAccount } from "@prisma/client";
import { assertRealPublishAllowed } from "@/lib/publish-kill-switch";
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
  // Kill switch, checked BEFORE the provider is resolved so a blocked attempt
  // costs nothing and cannot partially execute. This is one of exactly TWO
  // edges that create a post on a real platform; the other is
  // publishBatchPostForMe. Keep them in sync — publish-kill-switch.test.ts
  // fails if a third appears.
  assertRealPublishAllowed(`publishForAccount:${account.provider}`);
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
