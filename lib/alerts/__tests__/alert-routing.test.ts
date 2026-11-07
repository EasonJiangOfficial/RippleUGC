import { describe, it, expect } from "vitest";
import {
  resolveAlertTarget,
  creatorAlertTypeForNotification,
  buildRoutingMatrix,
  defaultTargetFor,
  alertGroup,
  ROUTABLE_ALERT_TYPES,
  WINS_ALERT_TYPES,
  CREATOR_ALERT_TYPES,
  ALERT_TYPE_LABEL,
} from "../alert-routing";

describe("resolveAlertTarget", () => {
  const milestones = ["weekly-goal-start", "weekly-goal-halfway", "weekly-goal-day-before"] as const;

  it.each(milestones)("%s inherits enabled goal routing only when absent", (type) => {
    const routing = { "weekly-goal-due": { autoPing: true, target: "creators" } };
    expect(resolveAlertTarget(routing, type)).toEqual({ autoPing: true, target: "creators" });
    expect(resolveAlertTarget({ ...routing, [type]: { autoPing: false, target: "creators" } }, type)).toEqual({ autoPing: false, target: "creators" });
    for (const malformed of [null, false, "invalid", [], {}, { autoPing: true }, { autoPing: true, target: " " }]) {
      expect(resolveAlertTarget({ ...routing, [type]: malformed }, type)).toEqual({ autoPing: false, target: "creators" });
    }
  });

  it.each(milestones)("%s can be on while due-day routing is off", (type) => {
    expect(resolveAlertTarget({
      "weekly-goal-due": { autoPing: false, target: "creators" },
      [type]: { autoPing: true, target: "creators" },
    }, type)).toEqual({ autoPing: true, target: "creators" });
  });

  it("exposes labeled milestone rows immediately before weekly-goal-due", () => {
    const dueIndex = CREATOR_ALERT_TYPES.indexOf("weekly-goal-due");
    expect(CREATOR_ALERT_TYPES.slice(dueIndex - 3, dueIndex)).toEqual(milestones);
    expect(milestones.map(type => ALERT_TYPE_LABEL[type])).toEqual([
      "Weekly goal set", "Weekly goal halfway", "Weekly goal due tomorrow",
    ]);
  });

  it("returns null for a non-routable alert type", () => {
    expect(resolveAlertTarget({}, "not-a-type")).toBeNull();
    expect(resolveAlertTarget(null, "POST_PUBLISHED")).toBeNull();
  });

  it("defaults WINS types to autoPing:false / target:wins on a null config", () => {
    expect(resolveAlertTarget(null, "view-milestone")).toEqual({
      autoPing: false,
      target: "wins",
    });
  });

  it("treats removed alert types as non-routable", () => {
    expect(resolveAlertTarget(null, "payout-sent")).toBeNull();
  });

  it("defaults creator types to autoPing:false / target:creators on a null config", () => {
    for (const t of CREATOR_ALERT_TYPES) {
      expect(resolveAlertTarget(null, t)).toEqual({
        autoPing: false,
        target: "creators",
      });
    }
  });

  it("honours a stored override", () => {
    const routing = {
      "roadmap-due": { autoPing: true, target: "creators" },
      "view-milestone": { autoPing: true, target: "wins" },
    };
    expect(resolveAlertTarget(routing, "roadmap-due")).toEqual({
      autoPing: true,
      target: "creators",
    });
    expect(resolveAlertTarget(routing, "view-milestone")).toEqual({
      autoPing: true,
      target: "wins",
    });
  });

  it("accepts a specific channel id as the target", () => {
    const routing = { "todo-due": { autoPing: true, target: "123456789" } };
    expect(resolveAlertTarget(routing, "todo-due")).toEqual({
      autoPing: true,
      target: "123456789",
    });
  });

  it("only treats a literal true as autoPing (no truthy coercion)", () => {
    const routing = {
      "roadmap-due": { autoPing: 1, target: "creators" },
      "todo-due": { autoPing: "yes", target: "creators" },
    };
    expect(resolveAlertTarget(routing, "roadmap-due")?.autoPing).toBe(false);
    expect(resolveAlertTarget(routing, "todo-due")?.autoPing).toBe(false);
  });

  it("a malformed entry (autoPing:true but bad/missing target) sends NOTHING", () => {
    // autoPing:true + empty-string target → malformed → safe base (autoPing:false).
    expect(resolveAlertTarget({ "view-milestone": { autoPing: true, target: "" } }, "view-milestone")).toEqual({
      autoPing: false,
      target: "wins",
    });
    // autoPing:true + non-string (invalid) target → malformed → autoPing:false.
    expect(resolveAlertTarget({ "roadmap-due": { autoPing: true, target: 42 } }, "roadmap-due")).toEqual({
      autoPing: false,
      target: "creators",
    });
    // autoPing:true + MISSING target → malformed → autoPing:false.
    expect(resolveAlertTarget({ "todo-due": { autoPing: true } }, "todo-due")).toEqual({
      autoPing: false,
      target: "creators",
    });
    // autoPing:true + whitespace-only target → malformed → autoPing:false.
    expect(resolveAlertTarget({ "todo-overdue": { autoPing: true, target: "   " } }, "todo-overdue")).toEqual({
      autoPing: false,
      target: "creators",
    });
    // autoPing:true + null target → malformed → autoPing:false.
    expect(resolveAlertTarget({ "campaign-retired": { autoPing: true, target: null } }, "campaign-retired")).toEqual({
      autoPing: false,
      target: "creators",
    });
  });

  it("survives garbage blobs without throwing", () => {
    for (const blob of [
      "a string",
      42,
      [],
      [{ autoPing: true }],
      { "roadmap-due": null },
      { "roadmap-due": "wins" },
      { "roadmap-due": [] },
    ]) {
      expect(resolveAlertTarget(blob, "roadmap-due")).toEqual({
        autoPing: false,
        target: "creators",
      });
    }
  });
});

describe("creatorAlertTypeForNotification", () => {
  it("maps the #570 creator notification types", () => {
    expect(creatorAlertTypeForNotification("ROADMAP_STEP_DUE")).toBe("roadmap-due");
    expect(creatorAlertTypeForNotification("ROADMAP_STEP_OVERDUE")).toBe(
      "roadmap-overdue",
    );
    expect(creatorAlertTypeForNotification("TODO_DUE")).toBe("todo-due");
    expect(creatorAlertTypeForNotification("TODO_OVERDUE")).toBe("todo-overdue");
    expect(creatorAlertTypeForNotification("WEEKLY_GOAL_START")).toBe("weekly-goal-start");
    expect(creatorAlertTypeForNotification("WEEKLY_GOAL_HALFWAY")).toBe("weekly-goal-halfway");
    expect(creatorAlertTypeForNotification("WEEKLY_GOAL_DAY_BEFORE")).toBe("weekly-goal-day-before");
    expect(creatorAlertTypeForNotification("WEEKLY_GOAL_DUE")).toBe("weekly-goal-due");
    expect(creatorAlertTypeForNotification("WEEKLY_GOAL_OVERDUE")).toBe("weekly-goal-overdue");
    expect(creatorAlertTypeForNotification("CAMPAIGN_PAY_UPDATED")).toBe(
      "campaign-pay-changed",
    );
    expect(creatorAlertTypeForNotification("CAMPAIGN_RETIRED")).toBe(
      "campaign-retired",
    );
  });

  it("returns null for WINS + unrelated notification types", () => {
    // WINS types are routed at their own emit sites, never the creator path.
    expect(creatorAlertTypeForNotification("PAYOUT_SENT")).toBeNull();
    expect(creatorAlertTypeForNotification("POST_PUBLISHED")).toBeNull();
    expect(creatorAlertTypeForNotification("WARMUP_REMINDER")).toBeNull();
  });
});

describe("group + defaults", () => {
  it("classifies every routable type", () => {
    for (const t of WINS_ALERT_TYPES) {
      expect(alertGroup(t)).toBe("wins");
      expect(defaultTargetFor(t)).toBe("wins");
    }
    for (const t of CREATOR_ALERT_TYPES) {
      expect(alertGroup(t)).toBe("creators");
      expect(defaultTargetFor(t)).toBe("creators");
    }
    expect(alertGroup("nope")).toBeNull();
  });
});

describe("buildRoutingMatrix", () => {
  it("returns a complete grid with every routable type", () => {
    const matrix = buildRoutingMatrix(null);
    expect(Object.keys(matrix).sort()).toEqual([...ROUTABLE_ALERT_TYPES].sort());
    for (const t of ROUTABLE_ALERT_TYPES) {
      expect(matrix[t].autoPing).toBe(false);
    }
  });

  it("merges overrides over the defaults", () => {
    const matrix = buildRoutingMatrix({
      "roadmap-due": { autoPing: true, target: "creators" },
    });
    expect(matrix["roadmap-due"].autoPing).toBe(true);
    expect(matrix["view-milestone"].autoPing).toBe(false);
  });
});
