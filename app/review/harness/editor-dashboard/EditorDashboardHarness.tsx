"use client";

/**
 * Visual-verification harness for the redesigned editor dashboard.
 * Fixture only. Renders the SHIPPED `EditorDashboardView` through its own
 * `initialData` prop — no fetch, no flag, no production file touched.
 *
 * ⚠️ EVERY NAME IS OBVIOUSLY DEMO. "Demo Creator N", "demo-job-N". Nothing
 * here can be mistaken for a real account, and nothing here reaches one: the
 * route 404s in production.
 *
 * `NOW` is frozen so a capture is byte-reproducible. `?theme=dark` wraps the
 * page in `.dark` SERVER-SIDE — a post-load `classList.add("dark")` is
 * reverted by the theme provider on boot, so a "dark" screenshot taken that
 * way is really a light one.
 */
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

const NOW = new Date("2026-08-27T15:00:00Z");

const DAY_MS = 86_400_000;

function isoDaysAgo(n: number): string {
  return new Date(NOW.getTime() - n * DAY_MS).toISOString();
}

function trend(days: number, peak: number) {
  return Array.from({ length: days }, (_, i) => ({
    date: new Date(NOW.getTime() - (days - 1 - i) * DAY_MS)
      .toISOString()
      .slice(0, 10),
    // A deterministic, obviously synthetic wobble — never Math.random(), or
    // two captures of the "same" case differ and neither is a baseline.
    count: Math.round(peak * (0.45 + 0.55 * Math.abs(Math.sin(i * 0.7)))),
  }));
}

function activity(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `demo-job-${i + 1}`,
    message: `Finished the cut for Demo Creator ${(i % 6) + 1}`,
    timestamp: isoDaysAgo(i * 0.4),
    subtitle: `Demo Brand ${(i % 3) + 1} · Demo Creator ${(i % 6) + 1}`,
    durationLabel: `took ${30 + ((i * 7) % 90)}m · ${i % 3} breaks`,
  }));
}

function people(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `demo-creator-${i + 1}`,
    name: `Demo Creator ${i + 1}`,
    email: `demo.creator.${i + 1}@example.invalid`,
    count: 18 - i * 2,
  }));
}

const QUEUE = [
  { label: "Awaiting editor", count: 6 },
  { label: "In editing", count: 4 },
  { label: "In revision", count: 2 },
  { label: "Awaiting review", count: 3 },
];

const EDIT_TIME_SPREAD = {
  sampleCount: 42,
  buckets: [
    { label: "< 30m", count: 4 },
    { label: "30m – 1h", count: 11 },
    { label: "1 – 2h", count: 15 },
    { label: "2 – 4h", count: 9 },
    { label: "> 4h", count: 3 },
  ],
};

const REVISION_SPREAD = {
  sampleCount: 42,
  buckets: [
    { label: "0", count: 19 },
    { label: "1", count: 14 },
    { label: "2", count: 6 },
    { label: "3+", count: 3 },
  ],
};

const CASES = {
  /** A brand-new editor. Every card must explain itself, not read as broken. */
  empty: {
    period: "30d" as const,
    overview: {
      videosEdited: 0,
      avgEditMs: null,
      avgRevisionsPerVideo: null,
      inEditingNow: 0,
      assignedStudents: 0,
      queueTotal: 0,
      completedThisWeek: 0,
    },
    trend: [],
    byStudent: [],
    queue: [],
    activity: [],
    hasOrgRelationship: false,
    earnedCentsForPeriod: 0,
  },
  /** The ordinary working month. */
  typical: {
    period: "30d" as const,
    overview: {
      videosEdited: 42,
      avgEditMs: 96 * 60_000,
      avgRevisionsPerVideo: 0.8,
      inEditingNow: 4,
      assignedStudents: 0,
      queueTotal: 15,
      completedThisWeek: 9,
    },
    trend: trend(30, 4),
    byStudent: people(4),
    queue: QUEUE,
    activity: activity(14),
    hasOrgRelationship: false,
    editTimeDistribution: EDIT_TIME_SPREAD,
    revisionDistribution: REVISION_SPREAD,
    earnedCentsForPeriod: 168_00,
    // The hand-back card. `GET /api/editor/dashboard` returns `releaseStats`
    // for any editor who has finished or handed back a job, so a "typical"
    // fixture without it was not typical — and it meant the card the owner
    // photographed ("Handed back (last 30 days)", alone in a full-width row
    // with a large empty area to its right) could not be captured at all.
    //
    // ⚠️ `windowDays` is the SERVER's fixed release window, deliberately NOT
    // the 7d/30d/90d selector — see `EditorReleaseStats` in
    // `EditorDashboardView`.
    releaseStats: {
      releases: 3,
      completions: 39,
      decided: 42,
      // `rate` is the FRACTION the server sends, not a percent. This fixture said
      // `ratePct: 7` and type-checked, because the view's own interface had the
      // same wrong name — so the harness rendered "7%" while the real dashboard
      // rendered "undefined%". A mock that agrees with a bug hides it.
      rate: 0.07,
      windowDays: 30,
    },
  },
  /** ~200 activity rows. The density claim in the redesign is testable here:
   *  the feed must scroll IN PLACE and never push the page to a mile long. */
  // ⚠️ 30d, NOT 90d. `EditorDashboardView` owns `period` in its OWN state and
  // starts it at "30d" — it does not read `initialData.period` — so a 90-day
  // fixture rendered an axis spanning May→Aug under a "(30d)" heading and a
  // selected "30 days" tab. That is a harness lie about a label the product
  // gets right, and it is exactly the kind of thing a reviewer reports as a bug.
  heavy: {
    period: "30d" as const,
    overview: {
      videosEdited: 318,
      avgEditMs: 74 * 60_000,
      avgRevisionsPerVideo: 1.4,
      inEditingNow: 6,
      assignedStudents: 0,
      queueTotal: 61,
      completedThisWeek: 27,
    },
    trend: trend(30, 9),
    byStudent: people(8),
    queue: [
      { label: "Awaiting editor", count: 22 },
      { label: "In editing", count: 18 },
      { label: "In revision", count: 9 },
      { label: "Awaiting review", count: 12 },
    ],
    activity: activity(200),
    hasOrgRelationship: false,
    editTimeDistribution: { ...EDIT_TIME_SPREAD, sampleCount: 318 },
    revisionDistribution: { ...REVISION_SPREAD, sampleCount: 318 },
    earnedCentsForPeriod: 1_272_00,
  },
  /** An editor inside a real org — the only case that shows the assigned
   *  clients grid, whose heading now carries the count the deleted tile did.
   *
   *  ⚠️ THAT GRID READS "(0)" HERE AND THAT IS THE HARNESS, NOT A BUG. The
   *  heading counts the `students` the view FETCHES; `initialData` seeds the
   *  dashboard payload only. Counting the fetched list is deliberate — the
   *  heading can then never disagree with the rows underneath it, which a
   *  count taken from `overview.assignedStudents` could. Seeding it would mean
   *  a second prop on a shipped component that exists only for this file. */
  org: {
    period: "30d" as const,
    overview: {
      videosEdited: 51,
      avgEditMs: 88 * 60_000,
      avgRevisionsPerVideo: 0.6,
      inEditingNow: 3,
      assignedStudents: 6,
      queueTotal: 19,
      completedThisWeek: 11,
    },
    trend: trend(30, 5),
    byStudent: people(6),
    queue: QUEUE,
    activity: activity(20),
    hasOrgRelationship: true,
    editTimeDistribution: EDIT_TIME_SPREAD,
    revisionDistribution: REVISION_SPREAD,
    earnedCentsForPeriod: 204_00,
  },
};

export type EditorDashboardHarnessCase = keyof typeof CASES;

export function EditorDashboardHarness({
  variant,
  dark,
}: {
  variant: string;
  dark: boolean;
}) {
  const key = (variant in CASES ? variant : "typical") as EditorDashboardHarnessCase;
  return (
    <div className={dark ? "dark" : undefined}>
      <div className="bg-[var(--background)]">
        <p className="mb-4 font-mono text-micro uppercase text-themed-dim">
          DEMO DATA · case={key} · {dark ? "dark" : "light"} · frozen at{" "}
          {NOW.toISOString()}
          {key === "org" && " · assigned-clients grid reads (0) here: it counts a FETCHED list, not initialData"}
        </p>
        <EditorDashboardView initialData={CASES[key]} />
      </div>
    </div>
  );
}
