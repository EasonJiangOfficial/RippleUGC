const POSTABLE = new Set(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]);

export function postingBlock(account: Record<string, unknown>) {
  if (account.disconnectedAt) return "disconnected";
  if (account.partnerManaged === true || account.provider === "PARTNER") return "boosted_retired";
  if (account.trackingOnly || !POSTABLE.has(String(account.platform))) return "tracking_only";
  if (account.tokenExpired === true || account.needsTikTokBusinessReconnect === true) return "needs_reconnect";
  return null;
}
