type ReminderAccount = {
  platform: string; username: string; provider: string;
  userId: string; campaignId: string | null; disconnectedAt: Date | null;
};
type ReminderPost = {
  userId: string; campaignId: string | null; status: string; premiumRail: boolean;
  publishTransport: string | null; publishHandoff: string | null;
  targets: { connectedAccount: ReminderAccount | null }[];
};

/** Persisted post choice/ownership, never campaign defaults. */
export function warmupReminderAccounts<T extends ReminderPost>(post: T | null) {
  if (!post || post.status !== "SCHEDULED" || post.premiumRail !== false ||
      post.publishTransport !== null || post.publishHandoff != null) return [];
  const seen = new Set<string>();
  return post.targets.map(t => t.connectedAccount).filter((a): a is ReminderAccount & { platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" } => {
    if (!a || !a.provider || a.provider === "PARTNER" || a.disconnectedAt ||
        a.userId !== post.userId ||
        !["INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(a.platform)) return false;
    const key = `${a.platform}:${a.username}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const warmupReminderSelect = {
  id: true, userId: true, campaignId: true, status: true, premiumRail: true,
  publishTransport: true, publishHandoff: true,
  targets: { select: { connectedAccount: { select: {
    platform: true, username: true, provider: true, userId: true,
    campaignId: true, disconnectedAt: true,
  } } } },
} as const;
