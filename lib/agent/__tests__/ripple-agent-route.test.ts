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
  referencesSpecificVideos,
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

  it("a research follow-up that names no corpus noun stays on research", () => {
    // Screenshot 2026-09-11: after a five-video research answer, "they dont
    // have to be the same exact words but similar start" hit the help bot
    // because the sentence is classified alone and names nothing.
    expect(
      classifyRippleAgentRoute(
        "they dont have to be the same exact words but similar start",
        "research",
      ),
    ).toBe("research");
    expect(
      classifyRippleAgentRoute(
        "they dont have to be the same exact words but similar start",
      ),
    ).toBe("help");
  });

  it("a how-to after research still goes to help", () => {
    expect(
      classifyRippleAgentRoute("How do I connect TikTok?", "research"),
    ).toBe("help");
  });

  it("does not read a bare superlative as a corpus signal", () => {
    expect(
      classifyRippleAgentRoute("what is the best way to connect my account"),
    ).toBe("help");
  });

  it("routes planner remove and detach asks to research, where the tools live", () => {
    expect(
      classifyRippleAgentRoute(
        "Clear my empty planner rows that still have no videos on them",
      ),
    ).toBe("research");
    expect(
      classifyRippleAgentRoute(
        "Take the reference videos off my upcoming Phrasly planner rows",
      ),
    ).toBe("research");
  });
});

describe("rippleAgentAccess", () => {
  /**
   * ⚠️ REWRITTEN 2026-08-29 — THESE CASES USED TO ASSERT THE BUG.
   *
   * The block that stood here read: *"THE PREDICATE IS `isMax`, DELIBERATELY,
   * AND THIS TEST IS WHY. `app/api/inspiration/ask/route.ts` guards both of
   * its methods with `requireMaxUser()`, so PRO is NOT a research plan on this
   * branch — a PRO account's research question 403s."* That was false: the
   * route admits `requireSoftwareFeatureUser()` (LITE / PRO / MAX / ADMIN),
   * and `requireMaxUser` is a tombstone with zero non-test callers.
   *
   * So the old cases pinned a CLIENT gate that was NARROWER than its server:
   * a paying PRO creator was routed to the help engine for a research question
   * the server would have answered. Its own instruction — *"If the route's own
   * gate is ever widened, widen this with it and flip these cases"* — is what
   * is being carried out here.
   *
   * The resolver now reads the two fields `getPlanStatus` computes with the
   * server's OWN predicates, so no plan name is re-derived on the client.
   */
  /**
   * ═══ NARROWED AGAIN 2026-08-31, AND THIS TIME THE SERVER MOVED FIRST ═════
   * Owner, verbatim: *"Allow the new pro plan to have the inspiration page but
   * don't allow them to have the ripple agent"* and *"Trial gets max feature
   * set"*. All three Ask routes now call `requireResearchAgentUser()`
   * (MAX / ADMIN / trial), so the client reads the new `researchAgentAvailable`
   * boolean rather than `proFeaturesAvailable`.
   *
   * ⚠️ This is NOT the 2026-08-29 lockout returning. That one narrowed the
   * CLIENT against a wider server. Here the server is the narrow half and the
   * client mirrors it; `lib/agent/__tests__/ripple-agent-access-mirrors-server.test.ts`
   * reads both sources to prove it.
   */
  it("MAX / ADMIN / an active trial get the full agent (researchAgentAvailable)", () => {
    expect(
      rippleAgentAccess({
        researchAgentAvailable: true,
        inspirationAvailable: true,
      }),
    ).toBe("full");
  });

  it("a paying PRO subscriber gets the HELP agent — the corner bot, not the research agent", () => {
    // WAS "PRO gets the full agent". Owner, 2026-08-31. PRO keeps the whole
    // inspiration library (`inspirationAvailable` stays true), which is why the
    // payload below is the shape it is — and since 2026-09-03 PRO is the ONLY
    // tier for which these two booleans disagree.
    expect(
      rippleAgentAccess({
        researchAgentAvailable: false,
        inspirationAvailable: true,
      }),
    ).toBe("help");
  });

  it("a paying LITE subscriber gets the HELP agent, and is refused at the LIBRARY door", () => {
    // ⬅️ THE PAYLOAD CHANGED ON 2026-09-03, NOT JUST THE FIELD NAME. This case
    // sent `softwareFeaturesAvailable: true` — LITE had the library and was
    // refused only the agent. Owner, verbatim: *"limit the inspiration page to
    // pro and max plan no lite"*. LITE is now refused one step EARLIER, by the
    // admission check, which is a different code path to the same answer and is
    // why the case is kept rather than folded into PRO's above.
    //
    // (It was "a paying LITE subscriber gets the LIMITED agent" before
    // 2026-08-31. Nothing resolves to "limited" today; the level and
    // `capAskContext` are kept because the cap machinery is pure and one ruling
    // away from returning.)
    expect(
      rippleAgentAccess({
        researchAgentAvailable: false,
        inspirationAvailable: false,
      }),
    ).toBe("help");
  });

  it("FREE (and any lapsed account) gets the help agent", () => {
    expect(
      rippleAgentAccess({
        researchAgentAvailable: false,
        inspirationAvailable: false,
      }),
    ).toBe("help");
  });

  it("fails closed to help on a missing or unreadable plan payload", () => {
    // A working help agent beats a wrongly-unlocked research composer.
    expect(rippleAgentAccess({})).toBe("help");
    expect(
      rippleAgentAccess({
        researchAgentAvailable: null,
        inspirationAvailable: null,
      }),
    ).toBe("help");
  });

  it("a TRIAL account now gets the FULL agent, matching the server", () => {
    // ⚠️ INVERTED 2026-08-31. This case used to assert "help", because both
    // server predicates refused a trial-funded account (the trial was
    // auto-posting / auto-warmup / auto-editing, owner 2026-08-14). Owner,
    // 2026-08-31: *"Trial gets max feature set"* — `getPlanStatus` now reports
    // both fields TRUE for an active trial, and the client agrees.
    expect(
      rippleAgentAccess({
        researchAgentAvailable: true,
        inspirationAvailable: true,
      }),
    ).toBe("full");
  });

  it("⛔ can never be wider than the server: no library admission, no full agent", () => {
    expect(
      rippleAgentAccess({
        researchAgentAvailable: true,
        inspirationAvailable: false,
      }),
    ).toBe("help");
  });

  it("never reads isMax or proFeaturesAvailable — neither is this entitlement", () => {
    // `isMax` is tier membership; `proFeaturesAvailable` admits PRO, whom the
    // ask route now refuses. Reading either would put the client back ahead of
    // the server.
    expect(
      rippleAgentAccess({ isMax: true, proFeaturesAvailable: true } as Parameters<
        typeof rippleAgentAccess
      >[0]),
    ).toBe("help");
  });
});

/**
 * ═══ A REFERENCE IS THE SCOPE ══════════════════════════════════════════════
 *
 * The owner pasted one Instagram link and asked for a transcript. The answer
 * arrived after 23 seconds with SOURCES 8 — eight unrelated creator videos
 * (three from one account, a couch, a smoothie) cited under a transcript that
 * came from none of them. Retrieval was working exactly as designed; a
 * transcript request simply carries no topical signal, so the embedding
 * matched generic talking-head videos on nothing at all.
 *
 * The first fix protected an asymmetry — skipping retrieval on a question
 * that WANTED the corpus was judged the worse bug — so it required an
 * allowlisted read-the-clip verb and let any comparative word veto the scope.
 * The owner reported the same symptom again on 2026-08-23 and ruled the other
 * way: *"if I refernce one or a few videos only those videos should load, it
 * shouldnt use and show other videos as sources"*.
 *
 * So the cases below moved: a pasted link is the whole predicate. Everything
 * that used to be "kept for retrieval because the wording was comparative or
 * ambiguous" is now scoped, because every one of those wordings was a way for
 * the eight strangers to come back.
 */
describe("referencesSpecificVideos", () => {
  const IG = "https://www.instagram.com/p/DcUI7_MSZJ0/";
  const TT = "https://www.tiktok.com/@someone/video/7412345678901234567";

  describe("a referenced video scopes retrieval away", () => {
    it("THE OWNER'S EXACT QUESTION (2026-08-20)", () => {
      expect(
        referencesSpecificVideos(`can you give me the transcript of this video ${IG}`),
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
      expect(referencesSpecificVideos(q)).toBe(true);
    });
  });

  // 2026-08-23: every case here used to assert `false` — the wording was
  // comparative, or too ambiguous to scope on. Each one shipped the reported
  // bug: a referenced video sitting in a citation strip with seven strangers.
  describe("wording never widens a reference — all of these scope too", () => {
    it.each([
      [`how does this compare to what's trending ${IG}`, "comparative"],
      [`is this format working right now ${TT}`, "freshness + performance"],
      [`what niche is this and who else is doing it ${IG}`, "corpus reference"],
      [
        `transcribe this and tell me what else is like it ${IG}`,
        "no corpus word can veto a reference any more",
      ],
      [
        `summarise this video and compare it to my niche ${TT}`,
        "summary plus comparison is still only about the referenced video",
      ],
      [`is this hook popular ${IG}`, "a popularity judgement about THIS video"],
      [`${IG}`, "a bare pasted link is still a reference"],
      [`thoughts on this? ${TT}`, "the owner's ordinary phrasing"],
      [`${IG} what should I do with this`, "an advice ask about the reference"],
      [`make me a script based on this video ${IG}`, "the reported phrasing"],
    ])("%s (%s)", (q) => {
      expect(referencesSpecificVideos(q)).toBe(true);
    });
  });

  // The main path is untouched: with no reference there is nothing to scope
  // to, so retrieval runs exactly as it always did.
  describe("no reference — full corpus retrieval, unchanged", () => {
    it.each([
      ["what hooks are trending right now?", "no link"],
      ["give me the transcript of this video", "transcript wording, but no link"],
      ["what's working for my finance niche?", "a plain corpus question"],
    ])("%s (%s)", (q) => {
      expect(referencesSpecificVideos(q)).toBe(false);
    });
  });

  it("reads the PROSE only, never the URL's own path segments", () => {
    // A URL is a bag of slugs nobody chose. If those characters could match,
    // a link whose path happened to contain "explore" or "feed" would flip the
    // decision on words the creator never typed.
    expect(
      referencesSpecificVideos(
        "give me the transcript https://www.instagram.com/explore/trending/feed/reel/DcUI7_MSZJ0/",
      ),
    ).toBe(true);
  });

  it("never fires without a pasted link, whatever the wording", () => {
    expect(referencesSpecificVideos("summarise this video")).toBe(false);
    expect(referencesSpecificVideos("what does this say")).toBe(false);
  });

  it("a scoped ask is still ROUTED to research — it is a narrower research run, not a help answer", () => {
    // Skipping retrieval must never be confused with skipping the research
    // path: only the worker can fetch and transcribe a pasted link.
    const q = `can you give me the transcript of this video ${IG}`;
    expect(classifyRippleAgentRoute(q)).toBe("research");
    expect(referencesSpecificVideos(q)).toBe(true);
  });
});
