"use client";

import {
  AnswerWithCitations,
  AskWaitingBubble,
} from "@/components/inspiration/ask-shared";
import type { AskCitation } from "@/lib/inspiration/ask";

/**
 * Visual-verification harness — the LINK-ONLY ask beside the comparative one
 * it must not be confused with (owner report 2026-08-20).
 *
 * The owner pasted one Instagram link, asked for a transcript, waited 23
 * seconds, and got SOURCES 8 — eight unrelated creator videos under a correct
 * transcript. Two renders had to change with the retrieval fix, and both are
 * copy, which is exactly the kind of thing a unit test can assert and a human
 * still has to LOOK at:
 *
 *   1. the wait bubble, which claimed deep research on a path that researches
 *      nothing, and
 *   2. the Sources strip, which had to end up showing the pasted video alone
 *      rather than an empty strip or a stranger's.
 *
 * Renders the REAL `AskWaitingBubble` and `AnswerWithCitations` — not copies —
 * so the strip, the [N] anchors and the loader are exercised as production
 * renders them. The comparative column is the control: same pasted link,
 * a question that reaches for the corpus, full citations, unchanged copy.
 */

/** What the worker writes for a link-only ask — see userVideoCitations. */
const PASTED_VIDEO: AskCitation[] = [
  {
    kind: "video",
    index: 1,
    trendVideoId: "pcv-pasted",
    postUrl: "https://www.instagram.com/p/DcUI7_MSZJ0/",
    platform: "INSTAGRAM",
    creatorHandle: "sophie.makes",
    hook: null,
    format: null,
    thumbnailUrl: null,
    viewCount: 412_000,
    likeCount: 28_400,
    source: "PUBLIC_CREATOR_VIDEO",
  },
];

/** What retrieval returns for the comparative ask — the unchanged path. */
const CORPUS_CITATIONS: AskCitation[] = [
  ...PASTED_VIDEO,
  {
    kind: "video",
    index: 2,
    trendVideoId: "tv-2",
    postUrl: "https://www.tiktok.com/@lauren.studies/video/2",
    platform: "TIKTOK",
    creatorHandle: "lauren.studies",
    hook: "Nobody tells you this about note taking",
    format: "Exposed Secrets",
    thumbnailUrl: null,
    viewCount: 1_900_000,
    likeCount: 210_000,
    source: "TREND_VIDEO",
  },
  {
    kind: "video",
    index: 3,
    trendVideoId: "tv-3",
    postUrl: "https://www.tiktok.com/@maya.desk/video/3",
    platform: "TIKTOK",
    creatorHandle: "maya.desk",
    hook: "Day 12 of the 30 day reset",
    format: "30 Day Challenge",
    thumbnailUrl: null,
    viewCount: 740_000,
    likeCount: 61_000,
    source: "TREND_VIDEO",
  },
  {
    kind: "video",
    index: 4,
    trendVideoId: "tv-4",
    postUrl: "https://www.instagram.com/p/example4/",
    platform: "INSTAGRAM",
    creatorHandle: "the.quiet.desk",
    hook: "POV: your reading list finally makes sense",
    format: "POV hook",
    thumbnailUrl: null,
    viewCount: 330_000,
    likeCount: 24_000,
    source: "TREND_VIDEO",
  },
];

const LINK_ONLY_ANSWER = `Here is the transcript of the video you pasted.

> Okay so nobody talks about this, but the reason your notes never help you later is that you are writing them for the version of you who already understands the lecture. Start every page with the question the lecture answers. One line. Then everything under it has a reason to exist. I have been doing this for a month and my revision time has halved.

**Structure:** a contradiction hook ("nobody talks about this") for the first two seconds, one concrete rule in the middle, and a personal result at the end as the proof.`;

const COMPARATIVE_ANSWER = `Your video runs the same contradiction hook that is doing the most work in the Study niche this week, but it holds the payoff about four seconds longer than the ones out-performing it [1].

The two strongest comparables right now both put the rule in the first sentence: [2] states its claim before the second line of speech and holds 1.9M views, and [3] front-loads the day count so the viewer knows the format instantly. [4] is the closest match to your pacing and sits an order of magnitude lower.

**What I would change:** move "start every page with the question" to the opening line and keep the personal result where it is.`;

function Column({
  title,
  question,
  children,
}: {
  title: string;
  question: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-themed">{title}</h2>
        <p className="mt-0.5 text-xs text-themed-muted">{question}</p>
      </div>
      {children}
    </div>
  );
}

export function AskLinkOnlyStates() {
  return (
    <div className="min-h-screen bg-themed p-6">
      <h1 className="mb-1 text-sm font-semibold text-themed">
        Ask — link-only versus comparative (owner report 2026-08-20)
      </h1>
      <p className="mb-5 max-w-3xl text-xs text-themed-muted">
        Same pasted Instagram link in both columns. On the left the question is
        about that video alone, so retrieval is skipped and the only source is
        the pasted video. On the right the question reaches for the corpus, so
        nothing changes: full retrieval, full citations, the original wait copy.
      </p>
      <div className="flex flex-col gap-8 lg:flex-row">
        <Column
          title="Link-only — retrieval skipped"
          question="&ldquo;can you give me the transcript of this video …&rdquo;"
        >
          <AskWaitingBubble elapsedMs={4000} linkOnly />
          <AnswerWithCitations
            text={LINK_ONLY_ANSWER}
            citations={PASTED_VIDEO}
          />
        </Column>
        <Column
          title="Comparative — full research, unchanged"
          question="&ldquo;how does this compare to what&rsquo;s trending …&rdquo;"
        >
          <AskWaitingBubble elapsedMs={132000} />
          <AnswerWithCitations
            text={COMPARATIVE_ANSWER}
            citations={CORPUS_CITATIONS}
          />
        </Column>
      </div>
    </div>
  );
}
