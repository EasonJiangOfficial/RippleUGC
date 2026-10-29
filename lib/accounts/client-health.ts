/** Server health includes refresh grace and provider failures; expiry alone
 * only remains a fallback for older payloads that omit that computed flag. */
export function accountIsStale(account: {
  tokenExpired?: boolean | null;
  tokenExpiresAt?: string | null;
}): boolean {
  return account.tokenExpired ?? (account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt).getTime() <= Date.now()
    : false);
}
