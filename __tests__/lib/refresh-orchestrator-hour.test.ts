import { describe, it, expect } from "vitest";
import {
  getDisplayOrchestratorHour,
  getEffectiveAutoRefreshHour,
  getEffectiveInspirationRefreshHour,
  getEffectiveOrchestratorHour,
} from "@/lib/refresh-orchestrator-hour";

describe("refresh orchestrator hour helpers", () => {
  it("prefers refreshOrchestratorHour for inspiration when set", () => {
    expect(
      getEffectiveInspirationRefreshHour({
        refreshOrchestratorHour: 8,
        inspirationRefreshHour: 3,
      }),
    ).toBe(8);
  });

  it("falls back to inspirationRefreshHour when orchestrator is null", () => {
    expect(
      getEffectiveInspirationRefreshHour({
        refreshOrchestratorHour: null,
        inspirationRefreshHour: 3,
      }),
    ).toBe(3);
  });

  it("prefers refreshOrchestratorHour for auto-refresh when set", () => {
    expect(
      getEffectiveAutoRefreshHour({
        refreshOrchestratorHour: 8,
        autoRefreshHour: 6,
      }),
    ).toBe(8);
  });

  it("falls back to autoRefreshHour when orchestrator is null", () => {
    expect(
      getEffectiveAutoRefreshHour({
        refreshOrchestratorHour: null,
        autoRefreshHour: 6,
      }),
    ).toBe(6);
  });

  it("getDisplayOrchestratorHour prefers orchestrator then inspiration", () => {
    expect(
      getDisplayOrchestratorHour({
        refreshOrchestratorHour: 9,
        inspirationRefreshHour: 3,
        autoRefreshHour: 6,
      }),
    ).toBe(9);
    expect(
      getDisplayOrchestratorHour({
        refreshOrchestratorHour: null,
        inspirationRefreshHour: 3,
        autoRefreshHour: 6,
      }),
    ).toBe(3);
  });

  it("getEffectiveOrchestratorHour prefers orchestrator then inspiration then auto", () => {
    expect(
      getEffectiveOrchestratorHour({
        refreshOrchestratorHour: 8,
        inspirationRefreshHour: 3,
        autoRefreshHour: 6,
      }),
    ).toBe(8);
    expect(
      getEffectiveOrchestratorHour({
        refreshOrchestratorHour: null,
        inspirationRefreshHour: 3,
        autoRefreshHour: 6,
      }),
    ).toBe(3);
    expect(
      getEffectiveOrchestratorHour({
        refreshOrchestratorHour: null,
        inspirationRefreshHour: 0,
        autoRefreshHour: 6,
      }),
    ).toBe(0);
  });
});
