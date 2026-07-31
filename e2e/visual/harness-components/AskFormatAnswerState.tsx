"use client";

import { AnswerWithCitations } from "@/components/inspiration/ask-shared";
import type { AskCitation } from "@/lib/inspiration/ask";

/**
 * Visual-verification harness — the REVAMPED Ask answer to the exact question
 * from the 2026-07-31 owner report: "what are the most pouplar phrasly
 * formats". Before the corpus-first retrieval fix this question produced an
 * essay about Phrasly.AI (an unrelated SaaS) cited to opus.pro/aitoolnet.com
 * with zero platform formats; it now answers from the platform's own
 * published TrendingFormat catalogue, ranked by real example-view numbers,
 * with the widened-keyword honesty clause up front.
 *
 * Renders the REAL `AnswerWithCitations` (markdown + [N] anchors + Sources
 * rail) — not a copy — so the format citation card's new stat row (peak
 * views + trending freshness) is exercised exactly as production renders it.
 * Format names, view counts, and niche mix mirror the production catalogue
 * probe (41 published formats, freshest stamped hours ago).
 */

const daysAgo = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString();

const FORMAT_CITATIONS: AskCitation[] = [
  {
    kind: "format",
    index: 1,
    formatId: "fmt-dm-challenge",
    name: "DM Challenge",
    description:
      "Creator screenshots a dare sent over DMs, then films themselves doing it — the on-screen DM is the hook.",
    nicheNames: ["Study", "Lifestyle"],
    exampleCount: 6,
    exampleVideos: [
      {
        id: "dm-ex1",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@example/video/1",
        thumbnailUrl: null,
        viewCount: 3_800_000,
      },
      {
        id: "dm-ex2",
        platform: "INSTAGRAM",
        postUrl: "https://www.instagram.com/p/example2/",
        thumbnailUrl: null,
        viewCount: 1_200_000,
      },
      {
        id: "dm-ex3",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@example/video/3",
        thumbnailUrl: null,
        viewCount: 640_000,
      },
    ],
    trendingSince: daysAgo(0),
    peakExampleViews: 3_800_000,
  },
  {
    kind: "format",
    index: 2,
    formatId: "fmt-30-day",
    name: "30 Day Challenge",
    description:
      "Document one transformation across 30 daily clips; each video opens with the day count and yesterday's result.",
    nicheNames: ["Study", "Fitness"],
    exampleCount: 5,
    exampleVideos: [
      {
        id: "30d-ex1",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@example/video/4",
        thumbnailUrl: null,
        viewCount: 2_400_000,
      },
      {
        id: "30d-ex2",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@example/video/5",
        thumbnailUrl: null,
        viewCount: 910_000,
      },
    ],
    trendingSince: daysAgo(1),
    peakExampleViews: 2_400_000,
  },
  {
    kind: "format",
    index: 3,
    formatId: "fmt-exposed-secrets",
    name: "Exposed Secrets",
    description:
      "Confession-style reveal — the creator shares an insider secret straight to camera, framed as something they should not be saying.",
    nicheNames: ["Study"],
    exampleCount: 4,
    exampleVideos: [
      {
        id: "es-ex1",
        platform: "INSTAGRAM",
        postUrl: "https://www.instagram.com/p/example6/",
        thumbnailUrl: null,
        viewCount: 1_500_000,
      },
    ],
    trendingSince: daysAgo(2),
    peakExampleViews: 1_500_000,
  },
  {
    kind: "format",
    index: 4,
    formatId: "fmt-watch-this-now",
    name: "Watch This Now",
    description:
      "Urgency hook — the first line demands immediate attention and promises a payoff inside 15 seconds.",
    nicheNames: ["Lifestyle"],
    exampleCount: 3,
    exampleVideos: [
      {
        id: "wtn-ex1",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@example/video/7",
        thumbnailUrl: null,
        viewCount: 880_000,
      },
    ],
    trendingSince: daysAgo(4),
    peakExampleViews: 880_000,
  },
  {
    kind: "format",
    index: 5,
    formatId: "fmt-just-eat-bro",
    name: "Just Eat Bro",
    description:
      "Deadpan food-reaction bit — creator reacts to an over-the-top meal with escalating one-liners.",
    nicheNames: ["Food"],
    exampleCount: 4,
    exampleVideos: [],
    trendingSince: daysAgo(9),
    peakExampleViews: 0,
  },
];

const ANSWER_TEXT = `Nothing in the catalogue matches the word "pouplar" by name, so here are the top published trending formats for the niches Phrasly's creators post in (Study, Lifestyle), ranked by our own example-video numbers.

### Most popular formats right now

1. **DM Challenge** — peak example at **3.8M views**, re-confirmed trending today [1]. The screenshot-dare hook maps cleanly onto Phrasly: have a friend "dare" you to finish an essay draft in 20 minutes with the app on screen.
2. **30 Day Challenge** — peak **2.4M views** [2]. Strongest fit for retention content: a "30 days of studying with Phrasly" series gives you a built-in reason to post daily.
3. **Exposed Secrets** — peak **1.5M views** [3]. The confession frame ("my professor doesn't know I do this") is the highest-converting hook style in the Study niche this month.
4. **Watch This Now** — peak **880K views** [4]. Use it for feature drops; it burns out fast, so save it for launches.
5. **Just Eat Bro** — currently cooling off (last confirmed trending 9 days ago) [5]; only reach for it if you want a pattern-interrupt outside the Study niche.

**Where to start:** [1] and [2] are the two formats currently winning with creators in your campaign's niches — pick one and I can write hooks or a beat-by-beat script for it.`;

export function AskFormatAnswerState() {
  return (
    <div className="min-h-screen bg-themed p-6">
      <h1 className="mb-1 text-sm font-semibold text-themed">
        Ask — corpus-grounded format answer (2026-07-31 revamp)
      </h1>
      <p className="mb-4 text-xs text-themed-muted">
        Question: &ldquo;what are the most pouplar phrasly formats&rdquo; —
        answered from the platform catalogue, widened past the typo, ranked by
        real example views.
      </p>
      <div className="max-w-2xl space-y-3">
        <AnswerWithCitations text={ANSWER_TEXT} citations={FORMAT_CITATIONS} />
      </div>
    </div>
  );
}
