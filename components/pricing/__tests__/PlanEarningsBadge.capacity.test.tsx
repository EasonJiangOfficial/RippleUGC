// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlanEarningsBadge } from "../PlanEarningsBadge";
import {
  computePersonalizedPlanProjection,
  FLOW_DEFAULTS,
} from "@/lib/landing/earnings-flow";

describe("PlanEarningsBadge Deal capacity copy", () => {
  it("distinguishes same volume from Pro's five-Deal capacity", () => {
    render(
      <PlanEarningsBadge
        plan="pro"
        activeDeals={1}
        projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, "pro")}
      />,
    );
    expect(screen.getByText(/Same volume:/)).toHaveTextContent("5 active Deals");
    expect(screen.getByText(/Same volume:/)).toHaveTextContent("Pro is capped at 5 Deals");
  });

  it("labels Max's ten-Deal number as a scenario while stating unlimited capacity", () => {
    render(
      <PlanEarningsBadge
        plan="max"
        activeDeals={1}
        projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, "max")}
      />,
    );
    const copy = screen.getByText(/Same volume:/);
    expect(copy).toHaveTextContent("10 active Deals");
    expect(copy).toHaveTextContent("scenario");
    expect(copy).toHaveTextContent("Max has no Deal cap");
  });

  it("does not add capacity copy when Max is already at the illustrated volume", () => {
    render(
      <PlanEarningsBadge
        plan="max"
        activeDeals={10}
        projection={computePersonalizedPlanProjection(FLOW_DEFAULTS, "max")}
      />,
    );
    expect(screen.queryByText(/Same volume:/)).toBeNull();
  });

  it("suppresses the scenario when the 50-video input bound changes videos per Deal", () => {
    const highVolume = { ...FLOW_DEFAULTS, videosPerDay: 30 };
    render(
      <PlanEarningsBadge
        plan="max"
        activeDeals={4}
        projection={computePersonalizedPlanProjection(highVolume, "max")}
      />,
    );
    expect(screen.queryByText(/Same volume:/)).toBeNull();
  });
});
