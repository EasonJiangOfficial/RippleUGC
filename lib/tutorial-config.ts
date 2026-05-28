import type { DriveStep } from "driver.js";
import type { TutorialPhase } from "./tutorial-state";

// ─── Step type with page metadata ──────────────────────────────────────────

export interface TutorialStep extends DriveStep {
  /** Which phase / page group this step belongs to */
  phase: TutorialPhase;
}

// ─── Phase 1: Welcome & Dashboard ──────────────────────────────────────────

const dashboardPhase: TutorialStep[] = [
  {
    phase: "dashboard",
    popover: {
      title: "Welcome to Ripple UGC! 🎉",
      description:
        "We've set up a demo campaign with sample data so you can explore everything. Let's take a quick tour — you'll be posting in minutes!",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="sidebar-nav"]',
    popover: {
      title: "Your Navigation",
      description:
        "This sidebar is your main menu. Quick access to Dashboard, Campaigns, Post Creator, Calendar, and more. Let's walk through each one.",
      side: "right",
      align: "start",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="stat-cards"]',
    popover: {
      title: "Key Metrics at a Glance",
      description:
        "Track your scheduled posts, published content, total views, and earnings — all updated in real time. These numbers will grow as you start posting!",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="views-chart"]',
    popover: {
      title: "Views by Platform",
      description:
        "See your video performance over time across Instagram and TikTok. Compare which platform drives the most views for your content.",
      side: "bottom",
      align: "center",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="views-by-campaign"]',
    popover: {
      title: "Views by Campaign",
      description:
        "Compare performance across different campaigns. Toggle between 7, 30, and 90 day windows to spot trends.",
      side: "bottom",
      align: "center",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="recent-activity"]',
    popover: {
      title: "Recent Activity",
      description:
        "Your latest scheduled and published posts appear here. You can see we've already got some demo posts — click any post to see full details.",
      side: "top",
      align: "start",
    },
  },
  {
    phase: "dashboard",
    element: '[data-tutorial="refresh-views"]',
    popover: {
      title: "Refresh Views",
      description:
        "Sync your latest view counts from all connected platforms with one click. Free users get 1 refresh per day, Pro gets 10.",
      side: "bottom",
      align: "end",
    },
  },
];

// ─── Phase 2: Campaigns ────────────────────────────────────────────────────

const campaignsPhase: TutorialStep[] = [
  {
    phase: "campaigns",
    popover: {
      title: "Your Campaigns",
      description:
        "Campaigns group your social accounts, videos, and posts together. We've created a demo campaign for you — let's take a look!",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "campaigns",
    element: '[data-tutorial="new-campaign-btn"]',
    popover: {
      title: "Create New Campaigns",
      description:
        'Click "New Campaign" to create additional campaigns. Give each a name (like "Brand A" or "Skincare") and pick a color to keep things organized.',
      side: "bottom",
      align: "end",
    },
  },
  {
    phase: "campaigns",
    element: '[data-tutorial="campaign-list"]',
    popover: {
      title: "Campaign Cards",
      description:
        "Each campaign card shows connected accounts, scheduled post counts, and performance stats. Click a campaign to dive into its details — let's do that next!",
      side: "top",
      align: "start",
    },
  },
];

// ─── Phase 3: Campaign Detail ──────────────────────────────────────────────

const campaignDetailPhase: TutorialStep[] = [
  {
    phase: "campaign-detail",
    popover: {
      title: "Campaign Details",
      description:
        "This is your campaign's command center. Everything about this campaign — accounts, videos, posts, earnings — lives here.",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "campaign-detail",
    element: '[data-tutorial="campaign-accounts"]',
    popover: {
      title: "Connected Accounts",
      description:
        "These are the social accounts linked to this campaign. Posts scheduled here will go out to all these accounts. You can add or remove accounts anytime.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "campaign-detail",
    element: '[data-tutorial="campaign-posts"]',
    popover: {
      title: "Campaign Posts",
      description:
        "All posts for this campaign appear here with their status — scheduled, published, or failed. You can see the demo posts we created.",
      side: "top",
      align: "start",
    },
  },
  {
    phase: "campaign-detail",
    element: '[data-tutorial="campaign-stats"]',
    popover: {
      title: "Campaign Performance",
      description:
        "Track views, earnings, and engagement for this specific campaign. View bonuses are calculated automatically based on tier thresholds.",
      side: "bottom",
      align: "center",
    },
  },
];

// ─── Phase 4: Create Post ──────────────────────────────────────────────────

const createPostPhase: TutorialStep[] = [
  {
    phase: "create-post",
    popover: {
      title: "Post Planner ✨",
      description:
        "This is your content command center. Plan your videos, schedule posts, and manage your content calendar all from here.",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-planner"]',
    popover: {
      title: "Your Daily Content Blocks",
      description:
        "Each block represents a video slot based on your campaign's daily target. Empty blocks show what you still need to create — filled blocks are scheduled posts. Click any block to schedule or edit.",
      side: "bottom",
      align: "center",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="planner-mode"]',
    popover: {
      title: "Planning vs Schedule View",
      description:
        "Switch between two views: Planning view shows template blocks for videos you need to make today. Schedule view shows posts on the exact dates they'll go live. Use Planning to track your daily to-dos, and Schedule to see your publishing calendar.",
      side: "bottom",
      align: "end",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-campaign-select"]',
    popover: {
      title: "Select Campaign",
      description:
        "Choose which campaign this post belongs to. The demo campaign is already selected. Each campaign can have its own accounts and settings.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-video-upload"]',
    popover: {
      title: "Upload Your Video",
      description:
        "Drag and drop or click to upload your video. We've pre-loaded a demo video for this tutorial. Supports MP4 up to 500MB.",
      side: "bottom",
      align: "center",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-caption"]',
    popover: {
      title: "Write Your Caption",
      description:
        "Write an engaging caption for your post. It'll be used across all platforms. We've added a sample caption to get you started.",
      side: "right",
      align: "start",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-hashtags"]',
    popover: {
      title: "Add Hashtags",
      description:
        "Add relevant hashtags to boost discovery. Campaign default hashtags are auto-applied, but you can customize per post.",
      side: "right",
      align: "start",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-accounts"]',
    popover: {
      title: "Choose Accounts",
      description:
        "Select which connected accounts to post to. You can post to multiple accounts across Instagram and TikTok simultaneously!",
      side: "left",
      align: "start",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-schedule"]',
    popover: {
      title: "Pick a Time",
      description:
        "Set when you want the post to go live. Pro tip: schedule during peak hours (12-2pm or 6-9pm) for maximum engagement.",
      side: "left",
      align: "start",
    },
  },
  {
    phase: "create-post",
    element: '[data-tutorial="post-submit"]',
    popover: {
      title: "Schedule It! 🚀",
      description:
        "Hit Schedule to queue up your post. In tutorial mode, this creates a simulated post — go ahead and click it!",
      side: "top",
      align: "center",
    },
  },
];

// ─── Phase 5: Calendar ─────────────────────────────────────────────────────

const calendarPhase: TutorialStep[] = [
  {
    phase: "calendar",
    popover: {
      title: "Calendar View 📅",
      description:
        "See all your posts laid out on a calendar. Great for planning your content schedule and spotting gaps.",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "calendar",
    element: '[data-tutorial="calendar-grid"]',
    popover: {
      title: "Your Content Calendar",
      description:
        "Each day shows your scheduled posts as colored dots. Drag posts to reschedule, or click a date to create a new post. Switch between month, week, and day views.",
      side: "top",
      align: "center",
    },
  },
];

// ─── Phase 7: Finances ─────────────────────────────────────────────────────

const financesPhase: TutorialStep[] = [
  {
    phase: "finances",
    popover: {
      title: "Track Your Earnings 💰",
      description:
        "See exactly how much you've earned across all campaigns. Base pay plus view bonuses — automatically calculated.",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "finances",
    element: '[data-tutorial="earnings-summary"]',
    popover: {
      title: "Earnings Summary",
      description:
        "Total earnings, this month's revenue, average pay per video, and total videos posted. View bonuses are added automatically when you hit tier thresholds.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "finances",
    element: '[data-tutorial="earnings-table"]',
    popover: {
      title: "Earnings Breakdown",
      description:
        "A detailed table showing earnings per video — base pay, bonus, views, and campaign info. Export to CSV anytime.",
      side: "top",
      align: "start",
    },
  },
];

// ─── Phase 8: Accounts ─────────────────────────────────────────────────────

const accountsPhase: TutorialStep[] = [
  {
    phase: "accounts",
    popover: {
      title: "Connect Your Accounts",
      description:
        "Link your real social media accounts so Ripple UGC can publish on your behalf. The demo accounts will be removed when the tutorial ends.",
      side: "over",
      align: "center",
    },
  },
  {
    phase: "accounts",
    element: '[data-tutorial="connect-instagram"]',
    popover: {
      title: "Connect Instagram",
      description:
        "Connect your Instagram Business account to start posting Reels automatically. Uses the official Graph API — safe and secure.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "accounts",
    element: '[data-tutorial="connect-tiktok"]',
    popover: {
      title: "Connect TikTok",
      description:
        "Connect TikTok to post there too. Ripple UGC uses the official Content Posting API. You can connect as many accounts as you want!",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "accounts",
    element: '[data-tutorial="accounts-list"]',
    popover: {
      title: "Your Connected Accounts",
      description:
        "Connected accounts appear here with status badges, campaign assignments, and token health. You can skip connecting for now and come back later.",
      side: "top",
      align: "start",
    },
  },
];

// ─── Phase 9: Settings & Wrap-up ───────────────────────────────────────────

const settingsPhase: TutorialStep[] = [
  {
    phase: "settings",
    element: '[data-tutorial="settings-profile"]',
    popover: {
      title: "Your Profile",
      description:
        "Update your name, profile picture, and view your account details.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "settings",
    element: '[data-tutorial="settings-appearance"]',
    popover: {
      title: "Appearance",
      description:
        "Switch between light and dark mode to suit your preference.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "settings",
    element: '[data-tutorial="replay-tutorial"]',
    popover: {
      title: "Replay Tutorial",
      description:
        "You can replay this walkthrough anytime by clicking this button.",
      side: "bottom",
      align: "start",
    },
  },
  {
    phase: "settings",
    popover: {
      title: "You're All Set! 🎉",
      description:
        "That's the full tour! All demo data will be cleaned up automatically. Start uploading your own videos and scheduling real posts. You can replay this tutorial anytime from Settings.",
      side: "over",
      align: "center",
    },
  },
];

// ─── Phase 10: Engagement ──────────────────────────────────────────────────

const engagementPhase: TutorialStep[] = [
  {
    phase: "engagement",
    popover: {
      title: "Engagement Bot ⚡",
      description:
        "Your account warmup and engagement bot runs in the background — simulating real scrolling, likes, and saves to keep your accounts healthy before and after each post.",
      side: "over",
      align: "center",
    },
  },
];

// ─── Phase: Inspiration ────────────────────────────────────────────────────

const inspirationPhase: TutorialStep[] = [
  {
    phase: "inspiration",
    popover: {
      title: "Find Your Next Viral Idea 💡",
      description:
        "The Inspiration page surfaces top-performing UGC videos in your niche so you never run out of ideas. Browse hooks, formats, and trending concepts — then turn the best ones into posts in one click.",
      side: "over",
      align: "center",
    },
  },
];

// ─── Grouped by phase ──────────────────────────────────────────────────────

export const tutorialStepsByPhase: Record<TutorialPhase, TutorialStep[]> = {
  dashboard: dashboardPhase,
  campaigns: campaignsPhase,
  "campaign-detail": campaignDetailPhase,
  inspiration: inspirationPhase,
  "create-post": createPostPhase,
  calendar: calendarPhase,
  finances: financesPhase,
  accounts: accountsPhase,
  settings: settingsPhase,
  engagement: engagementPhase,
};

/** Flat list of all steps across all phases (in order). */
export const allTutorialSteps: TutorialStep[] = [
  ...dashboardPhase,
  ...campaignsPhase,
  ...campaignDetailPhase,
  ...inspirationPhase,
  ...createPostPhase,
  ...financesPhase,
  ...engagementPhase,
  ...calendarPhase,
  ...accountsPhase,
  ...settingsPhase,
];

// Keep the old export for backward compatibility
export const dashboardSteps = dashboardPhase as DriveStep[];
