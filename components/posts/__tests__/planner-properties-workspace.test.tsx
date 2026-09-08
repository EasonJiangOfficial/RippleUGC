// @vitest-environment jsdom
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlannerPropertiesWorkspace } from "../PlannerPropertiesWorkspace";
import { defaultPlannerConfig } from "@/lib/planner/properties";
import type { usePlannerProperties } from "@/lib/hooks/usePlannerProperties";
const rows = [{ id: "row", title: "Demo", status: "FILMING", scheduledAt: "2026-09-10T16:00:00Z", description: "Caption" }];
function setup(config = defaultPlannerConfig(), editing = false) {
  const state: ReturnType<typeof usePlannerProperties> = { config, values: {}, ready: true, saving: false, error: null, snapshotRevision: 0, reload: vi.fn(), saveConfig: vi.fn(async () => true), saveValue: vi.fn(async () => true) };
  const onViewChange = vi.fn(), onRowClick = vi.fn();
  render(<PlannerPropertiesWorkspace state={state} rows={rows.map(row => ({ ...row, editorStatus: editing ? "IN_PROGRESS" : null }))} view="list" onViewChange={onViewChange} onRowClick={onRowClick} onAdd={vi.fn()} onStatusChange={vi.fn()} />);
  return { state, onViewChange, onRowClick };
}
describe("planner properties workspace", () => {
  it.each(["list", "board"] as const)("keeps workflow identity, actions and inline date in %s", (view) => {
    const state = { config: defaultPlannerConfig(), values: {}, ready: true, saving: false, error: null, snapshotRevision: 0, reload: vi.fn(), saveConfig: vi.fn(), saveValue: vi.fn() };
    const remove = vi.fn(), reschedule = vi.fn(), open = vi.fn();
    render(<PlannerPropertiesWorkspace state={state} rows={rows} view={view} onViewChange={vi.fn()} onRowClick={open} onAdd={vi.fn()} onStatusChange={vi.fn()} renderWorkflowCell={(_row, cell) => cell === "identity" ? <div>Brand identity<button onClick={remove}>Delete this post</button></div> : cell === "date" ? <button onClick={reschedule}>Change date and time</button> : <span>Awaiting footage</span>} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete this post" }));
    fireEvent.click(screen.getByRole("button", { name: "Change date and time" }));
    expect(remove).toHaveBeenCalledOnce(); expect(reschedule).toHaveBeenCalledOnce(); expect(open).not.toHaveBeenCalled();
    expect(screen.getByText("Brand identity")).toBeTruthy(); expect(screen.getByText("Awaiting footage")).toBeTruthy();
  });
  it("shows default fields without editor status when no row is being edited", () => {
    setup(); expect(screen.getByRole("columnheader", { name: "Status" })).toBeTruthy(); expect(screen.getByRole("columnheader", { name: "Date" })).toBeTruthy(); expect(screen.getByRole("columnheader", { name: "Caption" })).toBeTruthy(); expect(screen.queryByRole("columnheader", { name: "Editor status" })).toBeNull();
  });
  it("shows editor status only for an editing row", () => {
    setup(defaultPlannerConfig(), true); expect(screen.getByRole("columnheader", { name: "Editor status" })).toBeTruthy(); expect(screen.getByText("IN PROGRESS")).toBeTruthy();
  });
  it("keeps boards and calendar reachable", () => {
    const { onViewChange } = setup(); fireEvent.click(screen.getByRole("button", { name: "Boards" })); expect(onViewChange).toHaveBeenCalledWith("board"); fireEvent.click(screen.getByRole("button", { name: "Calendar" })); expect(onViewChange).toHaveBeenCalledWith("calendar");
  });
  it("opens the existing post detail flow", () => {
    const { onRowClick } = setup(); fireEvent.click(screen.getByRole("button", { name: "Demo" })); expect(onRowClick).toHaveBeenCalledWith("row");
  });
  it("honors hidden fields and their saved order", () => {
    const c = defaultPlannerConfig(); c.table.visible = ["caption", "status"]; setup(c); expect(screen.queryByRole("columnheader", { name: "Date" })).toBeNull(); expect(screen.getAllByRole("columnheader").map(el => el.textContent)).toEqual(["Video", "Caption", "Status", "Order"]);
  });
  it("opens the editable property panel", () => {
    setup(); fireEvent.click(screen.getByRole("button", { name: "Properties" })); expect(screen.getByRole("dialog")).toBeTruthy(); expect(screen.getByRole("button", { name: "Add property" })).toBeTruthy();
  });
});
