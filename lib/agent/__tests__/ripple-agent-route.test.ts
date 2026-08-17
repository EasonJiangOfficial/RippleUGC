/**
 * The intent router and the tier resolver — the two rules that decide,
 * respectively, WHICH ENGINE answers and HOW MUCH of it a creator gets.
 *
 * Both are pure, and both are the kind of rule that fails silently in
 * production: a mis-route does not throw, it just makes a one-second answer
 * take eighteen minutes and burn one of ten hourly slots. So the cases below
 * are the real sentences the product puts in front of people — the shipped
 * suggestion chips, the template picker's composed sentences, and the help
 * questions the old help bot was built for.
 */
import { describe, it, expect } from "vitest";
import {
  capAskContext,
  classifyRippleAgentRoute,
  rippleAgentAccess,
  LIMITED_ASK_CITATION_CAP,
} from "@/lib/agent/ripple-agent-route";
import {
  GENERAL_ASK_SUGGESTIONS,
} from "@/components/inspiration/ask-shared";
import type { AskRetrievalContext } from "@/lib/inspiration/ask";

describe("classifyRippleAgentRoute", () => {
  it("sends product how-to questions to the FAST help path", () => {
    for (const q of [
      "How do I connect TikTok?",
      "how do i schedule a post",
      "How long does a post take to publish?",
      "Where do I change my password?",
      "Why isn't my post publishing?",
      "Can I cancel my subscription?",
      "Do I need a business account?",
      "My scheduled post is not working",
      "I need a refund",
    ]) {
      expect(classifyRippleAgentRoute(q), q).toBe("help");
    }
  });

  it("a corpus noun inside a how-to frame does NOT drag it to research", () => {
    // "post", "videos" and "creators" are all entity nouns to
    // classifyAskEntityIntent. Without the frame check these three would each
    // become a queued, metered, multi-minute job.
    expect(classifyRippleAgentRoute("How do I schedule a post?")).toBe("help");
    expect(classifyRippleAgentRoute("How do I upload videos?")).toBe("help");
    expect(classifyRippleAgentRoute("Can I invite other creators?")).toBe("help");
  });

  it("sends corpus questions to the research path", () => {
    for (const q of [
      "What are the most popular vids for Phrasly right now?",
      "Which creators are winning in skincare?",
      "Which formats are working in my niche?",
      "what's working for Duolingo",
      "Show me videos blowing up this month",
      "Find the top 10 viral videos in my niche from this week",
    ]) {
      expect(classifyRippleAgentRoute(q), q).toBe("research");
    }
  });

  it("routes every shipped general suggestion chip to research", () => {
    // The chips are the most-clicked path into the agent. If one of them ever
    // routed to the help bot it would answer a trend question from a static
    // product description, confidently and wrongly.
    for (const chip of GENERAL_ASK_SUGGESTIONS) {
      expect(classifyRippleAgentRoute(chip), chip).toBe("research");
    }
  });

  it("a pasted platform link wins, even inside a how-to frame", () => {
    // Only the research path can fetch and transcribe a link (the worker owns
    // yt-dlp), so "how do I" must not steal it.
    expect(
      classifyRippleAgentRoute(
        "how do i get the script for https://www.tiktok.com/@a/video/123",
      ),
    ).toBe("research");
    expect(
      classifyRippleAgentRoute("https://instagram.com/reel/abc what is the hook"),
    ).toBe("research");
  });

  it("a link to somewhere we cannot transcribe is not a research signal", () => {
    expect(classifyRippleAgentRoute("is https://example.com/x safe to use?")).toBe(
      "help",
    );
  });

  it("prefers the FAST path when the question names nothing at all", () => {
    // The documented tie-break: a wrong fast answer costs a second and one
    // click to escalate, a wrong slow one costs minutes and money.
    for (const q of ["hello", "what is RippleUGC?", "line one\nline two", "help"]) {
      expect(classifyRippleAgentRoute(q), q).toBe("help");
    }
  });

  it("does not read a bare superlative as a corpus signal", () => {
    // "best" used to be research vocabulary, which made this a queued job.
    expect(
      classifyRippleAgentRoute("what is the best way to connect my account"),
    ).toBe("help");
  });
});

describe("rippleAgentAccess", () => {
  it("PRO tier feature eligibility means the full agent", () => {
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: true,
        softwareFeaturesAvailable: true,
      }),
    ).toBe("full");
  });

  it("a paying LITE subscriber gets the limited agent, not nothing", () => {
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: false,
        softwareFeaturesAvailable: true,
      }),
    ).toBe("limited");
  });

  it("FREE, and a TRIAL, get the help agent only", () => {
    // Both server predicates exclude a trial-funded account (isTrialFunded),
    // because the trial's entitlement is auto-posting / auto-warmup /
    // auto-editing over five videos, not the research agent. So a trial's
    // payload arrives here with both flags false and lands on "help" — which
    // is still a working agent, not a refusal.
    expect(rippleAgentAccess({})).toBe("help");
    expect(
      rippleAgentAccess({
        proFeaturesAvailable: false,
        softwareFeaturesAvailable: false,
      }),
    ).toBe("help");
  });
});

describe("capAskContext", () => {
  const context = (n: number): AskRetrievalContext => {
    const citations = Array.from({ length: n }, (_, i) => ({
      kind: "video" as const,
      index: i + 1,
      videoId: `v${i}`,
      url: `https://x/${i}`,
      caption: null,
      hook: null,
      creatorHandle: "a",
      platform: "TIKTOK",
      format: null,
      viewCount: null,
    })) as unknown as AskRetrievalContext["citations"];
    const blocks = Array.from({ length: n }, (_, i) => `[${i + 1}] block`);
    return {
      citations,
      videoBlocks: blocks,
      contextBlocks: blocks,
      widened: true,
      scopeNote: "scope",
    } as AskRetrievalContext;
  };

  it("trims citations and blocks in lockstep, so [n] markers still resolve", () => {
    const capped = capAskContext(context(9), LIMITED_ASK_CITATION_CAP);
    expect(capped.citations).toHaveLength(LIMITED_ASK_CITATION_CAP);
    expect(capped.videoBlocks).toHaveLength(LIMITED_ASK_CITATION_CAP);
    // The two arrays are index-parallel by construction in retrieveAskContext;
    // a slice that broke that would leave the answer citing a block that is no
    // longer there.
    expect(capped.contextBlocks).toBe(capped.videoBlocks);
    expect(capped.citations.map((c) => c.index)).toEqual([1, 2, 3]);
  });

  it("keeps the honesty flags, because retrieval was performed identically", () => {
    // A limited answer must still say "nothing matched those words" when
    // nothing did — the cap changes how much is shown, not what happened.
    const capped = capAskContext(context(9), LIMITED_ASK_CITATION_CAP);
    expect(capped.widened).toBe(true);
    expect(capped.scopeNote).toBe("scope");
  });

  it("returns a context already under the cap untouched", () => {
    const small = context(2);
    expect(capAskContext(small, LIMITED_ASK_CITATION_CAP)).toBe(small);
  });
});
