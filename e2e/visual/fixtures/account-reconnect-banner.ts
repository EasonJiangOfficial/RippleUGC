/**
 * Fixture PostLog sets for the AccountReconnectBanner harness surface — one
 * per class of account-level publish block the banner distinguishes. Plain
 * data; nothing here queries anything.
 *
 * The messages are the real shapes the classifier
 * (lib/posts/session-invalidated.ts) matches, so what renders here is what a
 * creator sees on /posts/[id].
 */
import type { PostLogLike } from "@/lib/posts/session-invalidated";

export interface HarnessBannerCase {
  id: string;
  label: string;
  logs: readonly PostLogLike[];
}

const IDENTITY_CHECKPOINT: PostLogLike = {
  level: "ERROR",
  message:
    "Failed to post to Facebook Confirm your identity before you can publish as this Page",
};

const SESSION_INVALIDATED: PostLogLike = {
  level: "ERROR",
  message:
    "Recovered stuck INSTAGRAM @daniel — PFM reports failure: Error validating access token: The session has been invalidated",
};

const NEVER_GRANTED_PAGE_PERMISSION: PostLogLike = {
  level: "ERROR",
  message:
    "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
};

export const HARNESS_BANNER_CASES: readonly HarnessBannerCase[] = [
  {
    id: "identity-checkpoint",
    label:
      "Meta identity checkpoint — terminal owner action (must NOT say reconnect)",
    logs: [IDENTITY_CHECKPOINT],
  },
  {
    id: "session-invalidated",
    label: "Session invalidated — the genuine reconnect case",
    logs: [SESSION_INVALIDATED],
  },
  {
    id: "never-granted-page-permission",
    label: "Page permissions never granted — reconnect with all scopes",
    logs: [NEVER_GRANTED_PAGE_PERMISSION],
  },
  {
    id: "both-classes",
    label: "Both at once (multi-target post) — two stacked notices",
    logs: [IDENTITY_CHECKPOINT, SESSION_INVALIDATED],
  },
  {
    id: "healthy",
    label: "No account problem — renders nothing",
    logs: [{ level: "INFO", message: "Published to Instagram" }],
  },
];
