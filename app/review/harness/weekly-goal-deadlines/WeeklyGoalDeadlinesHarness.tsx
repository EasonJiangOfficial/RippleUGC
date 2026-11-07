"use client";

/**
 * Client half of the weekly-goal-deadlines harness (see page.tsx). Replaces
 * `window.fetch` during the first render, so nothing reaches the network.
 */
import { useState } from "react";

import { ToastProvider } from "@/lib/toast-context";
import { AlertRoutingMatrix } from "@/components/alerts/AlertRoutingMatrix";
import { AssignedWeeklyGoalsCard } from "@/components/community/AssignedWeeklyGoalsCard";
import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";
import { MemberAssignedWeeklyGoalsView } from "@/components/community/MemberAssignedWeeklyGoalsView";
import { buildRoutingMatrix } from "@/lib/alerts/alert-routing";

const DAY = 86_400_000;
const MEMBER = "maya-1";
const ORG = "ugm";

function weekStartMs(now: Date): number {
  const day = now.getUTCDay();
  const fromMonday = day === 0 ? 6 : day - 1;
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - fromMonday);
}

function fixtureGoals(now: Date) {
  const w = weekStartMs(now);
  const today = Math.floor(now.getTime() / DAY);
  const goal = (id: string, title: string, startOffset: number, dueOffset: number, done = false) => {
    const due = w + dueOffset * DAY;
    const dueDay = Math.floor(due / DAY);
    return {
      id,
      title,
      description: null,
      brandId: ORG,
      assigned: true,
      weekStartDate: new Date(w + startOffset * DAY).toISOString(),
      startDate: new Date(w + startOffset * DAY).toISOString(),
      dueDate: new Date(due).toISOString(),
      completedAt: done ? now.toISOString() : null,
      completedByUserId: null,
      completedByName: null,
      status: done ? "done" : dueDay < today ? "overdue" : dueDay === today ? "due" : "upcoming",
    };
  };
  // Offsets are days from this week's Monday. `todayOffset` keeps the due-today
  // and overdue rows true on every weekday (on a Monday the carried goal is due
  // today, since it must still span this week).
  const todayOffset = today - Math.floor(w / DAY);
  return [
    goal("g-weekly", "Hit 10k views on one video", 0, 6),
    goal("g-goal-cmd", "Post 3 videos a day", 0, 11),
    goal("g-carried", "Reply to every comment within an hour", -7, Math.max(0, todayOffset - 1)),
    goal("g-today", "Pin your best video to your profile", 0, todayOffset),
    goal("g-done", "Film 5 new hooks", 0, 6, true),
    goal("g-old", "Old goal from two weeks ago (must not show)", -14, -8),
  ];
}

/** The server's student-summary order (compareByUrgency): open by deadline, done last. */
function byUrgency(a: { dueDate: string; weekStartDate: string; title: string; completedAt: string | null },
  b: { dueDate: string; weekStartDate: string; title: string; completedAt: string | null }): number {
  if (!!a.completedAt !== !!b.completedAt) return a.completedAt ? 1 : -1;
  if (a.completedAt && b.completedAt) return b.completedAt.localeCompare(a.completedAt);
  return a.dueDate.localeCompare(b.dueDate) || b.weekStartDate.localeCompare(a.weekStartDate) || a.title.localeCompare(b.title);
}

function installFetch() {
  if (typeof window === "undefined") return;
  const now = new Date();
  const all = fixtureGoals(now);
  const w = weekStartMs(now);
  const spanning = all.filter((g) => Date.parse(g.weekStartDate) <= w && Date.parse(g.dueDate) >= w).sort(byUrgency);
  const real = window.fetch.bind(window);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(raw, window.location.origin).pathname;
    if (!path.startsWith("/api/")) return real(input as RequestInfo, init);
    if (path === `/api/community/creators/${MEMBER}/weekly-goals`) return json({ goals: all });
    if (path === "/api/community/member/weekly-goals") {
      return json({
        summaries: [
          {
            orgId: ORG,
            orgName: "User Generated Motion",
            orgType: "COMMUNITY",
            total: spanning.length,
            done: spanning.filter((g) => g.completedAt).length,
            upcoming: spanning.filter((g) => !g.completedAt).slice(0, 3),
            goals: spanning,
          },
        ],
      });
    }
    if (path === "/api/brand/messaging/discord/alert-routing") {
      return json({
        connected: true,
        channels: [{ id: "c-wins", name: "wins" }],
        winsChannelId: "c-wins",
        winsChannelName: "wins",
        // Measured UGM shape 2026-11-07: goal due/overdue pings ON to each
        // student's channel, and no entry yet for the three milestone types.
        routing: buildRoutingMatrix({
          "weekly-goal-due": { autoPing: true, target: "creators" },
          "weekly-goal-overdue": { autoPing: true, target: "creators" },
        }),
      });
    }
    if (path === "/api/brand/messaging/discord/wins-channel") {
      return json({ connected: true, channels: [{ id: "c-wins", name: "wins" }], winsChannelId: "c-wins", winsChannelName: "wins" });
    }
    return json({});
  }) as typeof window.fetch;
}

export function WeeklyGoalDeadlinesHarness() {
  useState(() => {
    installFetch();
    return true;
  });
  return (
    <ToastProvider>
      <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-8 p-4 md:p-8">
        <section>
          <h2 className="mb-3 text-sm font-semibold text-themed-muted">Coach: creator page, Weekly goals tab</h2>
          <CreatorWeeklyGoalEditor memberId={MEMBER} apiPrefix="/api/community/creators" orgLabel="community" />
        </section>
        <section>
          <h2 className="mb-3 text-sm font-semibold text-themed-muted">Student: community Weekly goals tab</h2>
          <MemberAssignedWeeklyGoalsView communityId={ORG} />
        </section>
        <section>
          <h2 className="mb-3 text-sm font-semibold text-themed-muted">Student: dashboard card</h2>
          <AssignedWeeklyGoalsCard />
        </section>
        <section>
          <h2 className="mb-3 text-sm font-semibold text-themed-muted">Coach: Discord alert routing</h2>
          <AlertRoutingMatrix />
        </section>
      </div>
    </ToastProvider>
  );
}
