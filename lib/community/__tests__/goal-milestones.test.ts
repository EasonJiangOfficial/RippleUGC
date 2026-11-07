import { describe, expect, it } from "vitest";
import { MILESTONE_MIN_GAP_MS, milestoneTimes, planMilestonePing } from "../goal-milestones";

const goal = {
  createdAt: new Date("2026-11-11T15:00:00Z"),
  weekStartDate: new Date("2026-11-09T00:00:00Z"),
  dueDate: new Date("2026-11-20T00:00:00Z"),
};
const unsent = { start: null, halfway: null, dayBefore: null };

describe("milestoneTimes", () => {
  it("uses the late-created goal's actual start and UTC deadline day", () => {
    expect(milestoneTimes(goal)).toEqual({
      start: goal.createdAt,
      halfway: new Date("2026-11-16T07:30:00Z"),
      dayBefore: new Date("2026-11-19T14:00:00Z"),
      dueEnd: new Date("2026-11-21T00:00:00Z"),
    });
  });

  it("waits until weekStartDate for a goal created in advance", () => {
    const futureGoal = { ...goal, createdAt: new Date("2026-11-08T15:00:00Z") };
    expect(milestoneTimes(futureGoal).start).toEqual(goal.weekStartDate);
    expect(planMilestonePing(futureGoal, unsent, futureGoal.createdAt)).toEqual({ send: null, stamp: [] });
    expect(planMilestonePing(futureGoal, unsent, goal.weekStartDate).send).toBe("start");
  });

  it("makes both later milestones inapplicable when created after day-before", () => {
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-19T16:00:00Z") })).toMatchObject({
      halfway: null, dayBefore: null,
    });
  });

  it("excludes day-before at exactly start", () => {
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-19T14:00:00Z") })).toMatchObject({
      halfway: null, dayBefore: null,
    });
  });

  it("excludes day-before unless it lands more than an hour after the start", () => {
    expect(MILESTONE_MIN_GAP_MS).toBe(60 * 60 * 1000);
    const at = (createdAt: string) => milestoneTimes({ ...goal, createdAt: new Date(createdAt) }).dayBefore;
    expect(at("2026-11-19T13:58:00Z")).toBeNull();
    expect(at("2026-11-19T13:00:00Z")).toBeNull();
    expect(at("2026-11-19T12:59:59Z")).toEqual(new Date("2026-11-19T14:00:00Z"));
  });

  it("excludes halfway when it would overlap or follow day-before", () => {
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-18T04:00:00Z") }).halfway).toBeNull();
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-18T05:00:00Z") }).halfway).toBeNull();
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-18T03:59:59Z") }).halfway).not.toBeNull();
  });

  it("excludes halfway for a window shorter than 48 hours", () => {
    expect(milestoneTimes({ ...goal, createdAt: new Date("2026-11-19T00:00:01Z") })).toMatchObject({
      halfway: null, dayBefore: new Date("2026-11-19T14:00:00Z"),
    });
  });
});

describe("planMilestonePing", () => {
  it("sends each milestone once, including at its exact boundary", () => {
    const start = planMilestonePing(goal, unsent, goal.createdAt);
    expect(start).toEqual({ send: "start", stamp: ["start"] });
    const halfwayAt = new Date("2026-11-16T07:30:00Z");
    const afterStart = { ...unsent, start: goal.createdAt };
    expect(planMilestonePing(goal, afterStart, new Date(halfwayAt.getTime() - 1))).toEqual({ send: null, stamp: [] });
    expect(planMilestonePing(goal, afterStart, halfwayAt)).toEqual({ send: "halfway", stamp: ["halfway"] });
    const dayBeforeAt = new Date("2026-11-19T14:00:00Z");
    const afterHalfway = { ...afterStart, halfway: halfwayAt };
    expect(planMilestonePing(goal, afterHalfway, dayBeforeAt)).toEqual({ send: "day-before", stamp: ["day-before"] });
    expect(planMilestonePing(goal, { ...afterHalfway, dayBefore: dayBeforeAt }, dayBeforeAt)).toEqual({ send: null, stamp: [] });
  });

  it("pings start, then halfway, then day-before, once each, for a mid-week goal", () => {
    const halfwayAt = new Date("2026-11-16T07:30:00Z");
    const dayBeforeAt = new Date("2026-11-19T14:00:00Z");
    const sent: { start: Date | null; halfway: Date | null; dayBefore: Date | null } = { ...unsent };
    const sends: string[] = [];
    for (let t = goal.createdAt.getTime(); t < new Date("2026-11-21T00:00:00Z").getTime(); t += 5 * 60_000) {
      const now = new Date(t);
      const plan = planMilestonePing(goal, sent, now);
      if (plan.send) sends.push(`${plan.send}@${now.toISOString()}`);
      if (plan.stamp.includes("start")) sent.start = now;
      if (plan.stamp.includes("halfway")) sent.halfway = now;
      if (plan.stamp.includes("day-before")) sent.dayBefore = now;
    }
    expect(sends).toEqual([
      `start@${goal.createdAt.toISOString()}`,
      `halfway@${halfwayAt.toISOString()}`,
      `day-before@${dayBeforeAt.toISOString()}`,
    ]);
  });

  it("a catch-up with start unsent sends start and stamps every elapsed milestone", () => {
    expect(planMilestonePing(goal, unsent, new Date("2026-11-16T08:00:00Z"))).toEqual({
      send: "start", stamp: ["start", "halfway"],
    });
    expect(planMilestonePing(goal, unsent, new Date("2026-11-19T14:00:00Z"))).toEqual({
      send: "start", stamp: ["start", "halfway", "day-before"],
    });
  });

  it("a catch-up with start already sent sends only the latest due milestone", () => {
    const afterStart = { ...unsent, start: goal.createdAt };
    expect(planMilestonePing(goal, afterStart, new Date("2026-11-19T15:00:00Z"))).toEqual({
      send: "day-before", stamp: ["halfway", "day-before"],
    });
  });

  it("sends only start for a goal due tomorrow created at 13:58Z (day-before is too close)", () => {
    const tomorrow = {
      createdAt: new Date("2026-11-11T13:58:00Z"),
      weekStartDate: new Date("2026-11-09T00:00:00Z"),
      dueDate: new Date("2026-11-12T00:00:00Z"),
    };
    expect(milestoneTimes(tomorrow)).toMatchObject({ halfway: null, dayBefore: null });
    expect(planMilestonePing(tomorrow, unsent, new Date("2026-11-11T14:00:00Z"))).toEqual({
      send: "start", stamp: ["start", "halfway", "day-before"],
    });
  });

  it("stamps inapplicable milestones along with a late goal's start", () => {
    const createdAt = new Date("2026-11-19T16:00:00Z");
    expect(planMilestonePing({ ...goal, createdAt }, unsent, createdAt)).toEqual({
      send: "start", stamp: ["start", "halfway", "day-before"],
    });
  });

  it("sends no halfway or day-before once the due day has begun", () => {
    const sunday = {
      createdAt: new Date("2026-11-01T12:00:00Z"),
      weekStartDate: new Date("2026-11-02T00:00:00Z"),
      dueDate: new Date("2026-11-08T00:00:00Z"),
    };
    // Due-day catch-up with nothing sent: the start ping still goes, once.
    expect(planMilestonePing(sunday, unsent, new Date("2026-11-08T10:00:00Z"))).toEqual({
      send: "start", stamp: ["start", "halfway", "day-before"],
    });
    const afterStart = { ...unsent, start: sunday.weekStartDate };
    expect(planMilestonePing(sunday, afterStart, new Date("2026-11-08T00:00:00Z")).send).toBeNull();
    expect(planMilestonePing(sunday, afterStart, new Date("2026-11-07T23:59:59Z")).send).toBe("day-before");
  });

  it("still sends the start ping for a goal set on its due day", () => {
    const createdAt = new Date("2026-11-08T10:00:00Z");
    const today = { createdAt, weekStartDate: new Date("2026-11-02T00:00:00Z"), dueDate: new Date("2026-11-08T00:00:00Z") };
    expect(planMilestonePing(today, unsent, createdAt)).toEqual({
      send: "start", stamp: ["start", "halfway", "day-before"],
    });
  });

  it("never sends at or after dueEnd", () => {
    for (const now of ["2026-11-21T00:00:00Z", "2026-11-22T00:00:00Z"]) {
      expect(planMilestonePing(goal, unsent, new Date(now))).toEqual({
        send: null, stamp: ["start", "halfway", "day-before"],
      });
    }
  });
});
