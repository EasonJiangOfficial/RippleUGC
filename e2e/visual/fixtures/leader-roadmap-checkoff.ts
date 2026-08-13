/**
 * Visual-verification fixtures — leader "check off for a member" (#leader-
 * roadmap-checkoff, 2026-08-15). Plain objects only, NEVER a query:
 * `.env.local` in this repo points at the PRODUCTION database (see
 * e2e/visual/README.md).
 *
 * Mirrors the shape `getMemberRoadmapProgressForLeader` / `getMemberRoadmapView`
 * project (lib/community/roadmap.ts), consumed by:
 *   - MemberRoadmapProgressCard (leader) via `${apiPrefix}/[id]/roadmap`
 *   - MemberRoadmapView (member) via `/api/community/member/roadmap`
 *
 * ONE step of each kind this feature cares about:
 *  - s1: plain TODO, no gate — the ACTIONABLE row ("Mark done" renders).
 *  - s2: TODO with an unfinished linked-lesson prerequisite (#79) — REFUSED,
 *    "Waiting on the member to finish every linked lesson".
 *  - s3: already done, completedByUserId set — "done ... by Coach Sam"
 *    (leader completion, the attribution this feature adds).
 *  - s4: already done, completedByUserId null — "done ..." with no "by"
 *    (self-completion, unchanged).
 *  - s5: an unanswered REQUIRED field — REFUSED, "Needs info only the
 *    member can provide".
 *  - s6: upcoming, not due yet — plain actionable, further out.
 */

interface FixtureStep {
  id: string;
  kind: "TODO";
  title: string;
  description: string | null;
  week: number;
  sortOrder: number;
  weekTitle: string | null;
  startDayOffset: number | null;
  dueDayOffset: number;
  status: "done" | "overdue" | "due" | "upcoming";
  startDate: string | null;
  dueDate: string;
  completedAt: string | null;
  completedByUserId: string | null;
  completedByName: string | null;
  lessonsTotal: number;
  lessonsFinished: number;
  fields: { id: string; label: string; required: boolean; value: string | null }[];
}

const STEPS: FixtureStep[] = [
  {
    id: "s1",
    kind: "TODO",
    title: "Add your campaigns onto Ripple + connect accounts",
    description: null,
    week: 1,
    sortOrder: 0,
    weekTitle: "Setup",
    startDayOffset: null,
    dueDayOffset: 0,
    status: "due",
    startDate: null,
    dueDate: "2026-08-16T20:00:00.000Z",
    completedAt: null,
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 0,
    lessonsFinished: 0,
    fields: [],
  },
  {
    id: "s2",
    kind: "TODO",
    title: "Create your UGC social media accounts",
    description: null,
    week: 1,
    sortOrder: 1,
    weekTitle: "Setup",
    startDayOffset: null,
    dueDayOffset: 3,
    status: "overdue",
    startDate: null,
    dueDate: "2026-08-10T20:00:00.000Z",
    completedAt: null,
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 2,
    lessonsFinished: 1,
    fields: [],
  },
  {
    id: "s3",
    kind: "TODO",
    title: "Warm up your accounts (watch warmup video)",
    description: null,
    week: 1,
    sortOrder: 2,
    weekTitle: "Setup",
    startDayOffset: null,
    dueDayOffset: 5,
    status: "due",
    startDate: null,
    dueDate: "2026-07-16T20:00:00.000Z",
    completedAt: "2026-07-16T20:00:00.000Z",
    completedByUserId: "leader-1",
    completedByName: "Coach Sam",
    lessonsTotal: 1,
    lessonsFinished: 1,
    fields: [],
  },
  {
    id: "s4",
    kind: "TODO",
    title: "Organize your UGC workflow",
    description: null,
    week: 1,
    sortOrder: 3,
    weekTitle: "Setup",
    startDayOffset: null,
    dueDayOffset: 7,
    status: "due",
    startDate: null,
    dueDate: "2026-07-10T20:00:00.000Z",
    completedAt: "2026-07-10T20:00:00.000Z",
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 1,
    lessonsFinished: 1,
    fields: [],
  },
  {
    id: "s5",
    kind: "TODO",
    title: "Share your portfolio link",
    description: null,
    week: 2,
    sortOrder: 0,
    weekTitle: "Getting rolling",
    startDayOffset: null,
    dueDayOffset: 0,
    status: "due",
    startDate: null,
    dueDate: "2026-08-20T20:00:00.000Z",
    completedAt: null,
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 0,
    lessonsFinished: 0,
    fields: [{ id: "f1", label: "Portfolio URL", required: true, value: null }],
  },
  {
    id: "s6",
    kind: "TODO",
    title: "Start making normal videos for brands",
    description: null,
    week: 2,
    sortOrder: 1,
    weekTitle: "Getting rolling",
    startDayOffset: null,
    dueDayOffset: 14,
    status: "upcoming",
    startDate: null,
    dueDate: "2026-09-01T20:00:00.000Z",
    completedAt: null,
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 0,
    lessonsFinished: 0,
    fields: [],
  },
];

const done = STEPS.filter((s) => s.completedAt).length;

/** `${apiPrefix}/[id]/roadmap` — the LEADER's per-member progress read. */
export const LEADER_ROADMAP_PROGRESS = {
  progress: {
    memberName: "Pavithran",
    title: "Getting started",
    steps: STEPS,
    total: STEPS.length,
    done,
    overdue: STEPS.filter((s) => s.status === "overdue" && !s.completedAt).length,
    pct: Math.round((done / STEPS.length) * 100),
  },
};

/**
 * `/api/community/member/roadmap` — the MEMBER'S OWN view of the SAME
 * roadmap (unchanged by this feature — proves the member-facing surface
 * still renders exactly as it did, including a leader-completed step, which
 * the member sees as simply "done").
 */
export const MEMBER_ROADMAP_VIEW = {
  roadmap: {
    title: LEADER_ROADMAP_PROGRESS.progress.title,
    steps: STEPS.map((s) => ({
      ...s,
      // The member's own view (lib/community/roadmap.ts getMemberRoadmapView)
      // carries lessons/module/orgResources too; empty/null here is enough —
      // MemberRoadmapView only branches on kind/lessonsTotal/fields, all
      // already present on every fixture step.
      lessons: [],
      module: null,
      orgResources: [],
    })),
  },
};

/** `${apiPrefix}/settings` — the org's To-Dos + Weekly-Goals master toggle,
 *  fetched by CreatorMemberOpsCard on mount. */
export const MEMBER_OPS_SETTINGS = { todosAndWeeklyGoalsEnabled: true };
