/**
 * Post view-milestone congrats email — sent by the 06:45 UTC
 * `worker/post-milestone-emails.ts` cron when a post crosses a milestone
 * tier (5k / 10k / 50k / 100k / 500k / 1M views). One email per post per
 * tier via the outbox messageKey `post-milestone:{platformPostId}:{tier}`,
 * with `PlatformPost.milestoneEmailedViews` as the first idempotency layer.
 *
 * Celebratory copy: each tier gets its own distinct subject + message with
 * escalating excitement. Confetti treatment is email-safe only (emoji + bold
 * display heading + a huge milestone number), no JS, no external CSS.
 *
 * Copy rule (owner mandate): NO em dashes or en dashes anywhere.
 * Money-free by construction: views only, never pay data.
 */
import {
  EMAIL_BRAND,
  FONT_DISPLAY,
  emailButton,
  emailEyebrow,
  emailFootnote,
  emailParagraph,
  emailShell,
} from "./brand";
import {
  emailVideoCard,
  escapeHtml,
  type EmailVideoCardInput,
} from "./video-card";
import type { MilestoneTier } from "@/lib/milestones/select";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

interface MilestoneCopy {
  /** Email subject line. */
  subject: string;
  /** Short display heading under the confetti row. */
  headline: string;
  /** The special motivating message for this tier. */
  message: string;
}

/**
 * Per-tier copy: each distinct, escalating excitement. 5k spark, 10k
 * momentum, 50k breakout, 100k six figures, 500k half a million, 1M
 * millionaire club.
 */
export const MILESTONE_COPY: Record<MilestoneTier, MilestoneCopy> = {
  5_000: {
    subject: "5,000 views. Your post is catching fire",
    headline: "The spark is real",
    message:
      "Five thousand people stopped scrolling for you. That is not luck, that is your content connecting. Keep feeding this spark: post your next one while the momentum is warm.",
  },
  10_000: {
    subject: "10,000 views. Momentum is officially on your side",
    headline: "Five figures of momentum",
    message:
      "Ten thousand views means the algorithm is now actively testing you with bigger audiences. This is the moment creators either coast or compound. Compound: study what hooked people here and double down.",
  },
  50_000: {
    subject: "50,000 views. This is a breakout",
    headline: "Breakout unlocked",
    message:
      "Fifty thousand views puts this post in rare territory. You did not just get seen, you got shared. Pin the comments, answer your new fans, and give them a follow-up post to land on.",
  },
  100_000: {
    subject: "100,000 views. Welcome to six figures",
    headline: "Six figures of views",
    message:
      "One hundred thousand views. Read that again. Brands, audiences, and the algorithm all notice numbers like this. You have proof that your content can go big, so treat this as your new baseline, not your peak.",
  },
  500_000: {
    subject: "500,000 views. Half a million people watched",
    headline: "Half a million strong",
    message:
      "Half a million views is bigger than a sold-out stadium, and every one of them chose to watch you. You are no longer testing what works, you ARE what works. Ride this wave with everything you have.",
  },
  1_000_000: {
    subject: "1,000,000 views. You just joined the Millionaire Views Club",
    headline: "Millionaire Views Club",
    message:
      "ONE MILLION VIEWS. That is a real million humans watching your work. Almost no creator ever touches this number, and you just did. Celebrate it loudly, screenshot it forever, and then show the internet it was no accident.",
  },
};

export interface PostMilestoneEmailInput {
  tier: MilestoneTier;
  creatorName: string | null;
  videoCard: EmailVideoCardInput;
  /** Live platform URL for the post (lib/platform-display), or null. */
  postUrl: string | null;
}

const fmtNum = (n: number): string => n.toLocaleString("en-US");

/** Build the congrats subject + HTML for one crossed tier. */
export function buildPostMilestoneEmail(
  input: PostMilestoneEmailInput,
): { subject: string; html: string } {
  const copy = MILESTONE_COPY[input.tier];
  const ctaUrl = input.postUrl ?? `${APP_URL}/dashboard`;
  const ctaLabel = input.postUrl ? "See your post live" : "Open my dashboard";

  const inner = [
    emailEyebrow("RippleUGC", EMAIL_BRAND.success),
    // Confetti-style header: emoji row + display heading + the number, huge.
    `<p style="margin:0 0 6px;font-size:26px;line-height:1;">🎉🎊✨</p>`,
    `<h1 style="margin:0 0 4px;font-family:${FONT_DISPLAY};font-size:28px;font-weight:400;color:${EMAIL_BRAND.ink};line-height:1.2;">${copy.headline}</h1>`,
    `<p style="margin:10px 0 2px;font-size:48px;font-weight:800;color:${EMAIL_BRAND.accent};line-height:1;letter-spacing:-1px;">${fmtNum(input.tier)}</p>`,
    `<p style="margin:0 0 14px;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">views and counting</p>`,
    emailParagraph(copy.message),
    emailVideoCard(input.videoCard),
    `<div style="margin-top:4px;">${emailButton(escapeHtml(ctaUrl), ctaLabel)}</div>`,
    emailFootnote(
      "You are receiving this because one of your posts crossed a view milestone and performance emails are enabled in your RippleUGC settings. You can turn them off any time under Settings, Email notifications.",
    ),
  ].join("");

  return { subject: copy.subject, html: emailShell(inner) };
}
