/**
 * The intent router and the access resolver — the two rules that decide,
 * respectively, WHICH ENGINE answers and WHETHER the expensive one is even
 * available.
 *
 * Both are pure, and both are the kind of rule that fails silently in
 * production: a mis-route does not throw, it just makes a one-second answer
 * take many minutes and burn one of the hourly slots. So the cases below are
 * the real sentences the product puts in front of people — the shipped
 * suggestion chips, the command menu's composed sentences, and the help
 * questions the old help bot was built for.
 */
import { describe, it, expect } from "vitest";
import {
  classifyRippleAgentRoute,
  isLinkOnlyAsk,
  rippleAgentAccess,
} from "@/lib/agent/ripple-agent-route";
import { GENERAL_ASK_SUGGESTIONS } from "@/components/inspiration/ask-shared";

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
    // become a queued, multi-minute job.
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
    // Only the research path can fetch and transcribe a link (the Railway
    // worker owns yt-dlp), so "how do I" must not steal it.
    expect(
      classifyRippleAgentRoute(
        "how do i get the script for https://www.tiktok.com/@a/video/123",
      ),
    ).toBe("research");
    expect(
      classifyRippleAgentRoute("https://instagram.com/reel/abc what is the hook"),
    ).toBe("research");
    expect(classifyRippleAgentRoute("https://youtu.be/abc123 summarise this")).toBe(
      "research",
    );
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
    expect(
      classifyRippleAgentRoute("what is the best way to connect my account"),
    ).toBe("help");
  });
});

describe("rippleAgentAccess", () => {
  /**
   * ⚠️ THE PREDICATE IS `isMax`, DELIBERATELY, AND THIS TEST IS WHY.
   *
   * `app/api/inspiration/ask/route.ts` guards both of its methods with
   * `requireMaxUser()`, so PRO is NOT a research plan on this branch — a PRO
   * account's research question 403s. Widening this resolver to the PRO tier
   * would put a live research composer in front of a creator whose every
   * research question is refused, which is the dead end the merged agent
   * exists to remove. If the route's own gate is ever widened, widen this with
   * it and flip these cases; do not flip these alone.
   */
  it("MAX (and ADMIN, which getPlanStatus also reports as isMax) get the full agent", () => {
    expect(rippleAgentAccess({ isMax: true })).toBe("full");
  });

  it("FREE and PRO get the help agent, because the ask route is Max-gated", () => {
    expect(rippleAgentAccess({ isMax: false })).toBe("help");
  });

  it("fails closed to help on a missing or unreadable plan payload", () => {
    // A working help agent beats a wrongly-unlocked research composer.
    expect(rippleAgentAccess({})).toBe("help");
    expect(rippleAgentAccess({ isMax: null })).toBe("help");
  });

  it("an ACTIVE TRIAL gets the full agent, because effectivePlan collapses it to MAX", () => {
    // Not a new grant: getPlanStatus already derives isMax from effectivePlan,
    // and the inspiration page's own gate has always read the same flag.
    expect(rippleAgentAccess({ isMax: true })).toBe("full");
  });
});

/**
 * ═══ LINK-ONLY ═════════════════════════════════════════════════════════════
 *
 * The owner pasted one Instagram link and asked for a transcript. The answer
 * arrived after 23 seconds with SOURCES 8 — eight unrelated creator videos
 * (three from one account, a couch, a smoothie) cited under a transcript that
 * came from none of them. Retrieval was working exactly as designed; a
 * transcript request simply carries no topical signal, so the embedding
 * matched generic talking-head videos on nothing at all.
 *
 * The asymmetry these cases protect: skipping retrieval on a question that
 * WANTED the corpus is the worse bug and the harder one to see, because the
 * answer comes back fast and confident with no sign anything was withheld. So
 * every case that is not clearly about the pasted video alone must come back
 * false, including the ones that are merely ambiguous.
 */
describe("isLinkOnlyAsk", () => {
  const IG = "https://www.instagram.com/p/DcUI7_MSZJ0/";
  const TT = "https://www.tiktok.com/@someone/video/7412345678901234567";

  describe("link-only — retrieval is skipped", () => {
    it("THE OWNER'S EXACT QUESTION (2026-08-20)", () => {
      expect(
        isLinkOnlyAsk(`can you give me the transcript of this video ${IG}`),
      ).toBe(true);
    });

    it.each([
      `what does this say ${IG}`,
      `summarise this video ${IG}`,
      `summarize this video for me ${TT}`,
      `what's the hook in this one ${TT}`,
      `${IG} transcribe this please`,
      `give me a recap of this ${TT}`,
      `break this down for me ${IG}`,
      `explain this video ${TT}`,
      `what is this video about ${IG}`,
      `transcript word for word please ${TT}`,
    ])("%s", (q) => {
      expect(isLinkOnlyAsk(q)).toBe(true);
    });
  });

  describe("still full research — retrieval is kept", () => {
    it.each([
      // Comparative: the pasted video is the SUBJECT, the corpus is the ANSWER.
      [`how does this compare to what's trending ${IG}`, "comparative"],
      [`is this format working right now ${TT}`, "freshness + performance"],
      [`what niche is this and who else is doing it ${IG}`, "corpus reference"],
      [
        `transcribe this and tell me what else is like it ${IG}`,
        "an allowlist match VETOED by a corpus word in the same sentence",
      ],
      [
        `summarise this video and compare it to my niche ${TT}`,
        "summary plus comparison is still comparison",
      ],
      [`is this hook popular ${IG}`, "a popularity judgement needs the corpus"],
      // No positive signal at all — ambiguous, so the default holds.
      [`${IG}`, "a bare pasted link says nothing about what is wanted"],
      [`thoughts on this? ${TT}`, "too vague to skip the corpus on"],
      [`${IG} what should I do with this`, "an advice ask, not a read-the-clip ask"],
      // No link at all — this path was never in question, and stays untouched.
      ["what hooks are trending right now?", "no link"],
      ["give me the transcript of this video", "transcript wording, but no link"],
    ])("%s (%s)", (q) => {
      expect(isLinkOnlyAsk(q)).toBe(false);
    });
  });

  it("reads the PROSE only, never the URL's own path segments", () => {
    // A URL is a bag of slugs nobody chose. If those characters could match,
    // a link whose path happened to contain "explore" or "feed" would flip the
    // decision on words the creator never typed.
    expect(
      isLinkOnlyAsk(
        "give me the transcript https://www.instagram.com/explore/trending/feed/reel/DcUI7_MSZJ0/",
      ),
    ).toBe(true);
  });

  it("never fires without a pasted link, whatever the wording", () => {
    expect(isLinkOnlyAsk("summarise this video")).toBe(false);
    expect(isLinkOnlyAsk("what does this say")).toBe(false);
  });

  it("a link-only ask is still ROUTED to research — it is a narrower research run, not a help answer", () => {
    // Skipping retrieval must never be confused with skipping the research
    // path: only the worker can fetch and transcribe a pasted link.
    const q = `can you give me the transcript of this video ${IG}`;
    expect(classifyRippleAgentRoute(q)).toBe("research");
    expect(isLinkOnlyAsk(q)).toBe(true);
  });
});
