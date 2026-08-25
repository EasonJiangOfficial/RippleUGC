// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  PLANNER_REFRESH_EVENT,
  notifyPlannerRefresh,
} from "@/lib/planner/refresh";

describe("notifyPlannerRefresh", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("dispatches the same window event the planner table already listens for", () => {
    const spy = vi.fn();
    window.addEventListener(PLANNER_REFRESH_EVENT, spy);
    notifyPlannerRefresh();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(PLANNER_REFRESH_EVENT).toBe("ripple:planner-refresh");
    window.removeEventListener(PLANNER_REFRESH_EVENT, spy);
  });
});
