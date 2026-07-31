/**
 * Fixture for the task #129 PostCalendar targetless-row visual harness.
 *
 * Shaped exactly as `GET /api/posts` returns it. All three rows are
 * scheduled TODAY (computed at import time) so they land in whatever month
 * the calendar's month view opens to by default, and the harness action can
 * click today's day cell to open the "selected day" detail panel (the one
 * surface in PostCalendar that renders the status badge under test) without
 * any month navigation.
 */
const TODAY = new Date();

function isoAt(hour: number): string {
  return new Date(
    TODAY.getFullYear(),
    TODAY.getMonth(),
    TODAY.getDate(),
    hour,
    0,
    0,
  ).toISOString();
}

export const CALENDAR_POSTS = [
  {
    id: "p-incomplete",
    description: "Ready to post, no destination account",
    status: "SCHEDULED",
    scheduledAt: isoAt(8),
    video: { id: "vid-incomplete", filename: "clip-final.mp4" },
    targets: [],
    campaignId: null,
  },
  {
    id: "p-midpipeline",
    description: "",
    status: "SCHEDULED",
    scheduledAt: isoAt(9),
    video: undefined,
    targets: [],
    campaignId: "camp-1",
  },
  {
    id: "p-healthy",
    description: "Morning routine, take 3",
    status: "SCHEDULED",
    scheduledAt: isoAt(11),
    video: { id: "vid-healthy", filename: "clip-ready.mp4" },
    targets: [
      { id: "t1", connectedAccount: { platform: "TIKTOK", username: "creator" } },
    ],
    campaignId: "camp-1",
  },
];
