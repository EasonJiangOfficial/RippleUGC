/**
 * Copy for the dashboard charts' EMPTY states.
 *
 * An empty chart has three genuinely different causes, and one shared sentence
 * for all three is what makes a correct chart read as a broken feature. The
 * owner hit this twice on "Earnings over time": 120 published posts, none of
 * them inside the trailing 30 days, and the panel said only "No earnings in
 * this window" — it never named the dates, never said the posts existed just
 * outside them, and offered no way to look further back.
 *
 *   never    nothing has EVER been published on this account
 *   outside  posts exist, but the most recent one is outside the chosen dates
 *   idle     posts exist INSIDE the chosen dates and the value is really zero
 *
 * `unknown` is the honest fallback for a payload with no all-time context
 * (older fixtures, the member-view path): it names the date range and stops
 * short of any claim it cannot support.
 *
 * Pure module: no React, no Prisma, no `next/*`. Both the chart components and
 * the unit tests read it. Copy rules from docs/design/RIPPLE-LINEAR-SPEC.md:
 * creator voice, dates a person recognises, and no em dashes.
 */

/** Which of the four situations produced the blank chart. */
export type ChartEmptyCause = "never" | "outside" | "idle" | "unknown";

/** The metric the blank chart was going to plot. Picks the nouns. */
export type ChartEmptyMetric = "earnings" | "views" | "posts" | "engagement";

export interface ChartEmptyCopy {
  cause: ChartEmptyCause;
  /** One short line. Names WHICH dates when the dates are the reason. */
  message: string;
  /** One supporting line: the fact, then the next move. */
  hint: string;
}

export interface ChartEmptyInput {
  /** Human span for the selected range, e.g. "last 30 days". */
  span: string;
  /**
   * ISO instant of the most recent published post in scope. Three distinct
   * values, and the distinction is the whole point:
   *   a date     something was published, so the dates are the story
   *   null       nothing has EVER been published
   *   undefined  the payload carries no all-time context → cause "unknown"
   */
  lastPostedAt?: string | null | undefined;
  /** Published posts INSIDE the selected range. */
  postsInRange?: number | undefined;
  /**
   * The selected range has no lower bound (`lib/dashboard/range.ts`'s
   * `rangeIsAllTime`). Every "pick a longer date range" hint below is FALSE
   * when this is true — there is no longer range — so the advice is swapped
   * rather than the sentence being left to read as nonsense. Defaults to
   * false so an omitting caller keeps today's copy.
   */
  allTime?: boolean | undefined;
}

/** "1 post" / "4 posts" — the count is a fact, so it has to read like one. */
function postCount(n: number): string {
  return n === 1 ? "1 post" : `${n} posts`;
}

/**
 * "12 Jul 2026" from an ISO instant. Day-month-year with a spelled month: a
 * creator reads it without decoding, and it can never be mistaken for a
 * different date the way 07/12 can. UTC, matching the series bucketing.
 */
export function fmtEmptyStateDate(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The plural noun each metric uses in a sentence. */
const NOUN: Record<ChartEmptyMetric, string> = {
  earnings: "earnings",
  views: "views",
  posts: "posts",
  engagement: "engagement",
};

/** "Nothing has ever happened here" — the only case that is about the account. */
const NEVER: Record<ChartEmptyMetric, ChartEmptyCopy> = {
  earnings: {
    cause: "never",
    message: "No earnings yet",
    hint: "Once you publish your first post, what it earns shows up here day by day.",
  },
  views: {
    cause: "never",
    message: "No views yet",
    hint: "Once you publish your first post, its daily views show up here.",
  },
  posts: {
    cause: "never",
    message: "No posts yet",
    hint: "Publish your first post and your posting rhythm shows up here.",
  },
  engagement: {
    cause: "never",
    message: "No engagement yet",
    hint: "Likes and comments show up here once you have published a post.",
  },
};

/** The value really is zero across a range that DOES contain posts. */
function idleCopy(
  metric: ChartEmptyMetric,
  span: string,
  postsInRange: number,
): ChartEmptyCopy {
  const posted = postCount(postsInRange);
  switch (metric) {
    case "earnings":
      return {
        cause: "idle",
        message: "These posts have not earned yet",
        hint: `You published ${posted} in the ${span}. None of that is on a paid UGC deal rate yet, so this is about the pay setup and not the dates.`,
      };
    case "views":
      return {
        cause: "idle",
        message: `No views in the ${span}`,
        hint: `You published ${posted} in this range. Views appear here once the platform reports them, which can take a day.`,
      };
    case "engagement":
      return {
        cause: "idle",
        message: `No engagement in the ${span}`,
        hint: `You published ${posted} in this range, and none of it has picked up likes or comments yet.`,
      };
    case "posts":
    default:
      return {
        cause: "idle",
        message: `No posts in the ${span}`,
        hint: `You published ${posted} in this range.`,
      };
  }
}

/**
 * Pick the empty-state copy for one blank chart.
 *
 * The whole point is that the four returns are different sentences. Do not
 * collapse them back into one, and do not claim a fact the input did not give.
 */
export function chartEmptyCopy(
  metric: ChartEmptyMetric,
  input: ChartEmptyInput,
): ChartEmptyCopy {
  const { span, lastPostedAt, postsInRange, allTime } = input;
  const noun = NOUN[metric];

  // No all-time context in the payload: name the dates, claim nothing else.
  if (lastPostedAt === undefined) {
    return {
      cause: "unknown",
      message: `No ${noun} in the ${span}`,
      hint: allTime
        ? "This already covers your whole history, so there is no wider range to try."
        : "Pick a longer date range at the top of the page to look further back.",
    };
  }

  // Nothing has ever been published.
  if (lastPostedAt === null) return NEVER[metric];

  // Posts exist inside the range, so the zero is real and the dates are not
  // the story.
  if ((postsInRange ?? 0) > 0) return idleCopy(metric, span, postsInRange ?? 0);

  // Posts exist, just not in these dates. This is the owner's case, and it is
  // the one that needs the date said out loud.
  const when = fmtEmptyStateDate(lastPostedAt);
  return {
    cause: "outside",
    message: `No ${noun} in the ${span}`,
    hint: when
      ? `You last published on ${when}, which is outside this date range. Pick a longer range at the top of the page to see it.`
      : "Everything you have published is outside this date range. Pick a longer range at the top of the page to see it.",
  };
}
