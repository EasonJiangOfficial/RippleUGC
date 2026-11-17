/** Browser-safe handoff to the normal composer. TikTok settings must be entered there. */
export interface McpPostReview {
  id: string;
  video: { id: string; filename: string; durationSec: number | null; previewUrl: string };
  campaignId: string | null;
  campaignDefaultHashtags: string | null;
  accountIds: string[];
  accounts: Array<{ id: string; platform: string; username: string; displayName: string | null }>;
  scheduledAt: string;
  caption: string;
  hashtags: string;
  firstComment: string;
  requireMyApproval?: true;
  youtubeSettings?: Record<string, {
    title: string;
    privacy: "public" | "unlisted" | "private";
    categoryId: string;
    madeForKids: boolean;
  }>;
  instagramSettings?: Record<string, {
    trialReel: boolean;
    trialReelType: "manual" | "performance";
  }>;
}
